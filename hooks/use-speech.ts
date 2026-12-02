'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { NEURAL_VOICES } from '@/lib/text';
import {
  availableEnglishVoices,
  neuralVoiceRequestId,
} from '@/lib/voice-options';
import { NeuralPlayer, type ReadingStatus } from '@/lib/neural-player';
import {
  EMPTY_POSITION,
  dictationPhrases,
  MAX_PHRASES,
  type ReadingOptions,
  type PhrasePosition,
} from '@/lib/dictation';

export function useSpeech() {
  const [voices] = useState(availableEnglishVoices);
  const [voiceId, setVoiceId] = useState(NEURAL_VOICES[0].voiceURI);
  const [status, setStatus] = useState<ReadingStatus>('idle');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [position, setPosition] = useState<PhrasePosition>(EMPTY_POSITION);
  const generation = useRef(0);
  const neural = useRef<NeuralPlayer | null>(null);
  const stop = useCallback(() => {
    generation.current++;
    neural.current?.stop();
    neural.current = null;
    setStatus('idle');
    setProgress(0);
    setPosition(EMPTY_POSITION);
  }, []);
  useEffect(() => {
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [stop]);
  const speak = (text: string, rate: number, options: ReadingOptions = {}) => {
    stop();
    setError('');
    if (!text.trim()) return;
    const neuralVoice = neuralVoiceRequestId(voiceId);
    if (!neuralVoice) {
      setError('Choose a neural voice, then press Play to retry.');
      return;
    }
    if (
      options.dictationPause !== undefined &&
      dictationPhrases(text).length > MAX_PHRASES
    ) {
      setError(
        'Use up to 400 phrases in one dictation. Join short lines or split the lesson.',
      );
      return;
    }
    const token = generation.current;
    const fail = (message: string) => {
      if (token === generation.current) {
        stop();
        setError(message);
      }
    };
    try {
      const player = new NeuralPlayer(
        (value) => {
          if (token === generation.current) setStatus(value);
        },
        (value) => {
          if (token === generation.current) setProgress(value);
        },
        (value) => {
          if (token === generation.current) setPosition(value);
        },
      );
      neural.current = player;
      void player
        .play(text, neuralVoice, rate, options)
        .catch((error) =>
          fail(
            error.name === 'AbortError' || error instanceof TypeError
              ? 'The voice could not load. Check your internet connection for the first download, close other tabs if memory is limited, then press Play to retry.'
              : error.message || 'The voice could not play. Please retry.',
          ),
        );
    } catch {
      fail(
        'Audio could not start. Try Chrome or Safari and check your output device.',
      );
    }
  };
  const togglePause = () => {
    if (!neural.current) return;
    const token = generation.current;
    void neural.current.togglePause().catch(() => {
      if (token === generation.current) {
        stop();
        setError('Playback could not resume. Press Play to restart.');
      }
    });
  };
  return {
    voices,
    voiceId,
    setVoiceId,
    status,
    progress,
    error,
    position,
    speak,
    stop,
    togglePause,
  };
}
