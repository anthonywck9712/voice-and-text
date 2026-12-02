import {
  dictationPhrases,
  MAX_PASSAGE_LENGTH,
  MAX_PHRASES,
  type ReadingOptions,
} from './dictation';
import { speechChunks } from './text';
import { changeSpeechSpeed } from './speech-pace';
import {
  dictationSpeechSegments,
  PUNCTUATION_PAUSE_SECONDS,
} from './spoken-punctuation';

export type VoiceRequest = ReadingOptions & {
  text: string;
  voice: string;
  speed: number;
};
export type VoiceChunk = {
  type: 'audio';
  index: number;
  audio: Float32Array<ArrayBuffer>;
  samples: number;
  sampleRate: number;
  channels: 1;
  offset: number;
  end: number;
  pauseAfter: number;
  phrase: number;
  count: number;
  readPunctuation: boolean;
};
export type VoiceEngine = {
  /** The model adjusts phoneme/latent durations before producing a waveform. */
  nativeSpeed?: boolean;
  /** Keep the model within its documented natural-duration range. */
  minNativeSpeed?: number;
  generate(
    text: string,
    options: { voice: string; speed: number },
  ): Promise<{ audio: Float32Array; sampling_rate: number }>;
};
export type VoiceSource = (
  request: VoiceRequest,
  signal: AbortSignal,
) => AsyncIterable<VoiceChunk>;

export function validateVoiceRequest(request: VoiceRequest) {
  const { text, voice, speed, dictationPause, readPunctuation } = request;
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > MAX_PASSAGE_LENGTH ||
    typeof voice !== 'string' ||
    !voice.trim() ||
    !Number.isFinite(speed) ||
    speed < 0.65 ||
    speed > 1.2
  )
    throw new Error(
      'Choose a voice and enter 1–20,000 characters at a supported speed.',
    );
  if (
    (readPunctuation !== undefined && typeof readPunctuation !== 'boolean') ||
    (readPunctuation && dictationPause === undefined)
  )
    throw new Error(
      'Spoken punctuation is available for dictation. Choose its setting and try again.',
    );
  if (
    dictationPause !== undefined &&
    (!Number.isInteger(dictationPause) ||
      dictationPause < 0 ||
      dictationPause > 30 ||
      dictationPhrases(text).length > MAX_PHRASES)
  )
    throw new Error(
      'Choose a writing pause of 0–30 seconds and use up to 400 phrases.',
    );
}

/** Identical source ranges and PCM timing for playback and file creation. */
export async function* generateVoiceChunks(
  engine: VoiceEngine,
  request: VoiceRequest,
  signal: AbortSignal,
): AsyncGenerator<VoiceChunk> {
  validateVoiceRequest(request);
  const {
    text,
    voice,
    speed,
    dictationPause,
    readPunctuation = false,
  } = request;
  const phrases = dictationPause === undefined ? [] : dictationPhrases(text);
  type Part = {
    text: string;
    offset: number;
    pauseAfter: number;
    phrase: number;
    count: number;
    spoken?: string;
    punctuation?: boolean;
    prefix?: string;
    suffix?: string;
  };
  const source: Part[] =
    dictationPause === undefined
      ? speechChunks(text, 300).map((chunk) => ({
          ...chunk,
          pauseAfter: 0,
          phrase: 0,
          count: 0,
        }))
      : phrases.map((chunk, i) => ({
          ...chunk,
          pauseAfter: dictationPause,
          phrase: i + 1,
          count: phrases.length,
        }));
  const expand = (part: Part): Part[] => {
    if (!readPunctuation) return [part];
    const segments = dictationSpeechSegments(
      text,
      part.offset,
      part.offset + part.text.length,
    );
    return segments.map((segment, i) => {
      let prefix = '';
      let suffix = '';
      if (!segment.punctuation) {
        // Keep the model's prosody cues in its spoken copy. Their source ranges
        // still belong to the separately named cues, with their own PCM pause.
        for (let j = i - 1; j >= 0; j--) {
          const mark = segments[j];
          if (!mark.punctuation || !mark.text.startsWith('open ')) break;
          prefix = text.slice(mark.offset, mark.end) + prefix;
        }
        for (let j = i + 1; j < segments.length; j++) {
          const mark = segments[j];
          if (!mark.punctuation || mark.text.startsWith('open ')) break;
          // A hyphen or slash may itself be pronounced by a model. Sentence
          // punctuation, ellipses, dashes and closing quotes are prosodic cues.
          if (!/^(?:hyphen|slash|backslash)$/u.test(mark.text)) {
            suffix += text.slice(mark.offset, mark.end);
          }
        }
      }
      return {
        ...part,
        text: text.slice(segment.offset, segment.end),
        offset: segment.offset,
        spoken: segment.text,
        punctuation: segment.punctuation,
        prefix,
        suffix,
        pauseAfter: i === segments.length - 1 ? part.pauseAfter : 0,
      };
    });
  };
  const split = (part: Part, limit: number): Part[] => {
    if (part.punctuation) return [part];
    const pieces = speechChunks(
      part.text,
      Math.max(
        1,
        limit - (part.prefix?.length ?? 0) - (part.suffix?.length ?? 0),
      ),
    );
    return pieces.map((piece, i) => {
      const prefix = i === 0 ? part.prefix : '';
      const suffix = i === pieces.length - 1 ? part.suffix : '';
      return {
        ...part,
        text: piece.text,
        offset: part.offset + piece.offset,
        prefix,
        suffix,
        spoken: readPunctuation
          ? `${prefix ?? ''}${piece.text}${suffix ?? ''}`
          : undefined,
        pauseAfter: i === pieces.length - 1 ? part.pauseAfter : 0,
      };
    });
  };
  // Expand first so an ellipsis or a quoted question stays intact even when a
  // long phrase needs smaller model inputs. Source ranges never overlap.
  const pending = source.flatMap(expand).flatMap((part) => split(part, 300));
  // Cache only fixed punctuation labels, within this job; never store passage text.
  const cues = new Map<
    string,
    { audio: Float32Array; sampling_rate: number }
  >();
  let cueBytes = 0;
  let index = 0;
  while (pending.length) {
    signal.throwIfAborted();
    const chunk = pending.shift()!;
    let result;
    try {
      result = chunk.punctuation ? cues.get(chunk.spoken!) : undefined;
      if (!result) {
        const synthesisSpeed = engine.nativeSpeed
          ? Math.max(speed, engine.minNativeSpeed ?? speed)
          : 1;
        result = await engine.generate(chunk.spoken ?? chunk.text, {
          voice,
          // Let capable models plan slower speech before creating the waveform.
          // Phonon has only weak pacing hints and uses the speech tempo adapter.
          speed: synthesisSpeed,
        });
        if (
          !result.audio?.length ||
          !result.audio.every(Number.isFinite) ||
          ![24000, 44100, 48000].includes(result.sampling_rate)
        )
          throw new Error(
            'The voice produced invalid audio. Try another voice.',
          );
        const waveformSpeed = speed / synthesisSpeed;
        if (waveformSpeed !== 1) {
          result = {
            ...result,
            audio: await changeSpeechSpeed(
              result.audio,
              result.sampling_rate,
              waveformSpeed,
            ),
          };
        }
        if (
          chunk.punctuation &&
          cueBytes + result.audio.byteLength < 4 * 1024 * 1024
        ) {
          cues.set(chunk.spoken!, result);
          cueBytes += result.audio.byteLength;
        }
      }
    } catch (error) {
      if (
        !(error instanceof Error) ||
        error.message !== 'VOICE_INPUT_TOO_LONG' ||
        chunk.punctuation ||
        chunk.text.length < 2
      )
        throw error;
      let limit = Math.max(1, Math.floor(chunk.text.length / 2));
      let parts: Part[];
      while (true) {
        parts = split(chunk, limit);
        if (parts.length > 1) break;
        if (limit === 1) throw error;
        limit = Math.max(1, Math.floor(limit / 2));
      }
      pending.unshift(...parts);
      continue;
    }
    signal.throwIfAborted();
    const silence = chunk.punctuation
      ? Math.round(PUNCTUATION_PAUSE_SECONDS * result.sampling_rate)
      : 0;
    // Own the buffer: transfer must not detach the punctuation cache or model tensors.
    const audio = new Float32Array(silence + result.audio.length);
    audio.set(result.audio, silence);
    yield {
      type: 'audio',
      index: index++,
      offset: chunk.offset,
      end: chunk.offset + chunk.text.length,
      sampleRate: result.sampling_rate,
      samples: audio.length,
      channels: 1,
      audio,
      pauseAfter: chunk.pauseAfter,
      phrase: chunk.phrase,
      count: chunk.count,
      readPunctuation,
    };
  }
}

/** Reject incomplete or out-of-order output before it can be played or downloaded. */
export class VoiceChunkValidator {
  private previousEnd = 0;
  private index = 0;
  private phraseIndex = 0;
  private rate = 0;
  private phrases;
  constructor(private request: VoiceRequest) {
    validateVoiceRequest(request);
    this.phrases =
      request.dictationPause === undefined
        ? []
        : dictationPhrases(request.text);
  }
  accept(chunk: VoiceChunk) {
    const { text, dictationPause, readPunctuation } = this.request;
    const invalid = () => {
      throw new Error('The audio was incomplete or invalid. Please try again.');
    };
    if (
      !chunk ||
      chunk.type !== 'audio' ||
      chunk.index !== this.index ||
      ![24000, 44100, 48000].includes(chunk.sampleRate) ||
      (this.rate && this.rate !== chunk.sampleRate) ||
      chunk.channels !== 1 ||
      !(chunk.audio instanceof Float32Array) ||
      !chunk.audio.length ||
      chunk.audio.length !== chunk.samples ||
      !chunk.audio.every(Number.isFinite) ||
      !Number.isSafeInteger(chunk.offset) ||
      !Number.isSafeInteger(chunk.end) ||
      chunk.offset < this.previousEnd ||
      chunk.end <= chunk.offset ||
      chunk.end > text.length ||
      text.slice(this.previousEnd, chunk.offset).trim() ||
      !text.slice(chunk.offset, chunk.end).trim()
    )
      invalid();
    if (readPunctuation && chunk.readPunctuation !== true) invalid();
    if (dictationPause !== undefined) {
      const phrase = this.phrases[this.phraseIndex];
      const end = phrase && phrase.offset + phrase.text.length;
      if (
        !phrase ||
        chunk.phrase !== this.phraseIndex + 1 ||
        chunk.count !== this.phrases.length ||
        chunk.offset < phrase.offset ||
        chunk.end > end ||
        chunk.pauseAfter !== (chunk.end === end ? dictationPause : 0)
      )
        throw new Error(
          'The dictation audio had missing or incorrect writing pauses. Please try again.',
        );
      if (chunk.end === end) this.phraseIndex++;
    } else if (chunk.pauseAfter || chunk.phrase || chunk.count) invalid();
    this.rate = chunk.sampleRate;
    this.previousEnd = chunk.end;
    this.index++;
  }
  complete() {
    if (
      !this.index ||
      this.request.text.slice(this.previousEnd).trim() ||
      (this.request.dictationPause !== undefined &&
        this.phraseIndex !== this.phrases.length)
    )
      throw new Error('The audio was incomplete or invalid. Please try again.');
  }
}
