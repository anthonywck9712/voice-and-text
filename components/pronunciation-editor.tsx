'use client';
import { useState } from 'react';
import { ChevronDown, Headphones, Plus, X } from 'lucide-react';
import {
  MAX_PRONUNCIATIONS,
  MAX_PRONUNCIATION_WORD_LENGTH,
  MAX_PRONUNCIATION_LENGTH,
  validatePronunciations,
  type PronunciationRule,
} from '@/lib/pronunciation';

/** Spoken substitutions stay separate from the teacher's written passage. */
export default function PronunciationEditor({
  value,
  onChange,
  disabled,
  previewDisabled,
  onPreview,
}: {
  value: PronunciationRule[];
  onChange: (value: PronunciationRule[]) => void;
  disabled: boolean;
  previewDisabled: boolean;
  onPreview: (rule: PronunciationRule) => void;
}) {
  const [word, setWord] = useState('');
  const [pronunciation, setPronunciation] = useState('');
  const [error, setError] = useState('');
  const full = value.length >= MAX_PRONUNCIATIONS;
  const add = () => {
    if (disabled) return;
    try {
      const next = validatePronunciations([...value, { word, pronunciation }]);
      onChange(next);
      setWord('');
      setPronunciation('');
      setError('');
    } catch (problem) {
      setError(
        problem instanceof Error
          ? problem.message
          : 'Check the word and its pronunciation, then try again.',
      );
    }
  };
  return (
    <details className="pronunciation-editor">
      <summary>
        <span>
          Pronunciation controls
          {value.length > 0 && (
            <span className="pronunciation-count">{value.length} added</span>
          )}
        </span>
        <ChevronDown size={17} aria-hidden="true" />
      </summary>
      <div className="pronunciation-content">
        <p id="pronunciation-help" className="settings-note">
          Tell the voice how to say a word or phrase. Use a familiar spelling,
          such as Siobhan → shi-vawn, then preview it with your chosen voice.
          Your written passage stays unchanged. Applies to dictation and its
          audio download.
        </p>
        <div className="pronunciation-entry">
          <div className="setting">
            <label htmlFor="pronunciation-word">
              Word or phrase in passage
            </label>
            <input
              id="pronunciation-word"
              value={word}
              placeholder="e.g. Siobhan"
              maxLength={MAX_PRONUNCIATION_WORD_LENGTH}
              disabled={disabled || full}
              aria-describedby="pronunciation-help pronunciation-limit"
              onChange={(event) => {
                setWord(event.target.value);
                setError('');
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  word.trim() &&
                  pronunciation.trim()
                ) {
                  event.preventDefault();
                  add();
                }
              }}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="setting">
            <label htmlFor="pronunciation-spoken">Say it as</label>
            <input
              id="pronunciation-spoken"
              value={pronunciation}
              placeholder="e.g. shi-vawn"
              maxLength={MAX_PRONUNCIATION_LENGTH}
              disabled={disabled || full}
              aria-describedby="pronunciation-help pronunciation-limit"
              onChange={(event) => {
                setPronunciation(event.target.value);
                setError('');
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  word.trim() &&
                  pronunciation.trim()
                ) {
                  event.preventDefault();
                  add();
                }
              }}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <button
            type="button"
            className="secondary-button"
            disabled={disabled || full || !word.trim() || !pronunciation.trim()}
            onClick={add}
          >
            <Plus size={16} />
            Add pronunciation
          </button>
        </div>
        <p
          className="settings-note pronunciation-limit"
          id="pronunciation-limit"
        >
          {value.length} of {MAX_PRONUNCIATIONS} pronunciations · Matches whole
          words and phrases, regardless of capital letters. Saved for this page
          session only.
        </p>
        {error && (
          <p className="pronunciation-error" role="alert">
            {error}
          </p>
        )}
        {value.length > 0 && (
          <ul className="pronunciation-rules" aria-label="Added pronunciations">
            {value.map((rule, index) => (
              <li key={rule.word.toLocaleLowerCase('en')}>
                <div className="pronunciation-rule-copy">
                  <strong>{rule.word}</strong>
                  <span>
                    Say it as <b>{rule.pronunciation}</b>
                  </span>
                </div>
                <button
                  type="button"
                  className="text-button"
                  disabled={disabled || previewDisabled}
                  aria-label={`Preview pronunciation for ${rule.word}`}
                  onClick={() => onPreview(rule)}
                >
                  <Headphones size={15} />
                  Preview
                </button>
                <button
                  type="button"
                  className="icon-button"
                  disabled={disabled}
                  aria-label={`Remove pronunciation for ${rule.word}`}
                  onClick={() => {
                    onChange(value.filter((_, position) => position !== index));
                    setError('');
                  }}
                >
                  <X size={17} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
