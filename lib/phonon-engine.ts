import { PhononTTS, type LoadOptions, type SpeechOptions } from 'phonon-tts';
import {
  PHONON_DOWNLOAD_BYTES,
  PHONON_MODEL_SPEC,
  PHONON_SAMPLE_RATE,
  phononDurationDelta,
  phononVoiceId,
} from './phonon-model.ts';

type Progress = {
  stage: 'downloading' | 'initializing';
  bytes: number;
  total?: number;
  progress?: number;
  message: string;
};
type Runtime = Pick<PhononTTS, 'sampleRate' | 'synth' | 'dispose'>;
type Loader = (options: LoadOptions) => Promise<Runtime>;

/** Browser-only synthesis using the publisher's worker and WASM/WebGPU runtime. */
export async function loadPhonon(
  onProgress: (info: Progress) => void,
  initialSpeed = 1,
  initialVoice = 'phonon:Zoey',
  // Injection keeps lifecycle/error tests independent of large model downloads.
  loadRuntime: Loader = (options) => PhononTTS.load(options),
) {
  let runtime: Runtime | null = null;
  let durationDelta: number | null = null;
  let disposed = false;
  let queue = Promise.resolve();

  async function prepare(speed: number, voice: string) {
    const delta = phononDurationDelta(speed);
    const id = phononVoiceId(voice);
    if (disposed)
      throw new Error('Voice engine was stopped. Try reading again.');
    if (runtime && durationDelta === delta) return runtime;

    // 0.8.0 exposes conditions only at load. Retain at most one live model;
    // cached downloads are reused when a teacher changes the reading pace.
    runtime?.dispose();
    runtime = null;
    durationDelta = null;
    const files = new Map<string, { loaded: number; total: number }>();
    let lastProgress = 0;
    onProgress({
      stage: 'initializing',
      bytes: 0,
      message: 'Preparing natural speech on this device…',
    });
    const next = await loadRuntime({
      lang: 'en',
      model: PHONON_MODEL_SPEC,
      quant: 'q8',
      device: 'auto',
      cache: true,
      voices: [id],
      conditions: { duration_delta: delta },
      onProgress: (info) => {
        files.set(info.file, {
          loaded: info.loaded,
          total:
            info.total ??
            (info.file === 'weights' ? PHONON_DOWNLOAD_BYTES : info.loaded),
        });
        const now = performance.now();
        if (
          !info.cached &&
          now - lastProgress < 100 &&
          info.loaded !== info.total
        )
          return;
        lastProgress = now;
        const values = [...files.values()];
        const bytes = values.reduce((sum, file) => sum + file.loaded, 0);
        const total = Math.max(
          PHONON_DOWNLOAD_BYTES,
          values.reduce((sum, file) => sum + file.total, 0),
        );
        const downloadsComplete =
          files.has('weights') &&
          files.has('tokenizer') &&
          files.has('config') &&
          values.every((file) => file.total > 0 && file.loaded >= file.total);
        onProgress({
          stage: downloadsComplete ? 'initializing' : 'downloading',
          bytes,
          total,
          progress: Math.min(1, bytes / total),
          message: downloadsComplete
            ? 'Preparing the downloaded Phonon model…'
            : info.cached
              ? 'Loading saved Phonon voices…'
              : 'Downloading natural voices for this device…',
        });
      },
    });
    if (disposed) {
      next.dispose();
      throw new Error('Voice engine was stopped. Try reading again.');
    }
    if (next.sampleRate !== PHONON_SAMPLE_RATE) {
      next.dispose();
      throw new Error(
        'The natural voice model returned an unsupported audio format.',
      );
    }
    runtime = next;
    durationDelta = delta;
    onProgress({
      stage: 'initializing',
      bytes: PHONON_DOWNLOAD_BYTES,
      message: 'Natural voice ready.',
    });
    return next;
  }

  await prepare(initialSpeed, initialVoice);
  return {
    generate(text: string, options: { voice: string; speed: number }) {
      const result = queue.then(async () => {
        if (typeof text !== 'string' || !text.trim())
          throw new Error('Enter some English text to read.');
        const id = phononVoiceId(options.voice);
        const active = await prepare(options.speed, id);
        const speech: SpeechOptions = { voice: id, temperature: 0.3 };
        try {
          const audio = await active.synth(text, speech);
          if (!audio.length || !audio.every(Number.isFinite)) {
            throw new Error(
              'The natural voice returned incomplete audio. Please retry.',
            );
          }
          return { audio, sampling_rate: active.sampleRate };
        } catch (error) {
          active.dispose();
          if (runtime === active) {
            runtime = null;
            durationDelta = null;
          }
          throw error;
        }
      });
      queue = result.then(
        () => {},
        () => {},
      );
      return result;
    },
    dispose() {
      disposed = true;
      runtime?.dispose();
      runtime = null;
      durationDelta = null;
    },
  };
}
