// Public Apache-2.0 model and catalogue from Gradium. Pinned independently so
// cached weights and voice identities cannot change between readings.
// https://huggingface.co/gradium/phonon-31m-en
// https://huggingface.co/gradium/phonon-voices
export const PHONON_MODEL_REVISION = '92741c5b07d085ff840e26fea8ce43110b87852f';
export const PHONON_VOICES_REVISION =
  '0ee17205f254b5abc43b266c8a0f215565c352f7';
export const PHONON_MODEL_URL = `https://huggingface.co/gradium/phonon-31m-en/resolve/${PHONON_MODEL_REVISION}`;
export const PHONON_VOICES_URL = `https://huggingface.co/gradium/phonon-voices/resolve/${PHONON_VOICES_REVISION}/voices`;
export const PHONON_DOWNLOAD_BYTES = 64_512_352;
export const PHONON_SAMPLE_RATE = 24_000;
export const PHONON_MIN_SPEED = 0.8;
export const PHONON_MAX_SPEED = 1.2;

// A small reading-focused selection from the official English catalogue.
// Names, IDs, gender and regional accents are publisher metadata. Character
// voices and accents not documented by the publisher are intentionally absent.
export const PHONON_PRESETS = [
  {
    id: 'Zoey',
    file: 'NbpkqMVS3CJeq2j8',
    lang: 'en-US',
    character: 'Female · bright and conversational',
  },
  {
    id: 'Harper',
    file: '4SZHfMpw-p46Ywgs',
    lang: 'en-US',
    character: 'Female · confident and friendly',
  },
  {
    id: 'Hadley',
    file: 'bXwrkHhURL1VFJdG',
    lang: 'en-US',
    character: 'Female · steady and clear',
  },
  {
    id: 'Preston',
    file: 'qIxlZ7Ei8KvWlyQH',
    lang: 'en-US',
    character: 'Male · focused and articulate',
  },
  {
    id: 'Miles',
    file: 'd9XCyhjo4JhkHF1d',
    lang: 'en-US',
    character: 'Male · resonant and expressive',
  },
  {
    id: 'Maeve',
    file: '6PWnV0Nq4wu7RVBT',
    lang: 'en-GB',
    character: 'Female · attentive and upbeat',
  },
  {
    id: 'Bryony',
    file: 'gfP44RlHwr2kEwk7',
    lang: 'en-GB',
    character: 'Female · rich and relaxed',
  },
  {
    id: 'Spencer',
    file: 'JOW0vchyswkQUMDS',
    lang: 'en-GB',
    character: 'Male · patient and clear',
  },
  {
    id: 'Edwin',
    file: 'zUCxzrOrugTSis03',
    lang: 'en-GB',
    character: 'Male · firm and articulate',
  },
  {
    id: 'Hugh',
    file: 'YyKcxPG7iIgS3jsK',
    lang: 'en-GB',
    character: 'Male · soft and attentive',
  },
] as const;
export type PhononVoice = (typeof PHONON_PRESETS)[number]['id'];
export const PHONON_VOICES = PHONON_PRESETS.map((voice) => ({
  voiceURI: `neural:phonon:${voice.id}`,
  name: voice.id,
  lang: voice.lang,
  character: voice.character,
  engine: 'Phonon',
}));

export function phononVoiceId(value: string): PhononVoice {
  const id = value.replace(/^neural:/u, '').replace(/^phonon:/u, '');
  if (!PHONON_PRESETS.some((voice) => voice.id === id)) {
    throw new Error('Choose one of the available Phonon voices.');
  }
  return id as PhononVoice;
}

export function phononVoiceUrl(value: string) {
  const id = phononVoiceId(value);
  const preset = PHONON_PRESETS.find((voice) => voice.id === id)!;
  return `${PHONON_VOICES_URL}/${preset.file}.safetensors`;
}

export function phononDurationDelta(speed: number) {
  if (
    !Number.isFinite(speed) ||
    speed < PHONON_MIN_SPEED ||
    speed > PHONON_MAX_SPEED
  ) {
    throw new Error('Choose a Phonon speaking speed between 0.8× and 1.2×.');
  }
  // Native conditioning changes delivery without resampling or changing pitch.
  // The model treats this as guidance, not an exact duration guarantee. Gradium
  // recommends small deltas; this range stays between -0.167 and +0.25.
  return Math.round((1 / speed - 1) * 1000) / 1000;
}

export const PHONON_MODEL_SPEC = {
  weights: { q8: `${PHONON_MODEL_URL}/model.q8.gguf` },
  tokenizer: `${PHONON_MODEL_URL}/tokenizer.json`,
  config: `${PHONON_MODEL_URL}/config.json`,
  voices: Object.fromEntries(
    PHONON_PRESETS.map((voice) => [voice.id, phononVoiceUrl(voice.id)]),
  ),
  defaultVoice: 'Zoey',
};
