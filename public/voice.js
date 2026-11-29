// Medusa's voice. Only natural-sounding neural voices; never the browser's robotic voice.
//  1. ElevenLabs (optional): through the local server (ELEVENLABS_API_KEY) or the visitor's own key.
//  2. Kokoro (free, no key): an open-source neural voice that runs inside the browser.
//     Default voice "Heart": smooth and warm.
// If her voice is still downloading, she waits for it. If it can't load at all, she shows
// captions instead of speaking.
//
// speak(sentence, { onstart, onend, onlevel }) queues one sentence; sentences play in order.
// onlevel(0..1) reports loudness about 60×/s so her lips follow the actual sound.

const ELEVEN_KEY_STORE = "medusa.elevenKey";
const ELEVEN_VOICE_STORE = "medusa.elevenVoice";
export const DEFAULT_VOICE_ID = "XB0fDUnXU5powFXDhCwa"; // "Charlotte": sultry, mysterious
const ELEVEN_MODEL = "eleven_flash_v2_5"; // fast enough for a live call
const VOICE_SETTINGS = { stability: 0.5, similarity_boost: 0.8, style: 0.3, use_speaker_boost: true };

let memory = {};
const store = {
  get: (k) => {
    try {
      return localStorage.getItem(k) ?? memory[k] ?? "";
    } catch {
      return memory[k] ?? "";
    }
  },
  set: (k, v) => {
    memory[k] = v;
    try {
      v ? localStorage.setItem(k, v) : localStorage.removeItem(k);
    } catch {}
  },
};
export const getElevenKey = () => store.get(ELEVEN_KEY_STORE);
export const setElevenKey = (v) => store.set(ELEVEN_KEY_STORE, (v || "").trim());
export const getVoiceId = () => store.get(ELEVEN_VOICE_STORE) || DEFAULT_VOICE_ID;
// Instant (ElevenLabs) voices: smooth, feminine picks from the default voice library.
export const ELEVEN_VOICES = [
  { id: "XB0fDUnXU5powFXDhCwa", label: "Charlotte (sultry, seductive)" },
  { id: "EXAVITQu4vr4xnSDxMaL", label: "Sarah (soft, smooth)" },
  { id: "pFZP5JQG7iQjIQuC4Bku", label: "Lily (velvety, British)" },
  { id: "cgSgspJ2msm6clMCkdW9", label: "Jessica (playful, sassy)" },
];
export const setVoiceId = (v) => store.set(ELEVEN_VOICE_STORE, (v || "").trim());

// ---------------- Kokoro (free, in-browser) ----------------
export const KOKORO_VOICES = [
  { id: "af_heart", label: "Heart ❤️ (smooth, warm)" },
  { id: "af_bella", label: "Bella 🔥 (sultry)" },
  { id: "af_nicole", label: "Nicole 🎧 (soft whisper)" },
  { id: "bf_emma", label: "Emma (British, elegant)" },
];
const KOKORO_VOICE_STORE = "medusa.kokoroVoice2"; // new key so everyone starts on the smooth default
export const getKokoroVoice = () => store.get(KOKORO_VOICE_STORE) || "af_heart";
export const setKokoroVoice = (v) => store.set(KOKORO_VOICE_STORE, v);
const KOKORO_SPEED = 1.0;

class KokoroClient {
  constructor() {
    this.worker = null;
    this.ready = false;
    this.failed = false;
    this.pending = new Map();
    this.nextId = 1;
    this.onstatus = null; // ({ type: "progress"|"ready"|"error", progress?, message? })
    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.readyPromise.catch(() => {});
  }
  load() {
    if (this.worker || this.failed) return;
    try {
      this.worker = new Worker(new URL("./kokoro-worker.js", import.meta.url), { type: "module" });
    } catch (err) {
      this.fail(String(err));
      return;
    }
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === "ready") {
        this.ready = true;
        this.resolveReady();
        this.onstatus?.(m);
      } else if (m.type === "progress" || m.type === "upgraded" || m.type === "upgrade-skipped") {
        this.onstatus?.(m);
      } else if (m.type === "error") {
        this.fail(m.message, m);
      } else if (m.type === "audio" || m.type === "audio-error") {
        const p = this.pending.get(m.id);
        if (!p) return; // cancelled
        this.pending.delete(m.id);
        m.type === "audio" ? p.resolve(m) : p.reject(new Error(m.message));
      }
    };
    this.worker.onerror = (e) => this.fail(e.message || "voice worker failed");
    // The big GPU model downloads in the background unless the visitor asked to save data.
    this.worker.postMessage({ type: "load", allowGpu: !navigator.connection?.saveData });
  }
  fail(message, extra = {}) {
    this.failed = true;
    this.ready = false;
    this.rejectReady(new Error(message));
    this.onstatus?.({ ...extra, type: "error", message });
  }
  /** Resolves when the voice is ready (waits while it downloads). */
  whenReady() {
    this.load();
    return this.readyPromise;
  }
  generate(text) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type: "speak", id, text, voice: getKokoroVoice(), speed: KOKORO_SPEED });
    });
  }
  cancel() {
    this.worker?.postMessage({ type: "cancel" });
    for (const p of this.pending.values()) p.reject(new DOMException("aborted", "AbortError"));
    this.pending.clear();
  }
}

export class Voice {
  constructor() {
    this.queue = [];
    this.playing = null;
    this.mode = "kokoro"; // "eleven-server" | "eleven-direct" | "kokoro"
    this.ctx = null;
    this.analyser = null;
    this.levelBuf = null;
    this.onError = null;
    this.timers = new Set();
    this.kokoro = new KokoroClient();
  }

  /** Start downloading the free voice in the background. onstatus gets progress/ready/error. */
  preload(onstatus) {
    this.kokoro.onstatus = onstatus;
    this.kokoro.load();
  }

  get ready() {
    return this.mode !== "kokoro" || this.kokoro.ready;
  }

  /** Decide which engine to use. serverTts: does the local server have an ElevenLabs key? */
  configure({ serverTts = false } = {}) {
    this.mode = serverTts ? "eleven-server" : getElevenKey() ? "eleven-direct" : "kokoro";
  }

  /** Must be called from a click/tap so audio is allowed to play. */
  unlock() {
    try {
      this.ctx ||= new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === "suspended") this.ctx.resume();
      if (!this.analyser) {
        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 1024;
        this.analyser.connect(this.ctx.destination);
        this.levelBuf = new Uint8Array(this.analyser.fftSize);
      }
    } catch {
      /* no WebAudio */
    }
    return this.ctx;
  }

  speak(text, cb = {}) {
    text = text.trim();
    if (!text) return;
    if (!this.ctx || (this.mode === "kokoro" && this.kokoro.failed)) return this.showOnly(text, cb);
    const engine = this.mode === "kokoro" ? "kokoro" : "eleven";
    const ctrl = new AbortController();
    const audio = engine === "eleven" ? this.fetchEleven(text, ctrl.signal) : this.kokoroAudio(text);
    const item = { text, cb, ctrl, engine, audio };
    item.audio.catch(() => {}); // handled when it's this item's turn
    this.queue.push(item);
    if (!this.playing) this.playNext();
  }

  cancel() {
    for (const item of this.queue) item.ctrl.abort();
    this.queue = [];
    if (this.playing) {
      this.playing.ctrl.abort();
      try {
        this.playing.source?.stop();
      } catch {}
      this.playing = null;
    }
    cancelAnimationFrame(this.levelRaf);
    this.kokoro.cancel();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  /** No voice available: show the words as a caption for about as long as speaking would take. */
  showOnly(text, cb) {
    cb.onstart?.();
    const t = setTimeout(() => {
      this.timers.delete(t);
      cb.onend?.();
    }, Math.min(6000, 600 + text.length * 55));
    this.timers.add(t);
  }

  // ---------------- Kokoro ----------------
  async kokoroAudio(text) {
    await this.kokoro.whenReady(); // waits while the voice downloads
    const { data, sr } = await this.kokoro.generate(text);
    const buffer = this.ctx.createBuffer(1, data.length, sr);
    buffer.copyToChannel(data, 0);
    return buffer;
  }

  // ---------------- ElevenLabs ----------------
  async fetchEleven(text, signal) {
    const voiceId = getVoiceId();
    let res;
    if (this.mode === "eleven-server") {
      res = await fetch("api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, voiceId }),
        signal,
      });
    } else {
      res = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "xi-api-key": getElevenKey(), Accept: "audio/mpeg" },
          body: JSON.stringify({ text, model_id: ELEVEN_MODEL, voice_settings: VOICE_SETTINGS }),
          signal,
        },
      );
    }
    if (!res.ok) {
      const err = new Error(
        res.status === 401 ? "ElevenLabs rejected the key" : res.status === 404 ? "ElevenLabs voice not found" : `ElevenLabs error ${res.status}`,
      );
      err.status = res.status;
      throw err;
    }
    const bytes = await res.arrayBuffer();
    return await this.ctx.decodeAudioData(bytes);
  }

  async playNext() {
    const item = this.queue.shift();
    if (!item) {
      this.playing = null;
      return;
    }
    this.playing = item;
    let buffer;
    try {
      buffer = await item.audio;
    } catch (err) {
      if (item.ctrl.signal.aborted || err?.name === "AbortError") return;
      this.onError?.(err);
      this.playing = null;
      const rest = [item, ...this.queue.splice(0)];
      for (const r of rest) r.ctrl.abort();
      if (item.engine === "eleven") {
        // ElevenLabs failed: switch to the free Kokoro voice for the rest of the call
        this.mode = "kokoro";
        for (const r of rest) this.speak(r.text, r.cb);
      } else {
        // the free voice failed to load: captions only (never a robotic voice)
        for (const r of rest) this.showOnly(r.text, r.cb);
      }
      return;
    }
    if (item.ctrl.signal.aborted || this.playing !== item) return;

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    item.source = source;
    source.onended = () => {
      cancelAnimationFrame(this.levelRaf);
      item.cb.onlevel?.(0);
      if (this.playing !== item) return; // cancelled
      item.cb.onend?.();
      this.playNext();
    };
    item.cb.onstart?.();
    source.start();
    this.trackLevel(item);
  }

  trackLevel(item) {
    const tick = () => {
      if (this.playing !== item) return;
      this.analyser.getByteTimeDomainData(this.levelBuf);
      let sum = 0;
      for (let i = 0; i < this.levelBuf.length; i++) {
        const v = (this.levelBuf[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / this.levelBuf.length);
      item.cb.onlevel?.(Math.min(1, rms * 4.5));
      this.levelRaf = requestAnimationFrame(tick);
    };
    tick();
  }
}
