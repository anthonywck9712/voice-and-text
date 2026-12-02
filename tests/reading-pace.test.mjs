import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowserModule } from './load-browser-module.mjs';

const { generateVoiceChunks } = await loadBrowserModule(
  '../lib/voice-chunks.ts',
);
const { createAudioFile } = await loadBrowserModule('../lib/audio-export.ts');

const sampleRates = [24000, 44100, 48000];
const speeds = [0.65, 0.8, 1.2];
const voiceForRate = new Map([
  [24000, 'phonon:Zoey'],
  [44100, 'af_heart'],
  [48000, 'supertonic:F1'],
]);

function naturalEngine(sampleRate) {
  const samples = Float32Array.from(
    { length: Math.round(sampleRate * 0.32) + 17 },
    (_, index) =>
      0.2 * Math.cos((2 * Math.PI * 220 * index) / sampleRate) +
      0.05 * Math.sin((2 * Math.PI * 440 * index) / sampleRate),
  );
  const calls = [];
  return {
    samples,
    calls,
    async generate(text, options) {
      calls.push({ text, ...options });
      return { audio: samples, sampling_rate: sampleRate };
    },
  };
}

async function collect(source) {
  const result = [];
  for await (const chunk of source) result.push(chunk);
  return result;
}

await test('waveform-paced models receive natural speed and produce the requested duration', async () => {
  for (const sampleRate of sampleRates) {
    for (const speed of [...speeds, 1]) {
      const label = `${sampleRate} Hz at ${speed}×`;
      const engine = naturalEngine(sampleRate);
      const untouched = engine.samples.slice();
      const request = {
        text: 'Read this sentence slowly.',
        voice: voiceForRate.get(sampleRate),
        speed,
      };
      const chunks = await collect(
        generateVoiceChunks(engine, request, new AbortController().signal),
      );
      assert.equal(chunks.length, 1, label);
      assert.deepEqual(
        engine.calls,
        [{ text: request.text, voice: request.voice, speed: 1 }],
        label,
      );
      assert.equal(
        chunks[0].samples,
        Math.round(untouched.length / speed),
        label,
      );
      assert.equal(chunks[0].audio.length, chunks[0].samples, label);
      assert.equal(chunks[0].sampleRate, sampleRate, label);
      assert.ok(chunks[0].audio.every(Number.isFinite), label);
      assert.ok(
        chunks[0].audio.some((value) => Math.abs(value) > 0.01),
        label,
      );
      assert.deepEqual(
        engine.samples,
        untouched,
        `${label}: input is unchanged`,
      );
      if (speed === 1) assert.deepEqual(chunks[0].audio, untouched, label);
    }
  }
});

await test('models with native pace synthesize at the requested speed without a second waveform stretch', async () => {
  for (const sampleRate of sampleRates) {
    for (const speed of speeds) {
      const engine = { ...naturalEngine(sampleRate), nativeSpeed: true };
      const request = {
        text: 'A complete phrase.',
        voice: voiceForRate.get(sampleRate),
        speed,
        dictationPause: 2,
        readPunctuation: true,
      };
      const chunks = await collect(
        generateVoiceChunks(engine, request, new AbortController().signal),
      );
      assert.ok(engine.calls.every((call) => call.speed === speed));
      // The engine already generated slow phonemes. Every output sample must
      // pass through unchanged, before the punctuation lead-in is appended.
      assert.deepEqual(chunks[0].audio, engine.samples);
      assert.equal(
        chunks[1].audio.length,
        engine.samples.length + Math.round(0.22 * sampleRate),
      );
      assert.deepEqual(
        chunks[1].audio.subarray(Math.round(0.22 * sampleRate)),
        engine.samples,
      );
      assert.deepEqual(
        chunks.map((chunk) => chunk.pauseAfter),
        [0, 2],
      );
    }
  }
});

await test('the lowest requested rate respects the model native floor and applies only the small remaining adjustment', async () => {
  const engine = {
    ...naturalEngine(44100),
    nativeSpeed: true,
    minNativeSpeed: 0.7,
  };
  const request = {
    text: 'Read this slowly.',
    voice: 'supertonic:F1',
    speed: 0.65,
  };
  const chunks = await collect(
    generateVoiceChunks(engine, request, new AbortController().signal),
  );
  assert.equal(engine.calls[0].speed, 0.7);
  assert.equal(
    chunks[0].samples,
    Math.round(engine.samples.length / (0.65 / 0.7)),
  );
});

await test('slow and fast WAVs retain exact punctuation lead-ins and 0, 1 or 2 second writing gaps', async () => {
  for (const sampleRate of sampleRates) {
    for (const speed of speeds) {
      let noWritingGaps;
      for (const writingPause of [0, 1, 2]) {
        const label = `${sampleRate} Hz, ${speed}×, ${writingPause}s writing gaps`;
        const engine = naturalEngine(sampleRate);
        const request = {
          text: 'Hi, class.\nReady, now.',
          voice: voiceForRate.get(sampleRate),
          speed,
          dictationPause: writingPause,
          readPunctuation: true,
        };
        const chunks = [];
        const progress = [];
        const source = async function* (options, signal) {
          for await (const chunk of generateVoiceChunks(
            engine,
            options,
            signal,
          )) {
            chunks.push(chunk);
            yield chunk;
          }
        };
        const result = await createAudioFile(
          request,
          new AbortController().signal,
          (value) => progress.push(value),
          source,
        );
        const speechSamples = Math.round(engine.samples.length / speed);
        const cueSilence = Math.round(0.22 * sampleRate);
        const writingSamples = writingPause * sampleRate;
        // Each line contains two spoken word groups and two named marks.
        const phraseSamples = 4 * speechSamples + 2 * cueSilence;
        const totalSamples = 2 * (phraseSamples + writingSamples);
        assert.equal(chunks.length, 8, label);
        assert.equal(
          engine.calls.length,
          6,
          `${label}: repeated cues are cached`,
        );
        assert.ok(
          engine.calls.every((call) => call.speed === 1),
          label,
        );
        for (const mark of ['comma', 'full stop']) {
          assert.equal(
            engine.calls.filter((call) => call.text === mark).length,
            1,
            label,
          );
        }
        let cues = 0;
        for (const chunk of chunks) {
          const isCue = /^[,.]$/u.test(
            request.text.slice(chunk.offset, chunk.end),
          );
          assert.equal(
            chunk.samples,
            speechSamples + (isCue ? cueSilence : 0),
            label,
          );
          if (isCue) {
            cues++;
            assert.ok(
              chunk.audio.subarray(0, cueSilence).every((value) => value === 0),
              label,
            );
            assert.ok(
              chunk.audio
                .subarray(cueSilence)
                .some((value) => Math.abs(value) > 0.01),
              label,
            );
          }
        }
        assert.equal(cues, 4, label);
        assert.deepEqual(
          chunks.map((chunk) => chunk.pauseAfter),
          [0, 0, 0, writingPause, 0, 0, 0, writingPause],
          label,
        );
        const wav = Buffer.from(await result.blob.arrayBuffer());
        const pcm = wav.subarray(44);
        assert.equal(wav.readUInt32LE(24), sampleRate, label);
        assert.equal(wav.readUInt32LE(40), totalSamples * 2, label);
        assert.equal(pcm.length, totalSamples * 2, label);
        assert.equal(result.duration, totalSamples / sampleRate, label);
        assert.equal(progress.at(-1), 1, label);

        const phraseBytes = phraseSamples * 2;
        const gapBytes = writingSamples * 2;
        const firstGap = pcm.subarray(phraseBytes, phraseBytes + gapBytes);
        const secondStart = phraseBytes + gapBytes;
        const secondEnd = secondStart + phraseBytes;
        const finalGap = pcm.subarray(secondEnd);
        assert.equal(firstGap.length, gapBytes, label);
        assert.equal(finalGap.length, gapBytes, label);
        assert.ok(
          firstGap.every((byte) => byte === 0),
          label,
        );
        assert.ok(
          finalGap.every((byte) => byte === 0),
          label,
        );
        const withoutWritingGaps = Buffer.concat([
          pcm.subarray(0, phraseBytes),
          pcm.subarray(secondStart, secondEnd),
        ]);
        if (writingPause === 0) noWritingGaps = withoutWritingGaps;
        else {
          assert.deepEqual(
            withoutWritingGaps,
            noWritingGaps,
            `${label}: speech is unchanged`,
          );
        }
      }
    }
  }
});

await test('cancelling a paced reading stops generation and never returns a partial WAV', async () => {
  const request = {
    text: 'First phrase.\nSecond phrase.',
    voice: 'phonon:Zoey',
    speed: 0.65,
    dictationPause: 1,
  };
  const before = new AbortController();
  before.abort();
  const untouched = naturalEngine(24000);
  await assert.rejects(
    generateVoiceChunks(untouched, request, before.signal).next(),
    { name: 'AbortError' },
  );
  assert.equal(untouched.calls.length, 0);

  const during = new AbortController();
  const engine = naturalEngine(24000);
  await assert.rejects(
    createAudioFile(
      request,
      during.signal,
      (progress) => {
        if (progress > 0) during.abort();
      },
      (options, signal) => generateVoiceChunks(engine, options, signal),
    ),
    { name: 'AbortError' },
  );
  assert.equal(
    engine.calls.length,
    1,
    'no second phrase is generated after cancellation',
  );
});
