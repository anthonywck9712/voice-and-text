# Voice & Text

[Open Voice & Text](https://voice-and-text.pages.dev/)

A free English voice studio that runs on the visitor’s device. Static hosting requires no application server, API key, Azure subscription, or visitor account.

- Neural voices only: ten Phonon American/British voices, four selected Kokoro alternatives, and ten Supertonic English presets.
- Native slow delivery where the voice supports it, with speech-oriented tempo adjustment for Phonon; separate writing pauses from 0 to 30 seconds.
- Grammar-aware phrase suggestions keep common noun, verb and prepositional groups together, with editable line breaks.
- Teacher dictation from pasted text, TXT, DOCX and selectable-text PDF, with editable phrase breaks, writing time and optional spoken punctuation.
- Optional sentence context with Kokoro voices: generates the sentence together, then places writing pauses using model sound timings and quiet joins.
- Pronunciation controls for words and names: enter a familiar spoken spelling, preview it, and keep the written passage unchanged.
- A 220 ms pause before spoken punctuation; writing pauses occur once per phrase.
- WAV creation and downloads, independent of live playback.
- English microphone/file transcription using Whisper in a browser worker.

Models download from pinned public Hugging Face URLs only when needed. The browser caches them where possible. Text, documents and recordings are processed locally. Network providers still receive ordinary requests for site/model files; the app has no analytics or speech API.

## Run locally

Use Node.js 22.18 or newer:

```sh
npm ci
npm run dev
```

Open the localhost address printed by Vite. For a production preview under the GitHub project path:

```sh
npm run build:pages
PAGES_BASE_PATH=/voice-and-text/ npm run preview
```

## Publish

The public Cloudflare address uses a separate Direct Upload deployment: build with `npm run build` (base `/`) and upload only `dist/client`. GitHub pushes do not update that Cloudflare deployment automatically. Never upload the whole development workspace.

The GitHub Actions workflow builds and publishes `dist/client` on pushes to `main`. Set **Settings → Pages → Source → GitHub Actions**. The project path is `/voice-and-text/`; change both the workflow and `build:pages` script if renaming the repository. No secrets are required.

See [the hosting and testing guide](GITHUB-PAGES.md), [developer notes](DEVELOPER.md), and [third-party notices](THIRD_PARTY_NOTICES.md).

## Before the first reading

The default Phonon model is about 65 MB; Kokoro’s quantized model is about 88 MB, plus runtime assets. Supertonic’s separate voice models are about 400 MB. The first download and initialization can take time; later readings can reuse cached files. CPU speed, memory, browser storage and background-tab restrictions affect performance. There is no guarantee of faster generation on older phones.

Supertonic voices are free under OpenRAIL-M, including use restrictions. Read the linked model licence in the app before selecting them. Generated voices are synthetic; disclose this when sharing Supertonic audio. Installed system voices are not offered. Every offered voice can create a WAV file.

The website needs HTTPS for microphone access (localhost is allowed for development). Refreshing or closing the page loses unsaved passages and transcripts; save audio and text before leaving.

## Dictation pronunciation and sentence context

In Dictation, open **Pronunciation controls**, enter a **Word or phrase in passage** and **Say it as**, then choose **Add pronunciation**. For example, `Siobhan` → `shi-vawn`. Preview each entry with the selected voice. Up to 30 whole-word/phrase rules apply to dictation playback and WAV downloads; rules do not cross teacher line breaks. They are ordinary spoken spellings, not IPA or SSML commands, and remain only for the current page session. A rule spanning a mark that is being announced needs separate word rules or punctuation reading off; the app explains the conflict instead of silently ignoring the pronunciation.

Choose Heart, Bella, Emma or Michael and enable **Preserve sentence context** to generate each sentence together. The writing pauses still follow your line breaks. The engine may add gentle phrase-boundary cues to its spoken input; it never adds written or announced punctuation. It checks model timings for a quiet cut and asks you to move a break or turn the option off if a safe join is unavailable. Very long sentences may exceed the model limit. Preparing the first phrase can take longer because its whole sentence is generated first. Pronunciation spelling still needs a listening check, especially for unfamiliar names.
