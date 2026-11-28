// Medusa's voice.
//  1. ElevenLabs (realistic human voice): through the local server (ELEVENLABS_API_KEY)
//     or, on static hosting, with the visitor's own ElevenLabs key.
//  2. Fallback: the best-sounding voice the browser has (prefers "Natural"/"Neural"/"Enhanced").
//
// speak(sentence, { onstart, onend, onlevel }) queues one sentence; sentences play in order.
// onlevel(0..1) reports loudness about 60×/s so her lips follow the actual sound.

const ELEVEN_KEY_STORE = "medusa.elevenKey";
const ELEVEN_VOICE_STORE = "medusa.elevenVoice";
export const DEFAULT_VOICE_ID = "XB0fDUnXU5powFXDhCwa"; // "Charlotte": sultry, mysterious
const ELEVEN_MODEL = "eleven_flash_v2_5"; // fast enough for a live call
const VOICE_SETTINGS = { stability: 0.45, similarity_boost: 0.8, style: 0.35, use_speaker_boost: true };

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
export const setVoiceId = (v) => store.set(ELEVEN_VOICE_STORE, (v || "").trim());

// ---------------- browser voice (fallback) ----------------
const synth = "speechSynthesis" in window ? window.speechSynthesis : null;
let browserVoice = null;
function pickBrowserVoice() {
  if (!synth) return;
  const voices = synth.getVoices().filter((v) => v.lang?.toLowerCase().startsWith("en"));
  // Most natural-sounding first. Edge's "Online (Natural)" voices and Apple's
  // Enhanced/Premium voices sound far more human than the classic ones.
  const prefs = [
    /(aria|jenny|sonia|libby|ava|emma).*natural/i,
    /natural/i,
    /neural/i,
    /(ava|zoe|serena|kate|samantha|allison|susan).*(premium|enhanced)/i,
    /(premium|enhanced)/i,
    /google uk english female/i,
    /google us english/i,
    /samantha/i,
    /female/i,
  ];
  for (const p of prefs) {
    const v = voices.find((x) => p.test(x.name));
    if (v) return (browserVoice = v);
  }
  browserVoice = voices.find((v) => v.lang.startsWith("en-GB")) || voices[0] || null;
}
if (synth) {
  pickBrowserVoice();
  synth.onvoiceschanged = pickBrowserVoice;
}

export class Voice {
  constructor() {
    this.queue = [];
    this.playing = null;
    this.live = new Set(); // keep utterances referenced (Chrome drops their events otherwise)
    this.mode = "browser"; // "eleven-server" | "eleven-direct" | "browser"
    this.ctx = null;
    this.analyser = null;
    this.levelBuf = null;
    this.onError = null;
  }

  get available() {
    return this.mode !== "browser" || !!synth;
  }
  get label() {
    return this.mode === "browser" ? (browserVoice ? `browser voice (${browserVoice.name})` : "no voice") : "ElevenLabs";
  }

  /** Decide which engine to use. serverTts: does the local server have an ElevenLabs key? */
  configure({ serverTts = false } = {}) {
    this.mode = serverTts ? "eleven-server" : getElevenKey() ? "eleven-direct" : "browser";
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
    if (this.mode === "browser" || !this.ctx) return this.speakBrowser(text, cb);
    const ctrl = new AbortController();
    const item = { text, cb, ctrl, audio: this.fetchEleven(text, ctrl.signal) };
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
    if (synth) synth.cancel();
    this.live.clear();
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
      if (item.ctrl.signal.aborted) return;
      // Fall back to the browser voice for the rest of this call.
      this.mode = "browser";
      this.onError?.(err);
      this.playing = null;
      this.speakBrowser(item.text, item.cb);
      // the browser voice queues itself; continue with the rest
      const rest = this.queue.splice(0);
      for (const r of rest) {
        r.ctrl.abort();
        this.speakBrowser(r.text, r.cb);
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

  // ---------------- browser speech ----------------
  speakBrowser(text, cb) {
    if (!synth) {
      cb.onstart?.();
      cb.onend?.();
      return;
    }
    const u = new SpeechSynthesisUtterance(text);
    if (browserVoice) u.voice = browserVoice;
    u.rate = 1;
    u.pitch = 1; // pitch shifting is what made it sound robotic
    this.live.add(u);
    let started = false;
    u.onstart = () => {
      started = true;
      cb.onstart?.();
    };
    u.onboundary = (e) => {
      if (e.name === "word" || e.name === undefined) cb.onword?.();
    };
    const finish = () => {
      if (!this.live.has(u)) return; // cancelled
      this.live.delete(u);
      if (!started) cb.onstart?.(); // never got to speak: still show the caption
      cb.onend?.();
    };
    u.onend = finish;
    u.onerror = finish;
    synth.speak(u);
  }
}
