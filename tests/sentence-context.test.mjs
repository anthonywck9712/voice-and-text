import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowserModule } from './load-browser-module.mjs';
const {
  exposeKokoroDurations,
  joinContextPhonemes,
  splitContextAudio,
  SentenceContextError,
} = await loadBrowserModule('../lib/sentence-context.ts');

function varint(value) {
  const a = [];
  do {
    const n = value % 128;
    value = Math.floor(value / 128);
    a.push(n | (value ? 128 : 0));
  } while (value);
  return Uint8Array.from(a);
}
function concat(...parts) {
  const result = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    result.set(p, at);
    at += p.length;
  }
  return result;
}
function msg(n, data) {
  return concat(varint(n * 8 + 2), varint(data.length), data);
}
const str = (n, text) => msg(n, new TextEncoder().encode(text));
function fixture(input = '/encoder/Clip_output_0', operator = 'Cast') {
  const node = msg(
    1,
    concat(str(1, input), str(2, '/encoder/Cast_output_0'), str(4, operator)),
  );
  const output = msg(12, str(1, 'waveform'));
  const weights = msg(
    5,
    Uint8Array.from({ length: 4096 }, (_, i) => i % 256),
  );
  return concat(Uint8Array.of(8, 8), msg(7, concat(node, output, weights)));
}
test('duration patch retains original data and adds only one model output', () => {
  const original = fixture(),
    copy = original.slice();
  const patched = exposeKokoroDurations(original);
  assert.deepEqual(original, copy);
  assert.ok(
    patched.length > original.length && patched.length < original.length + 150,
  );
  assert.deepEqual(exposeKokoroDurations(patched), patched);
  const bytes = Array.from(
    Uint8Array.from({ length: 4096 }, (_, i) => i % 256),
  );
  assert.ok(Buffer.from(patched).includes(Buffer.from(bytes)));
});
test('duration patch refuses unknown graphs and damaged protobuf', () => {
  assert.throws(
    () => exposeKokoroDurations(fixture('other')),
    SentenceContextError,
  );
  assert.throws(
    () => exposeKokoroDurations(fixture('/encoder/Clip_output_0', 'Round')),
    SentenceContextError,
  );
  assert.throws(
    () => exposeKokoroDurations(Uint8Array.of(58, 127)),
    SentenceContextError,
  );
});
test('context phonemes retain punctuation and add soft boundaries only where needed', () => {
  assert.deepEqual(joinContextPhonemes(['wʌn', 'tuː', 'θɹiː.']), {
    text: 'wʌn, tuː, θɹiː.',
    boundaries: [4, 9],
  });
  assert.equal(
    joinContextPhonemes(['wʌn,', 'tuː!', 'θɹiː.']).text,
    'wʌn, tuː! θɹiː.',
  );
  assert.throws(() => joinContextPhonemes(['word', '']), SentenceContextError);
});
test('context splitting preserves every sample and order at a quiet phrase join', () => {
  const durations = [8, 4, 4, 4, 8];
  const audio = Float32Array.from(
    { length: 28 * 600 },
    (_, i) => Math.sin(i / 23) * 0.1,
  );
  audio.fill(0, 5800, 7000);
  const parts = splitContextAudio(audio, durations, [2]);
  assert.equal(parts.length, 2);
  assert.ok(parts[0].length >= 5800 && parts[0].length <= 7000);
  assert.deepEqual(
    Float32Array.from(parts.flatMap((p) => Array.from(p))),
    audio,
  );
  assert.notEqual(parts[0].buffer, audio.buffer);
});
test('context splitting refuses a cut through voiced speech or mismatched timing', () => {
  const audio = new Float32Array(28 * 600).fill(0.1);
  assert.throws(
    () => splitContextAudio(audio, [8, 4, 4, 4, 8], [2]),
    /clear pause/,
  );
  assert.throws(() => splitContextAudio(audio, [8, 4, 4, 4, 7], [2]), /timing/);
  assert.throws(
    () => splitContextAudio(audio, [8, 4, 4, 4, 8], [2, 2]),
    SentenceContextError,
  );
  assert.throws(
    () => splitContextAudio(audio, [8, 0, 4, 4, 12], [2]),
    SentenceContextError,
  );
});
test('single-segment context needs no cut and preserves leading and trailing audio', () => {
  const audio = Float32Array.from({ length: 6 * 600 }, (_, i) => i / 4000);
  assert.deepEqual(splitContextAudio(audio, [2, 2, 2], []), [audio]);
});

test('clearer boundary retry changes only prosody punctuation, keeping segment words', () => {
  const parts = ['wʌn,', 'tuː', 'θɹiː.'];
  assert.equal(joinContextPhonemes(parts, true).text, 'wʌn; tuː; θɹiː.');
  assert.deepEqual(parts, ['wʌn,', 'tuː', 'θɹiː.']);
});

test('acoustic refinement accepts small model alignment jitter but stays bounded', () => {
  const audio = new Float32Array(28 * 600).fill(0.1);
  audio.fill(0, 8100, 8450); // Quiet gap 12.5ms after the predicted space ends.
  const parts = splitContextAudio(audio, [8, 4, 4, 4, 8], [2]);
  assert.ok(parts[0].length >= 8100 && parts[0].length <= 8450);
  audio.fill(0.1);
  audio.fill(0, 9600, 10000); // A different word's pause is outside the search.
  assert.throws(
    () => splitContextAudio(audio, [8, 4, 4, 4, 8], [2]),
    /clear pause/,
  );
});
