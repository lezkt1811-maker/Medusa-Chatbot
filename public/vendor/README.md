# Vendored files

`kokoro.web.js` is the browser build of [kokoro-js](https://github.com/hexgrad/kokoro) v1.2.1
(Apache-2.0), which bundles Transformers.js (Apache-2.0) and ONNX Runtime Web (MIT).

It is served from this site rather than a CDN because the multi-threaded voice engine starts its
helper threads from this file's own URL, and browsers only allow that for same-origin files.

One change was made to it: `globalThis.__voiceThreads`, if set, decides how many processor cores the voice
engine uses (it is set in `../kokoro-worker.js`). If you replace this file, make that change again.

`heart/` is Medusa's voice: Kokoro v1.0 (Apache-2.0) with its weights stored in 8 and 16 bits and most of
the silence around each line left out (`model.onnx`), and the "Heart" voice (`af_heart.bin`). Don't delete it.
