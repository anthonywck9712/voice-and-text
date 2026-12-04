import { dictationSpeechSegments } from './spoken-punctuation';

/**
 * Teacher newlines are writing breaks, not sentence boundaries. Replace each
 * whitespace code unit in the analysis copy, retaining original source offsets.
 * The punctuation parser protects titles, decimals, initials and abbreviations.
 */
export function contextSentenceRanges(
  text: string,
): { start: number; end: number }[] {
  const terminal = dictationSpeechSegments(text).filter(
    (part) =>
      part.punctuation &&
      ['full stop', 'question mark', 'exclamation mark', 'ellipsis'].includes(
        part.text,
      ),
  );
  const ends = new Set(terminal.map((part) => part.end));
  const flat = text.replace(/\s/gu, ' ');
  const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
  const ranges: { start: number; end: number }[] = [];
  let start = 0;
  for (const part of segmenter.segment(flat)) {
    const end = part.index + part.segment.trimEnd().length;
    let markEnd = end;
    while (markEnd > start && /[\s”’"')\]}]/u.test(flat[markEnd - 1]))
      markEnd--;
    if (!ends.has(markEnd) && end !== flat.trimEnd().length) continue;
    if (text.slice(start, end).trim()) ranges.push({ start, end });
    start = end;
  }
  if (text.slice(start).trim()) ranges.push({ start, end: text.length });
  return ranges;
}
