import { Medusa } from "./medusa.js";
import { CloudEars } from "./ears.js";
import { streamReply, readChart, detectMode, getKey, setKey, clearKey, KeyError, serverInfo, serverUrl, warmup } from "./claude.js";
import { fixHeard, sayable } from "./say.js";
import { MODES, HUMOR, DEFAULT_STYLE, IDLE_TURN, pick, isSerious, isInjustice, goodRemark, THINKING_ALOUD, sentencesOf, LIVE_GREETING } from "./moods.js";
import { resourceFor, helplineIn } from "./resources.js";
import "./taps.js";
import { REFLECTIONS, dayKey, indexFor, reflection, earlierDays, dayName } from "./reflections.js";
import { Voice, getCloudKey, setCloudKey, getSpeed } from "./voice.js";

const $ = (id) => document.getElementById(id);
const call = $("call");
const statusEl = $("status");
const capYou = $("capYou");
const capHer = $("capHer");
const medusa = new Medusa($("stage"));


// Live show mode, for TikTok LIVE and the like: open the page with ?live at the end of its address.
const LIVE = new URLSearchParams(location.search).has("live");
const waitingRoom = []; // live show: comments she hasn't answered yet

const STATUS_TEXT = {
  idle: "Mic muted · tap the mic or type",
  listening: "Listening…",
  thinking: "Medusa is consulting the stars…",
  speaking: "Medusa is speaking · tap her to interrupt",
};

// ---------- state ----------
let inCall = false;
let micOn = true;
let camOn = false;
let ccOn = true;
let state = "idle";
let history = [];
let chat = []; // what was really said, for "Copy chat": { you: true or false, text }. Gone when the page closes.
function log(you, text) {
  chat.push({ you, text });
  call.classList.toggle("has-chat", chat.some((m) => m.you));
}
let chart = null; // the placements read from her screenshots; kept only while the page is open
let timerId = null;
let callStart = 0;
// AI vs AI mode: Medusa talks with another AI playing on this same phone
let aiMode = (() => {
  try {
    return localStorage.getItem("medusa.aiMode") === "1";
  } catch {
    return false;
  }
})();

let abortCtrl = null; // in-flight /api/chat request
let replyDone = true; // server finished streaming the current reply
let pendingUtterances = 0;
let spokenSoFar = "";
let replyText = "";

// ---------- her mood ----------
const saved = (k, fallback) => {
  try {
    return localStorage.getItem(k) ?? fallback;
  } catch {
    return fallback;
  }
};
const style = {
  mode: pick(MODES, saved("medusa.mood"), DEFAULT_STYLE.mode),
  humor: pick(HUMOR, saved("medusa.humor"), DEFAULT_STYLE.humor),
};
const IDLE_CHOICES = ["30", "45", "90", "180"]; // seconds of quiet before she speaks up
let remarksOn = saved("medusa.remarks", "1") === "1";
let idleSecs = Number(IDLE_CHOICES.find((s) => s === saved("medusa.idleSecs")) || 45);
if (LIVE) {
  style.live = true;
  STATUS_TEXT.idle = "Type a comment, or tap the mic to talk to her";
  STATUS_TEXT.speaking = "Medusa is speaking";
}
const greeting = () => (LIVE ? LIVE_GREETING : MODES[style.mode].greeting);

let noteUntil = 0;
function setState(s) {
  // the quiet is counted from the moment she stops thinking or talking
  if (state === "speaking" || state === "thinking") touched();
  if (s === "listening" || s === "idle") medusa.setWrath(style.mode === "wrath" ? 0.25 : 0);
  state = s;
  call.dataset.state = s;
  medusa.setState(s === "idle" ? "idle" : s);
  if (Date.now() > noteUntil) statusEl.textContent = STATUS_TEXT[s] || "";
}
let importantUntil = 0;
/** Show a notice in the status pill for a few seconds. Important notices aren't overwritten by routine ones. */
function note(text, ms = 5000, important = false) {
  if (!important && Date.now() < importantUntil) return;
  if (important) importantUntil = Date.now() + ms;
  statusEl.textContent = text;
  noteUntil = Date.now() + ms;
  setTimeout(() => {
    if (Date.now() >= noteUntil) statusEl.textContent = STATUS_TEXT[state] || "";
  }, ms + 50);
}

// ---------- speech output ----------
const voice = new Voice();
voice.onError = (err) => {
  console.warn(err);
  note("Her voice skipped a line · showing captions", 5000);
};
// Her voice can take a while on a phone. Her words don't: if the voice isn't ready almost at once,
// show the next sentence (unlit) so nobody sits waiting for an answer that's already here.
const WORDS_AFTER_MS = 500;
let waiting = []; // sentences she hasn't started saying yet
let previewTimer = null;
function previewSoon() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    const next = waiting[0];
    if (!inCall || !next || next.shown || voice.sounding) return;
    next.shown = true;
    captionFor(next.sentence);
    capHer.querySelectorAll(".said").forEach((w) => w.classList.remove("said"));
  }, WORDS_AFTER_MS);
}
function speak(sentence, { aside = false } = {}) {
  sentence = sentence.trim();
  if (!sentence) return;
  pendingUtterances++;
  const item = { sentence };
  if (!aside) {
    waiting.push(item);
    if (waiting.length === 1) previewSoon();
  }
  let done = false;
  let light = null;
  voice.speak(sentence, {
    onprogress: (p) => light?.(p),
    onstart: () => {
      waiting = waiting.filter((w) => w !== item);
      // The caption appears with her voice, one sentence at a time, never ahead of it.
      spokenSoFar += (spokenSoFar ? " " : "") + sentence;
      light = captionFor(sentence);
      // AI vs AI: free the microphone completely while she talks, so the other AI's app has it
      if (aiMode && useCloudEars() && !holdMic) ears.release();
      if (turnStart && !aside) {
        const secs = ((performance.now() - turnStart) / 1000).toFixed(1);
        console.info(`Medusa: voice after ${secs}s`);
        turnStart = 0;
        slowestStart = Number(secs);
      }
      setState("speaking");
      // what she says, or what she was asked about; burns until her turn ends
      const asked = history.findLast((m) => m.role === "user")?.content || "";
      if (style.mode === "wrath" && !aside && (isInjustice(asked) || (isInjustice(sentence) && !isSerious(history)))) medusa.setWrath(1);
      medusa.pulseMouth(1);
    },
    onlevel: (level, shape) => medusa.setLevel(level, shape),
    onend: () => {
      if (done) return;
      done = true;
      pendingUtterances = Math.max(0, pendingUtterances - 1);
      if (waiting.length) previewSoon();
      // more is coming but isn't ready yet: she's thinking, not talking
      if (!replyDone && pendingUtterances === 0 && state === "speaking") setState("thinking");
      maybeBackToListening();
    },
  });
}

/**
 * Shows the sentence she's saying. Returns a function that takes how far through it she is (0..1)
 * and lights up each word as she reaches it. Long sentences turn over like pages.
 */
function captionFor(sentence) {
  const max = LIVE ? 64 : window.innerWidth < 500 ? 95 : 180;
  const words = sentence.split(/\s+/);
  const lengths = words.map((w) => sayable(w).length + 1); // "1989" takes as long as "nineteen eighty nine"
  const total = lengths.reduce((a, b) => a + b, 0);
  const pages = [[]];
  let chars = 0;
  words.forEach((w, i) => {
    if (chars + w.length > max && pages.at(-1).length) {
      pages.push([]);
      chars = 0;
    }
    pages.at(-1).push(i);
    chars += w.length + 1;
  });
  let shown = null;
  let spans = [];
  const update = (p) => {
    let at = 0;
    for (let sum = lengths[0]; at < words.length - 1 && sum < p * total; ) sum += lengths[++at];
    const page = pages.find((g) => g.includes(at));
    if (page !== shown) {
      shown = page;
      spans = page.map((i) => Object.assign(document.createElement("span"), { textContent: words[i] + " " }));
      capHer.replaceChildren(...spans);
    }
    spans.forEach((s, k) => s.classList.toggle("said", page[k] <= at));
  };
  update(0);
  return update;
}

function maybeBackToListening() {
  if (!inCall || !replyDone || pendingUtterances > 0) return;
  if (state === "speaking" || state === "thinking") {
    if (micOn && canHear()) startListening();
    else setState("idle");
  }
}

// ---------- hissing sound effect (WebAudio, no files) ----------
let audioCtx = null;
function hiss(duration = 0.6, volume = 0.05) {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    const len = Math.floor(audioCtx.sampleRate * duration);
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const filter = audioCtx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = 4500;
    const gain = audioCtx.createGain();
    gain.gain.value = volume;
    src.connect(filter).connect(gain).connect(audioCtx.destination);
    src.start();
  } catch {
    /* audio not available */
  }
}

// ---------- speech input (recognition) ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const recognition = SR ? new SR() : null;
let finalBuffer = "";
let silenceTimer = null;
let recognizing = false;

// Several browsers (Brave, Samsung Internet, Firefox) include the speech API but can't actually
// use it. With a free Groq key she always listens through the "cloud ears" instead, which work
// the same in every browser; without one she tries the browser's built-in recognition.
const builtInEars = recognition && !navigator.brave ? recognition : null;
let builtInBroken = false;
// With neither, Medusa's own server listens (no key needed).
const browserHears = () => !!builtInEars && !builtInBroken;
const useCloudEars = () => !!getCloudKey() || (!!serverInfo().stt && (aiMode || !browserHears()));
const canHear = () => browserHears() || useCloudEars();
const ears = new CloudEars({
  getKey: getCloudKey,
  serverUrl: () => serverUrl("api/stt"),
  onHearing: () => {
    touched();
    if (state !== "listening") return;
    capYou.textContent = "🎙 …";
    capHer.textContent = "";
  },
  onText: (text) => {
    if (state === "listening") sendUserMessage(text);
  },
  onError: (err) => {
    note(`⚠ ${err.message}`, 8000, true);
    if (err.status === 401 || err.status === 0) openTyping(true);
  },
});
ears.aiMode = aiMode;
function setAiMode(on) {
  if (on === aiMode) return;
  aiMode = on;
  try {
    localStorage.setItem("medusa.aiMode", on ? "1" : "0");
  } catch {}
  ears.aiMode = on;
  ears.release(); // reopen the mic with the new settings next time she listens
  if (on && !getCloudKey() && !serverInfo().stt) note("AI vs AI mode needs a free Groq key in ⚙️", 8000, true);
  else if (on) note("🤖 AI vs AI mode on", 3000);
}
function micBlocked() {
  micOn = false;
  $("micBtn").setAttribute("aria-pressed", "false");
  call.classList.remove("mic-on");
  openTyping(true);
  note("Microphone blocked · allow it in your browser settings, or type", 8000, true);
}

if (recognition) {
  recognition.lang = navigator.language || "en-US";
  recognition.continuous = true;
  recognition.interimResults = true;

  recognition.onstart = () => (recognizing = true);
  recognition.onresult = (e) => {
    if (state !== "listening") return;
    touched();
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalBuffer += r[0].transcript + " ";
      else interim += r[0].transcript;
    }
    capYou.textContent = (finalBuffer + interim).trim();
    if (capYou.textContent) capHer.textContent = "";
    clearTimeout(silenceTimer);
    // A short pause after you speak = your turn is over. Don't wait for the browser to
    // "finalize" the words (that can take another second); use what it heard so far.
    const heard = (finalBuffer + interim).trim();
    silenceTimer = setTimeout(() => {
      if (heard && state === "listening") {
        finalBuffer = "";
        sendUserMessage(heard);
      }
    }, 500);
  };
  recognition.onerror = async (e) => {
    if (e.error === "not-allowed") {
      // Some browsers say "not-allowed" when it's really their speech service that's missing.
      // Check the microphone itself before telling the caller it's blocked.
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
      } catch {
        return micBlocked();
      }
    }
    if (["not-allowed", "network", "service-not-allowed", "language-not-supported"].includes(e.error)) {
      // the browser's speech service isn't available: switch to the cloud ears if we can
      builtInBroken = true;
      if (useCloudEars()) {
        if (state === "listening") startListening();
      } else {
        openTyping(true);
        note("This browser can't hear you · add a free Groq key in ⚙️, or type", 9000, true);
      }
    }
  };
  recognition.onend = () => {
    recognizing = false;
    // Chrome stops after a while of silence: quietly restart if we're still listening
    if (inCall && micOn && state === "listening" && !useCloudEars()) {
      setTimeout(() => state === "listening" && safeStart(), 150);
    }
  };
}

function safeStart() {
  if (!builtInEars || builtInBroken || recognizing) return;
  try {
    recognition.start();
  } catch {
    /* already started */
  }
}
function stopListening() {
  clearTimeout(silenceTimer);
  ears.stop();
  if (recognition && recognizing) {
    try {
      recognition.abort();
    } catch {}
  }
}
function startListening() {
  finalBuffer = "";
  if ($("wheelDialog").open) return setState("idle"); // carries on when the dialog closes
  setState("listening");
  if (!useCloudEars()) return safeStart();
  if (ears.ready) return ears.start();
  openMic();
}

// Reopen the microphone for listening. In AI vs AI mode the browser may refuse while the other
// app's window is the active one in split screen; then she quietly retries instead of switching
// her mic off, and keeps the mic for the rest of the call so nobody has to tap anything.
let micRetry = null;
function openMic(attempt = 0) {
  clearTimeout(micRetry);
  ears
    .prepare(voice.ctx)
    .then(() => state === "listening" && ears.start())
    .catch((err) => {
      if (!aiMode || err?.name === "NotAllowedError" && attempt === 0 && !ears.everOpened) return micBlocked();
      holdMic = true;
      if (state === "listening" && inCall) micRetry = setTimeout(() => openMic(attempt + 1), Math.min(3000, 400 + attempt * 400));
    });
}
let holdMic = false; // set when this phone won't reliably give the mic back
window.addEventListener("focus", () => {
  if (inCall && micOn && state === "listening" && useCloudEars() && !ears.ready) openMic();
});

// ---------- camera ----------
let camStream = null;
async function toggleCamera(force) {
  const want = force ?? !camOn;
  if (want) {
    try {
      camStream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: "user" }, audio: false });
      $("selfie").srcObject = camStream;
      camOn = true;
    } catch {
      camOn = false;
      statusEl.textContent = "Camera unavailable";
    }
  } else {
    camStream?.getTracks().forEach((t) => t.stop());
    camStream = null;
    $("selfie").srcObject = null;
    camOn = false;
  }
  call.classList.toggle("cam-on", camOn);
  $("camBtn").setAttribute("aria-pressed", String(camOn));
  $("camBtn").title = camOn ? "Camera on: Medusa can see you" : "Camera off";
}

function snapshot() {
  const video = $("selfie");
  if (!camOn || !video.videoWidth) return null;
  const w = 512;
  const h = Math.round((video.videoHeight / video.videoWidth) * w);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d").drawImage(video, 0, 0, w, h);
  return canvas.toDataURL("image/jpeg", 0.7);
}

// ---------- talking to the server ----------
function interrupt() {
  abortCtrl?.abort();
  abortCtrl = null;
  voice.cancel();
  waiting = [];
  clearTimeout(previewTimer);
  pendingUtterances = 0;
  replyDone = true;
  // remember what she actually managed to say
  const said = (spokenSoFar || replyText).trim();
  if (said && history.at(-1)?.role === "user") {
    history.push({ role: "assistant", content: said + " —" });
    log(false, said + " —");
  }
}

let lastAside = "";
/** A quick "hmm" so she reacts right away, if her last answer took a while to start. */
function thinkAloud(ctrl) {
  setTimeout(() => {
    if (abortCtrl !== ctrl || pendingUtterances || slowestStart < 1.6) return;
    const ready = THINKING_ALOUD.filter((l) => l !== lastAside && voice.isPrepared(l));
    if (!ready.length) return;
    lastAside = ready[Math.floor(Math.random() * ready.length)];
    speak(lastAside, { aside: true });
  }, 300);
}
let slowestStart = 3; // seconds her last answer took to start (assume slow at first)
let turnStart = 0; // when you finished talking, to measure how fast she answers
async function sendUserMessage(text) {
  text = fixHeard(text);
  turnStart = performance.now();
  if (!inCall) return;
  if (state === "speaking" || state === "thinking") interrupt();
  stopListening();
  if (LIVE) micOff(); // on stage she hears one thing at a time, not everything the host says
  touched();
  mayRemark = true;

  history.push({ role: "user", content: text });
  log(true, text);
  $("hint").hidden = true;
  sinceOffer++;
  capYou.textContent = text;
  capHer.textContent = "";
  spokenSoFar = "";
  replyText = "";
  replyDone = false;
  pendingUtterances = 0;
  setState("thinking");
  hiss();

  const ctrl = new AbortController();
  abortCtrl = ctrl;
  thinkAloud(ctrl);
  let started = false;
  let sentenceBuf = "";
  const flushSentences = (final = false) => {
    // Speak whole sentences so her voice flows smoothly; only a very long sentence is
    // split, at a comma or similar.
    const sentence = /^([\s\S]*?[.!?…]+["”')\]]*)(\s+|$)/;
    const clause = /^([\s\S]{60,}?[,;:—–])(\s+)/;
    let m;
    for (;;) {
      m = sentenceBuf.match(sentence);
      if (!(m && (m[2] || final))) m = sentenceBuf.length > 160 ? sentenceBuf.match(clause) : null;
      // Her opening words go out at the first natural pause, so her voice starts sooner.
      const early = !started && sentenceBuf.match(/^([^.!?]{16,}?[,;:—–])(\s+)(?=[^\d\s])/);
      if (early && (!m || m[1].length > early[1].length + 25)) m = early;
      if (!m) break;
      started = true;
      speak(m[1]);
      sentenceBuf = sentenceBuf.slice(m[0].length);
    }
    if (final && sentenceBuf.trim()) {
      speak(sentenceBuf);
      sentenceBuf = "";
    }
  };

  try {
    await streamReply({
      history,
      snapshot: snapshot(),
      chart,
      style,
      signal: ctrl.signal,
      onText: (data) => {
        if (abortCtrl !== ctrl) return;
        replyText += data;
        sentenceBuf += data;
        flushSentences();
        const help = helplineIn(replyText);
        if (help) showLink(help);
      },
    });
    flushSentences(true);
    if (abortCtrl === ctrl) {
      abortCtrl = null;
      history.push({ role: "assistant", content: replyText.trim() || "…" });
      if (replyText.trim()) log(false, replyText.trim());
      replyDone = true;
      offerPage();
      maybeBackToListening();
    }
  } catch (err) {
    if (err.name === "AbortError") return;
    console.error(err);
    replyDone = true;
    history.pop(); // drop the unanswered user turn so they can retry
    if (replyText.trim()) log(false, replyText.trim() + " —");
    capHer.textContent = `⚠ ${err.message}`;
    if (err instanceof KeyError) {
      if (err.code === "bad-key") clearKey();
      if (err.code === "bad-groq-key") setCloudKey("");
      stopListening();
      setState("idle");
      askForKey(() => startListening());
      return;
    }
    if (micOn && canHear()) startListening();
    else setState("idle");
  }
}

// ---------- a page that fits the talk ----------
let offered = new Set(); // what this call has already offered
let sinceOffer = 99; // turns since then
function showLink({ id = "", label, url }) {
  $("hint").dataset.link = id; // what a tap is counted as (taps.js); a helpline has none and is never counted
  $("hint").textContent = label;
  $("hint").href = url;
  $("hint").hidden = false;
}
function offerPage() {
  if (LIVE) return;
  const r = resourceFor(history, offered, sinceOffer);
  if (!r) return;
  offered.add(r.id);
  sinceOffer = 0;
  showLink(r);
}
$("hint").addEventListener("click", (e) => e.stopPropagation()); // opening it doesn't interrupt her

// ---------- speaking up by herself ----------
// After a stretch of quiet she makes one remark, then waits until the caller has said something.
let lastTouch = 0; // last time anyone did or said anything
let mayRemark = false;
let remarkCtrl = null; // a remark being thought up; dropped if the caller does anything
function touched() {
  lastTouch = Date.now();
  remarkCtrl?.abort();
  remarkCtrl = null;
}
function quietNow() {
  return (
    inCall &&
    remarksOn &&
    mayRemark &&
    !aiMode &&
    !document.hidden &&
    (state === "listening" || state === "idle") &&
    !voice.sounding &&
    !pendingUtterances &&
    !(state === "listening" && ears.speaking) &&
    !$("typeInput").value.trim() &&
    !$("liveAsk").value.trim() &&
    !waitingRoom.length &&
    !document.querySelector("dialog[open]") &&
    !isSerious(history)
  );
}
async function remark() {
  mayRemark = false; // one per quiet spell, whatever happens next
  const ctrl = (remarkCtrl = new AbortController());
  const asked = [...history, { role: "user", content: IDLE_TURN }];
  let text = "";
  try {
    await streamReply({ history: asked, chart, style, idle: true, signal: ctrl.signal, onText: (t) => (text += t) });
  } catch (err) {
    if (err.name !== "AbortError") console.info("No remark this time:", err.message);
    text = "";
  }
  text = text.trim();
  if (remarkCtrl !== ctrl) return; // the caller spoke, typed or tapped meanwhile
  remarkCtrl = null;
  mayRemark = true;
  const ok = goodRemark(text) && quietNow();
  mayRemark = false;
  if (!ok) return;
  stopListening();
  history = [...asked, { role: "assistant", content: text }];
  log(false, text);
  capYou.textContent = "";
  spokenSoFar = "";
  replyText = text;
  replyDone = true;
  setState("thinking");
  (text.match(/[^.!?…]+(?:[.!?…]+["”')\]]*|$)/g) || [text]).forEach((s) => speak(s));
}
for (const e of ["pointerdown", "keydown", "input"]) window.addEventListener(e, touched, true);
document.addEventListener("visibilitychange", touched);
document.addEventListener("visibilitychange", () => !document.hidden && inCall && voice.wake()); // back from another app
window.addEventListener("pointerdown", () => inCall && voice.wake(), true);

// ---------- call lifecycle ----------
function tick() {
  if (quietNow() && Date.now() - lastTouch >= idleSecs * 1000) remark();
  const s = Math.floor((Date.now() - callStart) / 1000);
  $("timer").textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

async function startCall({ showChart = false, about = null } = {}) {
  offered = new Set();
  sinceOffer = 99;
  inCall = true;
  voice.inCall = true;
  voice.unlock(); // we're inside the tap, so audio may start
  preloadVoice();
  call.classList.add("in-call");
  $("callBtn").title = "End call";
  callStart = Date.now();
  touched();
  mayRemark = true;
  tick();
  timerId = setInterval(tick, 1000);
  history = [
    { role: "user", content: "(The caller has just joined the video call.)" },
    { role: "assistant", content: greeting() },
  ];
  if (about) {
    history = [
      { role: "user", content: "(The caller has just read your daily reflection and wants to talk about it.)" },
      { role: "assistant", content: `${about.insight} ${about.question}` },
    ];
  }
  micOn = canHear() && !LIVE;
  call.classList.toggle("mic-on", micOn);
  $("micBtn").setAttribute("aria-pressed", String(micOn));
  if (!micOn) openTyping(true);
  // ask for the microphone now, while we're inside the tap
  // (in AI vs AI mode the mic stays free until she has finished her greeting)
  if (useCloudEars() && !aiMode && !LIVE) ears.prepare(voice.ctx).catch(micBlocked);
  hiss(0.9, 0.06);

  // Medusa greets you first
  replyDone = true;
  spokenSoFar = "";
  capYou.textContent = "";
  setState("thinking"); // she starts "speaking" when her voice is actually heard
  if (!showChart) log(false, history[1].content);
  if (showChart) {
    history = [];
    sendUserMessage(CHART_MESSAGE);
  } else if (about) [about.insight, about.question].forEach((s) => speak(s));
  else sentencesOf(greeting()).forEach((s) => speak(s));
  if (LIVE) stageOn();
  else if (!canHear()) note("This browser can't hear you · add a free Groq key in ⚙️, or type", 9000, true);
}

function endCall() {
  if (LIVE) stageOff();
  touched();
  mayRemark = false;
  interrupt();
  stopListening();
  ears.release();
  inCall = false;
  voice.inCall = false;
  clearInterval(timerId);
  call.classList.remove("in-call");
  $("callBtn").title = "Call Medusa";
  toggleCamera(false);
  openTyping(false);
  $("hint").hidden = true;
  capYou.textContent = "";
  capHer.textContent = "Call ended. Trust what you saw.";
  setState("idle");
  statusEl.textContent = BEGIN;
}

// ---------- reading her wheel from screenshots ----------
const CHART_MESSAGE = "Here's my chart! What do you see?";
const shots = [null, null]; // { url (small picture for the dialog), images (what gets read) }
let slot = 0;
let readingChart = 0; // counts attempts, so a cancelled one is ignored when it comes back

function drawShots() {
  document.querySelectorAll(".shot").forEach((b, i) => {
    const s = shots[i];
    b.classList.toggle("full", !!s);
    const what = i ? "Wheel" : "Planet list";
    b.setAttribute("aria-label", s ? `${what} added. Tap to change it` : `Add ${what.toLowerCase()} screenshot`);
    if (s) b.replaceChildren(Object.assign(new Image(), { src: s.url, alt: "" }));
    else b.innerHTML = `<span>＋<br>${what}</span>`;
  });
  $("wheelGo").disabled = !shots.some(Boolean);
  $("wheelForget").hidden = !chart;
}

/** Tall screenshots are read as two overlapping halves: the small print stays sharp and it's faster. */
async function loadShot(file) {
  const bmp = await createImageBitmap(file);
  const w = Math.min(1080, bmp.width);
  const h = Math.round((bmp.height * w) / bmp.width);
  const cut = (y, height, outW = w) => {
    const c = document.createElement("canvas");
    const k = outW / w;
    c.width = outW;
    c.height = Math.round(height * k);
    c.getContext("2d").drawImage(bmp, 0, -y * k, outW, h * k);
    return c.toDataURL("image/jpeg", 0.85);
  };
  const half = Math.ceil(h * 0.54);
  const images = h > w * 1.4 ? [cut(0, half), cut(h - half, half)] : [cut(0, h)];
  const url = cut(0, h, 300);
  bmp.close();
  return { url, images };
}

$("wheelBtn").addEventListener("click", () => {
  if (state === "listening") {
    setState("idle"); // she doesn't listen while you're picking pictures
    stopListening();
  }
  $("wheelNote").textContent = "";
  drawShots();
  $("wheelDialog").showModal();
});
document.querySelectorAll(".shot").forEach((b, i) =>
  b.addEventListener("click", () => {
    slot = i;
    $("wheelFiles").value = "";
    $("wheelFiles").click();
  }),
);
$("wheelFiles").addEventListener("change", async (e) => {
  const files = [...e.target.files].slice(0, 2);
  try {
    const loaded = await Promise.all(files.map(loadShot));
    if (loaded.length === 2) [shots[0], shots[1]] = loaded;
    else if (loaded.length) shots[slot] = loaded[0];
    $("wheelNote").textContent = "";
  } catch {
    $("wheelNote").textContent = "That picture wouldn't open. Try another screenshot.";
  }
  drawShots();
});
$("wheelForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if ($("wheelGo").disabled) return;
  voice.unlock(); // we're inside the tap, so she may speak when the chart is ready
  const attempt = ++readingChart;
  $("wheelGo").disabled = true;
  $("wheelNote").textContent = "Reading your chart… this takes a few seconds.";
  try {
    const found = await readChart(shots.filter(Boolean).flatMap((s) => s.images));
    if (attempt !== readingChart) return;
    chart = found;
    $("wheelBtn").textContent = "🔮 Wheel loaded ✓";
    $("wheelDialog").close();
    if (inCall) sendUserMessage(CHART_MESSAGE);
    else startCall({ showChart: true });
  } catch (err) {
    if (attempt !== readingChart) return;
    $("wheelNote").textContent = err.message;
    $("wheelGo").disabled = false;
  }
});
$("wheelCancel").addEventListener("click", () => $("wheelDialog").close());
$("wheelForget").addEventListener("click", () => {
  chart = null;
  shots.fill(null);
  $("wheelBtn").textContent = "🔮 Read my wheel";
  $("wheelDialog").close();
});
$("wheelDialog").addEventListener("close", () => {
  readingChart++; // closing it cancels a reading in progress
  if (inCall && state === "idle" && micOn && canHear()) startListening();
});

function openTyping(open) {
  if (LIVE) open = false; // the host bar does this job
  const form = $("typeForm");
  form.hidden = !open;
  $("typeBtn").setAttribute("aria-pressed", String(open));
  if (open) $("typeInput").focus();
}

// ---------- controls ----------
async function beginCall(how) {
  if ((await detectMode()) === "browser" && !getKey() && !getCloudKey()) return askForKey(() => startCall(how));
  startCall(how);
}
$("callBtn").addEventListener("click", () => (inCall ? endCall() : beginCall()));

// ---------- API key (GitHub Pages / static hosting only) ----------
let afterKey = null;
function askForKey(then) {
  afterKey = then;
  $("keyInput").value = "";
  $("keyInput").placeholder = getKey() ? "Saved ✓ (leave blank to keep)" : "sk-ant-... (optional)";
  $("cloudInput").value = "";
  $("cloudInput").placeholder = getCloudKey() ? "Saved ✓ (leave blank to keep)" : "Paste your free Groq key (gsk_…)";
  $("aiMode").checked = aiMode;
  $("keyDialog").showModal();
}
$("keyForm").addEventListener("submit", (e) => {
  const key = $("keyInput").value.trim();
  if (e.submitter?.value === "cancel") return;
  if (document.body.classList.contains("byok") && !key && !getKey() && !$("cloudInput").value.trim() && !getCloudKey()) {
    e.preventDefault();
    $("cloudInput").focus();
    return;
  }
  if (key) setKey(key);
  const cloudKey = $("cloudInput").value.trim();
  if (cloudKey) setCloudKey(cloudKey);
  setAiMode($("aiMode").checked);
  call.classList.add("has-key");
  const next = afterKey;
  afterKey = null;
  next?.();
});
$("forgetKey").addEventListener("click", () => {
  clearKey();
  setCloudKey("");
  call.classList.remove("has-key");
  $("keyDialog").close();
  capHer.textContent = "Keys forgotten. They're no longer stored in this browser.";
});
$("keyBtn").addEventListener("click", () => askForKey(null));
detectMode().then((m) => {
  call.classList.toggle("byok", m === "browser");
  document.body.classList.toggle("byok", m === "browser");
  call.classList.toggle("has-key", !!(getKey() || getCloudKey()));
  warmup();
  // Start her voice's one-time download right away, unless the visitor asked to save data.
  if (!navigator.connection?.saveData) preloadVoice();
});

// ---------- her voice ----------
voice.fetchLines();
let voiceReady = false;
function preloadVoice() {
  voice.preload((s) => {
    if (s.type === "ready") {
      voiceReady = true;
      console.info(`Medusa's voice was ready in ${s.ms}ms`);
    } else if (s.type === "error") {
      console.warn("Her voice failed to load:", s.message);
      note("Couldn't load her voice · showing captions instead", 6000);
    }
  });
}
$("previewVoice").addEventListener("click", () => {
  voice.unlock();
  if (!voiceReady) {
    preloadVoice();
    $("previewVoice").textContent = "Loading…";
    setTimeout(() => ($("previewVoice").textContent = "▶ Hear"), 2500);
    return;
  }
  voice.cancel();
  voice.speak("They called me a monster so nobody would ask what happened. Ask anyway.", {
    onlevel: (level, shape) => medusa.setLevel(level, shape),
  });
});

// ---------- how fast she talks ----------
let trySpeed;
function showSpeed() {
  const v = getSpeed();
  $("speedDial").value = v;
  $("speedNow").textContent = `${v}%`;
  $("slower").disabled = v <= 60;
  $("faster").disabled = v >= 120;
}
function setSpeed(v) {
  voice.setSpeed(v);
  showSpeed();
  if (inCall) return; // her next sentence uses it
  voice.unlock();
  clearTimeout(trySpeed);
  trySpeed = setTimeout(() => {
    if (inCall) return;
    voice.cancel();
    voice.speak("Three thousand years awake, and I have opinions.", { onlevel: (level, shape) => medusa.setLevel(level, shape) });
  }, 350);
}
function openSpeed(open) {
  $("speedBox").hidden = !open;
  $("speedBtn").setAttribute("aria-expanded", String(open));
}
$("speedBtn").addEventListener("click", () => openSpeed($("speedBox").hidden));
$("speedDone").addEventListener("click", () => openSpeed(false));
$("speedDial").addEventListener("input", (e) => setSpeed(Number(e.target.value)));
$("slower").addEventListener("click", () => setSpeed(getSpeed() - 10));
$("faster").addEventListener("click", () => setSpeed(getSpeed() + 10));
showSpeed();

$("micBtn").addEventListener("click", () => {
  if (!canHear()) return openTyping(true);
  micOn = !micOn;
  $("micBtn").setAttribute("aria-pressed", String(micOn));
  call.classList.toggle("mic-on", micOn);
  if (!micOn) {
    stopListening();
    if (state === "listening") setState("idle");
  } else if (state === "idle") {
    startListening();
  }
});

// ---------- choosing her mood ----------
function keep(k, v) {
  try {
    localStorage.setItem(k, v);
  } catch {}
}
function radios(box, name, table, key) {
  for (const [id, { icon, name: label, about }] of Object.entries(table)) {
    const input = Object.assign(document.createElement("input"), { type: "radio", name, value: id, checked: style[key] === id });
    const words = document.createElement("span");
    words.append(Object.assign(document.createElement("strong"), { textContent: icon ? `${icon} ${label}` : label }));
    if (about) words.append(Object.assign(document.createElement("small"), { textContent: about }));
    const row = document.createElement("label");
    row.append(input, words);
    box.append(row);
    input.addEventListener("change", () => {
      style[key] = id;
      keep(key === "mode" ? "medusa.mood" : `medusa.${key}`, id);
      showMood();
    });
  }
}
function showMood() {
  const { icon, name } = MODES[style.mode];
  $("moodIcon").textContent = icon;
  $("moodName").textContent = name.replace("The ", "");
  $("moodBtn").setAttribute("aria-label", `Her mood: ${name}. Tap to change it`);
  if (state !== "speaking" || style.mode !== "wrath") medusa.setWrath(style.mode === "wrath" ? 0.25 : 0);
}
radios($("modeChoices"), "mode", MODES, "mode");
radios($("humorChoices"), "humor", HUMOR, "humor");
$("remarks").checked = remarksOn;
$("idleSecs").value = String(idleSecs);
$("idleSecs").disabled = !remarksOn;
$("remarks").addEventListener("change", () => {
  remarksOn = $("remarks").checked;
  $("idleSecs").disabled = !remarksOn;
  keep("medusa.remarks", remarksOn ? "1" : "0");
});
$("idleSecs").addEventListener("change", () => {
  idleSecs = Number($("idleSecs").value);
  keep("medusa.idleSecs", String(idleSecs));
});
$("moodBtn").addEventListener("click", () => $("moodDialog").showModal());
$("moodDialog").addEventListener("close", () => {
  touched();
});

$("camBtn").addEventListener("click", () => toggleCamera());
$("ccBtn").addEventListener("click", () => {
  ccOn = !ccOn;
  $("ccBtn").setAttribute("aria-pressed", String(ccOn));
  call.classList.toggle("cc-off", !ccOn);
});
$("typeBtn").addEventListener("click", () => openTyping($("typeForm").hidden));

$("typeForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("typeInput");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  sendUserMessage(text);
});

// Tap Medusa (or press Esc) to interrupt her
function interruptAndListen() {
  if (!inCall || (state !== "speaking" && state !== "thinking")) return;
  interrupt();
  capHer.textContent = "";
  if (micOn && canHear()) startListening();
  else setState("idle");
}
document.querySelector(".tile.medusa").addEventListener("click", () => (LIVE && inCall ? showHostBar($("liveForm").hidden) : interruptAndListen()));
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") interruptAndListen();
});

// ---------- Medusa's Reflection ----------
// One a day, chosen by the date (reflections.js). What a visitor keeps stays in their own browser.
let open = null; // the reflection on screen: { index, topic, insight, question, day }
const keptList = () => {
  try {
    const l = JSON.parse(saved("medusa.kept", "[]"));
    return Array.isArray(l) ? l.filter((i) => Number.isInteger(i) && i >= 0 && i < REFLECTIONS.length) : [];
  } catch {
    return [];
  }
};
const onDay = (day) => ({ ...reflection(indexFor(day)), day });
function hushReflection() {
  $("reflectHear").textContent = "▶ Hear her";
  if (!inCall) voice.cancel();
}
function showReflection(r) {
  hushReflection();
  open = r;
  $("reflectOne").hidden = false;
  $("reflectList").hidden = true;
  $("reflectWhen").textContent = [r.day && dayName(r.day), r.topic].filter(Boolean).join(" · ");
  $("reflectSays").textContent = r.insight;
  $("reflectAsks").textContent = r.question;
  $("reflectFine").textContent = r.day === dayKey() ? "A new one is here every day." : "";
  showKept();
}
function showKept() {
  const on = keptList().includes(open.index);
  $("reflectKeep").setAttribute("aria-pressed", String(on));
  $("reflectKeep").textContent = on ? "♥ Kept" : "♡ Keep";
}
function showTab(tab) {
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tab === tab)));
  if (tab === "today") return showReflection(onDay(dayKey()));
  hushReflection();
  $("reflectOne").hidden = true;
  const items = tab === "kept" ? keptList().reverse().map(reflection) : earlierDays().map(onDay);
  $("reflectList").hidden = !items.length;
  $("reflectList").replaceChildren(
    ...items.map((r) => {
      const b = Object.assign(document.createElement("button"), { type: "button" });
      b.append(Object.assign(document.createElement("small"), { textContent: r.day ? `${dayName(r.day, { weekday: "short", month: "short", day: "numeric" })} · ${r.topic}` : r.topic }), r.question);
      b.addEventListener("click", () => showReflection(r));
      return b;
    }),
  );
  $("reflectFine").textContent = items.length
    ? tab === "kept" ? "Kept in this browser only. Nobody else can see them." : "The last thirty days."
    : tab === "kept" ? "Tap Keep on a reflection and it will wait for you here." : "Today is the first one. Tomorrow it will be waiting for you here.";
}
function newToday() {
  $("reflectNew").hidden = saved("medusa.reflected") === dayKey();
}
function openReflection(day = dayKey()) {
  voice.loadReflections();
  showTab("today");
  if (day !== dayKey() && earlierDays().includes(day)) showReflection(onDay(day));
  keep("medusa.reflected", dayKey());
  newToday();
  if (!$("reflectDialog").open) $("reflectDialog").showModal();
}
$("reflectBtn").addEventListener("click", () => openReflection());
document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
$("reflectDialog").addEventListener("close", hushReflection);
$("reflectHear").addEventListener("click", async () => {
  if ($("reflectHear").textContent !== "▶ Hear her") return hushReflection();
  voice.unlock(); // we're inside the tap, so audio may play
  $("reflectHear").textContent = "■ Stop";
  const r = open;
  await voice.loadReflections();
  if (open !== r || inCall || !$("reflectDialog").open || $("reflectHear").textContent !== "■ Stop") return;
  const onlevel = (level, shape) => medusa.setLevel(level, shape);
  voice.speak(r.insight, { onlevel });
  voice.speak(r.question, { onlevel, onend: hushReflection });
});
$("reflectKeep").addEventListener("click", () => {
  const list = keptList();
  keep("medusa.kept", JSON.stringify(list.includes(open.index) ? list.filter((i) => i !== open.index) : [...list, open.index]));
  showKept();
});
$("reflectShare").addEventListener("click", async () => {
  const url = `${location.origin}${location.pathname}?reflection${open.day ? `=${open.day}` : ""}`;
  const text = `“${open.insight} ${open.question}” · Medusa`;
  try {
    if (navigator.share) return await navigator.share({ title: "Medusa's Reflection", text, url });
    await navigator.clipboard.writeText(`${text}\n${url}`);
    $("reflectShare").textContent = "Copied ✓";
  } catch (err) {
    if (err.name === "AbortError") return; // they changed their mind
    $("reflectShare").textContent = "Couldn't copy";
  }
  setTimeout(() => ($("reflectShare").textContent = "Share"), 2500);
});
$("reflectTalk").addEventListener("click", async () => {
  const about = open;
  voice.unlock();
  $("reflectDialog").close();
  await voice.loadReflections();
  beginCall({ about });
});
document.addEventListener("visibilitychange", newToday); // the day may have changed since they last looked
newToday();
if (!LIVE) {
  const asked = new URLSearchParams(location.search).get("reflection");
  if (asked !== null) openReflection(asked || undefined);
}

// ---------- copy the chat ----------
/** Everything said so far, including what she's in the middle of saying. */
const chatSoFar = () => (abortCtrl && replyText.trim() ? [...chat, { you: false, text: replyText.trim() + " …" }] : chat);
const nameOf = (m) => (m.you ? "You" : "Medusa");

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // browsers inside other apps (TikTok, Facebook) often only allow the old way
    const box = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
    box.style.cssText = "position:fixed;top:0;opacity:0";
    $("chatDialog").append(box); // while a dialog is open, only things inside it can be selected
    box.select();
    box.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    box.remove();
    return ok;
  }
}
async function copyChat() {
  const said = chatSoFar();
  $("chatText").replaceChildren(
    ...said.map((m) => {
      const p = Object.assign(document.createElement("p"), { className: m.you ? "from-you" : "from-her" });
      p.append(Object.assign(document.createElement("strong"), { textContent: `${nameOf(m)}: ` }), m.text);
      return p;
    }),
  );
  $("chatNote").textContent = "Copying…";
  if (!$("chatDialog").open) $("chatDialog").showModal();
  $("chatText").scrollTop = $("chatText").scrollHeight;
  const ok = await copyText(["My chat with Medusa", ...said.map((m) => `${nameOf(m)}: ${m.text}`)].join("\n\n"));
  $("chatNote").textContent = ok ? "Copied ✓ Paste it anywhere." : "Your browser wouldn't copy it. Press and hold the text below, then choose Copy.";
}
$("copyBtn").addEventListener("click", copyChat);
$("chatCopy").addEventListener("click", copyChat);

// ---------- live show ----------
// Viewers' comments wait their turn, so she's never cut off by the next one.
let awake = null; // keeps the screen on
function micOff() {
  micOn = false;
  $("micBtn").setAttribute("aria-pressed", "false");
  call.classList.remove("mic-on");
  ears.release(); // the streaming app may need the microphone
}
function showHostBar(on) {
  $("liveForm").hidden = !on;
  call.classList.toggle("host-hidden", !on);
}
function countWaiting() {
  $("liveCount").textContent = waitingRoom.length ? `${waitingRoom.length} waiting` : "Ready";
}
async function keepAwake() {
  try {
    awake = await navigator.wakeLock?.request("screen");
  } catch {
    /* not possible here */
  }
}
function stageOn() {
  countWaiting();
  showHostBar(true);
  keepAwake();
}
function stageOff() {
  waitingRoom.length = 0;
  $("liveForm").hidden = true;
  call.classList.remove("host-hidden");
  awake?.release().catch(() => {});
  awake = null;
}
function nextComment() {
  if (!inCall || !waitingRoom.length || !replyDone || pendingUtterances || (state !== "idle" && state !== "listening")) return;
  const text = waitingRoom.shift();
  countWaiting();
  sendUserMessage(text);
}
if (LIVE) {
  document.body.classList.add("show");
  document.querySelector(".tile.medusa .tag .muted").textContent = "· AI character";
  document.querySelector(".call-label").textContent = "Start the show";
  setInterval(nextComment, 500);
  document.addEventListener("visibilitychange", () => !document.hidden && inCall && keepAwake());
  $("liveHide").addEventListener("click", () => showHostBar(false));
  $("liveStop").addEventListener("click", interruptAndListen);
  $("liveForm").addEventListener("submit", (e) => {
    e.preventDefault();
    // "Maria: how old are you?" pasted in one go works too
    const pasted = $("liveWho").value.trim() ? null : $("liveAsk").value.match(/^@?([\w .'-]{2,30}):\s+(.+)$/s);
    const who = (pasted ? pasted[1] : $("liveWho").value).replace(/[^\p{L}\p{N} .'_-]/gu, "").trim();
    const what = (pasted ? pasted[2] : $("liveAsk").value).trim();
    if (!what) return;
    waitingRoom.push(who ? `${who} asks: ${what}` : what);
    $("liveWho").value = $("liveAsk").value = "";
    $("liveAsk").focus();
    countWaiting();
    nextComment();
  });
}

showMood();
setState("idle");
const BEGIN = LIVE ? "Tap “Start the show” when you're ready" : "Tap “Call Medusa” to begin";
statusEl.textContent = BEGIN;
