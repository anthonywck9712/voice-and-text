# Browser architecture

`main.tsx` mounts the React application; Vite produces a static site. There are no application endpoints, session tokens, Azure credentials, or NAS dependencies in the browser edition.

## Speech lifecycle and latency

`lib/browser-voice.ts` owns one speech worker and one active inference job. It sends demand for one transferred PCM chunk at a time. `lib/voice.worker.ts` loads Phonon, Kokoro or Supertonic on demand; switching engines releases the previous worker to bound memory. A stopped job terminates inference, discards queued PCM and ignores stale job messages. Public model downloads may remain cached by the browser.

Kokoro uses its own pinned Transformers 3 runtime, shared with the package’s Tensor constructor through a Vite resolver. Whisper uses Transformers 4 independently. Copy each matching ONNX runtime using `scripts/prepare-assets.mjs`; mixing runtime binaries causes initialization failures. Single-thread WebAssembly avoids requiring cross-origin isolation headers on GitHub Pages.

`lib/voice-chunks.ts` retains source offsets through chunking and spoken punctuation. Dictation buffers a complete phrase before playback to avoid arbitrary gaps within it; each punctuation name has a 220 ms PCM prefix. One writing pause follows each final phrase segment. A zero-second pause still flushes each complete phrase promptly; it does not change dictation into ordinary reading. Spoken punctuation retains the original mark in the preceding model-input text for prosody, then names it separately after 220 ms of silence; source offsets always refer to the original passage. Normal reading starts with the first complete chunk. Downloads encode PCM and silence directly without waiting for audible playback.

`NeuralPlayer` resumes its AudioContext within the play gesture and schedules sources against the audio clock. Pause suspends that clock, including writing countdowns. Stop aborts the worker job, closes the audio context and releases sources. Browser background/auto-play rules still apply; keep the page visible when testing playback.

Download progress, initialization and generation are distinct UI states. A model error or stalled operation resets the worker so another attempt can succeed. Inference diagnostics contain only phase/error categories; model-loading diagnostics may include public asset/runtime errors. Neither may log passage text or audio. No background retries send user content or bill a provider.

## Neural voice quality and pace

Phonon 31m uses the official `phonon-tts` browser SDK with pinned Apache-2.0 model/voice snapshots. The catalogue includes ten ordinary US/UK voices; character voices are excluded. The SDK uses WebGPU when available, otherwise CPU WASM, including a non-relaxed SIMD build for Safari. No cross-origin isolation is required for single-thread fallback. Vite emits the nested SDK worker and its four WASM variants as same-origin static assets. Keep all emitted assets in the upload. Model-cache persistence varies by browser; do not assume Safari worker cache writes survive worker termination.

The pace control is bounded to 0.65–1.2. Kokoro receives the selected speed directly so it plans slower phoneme durations before generating audio. Supertonic likewise adjusts its latent duration; its documented native floor is 0.7. A request for 0.65 uses native 0.7 plus only the small residual waveform adjustment (`0.65 / 0.7`). Do not stretch their already slowed output a second time.

Phonon's native duration hints are too weak to provide the selected slow pace reliably, so it synthesizes at normal speed and uses speech-oriented waveform-similarity overlap-add (WSOLA). This preserves source waveform cycles rather than modifying spectral phases, with matched overlaps to reduce phasiness and repeated consonant attacks. Its output length is `round(inputSamples / speed)`. Natural speed bypasses processing completely, and changing pace does not reload the model. Native model timing can vary slightly from the selected rate. A numeric speed and pitch test does not establish perceived naturalness; listen to real passages as well.

Playback, previews and WAV exports use the same processing. The browser playback rate stays at 1. All pace adjustment happens before adding the fixed 220 ms punctuation lead-in, and the separate 0–30 second writing gaps remain exact.

Four Kokoro presets remain after reviewing the publisher's training-quality notes: Heart, Bella, Emma and Michael. These grades are selection evidence, not a guarantee of perceived naturalness. Supertonic uses ten denoising steps instead of five, following the publisher's quality guidance; this costs extra generation time. Voice previews use enough sentence context to assess phrasing.

## Suggested dictation phrases

Phrase suggestions run locally using the pinned Compromise English parser. Noun groups, verb groups and prepositions with their objects guide the boundaries; the selected word count is a soft preference. The algorithm keeps the original words and punctuation and changes only whitespace. Teachers can review and edit the line breaks before reading. This is a lightweight grammatical heuristic, not a full syntactic or meaning analysis, so ambiguous structures and unusual names can still need manual adjustment.

## Dictation context and pronunciation

`ReadingOptions` carries `sentenceContext` and `pronunciations` identically through playback and WAV creation. Both are dictation-only. The UI enables context only for Kokoro; it never changes the teacher's selected voice. Pronunciation rules are literal, case-insensitive whole-word/phrase substitutions in a separate spoken copy. They do not cascade, cross teacher line breaks, alter source offsets, or rewrite spoken punctuation labels. Limits are 30 entries, 80 source characters and 120 spoken characters per entry. Model chunk boundaries cannot cut through a replacement. Rules stay in component memory and are cleared by a page reload. Changing any option invalidates a previously prepared download.

Sentence planning treats teacher newlines as writing breaks and retains original UTF-16 source ranges. Sentence context uses the existing pinned Kokoro model; no separate alignment service or new credentials are involved. An in-memory ONNX output-descriptor patch exposes the graph's existing integer duration tensor without modifying its weights/operators or the cached original model. Normal and context generation share that model. The phoneme frontend prepares each segment, then a single neural inference sees the combined sentence, with soft comma cues at otherwise unmarked phrase boundaries. This preserves neural sentence-level context, not unrestricted lexical disambiguation across independently phonemized segments.

The audio splitter uses the model's duration frames and a narrow quiet-window search. It does not estimate timestamps from word counts. Returned audio parts are contiguous, lossless slices of the generated sentence; concatenating them before writing gaps recovers every original PCM sample. Unsafe or unavailable timing fails with a recoverable explanation rather than silently switching to guessed cuts. Spoken punctuation labels are synthesized separately and retain their 220 ms lead-in. Writing gaps remain exactly 0–30 seconds after each complete teacher phrase.

Context increases first-phrase latency and temporarily retains one sentence of PCM. Stop terminates the worker as before, and failed generation never produces a partial downloadable WAV. Unusually long sentences require editing or context disabled. Verify both context and normal playback after changing the pinned ONNX snapshot; graph-node identity and exact duration/sample-length checks are intentional compatibility guards.

## Transcription and files

Whisper runs in `lib/transcriber.worker.ts`. It uses the Transformers 4 Asyncify runtime (plain WASM on Safari), with basic graph optimization to avoid the pinned ONNX runtime’s incompatible quantized decoder fusion. The microphone is requested only after a recording action; stop, page exit and interruption release tracks. The UI handles denied/missing/busy microphones and preserves completed text after an error. Transcription is English-only and can make mistakes.

Document extraction uses local PDF/DOCX workers and renders plain text. Audio is decoded/resampled on the device. Shared files, source recordings, credentials and personal deployment history must never be added to the public repository.

## Deployment

All runtime asset paths use the build base. Test the `/voice-and-text/` project path, including PDF workers, transcription runtimes and audio capture worklets. Model URLs are HTTPS, pinned upstream references. Changes to GitHub Pages origin create a new permission/cache context.

The public release excludes the old NAS server/Compose files, private environment files, generated caches, personal school documents and deployment evidence. The old hosted version is a separate deployment; publishing this edition does not shut it down.

## Validation

Run `npm run typecheck`, `npm run test:browser` and `npm run build:pages`. Unit tests cover lifecycle cancellation/retry, bounded buffering, source coverage, punctuation timing, export sample rates, neural-only routing and model catalog identity. They use stubbed inference and do not establish actual voice quality. Complete the real browser, permissions, download, cache and recovery checklist in [GITHUB-PAGES.md](GITHUB-PAGES.md) before claiming those behaviors verified.

## Dependencies

The browser build excludes Node-only image-processing code inherited through the model libraries. Linux CI sets `ONNXRUNTIME_NODE_INSTALL_CUDA=skip` during `npm ci`: browser inference uses WASM/WebGPU and does not need the optional Node CUDA archive, whose old upstream download can return 404. The package audit currently flags the transitive Node `sharp` dependency; it is not bundled in the static site. Keep pinned dependencies and public model revisions under review when updating. See [third-party licences](THIRD_PARTY_NOTICES.md).
