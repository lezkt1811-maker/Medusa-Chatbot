// Runs the free Kokoro text-to-speech model off the main thread, so Medusa's
// face keeps animating smoothly while her voice is being generated.
// The model downloads once and is then cached by the browser
// (~310 MB for the fast GPU version, ~90 MB for the CPU version).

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

// Prefer the phone's GPU (WebGPU): many times faster than the CPU. Fall back to the CPU
// (multi-threaded when the page is cross-origin isolated) if the GPU path fails.
async function pickDevice() {
  try {
    if (self.navigator?.gpu && !self.__noGpu) {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) return { device: "webgpu", dtype: "fp32" }; // fp32 is the reliable choice on WebGPU
    }
  } catch {}
  return { device: "wasm", dtype: "q8" };
}

async function create(KokoroTTS, { device, dtype }) {
  const seen = {};
  const engine = await KokoroTTS.from_pretrained(MODEL_ID, {
    dtype,
    device,
    progress_callback: (p) => {
      if (p.status !== "progress" || !p.total) return;
      seen[p.file] = p;
      const files = Object.values(seen);
      const loaded = files.reduce((a, f) => a + (f.loaded || 0), 0);
      const total = files.reduce((a, f) => a + (f.total || 0), 0);
      if (total > 5e6) self.postMessage({ type: "progress", progress: Math.round((loaded / total) * 100) });
    },
  });
  // Warm-up: the first generation is slow (compiling, allocating), so do it now rather than
  // on her first real sentence. Also checks the output is real audio.
  const t0 = performance.now();
  const test = await engine.generate("Hello, mortal.", { voice: "af_bella" });
  let peak = 0;
  for (const v of test.audio) peak = Math.max(peak, Math.abs(v));
  if (!Number.isFinite(peak) || peak < 0.01) throw new Error(`${device} produced silent audio`);
  return { engine, warmupMs: Math.round(performance.now() - t0) };
}

function load() {
  loading ||= (async () => {
    let choice = { device: "wasm", dtype: "q8" };
    try {
      const { KokoroTTS } = await import(KOKORO_URL);
      choice = await pickDevice();
      let result;
      try {
        result = await create(KokoroTTS, choice);
      } catch (err) {
        if (choice.device !== "webgpu") throw err;
        console.warn("WebGPU voice failed, using CPU:", err);
        choice = { device: "wasm", dtype: "q8" };
        result = await create(KokoroTTS, choice);
      }
      tts = result.engine;
      self.postMessage({
        type: "ready",
        device: choice.device,
        threads: self.crossOriginIsolated ? navigator.hardwareConcurrency : 1,
        warmupMs: result.warmupMs,
      });
      pump();
    } catch (err) {
      self.postMessage({ type: "error", message: String(err?.message || err), isolated: self.crossOriginIsolated && choice.device === "wasm" });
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
