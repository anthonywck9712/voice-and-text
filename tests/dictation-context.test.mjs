import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowserModule } from './load-browser-module.mjs';

const { generateVoiceChunks, VoiceChunkValidator, validateVoiceRequest } =
  await loadBrowserModule('../lib/voice-chunks.ts');
const { contextSentenceRanges } = await loadBrowserModule(
  '../lib/dictation-context-plan.ts',
);
const { createAudioFile } = await loadBrowserModule('../lib/audio-export.ts');

const base = {
  voice: 'af_heart',
  speed: 0.8,
  dictationPause: 2,
  sentenceContext: true,
};
const rules = [{ word: 'Siobhan', pronunciation: 'shi-vawn' }];
function engine() {
  const calls = [];
  const audio = () => new Float32Array(1200).fill(0.1);
  return {
    calls,
    nativeSpeed: true,
    async generate(text, options) {
      calls.push({ text, ...options });
      return { audio: audio(), sampling_rate: 24000 };
    },
    async generateContext(segments, options) {
      calls.push({ segments, ...options });
      return { audio: segments.map(audio), sampling_rate: 24000 };
    },
  };
}
async function collect(voice, request) {
  const chunks = [];
  const validator = new VoiceChunkValidator(request);
  for await (const chunk of generateVoiceChunks(
    voice,
    request,
    new AbortController().signal,
  )) {
    validator.accept(chunk);
    chunks.push(chunk);
  }
  validator.complete();
  return chunks;
}

test('teacher phrase newlines keep sentence context and source positions intact', async () => {
  const text =
    'Siobhan has been reading\nin the library.\nDr. Lee is helping\nwith the project.';
  const request = { ...base, text, pronunciations: rules };
  const voice = engine();
  const chunks = await collect(voice, request);
  assert.deepEqual(
    voice.calls.map((c) => c.segments),
    [
      ['shi-vawn has been reading', 'in the library.'],
      ['Dr. Lee is helping', 'with the project.'],
    ],
  );
  assert.equal(chunks.length, 4);
  assert.deepEqual(
    chunks.map((c) => c.pauseAfter),
    [2, 2, 2, 2],
  );
  assert.deepEqual(
    chunks.map((c) => text.slice(c.offset, c.end)),
    text.split('\n'),
  );
  assert.ok(voice.calls.every((c) => c.speed === 0.8));
  assert.equal(request.text, text);
});

test('sentence boundaries within a teacher phrase do not add writing pauses', async () => {
  const voice = engine();
  const chunks = await collect(voice, {
    ...base,
    text: 'Hello. The class\nis ready.',
  });
  assert.deepEqual(
    voice.calls.map((c) => c.segments),
    [['Hello.'], ['The class', 'is ready.']],
  );
  assert.deepEqual(
    chunks.map((c) => c.pauseAfter),
    [0, 2, 2],
  );
  assert.deepEqual(
    chunks.map((c) => c.phrase),
    [1, 1, 2],
  );
});

test('sentence planning protects titles, numbers, initials and quoted endings', () => {
  const text = 'Dr. Lee paid $3.50\nto J. Smith. “Are you ready?”\nWe are.';
  assert.deepEqual(
    contextSentenceRanges(text).map((r) => text.slice(r.start, r.end).trim()),
    ['Dr. Lee paid $3.50\nto J. Smith.', '“Are you ready?”', 'We are.'],
  );
});

test('spoken punctuation keeps context cues, exact lead-ins and original phrase pauses', async () => {
  const voice = engine();
  const request = {
    ...base,
    text: '“Siobhan,\nplease read.”\nThank you.',
    pronunciations: rules,
    readPunctuation: true,
  };
  const chunks = await collect(voice, request);
  assert.deepEqual(
    voice.calls.filter((c) => c.segments).map((c) => c.segments),
    [['“shi-vawn,', 'please read.”'], ['Thank you.']],
  );
  assert.deepEqual(
    chunks.filter((c) => c.pauseAfter).map((c) => c.phrase),
    [1, 2, 3],
  );
  assert.equal(
    voice.calls.filter((c) => c.text === 'full stop').length,
    1,
    'labels remain cached',
  );
  for (const c of chunks.filter((c) => c.samples > 1200)) {
    assert.equal(c.samples, 1200 + 5280);
    assert.ok(c.audio.subarray(0, 5280).every((v) => v === 0));
  }
});

test('punctuation-only teacher lines retain their spoken label and writing pause', async () => {
  const voice = engine();
  const chunks = await collect(voice, {
    ...base,
    text: 'Hello\n,\nclass.',
    readPunctuation: true,
  });
  assert.deepEqual(voice.calls.find((c) => c.segments).segments, [
    'Hello,',
    'class.',
  ]);
  assert.deepEqual(
    chunks.filter((c) => c.pauseAfter).map((c) => c.phrase),
    [1, 2, 3],
  );
});

test('pronunciation works independently of context and never rewrites punctuation labels', async () => {
  const voice = engine();
  const text = 'Siobhan, welcome.';
  const chunks = await collect(voice, {
    ...base,
    text,
    sentenceContext: false,
    pronunciations: [...rules, { word: 'comma', pronunciation: 'wrong' }],
    readPunctuation: true,
  });
  assert.deepEqual(
    voice.calls.map((c) => c.text),
    ['shi-vawn,', 'comma', 'welcome.', 'full stop'],
  );
  assert.ok(chunks.every((c) => text.slice(c.offset, c.end).trim()));
});

test('unsupported modes and malformed rules fail before any generation', async () => {
  assert.throws(
    () =>
      validateVoiceRequest({ ...base, text: 'Hello.', voice: 'phonon:Zoey' }),
    /Kokoro/,
  );
  assert.throws(
    () =>
      validateVoiceRequest({
        ...base,
        text: 'Hello.',
        dictationPause: undefined,
      }),
    /Dictation/,
  );
  assert.throws(() =>
    validateVoiceRequest({
      ...base,
      text: 'Hello.',
      pronunciations: [{ word: '', pronunciation: 'hello' }],
    }),
  );
  await assert.rejects(
    collect(
      { generate: async (...args) => engine().generate(...args) },
      { ...base, text: 'Hello.' },
    ),
    /unavailable/,
  );
});

test('pronunciations spanning spoken punctuation are rejected explicitly, never silently ignored', async () => {
  const request = {
    ...base,
    text: 'Jean-Luc arrived.',
    readPunctuation: true,
    pronunciations: [{ word: 'Jean-Luc', pronunciation: 'zhahn look' }],
  };
  assert.throws(() => validateVoiceRequest(request), /separate pronunciations/);
  const voice = engine();
  await collect(voice, { ...request, readPunctuation: false });
  assert.deepEqual(voice.calls[0].segments, ['zhahn look arrived.']);
});

test('long chunks retain a pronunciation rule that crosses the normal source cut', async () => {
  const word = 'New Territories';
  const text = 'We walked '.repeat(29) + word + ' in the morning.';
  const voice = engine();
  await collect(voice, {
    ...base,
    sentenceContext: false,
    text,
    pronunciations: [{ word, pronunciation: 'new terri-trees' }],
  });
  assert.ok(voice.calls.some((c) => c.text.includes('new terri-trees')));
  assert.ok(voice.calls.every((c) => !c.text.includes('Territories')));
});

test('context errors never fall back to guessed timing or emit partial WAV files', async () => {
  const voice = engine();
  voice.generateContext = async () => {
    throw new Error('VOICE_INPUT_TOO_LONG');
  };
  await assert.rejects(
    collect(voice, { ...base, text: 'Long sentence.' }),
    /too long for sentence context/,
  );
  const malformed = engine();
  malformed.generateContext = async () => ({ audio: [], sampling_rate: 24000 });
  await assert.rejects(
    collect(malformed, { ...base, text: 'Hello\nclass.' }),
    /could not place/,
  );
});

test('WAV uses identical context segments with 0, 1 and 2 second writing gaps', async () => {
  for (const pause of [0, 1, 2]) {
    const voice = engine();
    const request = {
      ...base,
      text: 'Siobhan reads\nthe passage.',
      pronunciations: rules,
      dictationPause: pause,
    };
    const result = await createAudioFile(
      request,
      new AbortController().signal,
      () => {},
      (r, s) => generateVoiceChunks(voice, r, s),
    );
    const bytes = Buffer.from(await result.blob.arrayBuffer());
    assert.equal(result.duration, 0.1 + 2 * pause);
    assert.equal(bytes.readUInt32LE(40), (2400 + 48000 * pause) * 2);
    assert.equal(voice.calls.length, 1);
  }
});

test('cancellation after sentence synthesis prevents audio from being emitted', async () => {
  const controller = new AbortController();
  const voice = engine();
  const generate = voice.generateContext.bind(voice);
  voice.generateContext = async (...args) => {
    const value = await generate(...args);
    controller.abort();
    return value;
  };
  await assert.rejects(
    generateVoiceChunks(
      voice,
      { ...base, text: 'Hello\nclass.' },
      controller.signal,
    ).next(),
    { name: 'AbortError' },
  );
});
