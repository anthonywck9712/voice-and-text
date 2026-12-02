import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPhonon } from '../lib/phonon-engine.ts';
import {
  PHONON_VOICES,
  PHONON_MODEL_SPEC,
  PHONON_MODEL_REVISION,
  PHONON_VOICES_REVISION,
  phononDurationDelta,
  phononVoiceId,
  phononVoiceUrl,
} from '../lib/phonon-model.ts';

await test('Phonon accepts only pinned ordinary English catalogue voices', () => {
  assert.equal(PHONON_VOICES.length, 10);
  assert.equal(new Set(PHONON_VOICES.map((v) => v.voiceURI)).size, 10);
  assert.deepEqual(
    new Set(PHONON_VOICES.map((v) => v.lang)),
    new Set(['en-US', 'en-GB']),
  );
  for (const voice of PHONON_VOICES) {
    const id = phononVoiceId(voice.voiceURI);
    assert.equal(PHONON_MODEL_SPEC.voices[id], phononVoiceUrl(id));
    assert.ok(phononVoiceUrl(id).includes(PHONON_VOICES_REVISION));
  }
  assert.ok(PHONON_MODEL_SPEC.weights.q8.includes(PHONON_MODEL_REVISION));
  for (const id of ['../../model', 'F1', 'af_heart', 'Phonon:Harper', '']) {
    assert.throws(() => phononVoiceId(id), /available Phonon voices/u);
  }
});

await test('native speed guidance is bounded and goes in the correct direction', () => {
  assert.equal(phononDurationDelta(1), 0);
  assert.equal(phononDurationDelta(0.8), 0.25);
  assert.equal(phononDurationDelta(1.2), -0.167);
  for (const speed of [0.5, 0.799, 1.201, 2, NaN, Infinity]) {
    assert.throws(() => phononDurationDelta(speed), /0.8× and 1.2×/u);
  }
});

function fixture({ failFirst = false, sampleRate = 24000 } = {}) {
  const loads = [],
    calls = [],
    disposed = [];
  const loader = async (options) => {
    const instance = loads.length;
    loads.push(options);
    return {
      sampleRate,
      async synth(text, options) {
        calls.push({ instance, text, options });
        if (failFirst && instance === 0) throw new Error('inference failed');
        return new Float32Array([0, 0.25, -0.25]);
      },
      dispose() {
        disposed.push(instance);
      },
    };
  };
  return { loads, calls, disposed, loader };
}

await test('voice changes reuse the model; speed changes reload native conditions without altering PCM', async () => {
  const f = fixture();
  const engine = await loadPhonon(() => {}, 1, 'phonon:Harper', f.loader);
  await engine.generate('Hello, class.', { voice: 'phonon:Spencer', speed: 1 });
  assert.equal(f.loads.length, 1);
  const slow = await engine.generate('Write this sentence.', {
    voice: 'phonon:Harper',
    speed: 0.8,
  });
  assert.equal(f.loads.length, 2);
  assert.equal(f.loads[1].conditions.duration_delta, 0.25);
  assert.deepEqual(f.disposed, [0]);
  assert.deepEqual([...slow.audio], [0, 0.25, -0.25]);
  assert.equal(slow.sampling_rate, 24000);
  assert.deepEqual(f.calls[1].options, { voice: 'Harper', temperature: 0.3 });
  await engine.generate('Another phrase.', {
    voice: 'phonon:Harper',
    speed: 0.8,
  });
  assert.equal(f.loads.length, 2);
  engine.dispose();
  await assert.rejects(
    engine.generate('Stopped.', { voice: 'phonon:Harper', speed: 1 }),
    /stopped/u,
  );
});

await test('failed inference releases the model and subsequent generation can recover', async () => {
  const f = fixture({ failFirst: true });
  const engine = await loadPhonon(() => {}, 1, 'phonon:Harper', f.loader);
  await assert.rejects(
    engine.generate('A phrase.', { voice: 'phonon:Harper', speed: 1 }),
    /inference failed/u,
  );
  const audio = await engine.generate('Try again.', {
    voice: 'phonon:Harper',
    speed: 1,
  });
  assert.equal(f.loads.length, 2);
  assert.equal(audio.sampling_rate, 24000);
  assert.deepEqual(f.disposed, [0]);
  engine.dispose();
});

await test('incompatible model sample rates are rejected and disposed', async () => {
  const f = fixture({ sampleRate: 44100 });
  await assert.rejects(
    loadPhonon(() => {}, 1, 'phonon:Harper', f.loader),
    /unsupported audio format/u,
  );
  assert.deepEqual(f.disposed, [0]);
});
