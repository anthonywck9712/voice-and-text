import { KokoroTTS } from 'kokoro-js';
import {
  AutoTokenizer,
  StyleTextToSpeech2Model,
  env,
} from '@huggingface/transformers-v3';
import {
  generateVoiceChunks,
  validateVoiceRequest,
  type VoiceEngine,
  type VoiceRequest,
  type VoiceChunk,
} from './voice-chunks';
import { NEURAL_VOICES } from './text';
import type { BrowserVoiceSnapshot } from './browser-voice';
import {
  CONTEXT_DURATION_OUTPUT,
  SentenceContextError,
  exposeKokoroDurations,
  joinContextPhonemes,
  splitContextAudio,
} from './sentence-context';

const scope = self as unknown as {
  location: Location;
  postMessage(data: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
};
const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const REVISION = '1939ad2a8e416c0acfeecc08a694d14ef25f2231';
const KOKORO_Q8_SHA256 =
  'fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478';
env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm!.numThreads = 1;
env.backends.onnx.wasm!.proxy = false;
env.backends.onnx.wasm!.wasmPaths = new URL(
  `${import.meta.env.BASE_URL}ort-kokoro/`,
  scope.location.origin,
).href;

// Kokoro's preset loader is hardcoded to main. Pin those fixed public downloads
// alongside the model; no user text is included in any network request.
const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  const prefix = `https://huggingface.co/${MODEL}/resolve/main/voices/`;
  if (url.startsWith(prefix)) {
    const pinned = url.replace('/resolve/main/', `/resolve/${REVISION}/`);
    return originalFetch(
      input instanceof Request ? new Request(pinned, input) : pinned,
      init,
    );
  }
  return originalFetch(input, init);
};

let engine: Promise<VoiceEngine> | null = null;
let iterator: AsyncGenerator<VoiceChunk> | null = null;
let currentJob = 0;
let working = false;
let phase = 'starting';
const progress = (info: Omit<BrowserVoiceSnapshot, 'engine'>) =>
  scope.postMessage({ type: 'progress', jobId: currentJob, info });

async function installTimingCache() {
  let cache: Cache | undefined;
  try {
    cache = await caches.open('transformers-cache');
  } catch {
    /* Private mode. */
  }
  const modelUrl = `https://huggingface.co/${MODEL}/resolve/${REVISION}/onnx/model_quantized.onnx`;
  // Adapt only the fixed model URL; keep the existing cached model unmodified.
  env.useCustomCache = true;
  env.customCache = {
    async match(request: string) {
      if (request !== modelUrl) {
        try {
          return await cache?.match(request);
        } catch {
          return undefined;
        }
      }
      let response = await cache?.match(modelUrl);
      const cached = !!response;
      if (!response) response = await originalFetch(modelUrl);
      if (!response.ok)
        throw new SentenceContextError(
          'The voice model could not be loaded. Check your connection and try again.',
        );
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      const total = Number(response.headers.get('content-length')) || undefined;
      const reader = response.body!.getReader();
      let lastReport = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          chunks.push(next.value);
          bytes += next.value.length;
          if (bytes > 200 * 1024 * 1024)
            throw new SentenceContextError(
              'The voice model could not be loaded. Try another voice.',
            );
          if (performance.now() - lastReport > 100) {
            lastReport = performance.now();
            progress({
              stage: cached ? 'initializing' : 'downloading',
              bytes,
              ...(total ? { total, progress: bytes / total } : {}),
              message: cached
                ? 'Loading saved Kokoro voices…'
                : 'Downloading Kokoro for this device…',
            });
          }
        }
      } finally {
        reader.releaseLock();
      }
      const original = new Uint8Array(bytes);
      let position = 0;
      for (const chunk of chunks) {
        original.set(chunk, position);
        position += chunk.length;
      }
      const digest = await crypto.subtle.digest('SHA-256', original);
      const hash = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('');
      if (hash !== KOKORO_Q8_SHA256)
        throw new SentenceContextError(
          'The saved voice model could not be verified. Clear this site’s cached model and try again.',
        );
      if (!cached && cache) {
        try {
          await cache.put(modelUrl, new Response(original));
        } catch {
          /* Quota. */
        }
      }
      const patched = exposeKokoroDurations(original);
      return new Response(patched, {
        headers: { 'Content-Length': String(patched.length) },
      });
    },
    async put(request: string, response: Response) {
      // The model response above is always a cache hit and never reaches here.
      if (request === modelUrl) return;
      try {
        await cache?.put(request, response);
      } catch {
        /* Cache is optional. */
      }
    },
  };
}

async function load(request: VoiceRequest): Promise<VoiceEngine> {
  if (engine) return engine;
  engine = (async () => {
    if (request.voice.startsWith('phonon:')) {
      const { loadPhonon } = await import('./phonon-engine');
      return loadPhonon(progress, request.speed, request.voice);
    }
    if (request.voice.startsWith('supertonic:')) {
      const { loadSupertonic } = await import('./supertonic-engine');
      return loadSupertonic(progress);
    }
    const downloads = new Map<string, { loaded: number; total: number }>();
    const report = (event: {
      status: string;
      file?: string;
      loaded?: number;
      total?: number;
    }) => {
      if (event.status === 'progress' && event.file)
        downloads.set(event.file, {
          loaded: event.loaded ?? 0,
          total: event.total ?? 0,
        });
      const values = [...downloads.values()];
      const bytes = values.reduce((sum, item) => sum + item.loaded, 0);
      const total = values.reduce((sum, item) => sum + item.total, 0);
      const ready = event.status === 'done' || event.status === 'ready';
      progress({
        stage: ready ? 'initializing' : 'downloading',
        bytes,
        ...(total ? { total, progress: Math.min(1, bytes / total) } : {}),
        message: ready
          ? 'Preparing the downloaded voice model…'
          : 'Downloading Kokoro for this device…',
      });
    };
    await installTimingCache();
    const [model, tokenizer] = await Promise.all([
      StyleTextToSpeech2Model.from_pretrained(MODEL, {
        revision: REVISION,
        dtype: 'q8',
        device: 'wasm',
        progress_callback: report,
      }),
      AutoTokenizer.from_pretrained(MODEL, {
        revision: REVISION,
        progress_callback: report,
      }),
    ]);
    // Never let Kokoro silently truncate expanded numbers or unusually long words.
    const checkedTokenizer = new Proxy(tokenizer, {
      apply(target, thisArg, args) {
        const tokens = Reflect.apply(target, thisArg, [
          args[0],
          { ...args[1], truncation: false },
        ]);
        if (tokens.input_ids.dims.at(-1) > 510)
          throw new RangeError('VOICE_INPUT_TOO_LONG');
        return tokens;
      },
    });
    let durations: ArrayLike<number | bigint> | undefined;
    const timedModel = new Proxy(model, {
      async apply(target, thisArg, args) {
        const result = await Reflect.apply(target, thisArg, args);
        durations = result[CONTEXT_DURATION_OUTPUT]?.data;
        return result;
      },
    });
    const tts = new KokoroTTS(timedModel, checkedTokenizer);
    return {
      nativeSpeed: true,
      generate: (text: string, options: { voice: string; speed: number }) =>
        tts.generate(text, {
          ...options,
          voice: options.voice as keyof typeof tts.voices,
        }),
      async generateContext(
        segments: string[],
        options: { voice: string; speed: number },
      ) {
        const phonemes: string[] = [];
        const captured = {};
        // Reuse Kokoro's normalization and phonemizer without model inference or
        // per-segment voice loading. All phonemes then enter one neural sentence.
        const collector = new KokoroTTS(
          timedModel,
          new Proxy(checkedTokenizer, {
            apply(_target, _thisArg, args) {
              phonemes.push(args[0]);
              throw captured;
            },
          }),
        );
        for (const segment of segments) {
          try {
            await collector.generate(segment, {
              ...options,
              voice: options.voice as keyof typeof tts.voices,
            });
          } catch (error) {
            if (error !== captured) throw error;
          }
        }
        for (let attempt = 0; attempt < 2; attempt++) {
          const joined = joinContextPhonemes(phonemes, attempt === 1);
          let tokens;
          try {
            tokens = checkedTokenizer(joined.text, { truncation: false });
          } catch (error) {
            if (
              error instanceof Error &&
              error.message === 'VOICE_INPUT_TOO_LONG'
            )
              throw new SentenceContextError(
                'This sentence is too long. Use a shorter sentence or turn off Preserve sentence context.',
              );
            throw error;
          }
          const fullIds = Array.from(tokens.input_ids.data, Number);
          const boundaries = joined.boundaries.map((position) => {
            const prefix = checkedTokenizer(joined.text.slice(0, position), {
              truncation: false,
            });
            const prefixIds = Array.from(prefix.input_ids.data, Number).slice(
              0,
              -1,
            );
            if (
              prefixIds.some((id, index) => fullIds[index] !== id) ||
              fullIds[prefixIds.length] !== 16
            )
              throw new SentenceContextError(
                'Sentence timing could not be matched to this passage. Turn off Sentence context and try again.',
              );
            return prefixIds.length;
          });
          durations = undefined;
          const result = await tts.generate_from_ids(tokens.input_ids, {
            ...options,
            voice: options.voice as keyof typeof tts.voices,
          });
          if (!durations)
            throw new SentenceContextError(
              'Sentence timing is unavailable. Turn off Sentence context and try again.',
            );
          try {
            return {
              audio: splitContextAudio(result.audio, durations, boundaries),
              sampling_rate: result.sampling_rate,
            };
          } catch (error) {
            if (
              attempt === 0 &&
              error instanceof SentenceContextError &&
              error.retryWithClearerBreaks
            ) {
              progress({
                stage: 'generating',
                bytes: 0,
                message: 'Creating clearer phrase pauses…',
              });
              continue;
            }
            throw error;
          }
        }
        throw new SentenceContextError(
          'Sentence timing could not be completed. Turn off Sentence context and try again.',
        );
      },
    };
  })().catch((error) => {
    engine = null;
    throw error;
  });
  return engine;
}

scope.onmessage = async ({ data }) => {
  if (working) {
    scope.postMessage({
      type: 'error',
      jobId: data.jobId,
      message:
        'The voice engine is still busy. Stop the current reading and retry.',
    });
    return;
  }
  if (data.type === 'next' && data.jobId !== currentJob) return;
  working = true;
  try {
    if (data.type === 'start') {
      if (iterator) throw new Error('BUSY');
      currentJob = data.jobId;
      const request = data.request as VoiceRequest;
      validateVoiceRequest(request);
      if (
        !NEURAL_VOICES.some(
          (voice) => voice.voiceURI === `neural:${request.voice}`,
        )
      )
        throw new Error('VOICE_UNAVAILABLE');
      phase = 'loading';
      const tts = await load(request);
      iterator = generateVoiceChunks(
        tts,
        request,
        new AbortController().signal,
      );
    } else if (data.type !== 'next' || !iterator)
      throw new Error('INVALID_REQUEST');
    phase = 'generating';
    progress({
      stage: 'generating',
      bytes: 0,
      message: 'Creating speech on this device…',
    });
    const result = await iterator!.next();
    if (result.done) {
      iterator = null;
      scope.postMessage({ type: 'done', jobId: currentJob });
    } else {
      const chunk = result.value;
      scope.postMessage({ type: 'audio', jobId: currentJob, chunk }, [
        chunk.audio.buffer,
      ]);
    }
  } catch (error) {
    iterator = null;
    // Detailed inference errors can contain source text. Keep it on the device
    // and surface a generic recovery message, without logging it.
    scope.postMessage({
      type: 'error',
      jobId: currentJob,
      diagnostic: `${phase}/${error instanceof Error ? error.name : 'UnknownError'}`,
      message:
        error instanceof SentenceContextError
          ? error.message
          : 'This voice could not finish. Check your connection and available memory, then retry with a shorter passage or another voice.',
    });
  } finally {
    working = false;
  }
};
