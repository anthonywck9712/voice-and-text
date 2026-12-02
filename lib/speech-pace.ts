import createStretchRuntime, {
  type StretchRuntime,
} from './vendor/signalsmith-stretch-wasm.mjs';

export const MIN_SPEECH_SPEED = 0.65;
export const MAX_SPEECH_SPEED = 1.2;

let runtimePromise: Promise<StretchRuntime> | undefined;
let queue = Promise.resolve();

function runtime() {
  runtimePromise ??= createStretchRuntime()
    .then((instance) => {
      instance._main();
      return instance;
    })
    .catch((error) => {
      runtimePromise = undefined;
      throw error;
    });
  return runtimePromise;
}

/**
 * Change mono speech duration at fixed sample rate and pitch. Run in the voice
 * worker, before punctuation lead-ins and writing pauses are added. Natural
 * speed is bit-for-bit untouched. No AudioContext, network or API is needed.
 */
export async function changeSpeechSpeed(
  audio: Float32Array,
  sampleRate: number,
  speed: number,
): Promise<Float32Array> {
  if (
    !Number.isFinite(speed) ||
    speed < MIN_SPEECH_SPEED ||
    speed > MAX_SPEECH_SPEED
  )
    throw new RangeError('Choose a reading speed between 0.65× and 1.2×.');
  if (![24000, 44100, 48000].includes(sampleRate))
    throw new RangeError('The voice returned an unsupported sample rate.');
  if (!(audio instanceof Float32Array) || !audio.every(Number.isFinite))
    throw new TypeError('The voice returned invalid audio samples.');
  if (speed === 1 || audio.length === 0) return audio;

  // The small WASM runtime owns one set of buffers. Serialize requests so even
  // concurrent callers cannot overwrite another phrase's state or PCM.
  const result = queue.then(async () => {
    const wasm = await runtime();
    wasm._presetDefault(1, sampleRate);
    wasm._reset();
    wasm._setTransposeSemitones(0, 8000 / sampleRate);
    wasm._setFormantSemitones(0, false);
    wasm._setFormantBase(0);
    const inputLatency = wasm._inputLatency();
    const outputLatency = wasm._outputLatency();
    const bufferLength = inputLatency + outputLatency;
    const pointer = wasm._setBuffers(1, bufferLength);
    const output = new Float32Array(Math.round(audio.length / speed));
    const blockSize = 128;
    // Warm up against the zero-padded history, then discard those frames. This
    // avoids treating the first phoneme as a new filter's fade-in. The timeline
    // below follows upstream buffer playback and compensates both latencies.
    const preRoll = Math.ceil(bufferLength / speed / blockSize) * blockSize;
    for (
      let position = -preRoll;
      position < output.length;
      position += blockSize
    ) {
      const count = Math.min(blockSize, output.length - position);
      const end = Math.round((position + outputLatency) * speed + inputLatency);
      const start = end - bufferLength;
      const input = new Float32Array(wasm.HEAP8.buffer, pointer, bufferLength);
      input.fill(0);
      const first = Math.max(0, start);
      const last = Math.min(audio.length, end);
      if (last > first) input.set(audio.subarray(first, last), first - start);
      wasm._seek(bufferLength, speed);
      wasm._process(0, count);
      if (position >= 0) {
        // Re-read memory after processing: WASM may grow its backing buffer.
        output.set(
          new Float32Array(
            wasm.HEAP8.buffer,
            pointer + bufferLength * 4,
            count,
          ),
          position,
        );
      }
    }
    // A two-millisecond taper prevents a discontinuity at a phrase boundary;
    // it does not add silence, trim phonemes or change the requested duration.
    const edge = Math.min(
      Math.round(sampleRate * 0.002),
      Math.floor(output.length / 2),
    );
    for (let i = 0; i < edge; i++) {
      const gain = i / edge;
      output[i] *= gain;
      output[output.length - 1 - i] *= gain;
    }
    if (!output.every(Number.isFinite))
      throw new Error('Speech pace adjustment failed. Please retry.');
    return output;
  });
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}
