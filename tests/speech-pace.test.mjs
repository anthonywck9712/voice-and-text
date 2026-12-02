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

await test('waveform joins retain sounds at both ends instead of padding or cutting the reading', async () => {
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

await test('independent pace requests isolate concurrent phrases and sample rates', async () => {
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

await test('slow waveform joins do not replay consonant-like attacks near grain boundaries', async () => {
  for (const sampleRate of [24000, 44100, 48000]) {
    for (const speed of [0.65, 0.7, 0.8, 0.9, 1.2]) {
      for (const offset of [0.001, 0.007, 0.014, 0.023, 0.035, 0.05, 0.071]) {
        for (const voiced of [false, true]) {
          const source = Float32Array.from({ length: sampleRate }, (_, i) =>
            voiced ? 0.08 * Math.sin((2 * Math.PI * 130 * i) / sampleRate) : 0,
          );
          const attacks = [
            offset,
            0.2 + offset,
            0.4 + offset,
            0.6 + offset,
            0.8 + offset,
          ];
          for (const attack of attacks) {
            const start = Math.round(attack * sampleRate);
            for (let i = 0; i < sampleRate * 0.008; i++)
              source[start + i] += 0.8 * Math.exp(-i / (sampleRate * 0.00125));
          }
          const output = await changeSpeechSpeed(source, sampleRate, speed);
          const peaks = [];
          for (let i = 1; i < output.length - 1; i++) {
            if (
              output[i] > 0.4 &&
              output[i] > output[i - 1] &&
              output[i] >= output[i + 1]
            ) {
              if (!peaks.length || i - peaks.at(-1) > sampleRate * 0.004)
                peaks.push(i);
            }
          }
          assert.equal(
            peaks.length,
            attacks.length,
            `Attack lost/replayed: rate=${sampleRate}, pace=${speed}, offset=${offset}, voiced=${voiced}`,
          );
          const peak = source.reduce(
            (max, value) => Math.max(max, Math.abs(value)),
            0,
          );
          assert.ok(
            output.every((value) => Math.abs(value) <= peak + 1e-7),
            'Join created a clipping spike',
          );
        }
      }
    }
  }
});

function bandRms(samples, sampleRate, frequency) {
  // Narrow band-pass energy checks the speech-like harmonic structure without
  // requiring an artificial pure tone's global phase to remain identical.
  const omega = (2 * Math.PI * frequency) / sampleRate;
  const alpha = Math.sin(omega) / 16;
  const b0 = alpha / (1 + alpha);
  const b2 = -b0;
  const a1 = (-2 * Math.cos(omega)) / (1 + alpha);
  const a2 = (1 - alpha) / (1 + alpha);
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0,
    energy = 0,
    count = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = b0 * samples[i] + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = samples[i];
    y2 = y1;
    y1 = value;
    if (i > samples.length * 0.2 && i < samples.length * 0.8) {
      energy += value * value;
      count++;
    }
  }
  return Math.sqrt(energy / count);
}

await test('voiced harmonic bands remain intact instead of losing high-frequency speech energy', async () => {
  for (const sampleRate of [24000, 44100, 48000]) {
    const source = Float32Array.from(
      { length: sampleRate * 2 },
      (_, i) =>
        0.3 * Math.sin((2 * Math.PI * 180 * i) / sampleRate) +
        0.1 * Math.sin((2 * Math.PI * 540 * i) / sampleRate) +
        0.05 * Math.sin((2 * Math.PI * 1980 * i) / sampleRate),
    );
    for (const speed of [0.65, 0.8, 1.2]) {
      const output = await changeSpeechSpeed(source, sampleRate, speed);
      for (const frequency of [180, 540, 1980]) {
        const ratio =
          bandRms(output, sampleRate, frequency) /
          bandRms(source, sampleRate, frequency);
        assert.ok(
          ratio > 0.9 && ratio < 1.1,
          `Harmonic energy changed: ${sampleRate}/${speed}/${frequency}: ${ratio}`,
        );
      }
    }
  }
});

await test('unvoiced noise remains continuous and audible through slower and faster joins', async () => {
  let seed = 123456789;
  const sampleRate = 24000;
  const source = Float32Array.from({ length: sampleRate }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 0xffffffff - 0.5) * 0.3;
  });
  for (const speed of [0.65, 0.8, 1.2]) {
    const output = await changeSpeechSpeed(source, sampleRate, speed);
    const ratio = rms(output) / rms(source);
    assert.ok(
      ratio > 0.8 && ratio < 1.1,
      `Noise energy changed: ${speed}/${ratio}`,
    );
    const window = Math.round(sampleRate * 0.02);
    for (
      let start = window;
      start + window < output.length - window;
      start += window
    )
      assert.ok(
        rms(output.subarray(start, start + window)) > 0.03,
        'A join dropped unvoiced sound',
      );
  }
});
