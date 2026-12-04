/** Sentence synthesis uses model token durations, never text-length estimates. */
export const CONTEXT_DURATION_OUTPUT = '/encoder/Cast_output_0';
export const CONTEXT_TOKEN_LIMIT = 510;

export class SentenceContextError extends Error {
  readonly retryWithClearerBreaks: boolean;
  constructor(message: string, retryWithClearerBreaks = false) {
    super(message);
    this.name = 'SentenceContextError';
    this.retryWithClearerBreaks = retryWithClearerBreaks;
  }
}

const TIMING_ERROR =
  'Sentence context could not find a clear pause between these phrases. Move the phrase break or turn off Sentence context and try again.';
const MODEL_ERROR =
  'Sentence timing is unavailable for this voice model. Turn off Sentence context and try again.';

type Field = {
  number: number;
  wire: number;
  start: number;
  content: number;
  end: number;
};
function varint(bytes: Uint8Array, position: number): [number, number] {
  let value = 0;
  let multiplier = 1;
  for (let count = 0; count < 8 && position < bytes.length; count++) {
    const byte = bytes[position++];
    value += (byte & 127) * multiplier;
    if (!(byte & 128)) return [value, position];
    multiplier *= 128;
  }
  throw new SentenceContextError(MODEL_ERROR);
}
function fields(bytes: Uint8Array, start = 0, end = bytes.length) {
  const result: Field[] = [];
  let position = start;
  while (position < end) {
    const fieldStart = position;
    const [tag, afterTag] = varint(bytes, position);
    const wire = tag & 7;
    position = afterTag;
    let content = position;
    if (wire === 2) {
      const [length, next] = varint(bytes, position);
      content = next;
      position = next + length;
    } else if (wire === 0) {
      [, position] = varint(bytes, position);
    } else if (wire === 1) position += 8;
    else if (wire === 5) position += 4;
    else throw new SentenceContextError(MODEL_ERROR);
    if (position > end || tag >>> 3 === 0)
      throw new SentenceContextError(MODEL_ERROR);
    result.push({
      number: tag >>> 3,
      wire,
      start: fieldStart,
      content,
      end: position,
    });
  }
  return result;
}
const decode = new TextDecoder();
const encode = new TextEncoder();
function stringField(bytes: Uint8Array, field: Field) {
  return decode.decode(bytes.subarray(field.content, field.end));
}
function encodeVarint(value: number) {
  const output = [];
  do {
    const next = value % 128;
    value = Math.floor(value / 128);
    output.push(next | (value ? 128 : 0));
  } while (value);
  return Uint8Array.from(output);
}
function concat(...parts: Uint8Array[]) {
  const output = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}
function message(number: number, bytes: Uint8Array) {
  return concat(
    encodeVarint(number * 8 + 2),
    encodeVarint(bytes.length),
    bytes,
  );
}

/**
 * Add one output descriptor to the pinned ONNX graph. Weights, operators and
 * their inputs are copied byte-for-byte. No downloaded code is executed here.
 * The existing rounded/clamped integer durations are already used by synthesis.
 */
export function exposeKokoroDurations(
  bytes: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const graphs = fields(bytes).filter(
    (field) => field.number === 7 && field.wire === 2,
  );
  if (graphs.length !== 1) throw new SentenceContextError(MODEL_ERROR);
  const graph = graphs[0];
  const graphFields = fields(bytes, graph.content, graph.end);
  const names = (field: Field) => fields(bytes, field.content, field.end);
  const outputs = graphFields.filter((field) => field.number === 12);
  if (
    !outputs.some((field) =>
      names(field).some(
        (item) => item.number === 1 && stringField(bytes, item) === 'waveform',
      ),
    )
  )
    throw new SentenceContextError(MODEL_ERROR);
  if (
    outputs.some((field) =>
      names(field).some(
        (item) =>
          item.number === 1 &&
          stringField(bytes, item) === CONTEXT_DURATION_OUTPUT,
      ),
    )
  )
    return new Uint8Array(bytes);
  const durationNode = graphFields
    .filter((field) => field.number === 1)
    .find((field) =>
      names(field).some(
        (item) =>
          item.number === 2 &&
          stringField(bytes, item) === CONTEXT_DURATION_OUTPUT,
      ),
    );
  if (!durationNode) throw new SentenceContextError(MODEL_ERROR);
  const node = names(durationNode);
  if (
    !node.some(
      (item) => item.number === 4 && stringField(bytes, item) === 'Cast',
    ) ||
    !node.some(
      (item) =>
        item.number === 1 &&
        stringField(bytes, item) === '/encoder/Clip_output_0',
    )
  )
    throw new SentenceContextError(MODEL_ERROR);
  // ValueInfoProto -> TypeProto -> TensorTypeProto(int64, [1, tokens]).
  const shape = concat(
    message(1, Uint8Array.of(8, 1)),
    message(1, message(2, encode.encode('tokens'))),
  );
  const tensorType = concat(Uint8Array.of(8, 7), message(2, shape));
  const descriptor = message(
    12,
    concat(
      message(1, encode.encode(CONTEXT_DURATION_OUTPUT)),
      message(2, message(1, tensorType)),
    ),
  );
  return concat(
    bytes.subarray(0, graph.start),
    encodeVarint(7 * 8 + 2),
    encodeVarint(graph.end - graph.content + descriptor.length),
    bytes.subarray(graph.content, graph.end),
    descriptor,
    bytes.subarray(graph.end),
  );
}

/** A soft comma guides a phrase boundary without changing the passage or cue list. */
export function joinContextPhonemes(parts: string[], clearerBreaks = false) {
  if (!parts.length || parts.some((part) => !part.trim()))
    throw new SentenceContextError(
      'Enter a word or phrase before using Sentence context.',
    );
  const boundaries: number[] = [];
  let text = '';
  parts.forEach((part, index) => {
    if (index) {
      if (clearerBreaks) text = text.replace(/,([\])}”’"']*)$/u, ';$1');
      if (!/[.,!?;:—…][\])}”’"']*$/u.test(text))
        text += clearerBreaks ? ';' : ',';
      boundaries.push(text.length);
      text += ' ';
    }
    text += part.trim();
  });
  return { text, boundaries };
}

/**
 * Source ranges are contiguous and lossless: concatenating returned arrays
 * recovers every sample of the complete sentence. Only the caller adds pauses.
 * Kokoro's reference timing uses 600 samples/frame and a three-frame offset.
 * We refine each predicted space span to a quiet point, and refuse unsafe cuts.
 */
export function splitContextAudio(
  audio: Float32Array,
  durations: ArrayLike<number | bigint>,
  boundaries: number[],
): Float32Array<ArrayBuffer>[] {
  if (!audio.length || !audio.every(Number.isFinite) || durations.length < 3)
    throw new SentenceContextError(MODEL_ERROR);
  const cumulative = [0];
  for (let index = 0; index < durations.length; index++) {
    const duration = Number(durations[index]);
    if (!Number.isInteger(duration) || duration < 1 || duration > 1000)
      throw new SentenceContextError(MODEL_ERROR);
    cumulative.push(cumulative.at(-1)! + duration);
  }
  if (cumulative.at(-1)! * 600 !== audio.length)
    throw new SentenceContextError(MODEL_ERROR);
  const offset = Math.min(3, Number(durations[0]));
  let squareSum = 0;
  for (const value of audio) squareSum += value * value;
  const globalRms = Math.sqrt(squareSum / audio.length);
  // 10ms quiet window; refuse a join through a sustained vowel or strong attack.
  const radius = 120;
  // Predicted token durations are frame alignments, not exact acoustic edges.
  // Allow at most 40ms of local correction for decoder look-ahead/coarticulation.
  const alignmentMargin = 960;
  const threshold = Math.min(0.008, Math.max(0.0015, globalRms * 0.12));
  const cuts = [0];
  let lastToken = 0;
  for (const token of boundaries) {
    if (
      !Number.isInteger(token) ||
      token <= lastToken ||
      token >= durations.length - 1
    )
      throw new SentenceContextError(MODEL_ERROR);
    lastToken = token;
    const first = Math.max(
      cuts.at(-1)! + radius,
      // Every join follows a soft comma or the passage's own punctuation. Its
      // model span also contains the intended pause; a space alone can be tiny.
      Math.round((cumulative[token - 1] - offset) * 600) - alignmentMargin,
    );
    const last = Math.min(
      audio.length - radius,
      Math.round((cumulative[token + 1] - offset) * 600) + alignmentMargin,
    );
    if (first >= last) throw new SentenceContextError(TIMING_ERROR, true);
    const middle = (first + last) / 2;
    let chosen = -1;
    let best = Infinity;
    for (let center = first; center <= last; center += 24) {
      let energy = 0;
      for (let sample = center - radius; sample < center + radius; sample++)
        energy += audio[sample] * audio[sample];
      const rms = Math.sqrt(energy / (2 * radius));
      if (rms > threshold) continue;
      const score =
        rms + (Math.abs(center - middle) / (last - first)) * threshold * 0.15;
      if (score < best) {
        chosen = center;
        best = score;
      }
    }
    if (chosen < 0) throw new SentenceContextError(TIMING_ERROR, true);
    // Pick a near-zero sample within 2ms of the quiet center to avoid clicks.
    let cut = chosen;
    for (
      let candidate = Math.max(first, chosen - 48);
      candidate <= Math.min(last, chosen + 48);
      candidate++
    )
      if (Math.abs(audio[candidate]) < Math.abs(audio[cut])) cut = candidate;
    cuts.push(cut);
  }
  cuts.push(audio.length);
  return cuts
    .slice(0, -1)
    .map((start, index) => audio.slice(start, cuts[index + 1]));
}
