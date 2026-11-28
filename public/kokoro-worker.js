// Runs the free Kokoro text-to-speech model off the main thread, so Medusa's
// face keeps animating smoothly while her voice is being generated.
// The model (~90 MB) downloads once and is then cached by the browser.

// Served from this site (not a CDN) so its helper threads are allowed to start.
const KOKORO_URL = new URL("./vendor/kokoro.web.js", import.meta.url).href;
const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

let tts = null;
let loading = null;
let queue = [];
let busy = false;

self.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === "load") load();
  else if (msg.type === "speak") {
    queue.push(msg);
    pump();
  } else if (msg.type === "cancel") {
    queue = []; // drop anything not started yet
  }
};

function load() {
  loading ||= (async () => {
    try {
      const { KokoroTTS } = await import(KOKORO_URL);
      const seen = {};
      tts = await KokoroTTS.from_pretrained(MODEL_ID, {
        dtype: "q8",
        device: "wasm",
        progress_callback: (p) => {
          if (p.status !== "progress" || !p.total) return;
          seen[p.file] = p;
          const files = Object.values(seen);
          const loaded = files.reduce((a, f) => a + (f.loaded || 0), 0);
          const total = files.reduce((a, f) => a + (f.total || 0), 0);
          if (total > 5e6) self.postMessage({ type: "progress", progress: Math.round((loaded / total) * 100) });
        },
      });
      self.postMessage({ type: "ready", threads: self.crossOriginIsolated ? navigator.hardwareConcurrency : 1 });
      pump();
    } catch (err) {
      self.postMessage({ type: "error", message: String(err?.message || err), isolated: self.crossOriginIsolated });
    }
  })();
}

async function pump() {
  if (!tts || busy) return;
  const msg = queue.shift();
  if (!msg) return;
  busy = true;
  try {
    const audio = await tts.generate(msg.text, { voice: msg.voice, speed: msg.speed });
    const data = audio.audio;
    self.postMessage({ type: "audio", id: msg.id, data, sr: audio.sampling_rate }, [data.buffer]);
  } catch (err) {
    self.postMessage({ type: "audio-error", id: msg.id, message: String(err?.message || err) });
  }
  busy = false;
  pump();
}
