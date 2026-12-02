import test from 'node:test';
import assert from 'node:assert/strict';
import { changeSpeechSpeed } from '../lib/speech-pace.ts';

function tone(sampleRate, seconds, frequency = 200) {
  return Float32Array.from(
    { length: Math.round(sampleRate * seconds) },
    (_, i) => 0.4 * Math.sin((2 * Math.PI * frequency * i) / sampleRate),
  );
}
function rms(samples) {
  return Math.sqrt(
    samples.reduce((sum, value) => sum + value * value, 0) / samples.length,
  );
}
function frequency(samples, sampleRate) {
  // Ignore boundaries; count periods of the actual output PCM, not metadata.
  const first = Math.round(samples.length * 0.15);
  const last = Math.round(samples.length * 0.85);
  const crossings = [];
  for (let i = first + 1; i < last; i++) {
    if (samples[i - 1] <= 0 && samples[i] > 0)
      crossings.push(i - 1 - samples[i - 1] / (samples[i] - samples[i - 1]));
  }
  return (
    ((crossings.length - 1) * sampleRate) / (crossings.at(-1) - crossings[0])
  );
}

await test('slow and fast settings change actual PCM duration while retaining the voice pitch', async () => {
  for (const sampleRate of [24000, 44100, 48000]) {
    const source = tone(sampleRate, 1);
    const before = source.slice();
    for (const speed of [0.65, 0.8, 0.95, 1.2]) {
      const output = await changeSpeechSpeed(source, sampleRate, speed);
      assert.equal(output.length, Math.round(source.length / speed));
      assert.ok(
        Math.abs(frequency(output, sampleRate) - 200) < 2,
        `Pitch changed at ${sampleRate} / ${speed}`,
      );
      assert.ok(rms(output) > rms(source) * 0.85, 'Speech energy disappeared');
      assert.ok(
        rms(output) < rms(source) * 1.15,
        'Speech energy increased unexpectedly',
      );
      assert.ok(output.every(Number.isFinite));
    }
    assert.deepEqual(source, before, 'Processing altered the original speech');
  }
});

await test('natural speed preserves the exact source samples and empty speech remains empty', async () => {
  const source = tone(24000, 0.2);
  assert.equal(await changeSpeechSpeed(source, 24000, 1), source);
  const empty = new Float32Array();
  assert.equal(await changeSpeechSpeed(empty, 24000, 0.65), empty);
});

await test('latency compensation retains sounds at both ends instead of padding or cutting the reading', async () => {
  const sampleRate = 24000;
  const source = tone(sampleRate, 1);
  source.fill(0, sampleRate * 0.1, sampleRate * 0.9);
  for (const speed of [0.65, 0.8, 1.2]) {
    const output = await changeSpeechSpeed(source, sampleRate, speed);
    const endpointWindow = Math.round((sampleRate * 0.1) / speed);
    assert.ok(
      rms(output.subarray(0, endpointWindow)) > 0.19,
      'First sound was lost',
    );
    assert.ok(
      rms(output.subarray(-endpointWindow)) > 0.19,
      'Last sound was lost',
    );
    const middle = output.subarray(
      Math.round(output.length * 0.35),
      Math.round(output.length * 0.65),
    );
    assert.ok(
      rms(middle) < 0.001,
      'Processing moved endpoint audio into the middle',
    );
    assert.equal(Math.abs(output[0]), 0);
    assert.equal(Math.abs(output.at(-1)), 0);
  }
});

await test('shared runtime isolates concurrent phrases and different sample rates', async () => {
  const [low, high] = await Promise.all([
    changeSpeechSpeed(tone(24000, 0.7, 130), 24000, 0.65),
    changeSpeechSpeed(tone(48000, 0.7, 350), 48000, 1.2),
  ]);
  assert.ok(Math.abs(frequency(low, 24000) - 130) < 2);
  assert.ok(Math.abs(frequency(high, 48000) - 350) < 2);
  assert.equal(low.length, Math.round((24000 * 0.7) / 0.65));
  assert.equal(high.length, Math.round((48000 * 0.7) / 1.2));
});

await test('silence, tiny input and invalid pace requests do not corrupt the voice engine', async () => {
  for (const length of [1, 25, 24000]) {
    const silence = await changeSpeechSpeed(
      new Float32Array(length),
      24000,
      0.65,
    );
    assert.equal(silence.length, Math.round(length / 0.65));
    assert.ok(silence.every((value) => value === 0));
  }
  for (const speed of [0, -1, 0.649, 1.201, NaN, Infinity])
    await assert.rejects(
      changeSpeechSpeed(tone(24000, 0.1), 24000, speed),
      /reading speed/u,
    );
  await assert.rejects(
    changeSpeechSpeed(new Float32Array([NaN]), 24000, 1),
    /invalid audio/u,
  );
  await assert.rejects(
    changeSpeechSpeed(new Float32Array([0]), 0, 1),
    /sample rate/u,
  );
  const recovered = await changeSpeechSpeed(tone(24000, 0.5, 220), 24000, 0.8);
  assert.ok(Math.abs(frequency(recovered, 24000) - 220) < 2);
});
