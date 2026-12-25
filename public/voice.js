// Medusa's voice: "Luna", the same one Lilith has. It's made by her own server (Cloudflare's free
// allowance), so the phone only plays it and she answers fast.
// When the day's free amount is used up, new calls use "Nocturne", the same spare voice Lilith has,
// made on the visitor's own device by kokoro-worker.js (slower). A call keeps the voice it started
// with: if a sentence fails, it's shown as a caption and she carries on in the same voice.
// There are no other voices to choose from.
//
// speak(sentence, { onstart, onend, onlevel, onprogress }) queues one sentence; sentences play in order.
// onlevel(0..1, { wide, round }) reports mouth shapes about 60×/s so her lips follow the sound.

import { sayable } from "./say.js";
import { makeTrack } from "./lips.js";

const CLOUD_KEY_STORE = "medusa.groqKey";
const CLOUD_MAX_CHARS = 195; // longer sentences are sent in pieces, so she starts sooner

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
export const getCloudKey = () => store.get(CLOUD_KEY_STORE);
export const setCloudKey = (v) => store.set(CLOUD_KEY_STORE, (v || "").trim());
const PACE = 1.14;
// (The names below start with "lilith" because both of them live at the same address: what one learns
// about this device, the other knows too.)
// Which version of her voice this device uses: "" the ordinary one, "gpu" the graphics chip (it has
// proved itself here), "q8" the standard small one. See kokoro-worker.js.
// If the page died while the graphics chip was in use or being tried, don't try it again.
const ENGINE = "lilith.engine";
const NO_GPU = "lilith.noGpu";
if (store.get("lilith.gpuTrying")) {
  store.set("lilith.gpuTrying", "");
  store.set(NO_GPU, "1");
  if (store.get(ENGINE) === "gpu") store.set(ENGINE, "");
}

// ---------------- the engine (runs in kokoro-worker.js) ----------------
const TRIAL_MS = 60000; // the graphics chip gets this long to prove itself
/** How long a line may take before that version of her voice counts as stuck. */
const patience = (engine, text) => (engine === "gpu" ? 6000 : 12000) + text.length * (engine === "gpu" ? 30 : 160);

class KokoroClient {
  constructor() {
    this.made = new Map(); // sentences prepared ahead of time
    this.done = new Set(); // the ones that are finished
    this.busy = false; // a call is on
    this.worker = null;
    this.engine = "";
    this.ready = false;
    this.failed = false;
    this.pending = new Map(); // lines being made, oldest first: id -> { text, speed, resolve, reject }
    this.nextId = 1;
    this.onstatus = null; // ({ type: "progress"|"ready"|"faster"|"rescue"|"error", progress?, message? })
    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.readyPromise.catch(() => {});
  }
  makeWorker() {
    return new Worker(new URL("./kokoro-worker.js" + new URL(import.meta.url).search, import.meta.url), { type: "module" });
  }
  /** Downloads her voice and gets it ready. */
  load() {
    if (!this.worker && !this.failed) this.start(store.get(ENGINE) || "cpu");
  }
  start(engine) {
    this.engine = engine;
    this.ready = false;
    if (engine === "gpu") store.set("lilith.gpuTrying", "1");
    try {
      this.use(this.makeWorker());
    } catch (err) {
      return this.fail(String(err));
    }
    this.worker.postMessage({ type: "load", engine });
    if (engine === "gpu") this.starting = setTimeout(() => this.rescue("took too long to start"), TRIAL_MS);
  }
  use(worker) {
    this.worker = worker;
    worker.onmessage = (e) => worker === this.worker && this.hear(e.data);
    worker.onerror = (e) => worker === this.worker && this.rescue(e.message || "voice worker failed");
  }
  hear(m) {
    if (m.type === "ready") {
      clearTimeout(this.starting);
      this.ready = true;
      store.set("lilith.gpuTrying", "");
      store.set("lilith.voiceSaved", "1");
      this.resolveReady();
      this.resend();
      this.onstatus?.(m);
      if (m.engine === "cpu") this.tryFaster(m);
    } else if (m.type === "progress") this.onstatus?.(m);
    else if (m.type === "error") this.rescue(m.message, m);
    else if (m.type === "audio-error") this.pending.has(m.id) && this.rescue(m.message);
    else if (m.type === "audio") {
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      this.watch();
      if (!p) return; // cancelled
      if (!this.pending.size) this.onbusy?.(false);
      p.resolve(m);
      this.settle();
    }
  }
  /** Gives up on a version of her voice that is stuck or broken, and says the same lines with the next one. */
  rescue(why, extra = {}) {
    clearTimeout(this.starting);
    clearTimeout(this.stuck);
    console.warn(`voice: ${this.engine} version stopped (${why})`);
    store.set("lilith.gpuTrying", "");
    this.worker?.terminate();
    const next = { gpu: "cpu", cpu: "q8" }[this.engine];
    if (this.engine === "gpu") store.set(NO_GPU, "1");
    if (!next) return this.fail(why, extra);
    store.set(ENGINE, next === "cpu" ? "" : next);
    this.trial?.terminate();
    this.trial = null;
    this.onstatus?.({ type: "rescue", message: why });
    this.start(next);
  }
  /** Tries the graphics chip on the side, where it can't get in her way. */
  tryFaster({ shape, warmupMs }) {
    const small = navigator.deviceMemory && navigator.deviceMemory < 4; // not enough room for both versions
    if (this.trial || !navigator.gpu || small || !shape || store.get(NO_GPU)) return;
    if (this.inCall?.()) return void (this.laterTrial = { shape, warmupMs }); // not while she's talking to someone
    store.set("lilith.gpuTrying", "1");
    const trial = (this.trial = this.makeWorker());
    const done = (why) => {
      clearTimeout(timer);
      store.set("lilith.gpuTrying", "");
      if (!why) return;
      store.set(NO_GPU, "1");
      trial.terminate();
      if (this.trial === trial) this.trial = null;
      console.info("graphics chip not used:", why);
    };
    const timer = setTimeout(() => done("took too long"), TRIAL_MS);
    trial.onerror = (e) => done(e.message || "failed");
    trial.onmessage = ({ data: m }) => {
      if (m.type === "error") done(m.message);
      else if (m.type === "ready") {
        done();
        this.better = { worker: trial, ms: m.warmupMs };
        this.settle();
      }
    };
    trial.postMessage({ type: "load", engine: "gpu", like: { shape, ms: warmupMs } });
  }
  /** Between lines: move over to the faster version, if it passed. */
  settle() {
    if (!this.better || this.pending.size) return;
    this.worker.terminate();
    this.engine = "gpu";
    this.use(this.better.worker);
    store.set(ENGINE, "gpu");
    this.onstatus?.({ type: "faster", warmupMs: this.better.ms });
    this.better = this.trial = null;
  }
  callEnded() {
    const t = this.laterTrial;
    this.laterTrial = null;
    if (t && this.engine === "cpu" && this.ready) this.tryFaster(t);
  }
  fail(message, extra = {}) {
    this.failed = true;
    this.ready = false;
    this.rejectReady(new Error(message));
    for (const p of this.pending.values()) p.reject(new Error(message));
    this.pending.clear();
    this.onbusy?.(false);
    this.onstatus?.({ ...extra, type: "error", message });
  }
  /** Resolves when the voice is ready (waits while it downloads). */
  whenReady() {
    this.load();
    return this.readyPromise;
  }
  /** Makes these sentences ahead of time, so they can be said the moment they're needed. */
  async prepare(sentences) {
    await this.whenReady();
    for (const text of sentences) {
      if (this.busy) return; // a call is on: her real words come first
      if (this.made.has(text)) continue;
      const job = this.generate(text); // shared if she needs it before it's finished
      this.made.set(text, job);
      await job.then(() => this.done.add(text)).catch(() => this.made.delete(text));
    }
  }
  generate(text, speed = PACE) {
    if (this.made.has(text)) return this.made.get(text);
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { text, speed, resolve, reject });
      this.onbusy?.(true);
      if (!this.ready) return; // sent when this version is ready
      this.worker.postMessage({ type: "speak", id, text, speed });
      if (this.pending.size === 1) this.watch();
    });
  }
  resend() {
    for (const [id, { text, speed }] of this.pending) this.worker.postMessage({ type: "speak", id, text, speed });
    this.watch();
  }
  /** Watches the line being made now. */
  watch() {
    clearTimeout(this.stuck);
    const [line] = this.pending.values();
    if (line && this.ready) this.stuck = setTimeout(() => this.rescue("a line never came"), patience(this.engine, line.text));
  }
  /** The speech sounds in a sentence, for her lips when her server makes the sound. Needs no voice download. */
  phonemes(text) {
    try {
      this.speller ||= Object.assign(this.makeWorker(), { waiting: new Map() });
      const { speller } = this;
      speller.onmessage = ({ data: m }) => speller.waiting.get(m.id)?.(m.phonemes || "");
      return new Promise((resolve) => {
        const id = this.nextId++;
        speller.waiting.set(id, (p) => (speller.waiting.delete(id), resolve(p)));
        speller.postMessage({ type: "phonemes", id, text });
      });
    } catch {
      return Promise.resolve("");
    }
  }
  cancel() {
    clearTimeout(this.stuck);
    this.worker?.postMessage({ type: "cancel" });
    for (const p of this.pending.values()) p.reject(new DOMException("aborted", "AbortError"));
    this.pending.clear();
    this.onbusy?.(false);
  }
}

export class Voice {
  constructor() {
    this.queue = [];
    this.playing = null;
    this.mode = "kokoro"; // "cloud-server" | "kokoro"
    this.ctx = null;
    this.analyser = null;
    this.levelBuf = null;
    this.onError = null;
    this.timers = new Set();
    this.lines = new Map(); // text -> sound of a line fetched ahead of time (null until it arrives)
    this.kokoro = new KokoroClient();
    this.kokoro.inCall = () => this.kokoro.busy;
  }

  /** Start downloading the free voice in the background. onstatus gets progress/ready/error. */
  preload(onstatus) {
    this.kokoro.onstatus = onstatus;
    this.kokoro.load();
  }

  /** Get the free voice's opening lines ready before the call starts. */
  prepare(sentences) {
    this.kokoro.prepare(sentences.map((s) => sayable(s.trim()))).catch(() => {});
  }

  /** Fetches the server voice's fixed lines ahead of time. */
  fetchLines(sentences, url) {
    for (const text of sentences.map((s) => sayable(s.trim()))) {
      if (this.lines.has(text)) continue;
      this.lines.set(text, null);
      fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) })
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.status))))
        .then((sound) => this.lines.set(text, sound))
        .catch(() => this.lines.delete(text)); // she'll ask again when she needs it
    }
  }

  /** True if this line is already made and can be said instantly. */
  isPrepared(sentence) {
    if (this.mode === "cloud-server") return !!this.lines.get(sayable(sentence.trim()));
    return this.kokoro.done.has(sayable(sentence.trim()));
  }
  set inCall(on) {
    this.kokoro.busy = on;
    if (!on) this.kokoro.callEnded();
  }

  /** True while a sentence can actually be heard. */
  get sounding() {
    return !!this.playing?.startedAt;
  }

  get ready() {
    return this.mode !== "kokoro" || this.kokoro.ready;
  }

  /** Decide which engine to use for the whole call: the server's, or the one made on this device. */
  configure({ serverTts = false, ttsUrl = "api/tts" } = {}) {
    this.ttsUrl = ttsUrl;
    this.mode = serverTts ? "cloud-server" : "kokoro";
  }

  /** Must be called from a click/tap so audio is allowed to play. */
  unlock() {
    try {
      this.ctx ||= new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === "suspended") this.ctx.resume();
      if (!this.analyser) {
        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 1024;
        this.analyser.smoothingTimeConstant = 0.3; // react to each syllable
        this.analyser.connect(this.ctx.destination);
        this.levelBuf = new Uint8Array(this.analyser.fftSize);
      }
    } catch {
      /* no WebAudio */
    }
    return this.ctx;
  }

  speak(text, cb = {}) {
    text = sayable(text.trim()); // says Ophiuchus, 1989 and 13-sign properly
    if (!text) return;
    if (!this.ctx || (this.mode === "kokoro" && this.kokoro.failed)) return this.showOnly(text, cb);
    const engine = this.mode === "kokoro" ? "kokoro" : "cloud";
    if (engine === "cloud" && text.length > CLOUD_MAX_CHARS) return this.speakParts(text, cb);
    const ctrl = new AbortController();
    const audio = engine === "cloud" ? this.cloudAudio(text, ctrl.signal) : this.kokoroAudio(text);
    const item = { text, cb, ctrl, engine, audio };
    // Lip-sync is worked out before the sentence plays. If it's late or fails, her mouth follows
    // the tone of her voice instead, and she's never held up for it.
    const sounds = engine === "cloud" ? this.kokoro.phonemes(text).catch(() => "") : null;
    item.ready = audio.then(async (buffer) => {
      const ipa = buffer.phonemes ?? (await Promise.race([sounds, new Promise((r) => setTimeout(r, 350, ""))]));
      try {
        item.track = ipa ? makeTrack(ipa, buffer) : null;
      } catch (err) {
        console.warn("lip-sync:", err);
      }
      return buffer;
    });
    item.ready.catch(() => {});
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
    for (const t of this.timers) clearTimeout(t); // (also stops intervals)
    this.timers.clear();
  }

  /** Split long text into pieces the cloud voice accepts, at natural breaks. */
  speakParts(text, cb) {
    const parts = [];
    let rest = text;
    while (rest.length > CLOUD_MAX_CHARS) {
      const window = rest.slice(0, CLOUD_MAX_CHARS);
      const cut = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf(" — "));
      const at = cut > 60 ? cut + 1 : window.lastIndexOf(" ");
      parts.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) parts.push(rest);
    const total = parts.reduce((n, p) => n + p.length, 0);
    let before = 0;
    parts.forEach((part, i) => {
      const from = before / total;
      const share = part.length / total;
      before += part.length;
      this.speak(part, {
        onprogress: (p) => cb.onprogress?.(from + p * share),
        onstart: i === 0 ? cb.onstart : undefined,
        onend: i === parts.length - 1 ? cb.onend : undefined,
        onlevel: cb.onlevel,
      });
    });
  }

  /** No voice available: show the words as a caption for about as long as speaking would take. */
  showOnly(text, cb) {
    cb.onstart?.();
    const ms = 600 + text.length * 55;
    const t0 = performance.now();
    const tick = setInterval(() => {
      const t = (performance.now() - t0) / 1000;
      cb.onprogress?.(Math.min(1, (t * 1000) / ms));
      // she mouths the words silently
      cb.onlevel?.(0.75 * Math.abs(Math.sin(t * 11)) * (0.45 + 0.55 * Math.abs(Math.sin(t * 3.7 + 1))), {
        wide: 0.5 + 0.5 * Math.sin(t * 5.3),
        round: Math.max(0, Math.sin(t * 3.1)),
      });
    }, 50);
    const t = setTimeout(() => {
      clearInterval(tick);
      this.timers.delete(tick);
      this.timers.delete(t);
      cb.onlevel?.(0);
      cb.onend?.();
    }, ms);
    this.timers.add(t).add(tick);
  }

  // ---------------- The spare voice ----------------
  /** Every line comes with about a second of silence around it. Cut it, so she starts and answers sooner. */
  trimmed(data, rate) {
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v));
    let from = 0;
    let to = data.length - 1;
    while (from < to && Math.abs(data[from]) < peak * 0.03) from++;
    while (to > from && Math.abs(data[to]) < peak * 0.02) to--;
    from = Math.max(0, from - Math.round(rate * 0.04));
    to = Math.min(data.length, to + Math.round(rate * 0.09));
    const buffer = this.ctx.createBuffer(1, Math.max(1, to - from), rate);
    buffer.copyToChannel(data.subarray(from, to), 0);
    return buffer;
  }

  async kokoroAudio(text) {
    await this.kokoro.whenReady(); // waits while the voice downloads
    const { data, sr, phonemes } = await this.kokoro.generate(text);
    const buffer = this.trimmed(data, sr);
    buffer.phonemes = phonemes || "";
    return buffer;
  }

  // ---------------- The fast voice ----------------
  /** One more try after a hiccup, so a bad moment on the network doesn't cost her a sentence. */
  async cloudAudio(text, signal) {
    try {
      return await this.fetchCloud(text, signal);
    } catch (err) {
      if (signal.aborted || err.usedUp) throw err;
      await new Promise((r) => setTimeout(r, 350));
      if (signal.aborted) throw err;
      return this.fetchCloud(text, signal);
    }
  }
  async fetchCloud(text, signal) {
    const line = this.lines.get(text);
    if (line) return this.ctx.decodeAudioData(line.slice(0)); // decoding empties the copy it's given
    let res;
    try {
      res = await fetch(this.ttsUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }), signal });
    } catch (err) {
      if (signal.aborted) throw err;
      const e = new Error("Couldn't reach her voice");
      e.status = 0;
      throw e;
    }
    if (!res.ok) {
      let detail = "";
      try {
        detail = (await res.json())?.error?.message || "";
      } catch {}
      const e = new Error("Her voice needs a moment");
      e.status = res.status;
      e.usedUp = /used up/i.test(detail); // today's free amount is gone
      throw e;
    }
    return await this.ctx.decodeAudioData(await res.arrayBuffer());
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
      buffer = await item.ready;
    } catch (err) {
      if (item.ctrl.signal.aborted || err?.name === "AbortError") return;
      this.onError?.(err);
      if (this.playing !== item) return;
      // Never a different voice in the middle of a call: this sentence becomes a caption, and
      // the next one is tried in the same voice again.
      item.startedAt = -1;
      this.showOnly(item.text, {
        ...item.cb,
        onend: () => {
          if (this.playing !== item) return;
          item.cb.onend?.();
          this.playNext();
        },
      });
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
    item.startedAt = this.ctx.currentTime;
    item.duration = buffer.duration;
    this.trackLevel(item);
  }

  /**
   * Moves her mouth while a sentence plays, about 60 times a second. Normally from the lip-sync
   * track (lips.js). Without one, it reads rough shapes from the sound itself:
   *  level  how open the jaw is (loudness, measured against her own recent peak)
   *  wide   lips stretched, as in "ee" or "s"  ·  round  lips drawn in, as in "oo" or "w"
   */
  trackLevel(item) {
    const freq = new Uint8Array(this.analyser.frequencyBinCount);
    const hz = this.ctx.sampleRate / this.analyser.fftSize;
    const band = (lo, hi) => {
      let sum = 0;
      const a = Math.floor(lo / hz);
      const b = Math.max(a + 1, Math.min(freq.length, Math.ceil(hi / hz)));
      for (let i = a; i < b; i++) sum += freq[i];
      return sum / (b - a);
    };
    this.tone ??= -60;
    this.toneDev ??= 40;
    const clamp = (x) => Math.min(1, Math.max(0, x));
    // sound reaches the ear a little after the clock says so (a lot later on Bluetooth)
    const delay = Math.min(0.5, this.ctx.outputLatency || this.ctx.baseLatency || 0);
    const tick = () => {
      if (this.playing !== item) return;
      if (item.track) {
        const now = this.ctx.currentTime - item.startedAt - delay;
        const { jaw, tongue, ...shape } = item.track.at(now);
        item.cb.onprogress?.(item.track.progress(now));
        item.cb.onlevel?.(jaw, { ...shape, tongueUp: tongue, synced: true });
        this.levelRaf = requestAnimationFrame(tick);
        return;
      }
      item.cb.onprogress?.(clamp((this.ctx.currentTime - item.startedAt) / item.duration));
      this.analyser.getByteTimeDomainData(this.levelBuf);
      this.analyser.getByteFrequencyData(freq);
      let sum = 0;
      for (let i = 0; i < this.levelBuf.length; i++) {
        const v = (this.levelBuf[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / this.levelBuf.length);
      this.peak = Math.max(rms, (this.peak || 0.1) * 0.997, 0.03);
      const loud = clamp((rms / this.peak - 0.06) / 0.8);

      const low = band(200, 550); // the hum under every vowel
      const mid = band(650, 1300); // strong when the jaw is wide open ("ah")
      const front = band(1900, 3400); // strong when the lips are spread ("ee")
      const hiss = band(4500, 8500); // "s", "sh", "f"
      // Every voice has its own brightness, so vowels are judged against her running average.
      const tone = front - mid;
      if (loud > 0.25) {
        this.tone += (tone - this.tone) * 0.012;
        this.toneDev += (Math.abs(tone - this.tone) - this.toneDev) * 0.012;
      }
      const lean = (tone - this.tone) / Math.max(15, this.toneDev);
      const wide = clamp((lean - 0.2) / 1.1);
      const round = clamp((-lean - 0.1) / 0.8) * clamp((low - mid) / 40);
      const ah = clamp((mid - low + 55) / 65);
      const consonant = clamp((hiss - low) / 30);
      const level = Math.pow(loud, 0.7) * (0.5 + 0.5 * ah) * (1 - 0.5 * consonant);
      item.cb.onlevel?.(clamp(level), { wide: Math.max(wide, consonant * 0.7), round });
      this.levelRaf = requestAnimationFrame(tick);
    };
    tick();
  }
}
