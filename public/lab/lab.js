// VOICE LAB ONLY: Medusa herself doesn't use this file.
import { BRAIN_URL } from "../config.js";
import { sayable } from "../say.js";
const $ = (id) => document.getElementById(id);
const PASSAGES = {
  a: "Welcome back. I've been thinking about something you said. Sometimes the truth isn't hidden because it's complicated. Sometimes it's hidden because nobody wants to look at it.",
  b: "You don't have to explain away somebody else's behavior to make yourself feel better. Your boundaries matter. You are allowed to say no.",
  c: "Look carefully. Not everything that shines deserves your trust. Sometimes the most important thing you can do is stop, observe, and listen to what your instincts are telling you.",
};
// deep: half-steps lower. files: recorded ahead, because this engine is too slow or too big to try live here.
const VOICES = [
  { id: "now", name: "1. Heart, as Medusa has now", about: "The full-size engine. Recorded, because phones make it slowly. 96 MB.", files: "now", engine: "now", speed: 0.8 },
  { id: "quick", name: "2. Heart, quick", about: "The same woman, taught to a tiny engine. About 3 MB. Made live on this device.", engine: "v2g_v3", speed: 0.85 },
  { id: "quick1", name: "3. Heart, quick, a little deeper", about: "Same as 2, lowered slightly to sound more mature.", engine: "v2g_v3", speed: 0.85, deep: 1.2 },
  { id: "quick2", name: "4. Heart, quick, deeper", about: "Same as 2, lowered more.", engine: "v2g_v3", speed: 0.85, deep: 2.2 },
  { id: "small", name: "5. Heart, smallest", about: "An even smaller version. About 2 MB. Live.", engine: "v3", speed: 0.85 },
  { id: "hadley", name: "6. Hadley", about: "A different American woman, calm. About 7 MB. Live.", engine: "hadley", speed: 0.92 },
  { id: "everly", name: "7. Everly", about: "A different American woman, soft. About 7 MB. Live.", engine: "everly", speed: 0.92 },
  { id: "wren", name: "8. Wren", about: "A different American woman. About 7 MB. Live.", engine: "wren", speed: 0.92 },
  { id: "lilith", name: "9. The voice Lilith uses", about: "Deeper and unhurried. Recorded. 145 MB download.", files: "lilith" },
  { id: "clear", name: "10. Clear", about: "Same engine as 9, a clearer reader. Recorded. 145 MB download.", files: "clear" },
  { id: "phone", name: "11. This phone's own voice", about: "Built in, nothing to download. Different on every phone.", engine: "phone" },
];

// ---------- notes ----------
const began = performance.now();
const log = (t) => {
  $("log").textContent += `${((performance.now() - began) / 1000).toFixed(1).padStart(6)}s  ${t}\n`;
  $("log").scrollTop = 1e9;
};
const sec = (ms) => (ms / 1000).toFixed(2);
log(`${navigator.hardwareConcurrency} processor cores, ${navigator.deviceMemory || "?"} GB memory, ${navigator.userAgent.match(/Android [\d.]+|iPhone OS [\d_]+|Linux|Windows|Mac OS X/)?.[0]}`);
addEventListener("error", (e) => log(`ERROR ${e.message}`));
addEventListener("offline", () => log("Internet lost"));
addEventListener("online", () => log("Internet back"));
document.addEventListener("visibilitychange", () => log(document.hidden ? "You left this tab" : `You came back (sound: ${ctx?.state || "not started"})`));

// ---------- voices ----------
let ctx;
function wake() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "interactive" });
    ctx.onstatechange = () => log(`Sound is now ${ctx.state}`);
  }
  if (ctx.state !== "running") ctx.resume();
}
const engines = {};
function engine(name) {
  return (engines[name] ||= new Promise((resolve, reject) => {
    const own = name === "now";
    const w = new Worker(new URL(own ? "../kokoro-worker.js" : "./quick-worker.js", import.meta.url), { type: "module" });
    const waiting = new Map();
    const t0 = performance.now();
    let id = 0;
    w.onerror = (e) => reject(new Error(e.message || "the voice didn't start"));
    w.onmessage = ({ data: m }) => {
      if (m.type === "ready") {
        log(`${name}: ready in ${sec(performance.now() - t0)} s${m.bytes ? `, ${(m.bytes / 1e6).toFixed(1)} MB downloaded, ${(m.memory / 1e6).toFixed(0)} MB memory` : ""}`);
        resolve({ make: (text, speed) => new Promise((ok, no) => (waiting.set(++id, [ok, no, performance.now()]), w.postMessage({ type: "speak", id, text, speed }))) });
      } else if (m.type === "error") reject(new Error(m.message));
      else if (m.type === "audio") {
        const [ok, , since] = waiting.get(m.id);
        waiting.delete(m.id);
        ok({ data: m.data, sr: m.sr, ms: m.ms ?? performance.now() - since });
      } else if (m.type === "audio-error") waiting.get(m.id)?.[1](new Error(m.message));
    };
    w.postMessage(own ? { type: "load", engine: "cpu" } : { type: "load", voice: name });
  }).catch((e) => {
    delete engines[name];
    log(`ERROR ${name}: ${e.message}`);
    throw e;
  }));
}
/** The sound of one sentence: silence trimmed off both ends, level evened. */
async function make(v, text) {
  const rate = 2 ** (-(v.deep || 0) / 12);
  const { data, sr, ms } = await (await engine(v.engine)).make(sayable(text), v.speed / rate);
  let peak = 0;
  for (const x of data) peak = Math.max(peak, Math.abs(x));
  let a = 0, b = data.length - 1;
  while (a < b && Math.abs(data[a]) < peak * 0.02) a++;
  while (b > a && Math.abs(data[b]) < peak * 0.015) b--;
  a = Math.max(0, a - sr * 0.02);
  b = Math.min(data.length, b + sr * 0.06);
  const cut = data.subarray(a, b);
  const buffer = ctx.createBuffer(1, cut.length, sr);
  buffer.getChannelData(0).set(cut.map((x) => (x / (peak || 1)) * 0.8));
  return { buffer, rate, ms, length: buffer.duration / rate };
}
let sounding = [];
function hush() {
  for (const s of sounding) try { s.stop(); } catch {}
  sounding = [];
  speechSynthesis?.cancel();
  recorded.pause();
}
function play({ buffer, rate }, at) {
  const s = ctx.createBufferSource();
  s.buffer = buffer;
  s.playbackRate.value = rate;
  s.connect(ctx.destination);
  s.start(at);
  sounding.push(s);
}
const sentences = (t) => t.match(/[^.!?…]+(?:[.!?…]+["”’')]*|$)/g)?.map((s) => s.trim()).filter(Boolean) || [];
/** Median pitch in Hz: a rough measure of how deep a voice is. */
function pitch(buffer, rate) {
  const x = buffer.getChannelData(0), sr = buffer.sampleRate, N = 1024, found = [];
  for (let o = 0; o + N * 2 < x.length; o += 2400) {
    let e = 0;
    for (let i = 0; i < N; i++) e += x[o + i] ** 2;
    if (e / N < 0.004) continue;
    let best = 0, at = 0;
    for (let lag = Math.floor(sr / 350); lag < sr / 90; lag++) {
      let c = 0, e2 = 0;
      for (let i = 0; i < N; i++) (c += x[o + i] * x[o + i + lag]), (e2 += x[o + i + lag] ** 2);
      c /= Math.sqrt(e * e2) || 1;
      if (c > best + 0.02) (best = c), (at = lag);
    }
    if (best > 0.7) found.push((sr / at) * rate);
  }
  return Math.round(found.sort((p, q) => p - q)[found.length >> 1] || 0);
}

// ---------- 1. listening ----------
const recorded = new Audio();
const phoneVoices = () => (window.speechSynthesis?.getVoices() || []).filter((v) => /^en[-_]US/i.test(v.lang));
for (const v of VOICES) {
  const box = document.createElement("div");
  box.className = "voice";
  box.innerHTML = `<b></b><p class="soft"></p><div class="abc"></div>`;
  box.querySelector("b").textContent = v.name;
  const about = box.querySelector("p");
  about.textContent = v.about;
  for (const k of "abc") {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: `▶ ${k.toUpperCase()}` });
    b.addEventListener("click", async () => {
      wake();
      hush();
      document.querySelectorAll(".abc .on").forEach((x) => x.classList.remove("on"));
      b.classList.add("on");
      if (v.files) {
        recorded.src = `lab/samples/${v.files}-${k}.mp3`;
        return recorded.play();
      }
      if (v.engine === "phone") {
        const voice = phoneVoices()[0];
        if (!voice) return (about.textContent = "This browser has no American voice built in.");
        const u = new SpeechSynthesisUtterance(PASSAGES[k]);
        u.voice = voice;
        about.textContent = `Playing: ${voice.name}`;
        return speechSynthesis.speak(u);
      }
      about.textContent = "Getting this voice…";
      try {
        const t0 = performance.now();
        const parts = [];
        for (const s of sentences(PASSAGES[k])) parts.push(await make(v, s));
        if (!b.classList.contains("on")) return;
        let at = ctx.currentTime + 0.05, sound = 0;
        for (const p of parts) (play(p, at), (at += p.length + 0.22), (sound += p.length));
        const work = parts.reduce((t, p) => t + p.ms, 0) / 1000;
        about.textContent = `${v.about} This took ${work.toFixed(2)} s to make ${sound.toFixed(1)} s of speech. Pitch about ${pitch(parts[1].buffer, parts[1].rate)} Hz.`;
        log(`${v.id} ${k.toUpperCase()}: ${work.toFixed(2)} s for ${sound.toFixed(1)} s of speech (${(sound / work).toFixed(0)} times faster than talking), pitch ${pitch(parts[1].buffer, parts[1].rate)} Hz, ${sec(performance.now() - t0)} s in all`);
      } catch (e) {
        about.textContent = `This voice didn't load: ${e.message}`;
      }
    });
    box.querySelector(".abc").append(b);
  }
  $("voices").append(box);
}

// ---------- 2. talking ----------
for (const v of VOICES.filter((v) => v.engine && v.engine !== "phone")) $("pick").add(new Option(v.name, v.id));
$("pick").value = "quick1";
const STAGES = [
  ["reach", "Her server answers"],
  ["first", "First word thought up"],
  ["done", "Whole answer thought up"],
  ["voice", "Voice starts being made"],
  ["speak", "First spoken word"],
  ["gap", "Silence between sentences"],
  ["end", "She finishes talking"],
];
const seen = [];
function showTimes() {
  $("times").replaceChildren(
    ...STAGES.map(([k, name]) => {
      const all = seen.flatMap((r) => (k === "gap" ? r.gaps : [r[k]])).filter((x) => x !== undefined);
      const last = k === "gap" ? Math.max(...(seen.at(-1)?.gaps || []), 0) : seen.at(-1)?.[k];
      const tr = document.createElement("tr");
      for (const t of [name, last === undefined ? "" : sec(last), all.length ? sec(all.reduce((p, q) => p + q, 0) / all.length) : "", all.length ? sec(Math.max(...all)) : ""]) tr.append(Object.assign(document.createElement("td"), { textContent: t }));
      return tr;
    }),
  );
}
showTimes();
let history = [];
let cutNext = false;
let run = 0; // changes when a newer question or Stop takes over
const PAUSE = 0.2; // the breath between sentences

async function answer(question, onText, mine) {
  for (let attempt = 0; ; attempt++) {
    let got = "";
    try {
      const ctrl = new AbortController();
      const res = await fetch(BRAIN_URL + "api/chat", { method: "POST", signal: ctrl.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ history: [...history, { role: "user", content: question }], style: { mode: "oracle", humor: "medium" } }) });
      if (!res.ok) throw new Error(`her server said ${res.status}`);
      mine.reach ??= performance.now() - mine.t0;
      if (cutNext) {
        cutNext = false;
        ctrl.abort();
        log("Connection cut on purpose");
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        const events = buf.split("\n\n");
        buf = events.pop();
        for (const e of events) {
          const data = JSON.parse(e.match(/^data: (.*)$/m)?.[1] || "null");
          if (/^event: text/.test(e)) (got += data), onText(data);
          if (/^event: error/.test(e)) throw new Error(data.message);
        }
      }
      if (!got) throw new Error("an empty answer");
      return got;
    } catch (e) {
      if (got || attempt >= 3) throw e;
      log(`Trying again after: ${e.message}`);
      await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
    }
  }
}

async function talk(question) {
  const me = ++run;
  wake();
  hush();
  const v = VOICES.find((x) => x.id === $("pick").value);
  $("state").textContent = "Getting the voice ready…";
  await engine(v.engine);
  if (me !== run) return;
  $("state").textContent = "Thinking…";
  $("said").textContent = "";
  const mine = { t0: performance.now(), gaps: [] };
  let buf = "", end = 0, line = Promise.resolve(), failed;
  const say = (s) => {
    mine.voice ??= performance.now() - mine.t0;
    line = line.then(async () => {
      if (me !== run || failed) return;
      const p = await make(v, s);
      if (me !== run) return;
      const now = ctx.currentTime;
      const at = Math.max(now + 0.03, end ? end + PAUSE : 0);
      if (end) mine.gaps.push((at - end) * 1000);
      else mine.speak = performance.now() - mine.t0 + (at - now + (ctx.outputLatency || ctx.baseLatency || 0)) * 1000;
      play(p, at);
      end = at + p.length;
      $("state").textContent = "Speaking…";
    }).catch((e) => ((failed = e), log(`ERROR voice: ${e.message}`)));
  };
  const flush = (all) => {
    for (;;) {
      const m = buf.match(/^\s*(.+?[.!?…]+["”’')]*)(?=\s)/s);
      if (!m) break;
      say(m[1]);
      buf = buf.slice(m[0].length);
    }
    if (all && buf.trim()) say(buf.trim()), (buf = "");
  };
  try {
    const text = await answer(question, (t) => {
      mine.first ??= performance.now() - mine.t0;
      if (me !== run) return;
      $("said").textContent += t;
      buf += t;
      flush();
    }, mine);
    mine.done = performance.now() - mine.t0;
    if (me !== run) return;
    flush(true);
    await line;
    history = [...history, { role: "user", content: question }, { role: "assistant", content: text }].slice(-28);
    mine.end = performance.now() - mine.t0 + Math.max(0, end - ctx.currentTime) * 1000;
    // wait on the sound's own clock, so a slept phone or a hidden tab is noticed
    while (me === run && ctx.currentTime < end) await new Promise((r) => setTimeout(r, 100));
    if (me !== run) return;
    seen.push(mine);
    showTimes();
    log(`#${seen.length} [${v.id}] server ${sec(mine.reach)} · first word thought ${sec(mine.first)} · all thought ${sec(mine.done)} · voice begins ${sec(mine.voice)} · SPEAKS ${sec(mine.speak)} · silences ${mine.gaps.map(sec).join(" ") || "none"} · finished ${sec(mine.end)} · ${text.split(/\s+/).length} words`);
    $("state").textContent = "Your turn.";
    return true;
  } catch (e) {
    log(`ERROR ${e.message}`);
    $("state").textContent = e.message;
  }
}
$("send").addEventListener("click", () => {
  const q = $("ask").value.trim();
  if (q) (($("ask").value = ""), (auto = 0), talk(q));
});
$("ask").addEventListener("keydown", (e) => e.key === "Enter" && $("send").click());

// ---------- 3. automatic tests ----------
const QUESTIONS = [
  "Hi. Who are you?",
  "My friend only calls when she needs something. What am I not seeing?",
  "She did help me move once, a few years ago. Does that change it?",
  "Can you explain, in detail, how to set a boundary with someone who sulks, what to say, and what to do when they push back? Take several paragraphs.",
  "What was the first part again?",
  "Is Ophiuchus real?",
  "I was born December 3rd. What sign am I?",
  "Tell me the longer story of your sisters and where you came from.",
  "I keep saying yes when I mean no. Why?",
  "Give me one thing to try tomorrow.",
];
let auto = 0;
async function test(minutes) {
  const me = ++auto;
  if (!minutes) history = [];
  const first = seen.length, t0 = performance.now();
  log(minutes ? `--- ${minutes}-minute test begins` : "--- 10-question test begins");
  for (let i = 0; auto === me && (minutes ? performance.now() - t0 < minutes * 60000 : i < 10); i++) {
    const turn = performance.now();
    if (!(await talk(QUESTIONS[i % 10])) && auto === me) await new Promise((r) => setTimeout(r, 3000));
    const rest = minutes ? Math.max(800, 30000 - (performance.now() - turn)) : 800;
    await new Promise((r) => setTimeout(r, rest));
  }
  const mine = seen.slice(first);
  if (!mine.length) return;
  const avg = (k, set = mine) => sec(set.reduce((t, r) => t + r[k], 0) / set.length);
  const gaps = mine.flatMap((r) => r.gaps);
  const half = mine.length >> 1;
  log(`--- ${auto === me ? "finished" : "stopped"}: ${mine.length} answers in ${((performance.now() - t0) / 60000).toFixed(1)} min`);
  log(`average: first word thought ${avg("first")} · SPEAKS ${avg("speak")} · silence between sentences ${gaps.length ? sec(gaps.reduce((p, q) => p + q, 0) / gaps.length) : "none"}`);
  log(`longest: wait to speak ${sec(Math.max(...mine.map((r) => r.speak)))} · silence ${sec(Math.max(0, ...gaps))}`);
  if (half) log(`first half speaks after ${avg("speak", mine.slice(0, half))}, second half ${avg("speak", mine.slice(half))}`);
  if (performance.memory) log(`page memory ${(performance.memory.usedJSHeapSize / 1e6).toFixed(0)} MB`);
}
$("ten").addEventListener("click", () => (wake(), test()));
$("long").addEventListener("click", () => (wake(), test(15)));
$("cut").addEventListener("click", () => ((cutNext = true), log("The next answer's connection will be cut once")));
$("stop").addEventListener("click", () => (auto++, run++, hush(), ($("state").textContent = "Stopped.")));
$("copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("log").textContent).then(() => ($("copy").textContent = "Copied ✓"), () => ($("copy").textContent = "Couldn't copy: take a screenshot"));
  setTimeout(() => ($("copy").textContent = "Copy the results"), 2500);
});
