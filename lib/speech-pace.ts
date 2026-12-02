export const MIN_SPEECH_SPEED = 0.65;
export const MAX_SPEECH_SPEED = 1.2;

/**
 * Pitch-preserving mono speech tempo adjustment using waveform-similarity
 * overlap-add (WSOLA). It copies short waveform sequences and aligns their
 * joins in the time domain, avoiding spectral reconstruction of the voice.
 *
 * Used only for an engine's residual pace adjustment. Native model timing is
 * preferable where supported. Run before punctuation/writing silence is added.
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

  const length = Math.max(1, Math.round(audio.length / speed));
  const output = new Float32Array(length);
  const sequence = Math.round(sampleRate * 0.06);
  // Fifty-percent overlap is deliberate: shorter joins can replay a consonant
  // attack outside the overlap when slowing down. Keep that transition in the
  // region whose waveforms are matched, then crossfade only aligned samples.
  const overlap = Math.round(sampleRate * 0.03);
  const hop = sequence - overlap;
  const search = Math.round(sampleRate * 0.025);
  const coarseStep = Math.max(1, Math.round(sampleRate / 8000));
  const window = Float32Array.from(
    { length: overlap },
    (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 1)) / (overlap + 1)),
  );
  const sample = (index: number) =>
    index >= 0 && index < audio.length ? audio[index] : 0;
  let previous = -1;

  for (let position = 0; position < length; position += hop) {
    const expected = Math.round(position * speed);
    let best = expected;
    if (position && audio.length > sequence) {
      // Anchor every search to the source timeline. Letting correlation alone
      // drive the analysis position can drift and repeat whole syllables.
      const first = Math.max(previous + 1, expected - search);
      const last = Math.min(audio.length - overlap, expected + search);
      let outputEnergy = 0;
      for (let i = 0; i < overlap && position + i < length; i += coarseStep)
        outputEnergy += output[position + i] ** 2;

      if (first <= last) {
        let bestScore = -Infinity;
        const score = (candidate: number) => {
          let dot = 0;
          let energy = 0;
          for (
            let i = 0;
            i < overlap && position + i < length;
            i += coarseStep
          ) {
            const next = sample(candidate + i);
            dot += next * output[position + i];
            energy += next * next;
          }
          // A silent join must match silence too. Skipping correlation there
          // can copy the same plosive twice on either side of a quiet interval.
          const similarity =
            outputEnergy < 1e-9
              ? 1 - Math.min(1, energy * 1e6)
              : dot / Math.sqrt(Math.max(1e-20, outputEnergy * energy));
          return similarity - 0.04 * ((candidate - expected) / search) ** 2;
        };
        for (
          let candidate = first;
          candidate <= last;
          candidate += coarseStep
        ) {
          const similarity = score(candidate);
          if (similarity > bestScore) {
            bestScore = similarity;
            best = candidate;
          }
        }
        const center = best;
        for (
          let candidate = Math.max(first, center - coarseStep);
          candidate <= Math.min(last, center + coarseStep);
          candidate++
        ) {
          const similarity = score(candidate);
          if (similarity > bestScore) {
            bestScore = similarity;
            best = candidate;
          }
        }
      }
    }

    for (let i = 0; i < sequence && position + i < length; i++) {
      const next = sample(best + i);
      output[position + i] =
        position && i < overlap
          ? output[position + i] * (1 - window[i]) + next * window[i]
          : next;
    }
    previous = best;
  }

  // Taper only the actual utterance edges, not every processing sequence.
  const edge = Math.min(Math.round(sampleRate * 0.002), Math.floor(length / 2));
  for (let i = 0; i < edge; i++) {
    const gain = i / edge;
    output[i] *= gain;
    output[length - 1 - i] *= gain;
  }
  return output;
}
