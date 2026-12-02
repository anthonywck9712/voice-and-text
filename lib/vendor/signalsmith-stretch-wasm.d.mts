export interface StretchRuntime {
  HEAP8: Int8Array;
  _main(): void;
  _presetDefault(channels: number, sampleRate: number): void;
  _reset(): void;
  _inputLatency(): number;
  _outputLatency(): number;
  _setBuffers(channels: number, samples: number): number;
  _setTransposeSemitones(semitones: number, tonalityLimit: number): void;
  _setFormantSemitones(semitones: number, compensate: boolean): void;
  _setFormantBase(frequency: number): void;
  _seek(samples: number, playbackRate: number): void;
  _process(inputSamples: number, outputSamples: number): void;
}
export default function createStretchRuntime(): Promise<StretchRuntime>;
