import nlp from 'compromise';

type Span = { start: number; end: number };
type ParsedChunk = {
  offset: { start: number; length: number };
  terms: {
    tags: string[];
    chunk?: string;
    offset: { start: number; length: number };
  }[];
};
const compoundPrepositions = [
  'in front of',
  'in spite of',
  'on behalf of',
  'with regard to',
  'with respect to',
  'in addition to',
  'in accordance with',
  'as well as',
  'because of',
  'due to',
  'according to',
  'instead of',
  'apart from',
  'out of',
  'up to',
  'next to',
  'close to',
  'along with',
].map((phrase) => phrase.split(' '));
const abbreviations =
  /^(?:mr|mrs|ms|dr|prof|st|jr|sr|no|e\.g|i\.e|a\.m|p\.m|[a-z])\.$/iu;
const auxiliaries = new Set(
  'am is are was were be been being have has had do does did can could may might must shall should will would'.split(
    ' ',
  ),
);
const verbAdverbs = new Set(
  'not never yet already still just also always often sometimes rarely hardly really probably certainly'.split(
    ' ',
  ),
);

/**
 * Offline English chunking supplies likely NP/VP boundaries. Additional rules
 * attach prepositions to their objects and repair common modifier/auxiliary
 * splits. This is a suggestion, not a complete syntactic/dependency parse.
 * Only original whitespace-delimited tokens are returned: no NLP-normalized
 * spelling, quotation marks, contractions or numbers can enter the passage.
 */
export function grammaticalPhrases(
  text: string,
  targetWords: number,
): string[] {
  const tokens = text.trim().split(/\s+/u).filter(Boolean);
  if (!tokens.length) return [];
  const source = tokens.join(' ');
  const starts: number[] = [];
  let offset = 0;
  for (const token of tokens) {
    starts.push(offset);
    offset += token.length + 1;
  }
  const indexAt = (position: number) => {
    let low = 0,
      high = starts.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (starts[mid] <= position) low = mid;
      else high = mid;
    }
    return low;
  };
  const tags = tokens.map(() => new Set<string>());
  const chunks = nlp(source).chunks().json({ offset: true }) as ParsedChunk[];
  for (const chunk of chunks) {
    for (const term of chunk.terms) {
      if (!term.offset?.length) continue;
      const first = indexAt(term.offset.start);
      const last = indexAt(term.offset.start + term.offset.length - 1);
      for (let i = first; i <= last; i++)
        for (const tag of term.tags) tags[i].add(tag);
    }
  }
  const normal = tokens.map((token) =>
    token.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''),
  );
  const has = (i: number, ...names: string[]) =>
    names.some((tag) => tags[i]?.has(tag));
  const clauseEnd = tokens.map((token) => /[,;:—][”’"')\]]*$/u.test(token));
  const sentenceEnd = tokens.map(
    (token, i) =>
      /[.!?…][”’"')\]]*$/u.test(token) &&
      !has(i, 'Abbreviation', 'Honorific') &&
      !abbreviations.test(token.replace(/^[“‘"'([]+|[”’"')\]]+$/gu, '')),
  );
  sentenceEnd[tokens.length - 1] = true;
  const protectedCut = new Set<number>();
  const boundaryCost = tokens.map(() => 1.1);
  boundaryCost.push(0);
  const protect = ({ start, end }: Span) => {
    for (let i = start + 1; i < end; i++)
      if (!sentenceEnd[i - 1]) protectedCut.add(i);
    boundaryCost[start] = Math.min(boundaryCost[start], 0.25);
    boundaryCost[end] = Math.min(boundaryCost[end], 0.25);
  };
  const nouns: Span[] = [];
  const verbs: Span[] = [];
  for (const chunk of chunks) {
    if (!chunk.offset?.length || !chunk.terms.length) continue;
    let start = indexAt(chunk.offset.start);
    const end = indexAt(chunk.offset.start + chunk.offset.length - 1) + 1;
    const kind = chunk.terms.find((term) => term.chunk)?.chunk;
    if (kind !== 'Noun' && kind !== 'Verb') continue;
    for (let i = start + 1; i <= end; i++) {
      // The lightweight parser occasionally joins an introductory NP and the
      // following subject ("the lesson the pupils"). A new determiner after
      // a completed head noun is a safer boundary than that oversized chunk.
      const newNoun =
        kind === 'Noun' &&
        has(i, 'Determiner') &&
        has(i - 1, 'Noun') &&
        !has(i - 1, 'Possessive') &&
        !clauseEnd[i - 1];
      if (i === end || sentenceEnd[i - 1] || newNoun) {
        (kind === 'Noun' ? nouns : verbs).push({ start, end: i });
        start = i;
      }
    }
  }
  // Determiner + degree/adverb + participial/adjectival modifiers + noun head.
  // E.g. "their carefully prepared science projects" and "the very old oak".
  for (let i = 0; i < tokens.length; i++) {
    if (!has(i, 'Determiner', 'Possessive')) continue;
    let end = i + 1;
    while (
      end < tokens.length &&
      !clauseEnd[end - 1] &&
      !sentenceEnd[end - 1]
    ) {
      if (has(end, 'Noun') && !has(end, 'Pronoun')) {
        end++;
        while (
          end < tokens.length &&
          !clauseEnd[end - 1] &&
          !sentenceEnd[end - 1] &&
          has(end, 'Noun') &&
          !has(end, 'Determiner', 'Pronoun')
        )
          end++;
        nouns.push({ start: i, end });
        break;
      }
      const modifier =
        has(end, 'Adjective', 'Adverb', 'Value', 'Participle') ||
        (/(?:ed|ing)$/u.test(normal[end]) && !auxiliaries.has(normal[end]));
      if (!modifier || has(end, 'Preposition', 'Conjunction')) break;
      end++;
    }
  }
  // Include a noun's "of ..." complement, rather than ending after "history"
  // in "the history of the old village". The target word count stays soft.
  nouns.sort((a, b) => b.start - a.start || b.end - a.end);
  const nounEnd = new Map<number, number>();
  for (const span of nouns) {
    let end = span.end;
    while (normal[end] === 'of' && !clauseEnd[end - 1] && nounEnd.has(end + 1))
      end = nounEnd.get(end + 1)!;
    nounEnd.set(span.start, Math.max(end, nounEnd.get(span.start) ?? 0));
  }
  for (const [start, end] of nounEnd) protect({ start, end });
  for (const span of verbs) {
    // A phrasal-prepositional verb can have an additional preposition (for
    // example, "put up with"). Keep that continuation attached too.
    if (
      has(span.end - 1, 'Particle') &&
      has(span.end, 'Preposition') &&
      !clauseEnd[span.end - 1]
    )
      span.end++;
    protect(span);
  }
  // Auxiliaries, negation, intervening adverbs and particles form one group.
  // In particular Compromise can separate "have not" / "yet" / "handed in".
  for (let i = 0; i < tokens.length; i++) {
    if (!auxiliaries.has(normal[i]) && !has(i, 'Auxiliary', 'Modal')) continue;
    let end = i + 1;
    while (
      end < tokens.length &&
      !clauseEnd[end - 1] &&
      !sentenceEnd[end - 1]
    ) {
      if (
        !has(end, 'Verb', 'Adverb', 'Negative', 'Particle') &&
        !verbAdverbs.has(normal[end]) &&
        normal[end] !== 'to' &&
        !(
          has(end, 'Adjective') &&
          normal[end + 1] === 'to' &&
          has(end + 2, 'Verb')
        )
      )
        break;
      end++;
    }
    protect({ start: i, end });
  }
  for (let i = 0; i < tokens.length; i++) {
    let object = i + 1;
    const compound = compoundPrepositions.find((parts) =>
      parts.every((part, j) => normal[i + j] === part),
    );
    if (compound) object = i + compound.length;
    else if (!has(i, 'Preposition') || has(i, 'Particle')) continue;
    // Infinitival "to" is kept with its verb by the VP parser, not treated as
    // a preposition; a PP requires a following noun group.
    let end = nounEnd.get(object);
    if (!end || sentenceEnd.slice(i, object).some(Boolean)) continue;
    // A later time adjunct can make the tagger read a plural compound head
    // as a present-tense verb ("on their science projects this week").
    // Recheck only that PP object locally; do not merge arbitrary verbs into
    // noun phrases ("after the boy eats" must still keep its clause structure).
    if (
      has(end, 'Verb') &&
      has(end, 'PresentTense') &&
      (normal[end] ?? '').endsWith('s') &&
      !auxiliaries.has(normal[end]) &&
      !clauseEnd[end - 1]
    ) {
      const local = nlp(tokens.slice(object, end + 1).join(' '))
        .terms()
        .json() as ParsedChunk[];
      if (local.at(-1)?.terms.at(-1)?.tags.includes('Noun')) end++;
    }
    protect({ start: i, end });
    // A following PP can modify the preceding noun. Prefer retaining that
    // attachment when short enough, but allow a break for longer constituents.
    if (i > 0 && has(i - 1, 'Noun') && !clauseEnd[i - 1])
      boundaryCost[i] = 0.85;
  }
  for (let i = 1; i < tokens.length; i++) {
    if (clauseEnd[i - 1]) boundaryCost[i] = 0;
    else if (has(i, 'Conjunction') && !protectedCut.has(i))
      boundaryCost[i] = 0.1;
    // Never leave a bare determiner, preposition or conjunction at a line end.
    if (
      has(i - 1, 'Determiner', 'Preposition', 'Conjunction') &&
      !clauseEnd[i - 1] &&
      !sentenceEnd[i - 1]
    )
      protectedCut.add(i);
  }

  const clausePrefix = [0];
  for (let i = 1; i <= tokens.length; i++)
    clausePrefix.push(
      clausePrefix[i - 1] + (clauseEnd[i - 1] && !protectedCut.has(i) ? 1 : 0),
    );
  const result: string[] = [];
  let sentenceStart = 0;
  for (let end = 1; end <= tokens.length; end++) {
    if (!sentenceEnd[end - 1]) continue;
    const cuts = [sentenceStart];
    for (let cut = sentenceStart + 1; cut < end; cut++)
      if (!protectedCut.has(cut)) cuts.push(cut);
    cuts.push(end);
    // Dynamic programming avoids leaving a one-word tail merely to hit the
    // word target. Large indivisible groups are allowed to exceed that target.
    const costs = Array.from({ length: cuts.length }, () => Infinity);
    const previous = Array.from({ length: cuts.length }, () => -1);
    costs[0] = 0;
    for (let j = 1; j < cuts.length; j++) {
      for (let k = j - 1; k >= 0; k--) {
        const words = cuts[j] - cuts[k];
        if (words > Math.max(32, targetWords * 3) && k < j - 1) break;
        const deviation = (words - targetWords) / targetWords;
        const crossedClauses =
          clausePrefix[cuts[j] - 1] - clausePrefix[cuts[k]];
        const cost =
          costs[k] +
          deviation * deviation * 2 +
          Math.max(0, words - targetWords - 1) * 0.5 +
          crossedClauses * 1.1 +
          0.35 +
          (words === 1 ? 2 : 0) +
          (cuts[j] === end ? 0 : boundaryCost[cuts[j]]);
        if (cost < costs[j]) {
          costs[j] = cost;
          previous[j] = k;
        }
      }
    }
    const ranges: Span[] = [];
    for (let j = cuts.length - 1; j > 0; j = previous[j])
      ranges.push({ start: cuts[previous[j]], end: cuts[j] });
    for (const range of ranges.reverse())
      result.push(tokens.slice(range.start, range.end).join(' '));
    sentenceStart = end;
  }
  return result;
}
