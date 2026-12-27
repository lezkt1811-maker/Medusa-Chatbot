// Medusa has exactly one voice: "Heart", the warm, clear American woman who narrates Katy's book, The
// Bonobo Code. It's free, open source and made on the visitor's own device by kokoro-worker.js, so it
// never runs out and never changes. Her hello and quick reactions are recorded in voice/, so they play
// at once, even while the voice is still downloading (about 96 MB, once).
// If a sentence can't be made in time, it's shown as a caption instead.
//
// speak(sentence, { onstart, onend, onlevel, onprogress }) queues one sentence; sentences play in order.
// onlevel(0..1, { wide, round }) reports mouth shapes about 60×/s so her lips follow the sound.

import { sayable } from "./say.js";
import { makeTrack } from "./lips.js";

const CLOUD_KEY_STORE = "medusa.groqKey";
const MAX_CHARS = 120; // longer sentences are made in pieces, so she starts sooner
const WAIT_FOR_VOICE = 6000; // ms to hold a sentence while her voice downloads, before captions take over
const LEAD_MAX = 3000; // ms she may wait before her first word so that she can finish without a gap
const STUCK_VOICE = 15000; // ms to wait for one line before moving on with captions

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
/** How fast she talks, in percent. Her set lines are recorded at each of these speeds (voice/60 … voice/120). */
export const SPEEDS = [60, 70, 80, 90, 100, 110, 120];
const SPEED = "medusa.speed";
export const getSpeed = () => (SPEEDS.includes(Number(store.get(SPEED))) ? Number(store.get(SPEED)) : 80);
// Which version of her voice this device uses: "" the ordinary one, "gpu" the graphics chip (it has
// proved itself here), "q8" the standard small one. See kokoro-worker.js.
// If the page died while the graphics chip was in use or being tried, don't try it again.
const ENGINE = "medusa.voice.engine";
const NO_GPU = "medusa.voice.noGpu";
if (store.get("medusa.voice.gpuTrying")) {
  store.set("medusa.voice.gpuTrying", "");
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
    if (engine === "gpu") store.set("medusa.voice.gpuTrying", "1");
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
      store.set("medusa.voice.gpuTrying", "");
      store.set("medusa.voice.voiceSaved", "1");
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
    store.set("medusa.voice.gpuTrying", "");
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
    store.set("medusa.voice.gpuTrying", "1");
    const trial = (this.trial = this.makeWorker());
    const done = (why) => {
      clearTimeout(timer);
      store.set("medusa.voice.gpuTrying", "");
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
  generate(text, speed = getSpeed() / 100) {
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

// Lines recorded ahead of time: what she says -> { file, phonemes }
let recorded = {};
const REFLECTIONS_AT = 80; // the daily reflections are recorded at this speed only
const LINES_URL = new URL("./voice/", import.meta.url);
const recordedReady = fetch(new URL("lines.json", LINES_URL), { cache: "no-cache" })
  .then((r) => (r.ok ? r.json() : {}))
  .then((l) => (recorded = l))
  .catch(() => {});

export class Voice {
  constructor() {
    this.queue = [];
    this.playing = null;
    this.ctx = null;
    this.analyser = null;
    this.levelBuf = null;
    this.onError = null;
    this.timers = new Set();
    this.lines = new Map(); // recorded line -> its sound
    this.pace = 0; // seconds of work per second of speech on this device, as last measured
    this.midTurn = false; // she has started talking and hasn't run out of lines yet
    this.kokoro = new KokoroClient();
    this.kokoro.inCall = () => this.kokoro.busy;
  }

  /** Start downloading the free voice in the background. onstatus gets progress/ready/error. */
  preload(onstatus) {
    this.kokoro.onstatus = onstatus;
    this.kokoro.load();
  }

  /** Gets her recorded lines ready in the background. */
  async fetchLines() {
    await recordedReady;
    for (const text of Object.keys(recorded)) if (!recorded[text].at) this.recording(text).catch(() => {});
  }
  /** Her recorded reflections: the list is fetched once, each sound only when it's wanted. */
  loadReflections() {
    return (this.reflections ||= Promise.all([recordedReady, fetch(new URL("reflections/lines.json", LINES_URL)).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`reflections ${r.status}`))))])
      .then(([, l]) => {
        for (const text in l) recorded[text] ||= { ...l[text], at: REFLECTIONS_AT };
      })
      .catch((err) => {
        this.reflections = null; // she can still make the sound herself
        console.warn(err);
      }));
  }
  /** Changes how fast she talks, from her next sentence on. */
  setSpeed(percent) {
    if (!SPEEDS.includes(percent) || percent === getSpeed()) return;
    store.set(SPEED, String(percent));
    this.lines.clear();
    this.fetchLines();
  }
  recording(text) {
    if (!this.lines.has(text)) {
      const sound = fetch(new URL(`${recorded[text].at ? "reflections" : getSpeed()}/${recorded[text].file}`, LINES_URL)).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`recorded line ${r.status}`))));
      sound.catch(() => this.lines.get(text) === sound && this.lines.delete(text));
      this.lines.set(text, sound);
    }
    return this.lines.get(text);
  }

  /** True if this line is recorded and can be said instantly. */
  isPrepared(sentence) {
    return sayable(sentence.trim()) in recorded;
  }
  set inCall(on) {
    this.kokoro.busy = on;
    if (!on) this.kokoro.callEnded();
  }

  /** True while a sentence can actually be heard. */
  get sounding() {
    return !!this.playing?.startedAt;
  }

  /** True once she can say anything, not only her recorded lines. */
  get ready() {
    return this.kokoro.ready;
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

  /** Starts the sound again if the phone paused it. */
  wake() {
    if (this.ctx && this.ctx.state !== "running" && this.ctx.state !== "closed") this.ctx.resume().catch(() => {});
  }

  speak(text, cb = {}) {
    text = sayable(text.trim()); // says Ophiuchus, 1989 and 13-sign properly
    if (!text) return;
    if (text.length > MAX_CHARS && !(text in recorded)) return this.speakParts(text, cb);
    const item = { text, cb, ctrl: new AbortController() };
    item.silent = !this.ctx || (this.kokoro.failed && !(text in recorded));
    // The sound is made ahead of its turn, and her lip movements are worked out with it.
    item.ready = item.silent ? Promise.resolve(null) : this.sound(text);
    item.ready.then((b) => (item.length = b?.duration || 0)).catch(() => {}); // trouble is handled when it's this item's turn
    this.queue.push(item);
    if (!this.playing) this.playNext();
  }

  cancel() {
    for (const item of this.queue) item.ctrl.abort();
    this.queue = [];
    this.midTurn = false;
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

  /** Split a long sentence at natural breaks. */
  speakParts(text, cb) {
    const parts = [];
    let rest = text;
    while (rest.length > MAX_CHARS) {
      const window = rest.slice(0, MAX_CHARS);
      const cut = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf(" — "));
      const at = cut > 40 ? cut + 1 : window.lastIndexOf(" ");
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

  // ---------------- making the sound ----------------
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

  async sound(text) {
    let buffer = null;
    let phonemes = "";
    // A reflection at another speed is made fresh, where that's quick; otherwise the recording is used.
    const { at } = recorded[text] || {};
    const fresh = at && at !== getSpeed() && this.kokoro.ready && this.pace && this.pace < 0.8;
    if (text in recorded && !fresh) {
      phonemes = recorded[text].phonemes;
      buffer = await this.recording(text).then((b) => this.ctx.decodeAudioData(b.slice(0))).catch(() => null); // decoding empties the copy it's given
    }
    if (!buffer) {
      await this.kokoro.whenReady(); // waits while the voice downloads
      const made = await this.kokoro.generate(text);
      buffer = this.trimmed(made.data, made.sr);
      phonemes = made.phonemes;
      if (made.slowness) this.pace = this.pace ? this.pace * 0.6 + made.slowness * 0.4 : made.slowness;
      console.info(`Medusa: ${made.slowness?.toFixed(2)}s of work per second of speech (${this.kokoro.engine})`);
    }
    try {
      // without a track, her mouth follows the tone of her voice instead
      if (phonemes) buffer.track = makeTrack(phonemes, buffer);
    } catch (err) {
      console.warn("lip-sync:", err);
    }
    return buffer;
  }

  /** Waits until the rest of what she's about to say can be ready in time (never long). */
  async headStart(length) {
    const until = performance.now() + LEAD_MAX;
    while (this.pace > 0.9 && performance.now() < until) {
      const queue = this.queue;
      const waiting = queue.filter((i) => i.length === undefined);
      if (!waiting.length) return;
      const work = waiting.reduce((t, i) => t + i.text.length * 0.065, 0) * (100 / getSpeed()) * this.pace;
      const playable = length + queue.reduce((t, i) => t + (i.length || 0), 0) + waiting.slice(0, -1).reduce((t, i) => t + i.text.length * 0.065, 0) * (100 / getSpeed());
      if (work <= playable) return;
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  async playNext() {
    const item = this.queue.shift();
    if (!item) {
      this.playing = null;
      this.midTurn = false;
      return;
    }
    this.playing = item;
    let buffer = null;
    try {
      // If her voice is still downloading, don't keep her words waiting: show this one instead.
      const late = new Promise((r) => setTimeout(r, this.kokoro.ready || item.text in recorded ? STUCK_VOICE : WAIT_FOR_VOICE));
      buffer = await Promise.race([item.ready, late]);
      if (!buffer && this.kokoro.ready) buffer = await Promise.race([item.ready, new Promise((r) => setTimeout(r, STUCK_VOICE))]);
    } catch (err) {
      if (item.ctrl.signal.aborted || err?.name === "AbortError") return;
      this.onError?.(err);
    }
    if (item.ctrl.signal.aborted || this.playing !== item) return;
    if (!buffer) {
      item.startedAt = -1;
      return this.showOnly(item.text, {
        ...item.cb,
        onend: () => {
          if (this.playing !== item) return;
          item.cb.onend?.();
          this.playNext();
        },
      });
    }
    item.track = buffer.track;
    // Where speech is made more slowly than it's spoken, a short wait now saves a gap in the middle.
    if (!this.midTurn && !(item.text in recorded)) await this.headStart(buffer.duration);
    this.midTurn = true;
    if (item.ctrl.signal.aborted || this.playing !== item) return;

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    item.source = source;
    const finish = (source.onended = () => {
      clearInterval(guard);
      this.timers.delete(guard);
      if (this.playing !== item) return; // cancelled, or already finished
      cancelAnimationFrame(this.levelRaf);
      item.cb.onlevel?.(0);
      item.cb.onend?.();
      this.playNext();
    });
    // Phones pause the sound for a phone call, another app or a locked screen, and don't always start it
    // again. Wake it up; if it stays stuck, move on so she can't go silent for good.
    let last = -1;
    let still = 0;
    const guard = setInterval(() => {
      if (document.hidden) return void (still = 0);
      this.wake();
      const now = this.ctx.currentTime;
      still = now === last ? still + 1 : 0;
      last = now;
      if (still < 6 && now < item.startedAt + item.duration + 2) return;
      try {
        source.stop();
      } catch {}
      finish();
    }, 500);
    this.timers.add(guard);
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
