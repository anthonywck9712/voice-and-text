import { grammaticalPhrases } from './phrase-boundaries.ts';
import type { PronunciationRule } from './pronunciation.ts';

export const MAX_PASSAGE_LENGTH = 20000;
export const MAX_PHRASES = 400;
export type ReadingOptions = {
  dictationPause?: number;
  readPunctuation?: boolean;
  sentenceContext?: boolean;
  pronunciations?: PronunciationRule[];
};
export type PhrasePosition = {
  phrase: number;
  count: number;
  remaining: number;
};
export const EMPTY_POSITION: PhrasePosition = {
  phrase: 0,
  count: 0,
  remaining: 0,
};

/** Each nonempty line is a teacher-approved phrase. Preserve original offsets. */
export function dictationPhrases(text: string) {
  return [...text.matchAll(/[^\r\n]+/gu)]
    .filter((match) => match[0].trim())
    .map((match) => ({
      text: match[0].trim(),
      offset: match.index! + match[0].length - match[0].trimStart().length,
    }));
}

/** Suggest grammatical groups; selected word counts are a soft preference. */
export function phraseBreaks(text: string, targetWords = 6) {
  if (![4, 6, 8, 12].includes(targetWords))
    throw new Error('Choose a supported phrase length.');
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .flatMap((paragraph) => grammaticalPhrases(paragraph, targetWords))
    .join('\n');
}

export function passageError(text: string) {
  if (!text.trim())
    return 'This file contains no readable text. For a scanned PDF, paste the passage or upload a Word/text file.';
  if (text.length > MAX_PASSAGE_LENGTH)
    return 'This passage is over 20,000 characters. Upload a shorter passage; nothing has been replaced.';
  return '';
}
