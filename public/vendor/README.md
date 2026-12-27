# Vendored files

`kokoro.web.js` is the browser build of [kokoro-js](https://github.com/hexgrad/kokoro) v1.2.1
(Apache-2.0), which bundles Transformers.js (Apache-2.0) and ONNX Runtime Web (MIT).

It is served from this site rather than a CDN because the multi-threaded voice engine starts its
helper threads from this file's own URL, and browsers only allow that for same-origin files.

One change was made to it: `globalThis.__voiceThreads`, if set, decides how many processor cores the voice
engine uses (it is set in `../kokoro-worker.js`). If you replace this file, make that change again.

`heart/` is Medusa's voice: Kokoro v1.0 (Apache-2.0) with its weights stored in 8 and 16 bits and most of
the silence around each line left out (`model.onnx`), and the "Heart" voice (`af_heart.bin`). Don't delete it.

`heart-quick/` is Medusa's voice now: "Heart v2g+" from [mesm-tts](https://huggingface.co/mesmertech/mesm-tts) (Apache-2.0),
revision `40a3b2aa25ac9f1eea64b7ecb1da39891590820e`, unchanged. Keep `LICENSE`, `LICENSES.md` and `NOTICE` with it: the licence
asks for that. `heart/` and `kokoro.web.js` are her earlier voice, used only by `../voicetest.html`.
