import { NEURAL_VOICES } from './text.ts';

export type VoiceOption = {
  voiceURI: string;
  name: string;
  lang: string;
  character?: string;
  engine?: string;
};

/** Only the published neural catalog can route to browser model inference. */
export function neuralVoiceRequestId(voiceURI: string) {
  return NEURAL_VOICES.some((voice) => voice.voiceURI === voiceURI)
    ? voiceURI.slice('neural:'.length)
    : null;
}

/** Device-installed voices are never included, even if labelled "neural". */
export function availableEnglishVoices(): VoiceOption[] {
  return [...NEURAL_VOICES];
}
