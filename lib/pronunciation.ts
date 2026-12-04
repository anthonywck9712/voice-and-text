export type PronunciationRule = {
  word: string;
  pronunciation: string;
};

export const MAX_PRONUNCIATIONS = 30;
export const MAX_PRONUNCIATION_WORD_LENGTH = 80;
export const MAX_PRONUNCIATION_LENGTH = 120;

export type PronunciationSpan = {
  /** UTF-16 offsets in the original, unchanged passage. */
  sourceStart: number;
  sourceEnd: number;
  /** UTF-16 offsets in the copy sent to the voice. */
  spokenStart: number;
  spokenEnd: number;
  replacement: boolean;
  ruleIndex?: number;
};

export type PronouncedText = {
  text: string;
  spans: PronunciationSpan[];
};

const forbidden = /[\p{C}\p{Zl}\p{Zp}<>]/u;
const wordCharacter = /[\p{L}\p{M}\p{N}_]/u;
const wordConnector = /['’ʼ\-\u2010\u2011]/u;
const normalize = (value: string) => value.trim().replace(/\p{Zs}+/gu, ' ');

/** Validate at the worker boundary as well as in the editor. No rule is an instruction. */
export function validatePronunciations(value: unknown): PronunciationRule[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_PRONUNCIATIONS) {
    throw new Error('Use up to 30 pronunciation rules.');
  }
  const seen = new Set<string>();
  return value.map((entry: unknown, index) => {
    const number = index + 1;
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('word' in entry) ||
      !('pronunciation' in entry) ||
      typeof entry.word !== 'string' ||
      typeof entry.pronunciation !== 'string'
    ) {
      throw new Error(`Complete both fields in pronunciation rule ${number}.`);
    }
    const word = normalize(entry.word);
    const pronunciation = normalize(entry.pronunciation);
    if (!word || !pronunciation) {
      throw new Error(`Complete both fields in pronunciation rule ${number}.`);
    }
    if (
      forbidden.test(entry.word) ||
      forbidden.test(entry.pronunciation) ||
      !/[\p{L}\p{N}]/u.test(word) ||
      !/[\p{L}\p{N}]/u.test(pronunciation)
    ) {
      throw new Error(
        `Use a word or phrase on one line in pronunciation rule ${number}. Use ordinary spelling, spaces, hyphens or apostrophes; do not enter markup.`,
      );
    }
    if (
      word.length > MAX_PRONUNCIATION_WORD_LENGTH ||
      pronunciation.length > MAX_PRONUNCIATION_LENGTH
    ) {
      throw new Error(
        `Pronunciation rule ${number} is too long. Use up to 80 characters for the word and 120 for how it sounds.`,
      );
    }
    const key = word.toLocaleLowerCase('en');
    if (seen.has(key)) {
      throw new Error(
        `There is already a pronunciation rule for “${word}”. Remove the existing rule before adding a replacement.`,
      );
    }
    seen.add(key);
    return { word, pronunciation };
  });
}

const escapePattern = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

function before(text: string, offset: number) {
  if (offset <= 0) return '';
  const previous = text.charCodeAt(offset - 1);
  return text.slice(
    previous >= 0xdc00 && previous <= 0xdfff
      ? Math.max(0, offset - 2)
      : offset - 1,
    offset,
  );
}

function after(text: string, offset: number) {
  const point = text.codePointAt(offset);
  return point === undefined ? '' : String.fromCodePoint(point);
}

function joinsWordBefore(text: string, offset: number) {
  const adjacent = before(text, offset);
  return (
    wordCharacter.test(adjacent) ||
    (wordConnector.test(adjacent) &&
      wordCharacter.test(before(text, offset - adjacent.length)))
  );
}

function joinsWordAfter(text: string, offset: number) {
  const adjacent = after(text, offset);
  return (
    wordCharacter.test(adjacent) ||
    (wordConnector.test(adjacent) &&
      wordCharacter.test(after(text, offset + adjacent.length)))
  );
}

/**
 * Build a spoken copy without rewriting the passage. Matches are literal,
 * whole-word and case-insensitive. Longer matches at the same position win;
 * replacements never become input to another rule and never cross a line break.
 */
export function applyPronunciationsWithMap(
  source: string,
  rules: readonly PronunciationRule[] = [],
): PronouncedText {
  const valid = validatePronunciations(rules);
  const matches: {
    start: number;
    end: number;
    pronunciation: string;
    ruleIndex: number;
  }[] = [];
  valid.forEach((rule, ruleIndex) => {
    const expression = new RegExp(
      rule.word.split(' ').map(escapePattern).join('[\\p{Zs}\\t]+'),
      'giu',
    );
    for (const match of source.matchAll(expression)) {
      const start = match.index!;
      const end = start + match[0].length;
      // Apostrophes and hyphens join words only when text continues on the
      // other side. Quotation marks and sentence dashes remain punctuation.
      if (joinsWordBefore(source, start) || joinsWordAfter(source, end)) {
        continue;
      }
      matches.push({
        start,
        end,
        pronunciation: rule.pronunciation,
        ruleIndex,
      });
    }
  });
  matches.sort(
    (a, b) => a.start - b.start || b.end - a.end || a.ruleIndex - b.ruleIndex,
  );

  const parts: string[] = [];
  const spans: PronunciationSpan[] = [];
  let sourceCursor = 0;
  let spokenCursor = 0;
  const append = (
    start: number,
    end: number,
    text: string,
    ruleIndex?: number,
  ) => {
    if (start === end) return;
    parts.push(text);
    spans.push({
      sourceStart: start,
      sourceEnd: end,
      spokenStart: spokenCursor,
      spokenEnd: spokenCursor + text.length,
      replacement: ruleIndex !== undefined,
      ...(ruleIndex === undefined ? {} : { ruleIndex }),
    });
    spokenCursor += text.length;
  };
  for (const match of matches) {
    if (match.start < sourceCursor) continue;
    append(sourceCursor, match.start, source.slice(sourceCursor, match.start));
    append(match.start, match.end, match.pronunciation, match.ruleIndex);
    sourceCursor = match.end;
  }
  append(sourceCursor, source.length, source.slice(sourceCursor));
  return { text: parts.join(''), spans };
}

export function applyPronunciations(
  text: string,
  rules: readonly PronunciationRule[] = [],
): string {
  return applyPronunciationsWithMap(text, rules).text;
}

/**
 * Split the original source for model input while treating every word and
 * pronunciation replacement as indivisible. The budget counts the spoken copy,
 * so a short name expanded to several syllables does not overfill its neighbours.
 * An indivisible item may exceed the budget; the caller must report a model limit
 * rather than truncate that word or repeatedly retry the same unsplittable item.
 * Returned slices retain every source character, including boundary whitespace.
 */
export function splitPronunciationSource(
  text: string,
  limit: number,
  rules: readonly PronunciationRule[] = [],
): { text: string; offset: number }[] {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error('Chunk limit must be a positive whole number.');
  }
  const spoken = applyPronunciationsWithMap(text, rules);
  if (!text) return [];
  const replacements = spoken.spans.filter((span) => span.replacement);
  const spokenOffset = (offset: number) => {
    const span = spoken.spans.find(
      (item) => item.sourceStart <= offset && item.sourceEnd >= offset,
    );
    if (!span) return spoken.text.length;
    if (offset === span.sourceEnd) return span.spokenEnd;
    return span.spokenStart + offset - span.sourceStart;
  };
  const sentenceEnds = new Set(
    [
      ...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(text),
    ].map((part) => part.index + part.segment.length),
  );
  const positions = new Set<number>([text.length]);
  const firstContent = text.search(/\S/u);
  for (const match of text.matchAll(/\s+/gu)) {
    const end = match.index! + match[0].length;
    // Keep leading whitespace with the first word; no empty audio chunks.
    if (firstContent >= 0 && match.index! > firstContent) positions.add(end);
  }
  const boundaries = [...positions]
    .filter(
      (offset) =>
        !replacements.some(
          (span) => span.sourceStart < offset && span.sourceEnd > offset,
        ),
    )
    .sort((a, b) => a - b)
    .map((offset) => ({
      offset,
      spoken: spokenOffset(offset),
      preferred:
        sentenceEnds.has(offset) ||
        /[,;:—]["'”’)\]}]*\s*$/u.test(text.slice(0, offset)),
    }));
  const result: { text: string; offset: number }[] = [];
  let sourceStart = 0;
  let spokenStart = 0;
  let cursor = 0;
  while (cursor < boundaries.length) {
    let lastFit = cursor - 1;
    let preferred = cursor - 1;
    for (let i = cursor; i < boundaries.length; i++) {
      const size = boundaries[i].spoken - spokenStart;
      if (size > limit) break;
      lastFit = i;
      if (boundaries[i].preferred && size >= limit / 3) preferred = i;
    }
    const end =
      lastFit === boundaries.length - 1
        ? lastFit
        : preferred >= cursor
          ? preferred
          : Math.max(cursor, lastFit);
    const boundary = boundaries[end];
    result.push({
      text: text.slice(sourceStart, boundary.offset),
      offset: sourceStart,
    });
    sourceStart = boundary.offset;
    spokenStart = boundary.spoken;
    cursor = end + 1;
  }
  return result;
}
