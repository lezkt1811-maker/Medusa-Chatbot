// Medusa's free brain, on Cloudflare Workers. Visitors need no key.
//   GET  /api/health  what she can do right now
//   POST /api/chat    { history, snapshot?, chart?, style?, idle? } -> streamed reply (SSE)
//   POST /api/chart   { images: [jpeg data URLs] } -> { chart }   (reads StarChart13 screenshots)
//   POST /api/stt     recorded audio -> { text }        (hears people in Brave, Firefox...)
//   POST /api/tts     { text, voice } -> audio/mpeg     (Cloudflare's fast voice; no key)
//
// She thinks with Google Gemini's free tier. When a model reaches its free limit she moves to the
// next one, then to Cloudflare's own free AI, so she keeps talking.
//
// GEMINI_API_KEY is a secret: Cloudflare -> Workers -> medusa-chatbot -> Settings ->
// Variables and Secrets. Never put it in this file.
import { MEDUSA_SYSTEM_PROMPT } from "../public/prompt.js";
import { skyFacts } from "../public/sky.js";
import { chartFacts, parseRows } from "../public/chart.js";
import { styleFacts, FIXED_LINES } from "../public/moods.js";

const GOOGLE = "https://generativelanguage.googleapis.com/v1beta/";
const GEMINI_MODELS = [
  ["gemini-3.8-flash", "low"],
  ["gemini-3.5-flash-lite", "minimal"],
];
const BACKUP_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const HEARING_MODEL = "@cf/openai/whisper-large-v3-turbo";
const VOICE_MODEL = "@cf/deepgram/aura-1"; // answers in about half a second
const VOICE_MODEL_2 = "@cf/deepgram/aura-2-en"; // newer, more expressive, just as quick, twice the allowance
const VOICES = { hannah: "luna", autumn: "asteria", diana: "hera", athena: "athena" };
const VOICES_2 = new Set(["pandora", "helena", "juno", "cora", "janus", "theia", "delia", "ophelia"]);
// Her voice and her brain share one free daily allowance (10,000 neurons), and the voice uses it
// fastest: about 1,364 per 1,000 letters; a reply takes about 25 to think up. This many letters a
// day leaves enough for her to keep thinking. Lines she says to everyone are kept, so they're free.
// After that, new calls use the voice made on the visitor's own device until midnight UTC.
const VOICE_LETTERS_A_DAY = 5500;
const ORIGINS = ["https://lezkt1811-maker.github.io", "https://starchart13.com", "https://www.starchart13.com"];
// Google's terms don't allow the free tier for visitors in the EEA, UK or Switzerland:
// they get the Cloudflare brain.
const NO_FREE_GEMINI = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB CH".split(" "));
const MAX_TURNS = 30;
const JPEG = "data:image/jpeg;base64,";
const CHART_PROMPT = `These are screenshots of one StarChart13 astrology chart; a tall screenshot may be cut into overlapping pieces. Copy the planet list exactly as printed, one row per line, in this form:
house|name|degrees|minutes|constellation|Rx
Example: 4|Juno|12|7|Leo|Rx
Leave the last part empty when the row has no Rx. Digits only for numbers. There are 13 signs, including Ophiuchus, and degrees can go above 30. List each row once. Skip anything you can't read; never guess, and don't read positions off a round wheel. If there is no list of rows, reply NONE. No other text.`;

const restUntil = {}; // model -> time when it may be tried again
const resting = (m) => (restUntil[m] || 0) > Date.now();

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": ORIGINS.includes(origin) ? origin : ORIGINS[0],
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400", // otherwise the browser asks permission before almost every message
      Vary: "Origin",
    };
    const json = (data, status = 200) => Response.json(data, { status, headers: { ...cors, "Cache-Control": "no-store" } });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const { pathname } = new URL(request.url);
    const gemini = !!env.GEMINI_API_KEY && !NO_FREE_GEMINI.has(request.cf?.country);
    if (pathname === "/api/health") {
      const left = resting(VOICE_MODEL) ? 0 : Math.max(0, VOICE_LETTERS_A_DAY - (await lettersUsed(env)));
      return json({ ok: true, brain: gemini ? "gemini" : "cloudflare", stt: true, tts: left > 0, voiceLeft: Math.round((100 * left) / VOICE_LETTERS_A_DAY) });
    }
    if (request.method !== "POST") return json({ error: "Not found" }, 404);
    if (!ORIGINS.includes(origin)) return json({ error: "Medusa only answers on her own pages." }, 403);
    if (env.LIMITER) {
      const { success } = await env.LIMITER.limit({ key: `${request.headers.get("CF-Connecting-IP") || "anon"}${pathname}` });
      if (!success) return json({ error: "Ooh, you're fast! Give me one minute, the snakes are dizzy." }, 429);
    }

    try {
      if (pathname === "/api/chat") return await chat(request, env, gemini, cors, json);
      if (pathname === "/api/chart") return await readChart(request, env, json);
      if (pathname === "/api/stt") return await hear(request, env, json);
      if (pathname === "/api/tts") return await say(request, env, ctx, cors, json);
      return json({ error: "Not found" }, 404);
    } catch (err) {
      console.error(pathname, err?.message);
      return json({ error: "Oops, a snake sat on the stars. Try again in a moment." }, 502);
    }
  },
};

// ---------------- thinking ----------------
async function chat(request, env, gemini, cors, json) {
  const body = await request.json().catch(() => ({}));
  const turns = (Array.isArray(body.history) ? body.history : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-MAX_TURNS)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  while (turns.length && turns[0].role !== "user") turns.shift();
  if (turns.at(-1)?.role !== "user") return json({ error: "The last message must come from the caller." }, 400);
  const frame = typeof body.snapshot === "string" && body.snapshot.startsWith(JPEG) && body.snapshot.length < 1.5e6 ? body.snapshot.slice(JPEG.length) : "";

  const today = new Date().toLocaleDateString("en-US", { timeZone: "America/Chicago", dateStyle: "full" });
  const system = `${MEDUSA_SYSTEM_PROMPT}\n\nToday's date is ${today}.${skyFacts(turns)}${chartFacts(body.chart)}${frame ? "" : "\nThere is no camera frame: you can't see the caller, their clothes or their room, so don't mention them."}${styleFacts(body.style, turns, body.idle === true)}`;

  const { readable, writable } = new TransformStream();
  const out = writable.getWriter();
  const enc = new TextEncoder();
  let said = false;
  const send = (event, data) => out.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const onText = (t) => ((said = true), send("text", t));

  (async () => {
    const brains = [];
    let blank = false; // it answered, but without words
    if (gemini) for (const [m, level] of GEMINI_MODELS) if (!resting(m)) brains.push([m, () => askGemini(env, m, level, system, turns, frame, onText)]);
    if (!resting(BACKUP_MODEL)) brains.push([BACKUP_MODEL, () => askCloudflare(env, system, turns, onText)]);
    for (const [model, ask] of brains) {
      try {
        await ask();
        if (said) break;
        blank = true;
      } catch (err) {
        console.error(model, err.message);
        restUntil[model] = Date.now() + (err.rest || 30) * 1000;
        if (said) break; // she already started: keep what she said
      }
    }
    if (said) await send("done", {});
    else if (blank) await send("error", { message: "The snakes tangled my words. Say that again?" });
    else await send("error", { message: "Medusa has used up today's free voice. Come back later." });
  })()
    .catch(() => {}) // the caller interrupted or hung up
    .finally(() => out.close().catch(() => {}));

  return new Response(readable, { headers: { ...cors, "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" } });
}

async function askGemini(env, model, thinkingLevel, system, turns, frame, onText) {
  const contents = turns.map((t) => ({ role: t.role === "user" ? "user" : "model", parts: [{ text: t.content }] }));
  if (frame) contents.at(-1).parts.unshift({ inlineData: { mimeType: "image/jpeg", data: frame } }, { text: "(Live camera frame of the caller.)" });
  const res = await fetch(`${GOOGLE}models/${model}:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents,
      generationConfig: { maxOutputTokens: 1200, thinkingConfig: { thinkingLevel } },
    }),
  });
  if (!res.ok) throw await googleError(res);
  await readEvents(res.body, async (d) => {
    const c = d.candidates?.[0];
    const text = (c?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
    if (text) await onText(text);
    if (d.promptFeedback?.blockReason || c?.finishReason === "SAFETY") {
      await onText(" Nope! Little Susan just covered my mouth with her tail. Ask me something else?");
    }
  });
}

/**
 * Now and then this model sends its own inner markings ("<|channel>thought … <channel|>") as if they were
 * words. This lets only real words through; a marking may arrive split over several pieces.
 */
export function wordsOnly(onText) {
  let buf = "";
  let hidden = false;
  let said = false;
  const give = async (t) => {
    if (!said) t = t.trimStart();
    if (!t) return;
    said = true;
    await onText(t);
  };
  const push = async (piece, last = false) => {
    buf += piece;
    for (;;) {
      if (hidden) {
        const end = buf.indexOf("<channel|>");
        if (end < 0) return void (buf = buf.slice(-9)); // the rest of a marking may still be coming
        buf = buf.slice(end + 10);
        hidden = false;
      }
      const mark = buf.match(/<\|?[a-z_]{1,24}\|?>/);
      if (!mark) break;
      await give(buf.slice(0, mark.index));
      buf = buf.slice(mark.index + mark[0].length);
      hidden = mark[0] === "<|channel>";
    }
    const maybe = last ? null : buf.match(/<\|?[a-z_]{0,24}\|?$/);
    const upTo = maybe ? maybe.index : buf.length;
    await give(buf.slice(0, upTo));
    buf = buf.slice(upTo);
  };
  return { push, end: () => push("", true), get said() { return said; } };
}

/** Asks once more if the first answer had no words in it. */
async function askCloudflare(env, system, turns, onText) {
  for (let tries = 0; tries < 2; tries++) {
    const words = wordsOnly(onText);
    await askCloudflareOnce(env, system, turns, words.push);
    await words.end();
    if (words.said) return;
    console.warn(BACKUP_MODEL, "answered without words");
  }
}

async function askCloudflareOnce(env, system, turns, onText) {
  const stream = await env.AI.run(
    BACKUP_MODEL,
    {
      messages: [{ role: "system", content: system }, ...turns],
      stream: true,
      max_tokens: 220, // short turns; this only stops a runaway
      chat_template_kwargs: { enable_thinking: false },
    },
    // Same place every time, where her persona is already loaded: quicker, and half the allowance.
    // It holds only the start that all chats share, so nothing about a caller is in this name.
    { extraHeaders: { "x-session-affinity": "medusa" } },
  );
  await readEvents(stream, async (d) => {
    const text = d.choices?.[0]?.delta?.content ?? d.response;
    if (text) await onText(String(text));
  });
}

/** Google says how long to wait; a used-up day rests that model for an hour at a time. */
async function googleError(res) {
  const detail = await res.text().catch(() => "");
  const err = new Error(`${res.status} ${detail.slice(0, 300)}`);
  if (res.status === 429) err.rest = /PerDay/i.test(detail) ? 3600 : Number(detail.match(/"retryDelay":\s*"(\d+)/)?.[1]) || 60;
  else if (res.status < 500) err.rest = 600; // bad key or unknown model
  return err;
}

/** Read a server-sent-events stream, passing each JSON message to onData. */
async function readEvents(stream, onData) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    buf += done ? "\n" : value;
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      const data = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (data.startsWith("{")) await onData(JSON.parse(data));
    }
    if (done) return;
  }
}

// ---------------- reading a chart ----------------
/** Reads the placements off the screenshots. Pictures are read once and never stored. */
async function readChart(request, env, json) {
  const body = await request.json().catch(() => ({}));
  const images = (Array.isArray(body.images) ? body.images : []).filter((s) => typeof s === "string" && s.startsWith(JPEG) && s.length < 1.5e6).slice(0, 4);
  if (!images.length) return json({ error: "Those pictures didn't come through. Try again." }, 400);
  // all the pictures go in one request: read apart, she misses the rows below a cut
  let reply;
  try {
    const r = await env.AI.run(BACKUP_MODEL, {
      messages: [{ role: "user", content: [{ type: "text", text: CHART_PROMPT }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))] }],
      max_tokens: 1200,
      temperature: 0,
      chat_template_kwargs: { enable_thinking: false },
    });
    reply = r.choices?.[0]?.message?.content ?? r.response ?? "";
  } catch (err) {
    console.error("chart", err.message);
    const used = /neuron|allocation/i.test(err.message);
    return json({ error: used ? "Today's free chart readings are used up. Try again tomorrow." : "I couldn't read those just now. Try again in a moment." }, used ? 429 : 502);
  }
  const chart = parseRows(reply);
  const has = (name) => chart.some((r) => r.name === name);
  if (has("Sun") && has("Moon")) return json({ chart });
  if (chart.length) return json({ error: "I can only see part of the list. Take the screenshot with every planet showing, then try again." }, 422);
  return json({ error: "I can't find the list of planets. Add the screenshot that shows House, Name, Deg and Sign." }, 422);
}

// ---------------- hearing ----------------
async function hear(request, env, json) {
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length || bytes.length > 3e6) return json({ error: "Didn't catch that, try again" }, 400);
  try {
    const r = await env.AI.run(HEARING_MODEL, { audio: toBase64(bytes), language: "en", initial_prompt: "Medusa, Ophiuchus, StarChart13, 13-sign astrology, true-sky zodiac." });
    return json({ text: (r.text || "").trim() });
  } catch (err) {
    console.error(HEARING_MODEL, err.message);
    const used = /neuron|allocation|limit/i.test(err.message);
    return json({ error: used ? "Listening hit today's free limit" : "Didn't catch that, try again" }, used ? 429 : 400);
  }
}

function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}

// ---------------- speaking ----------------
let spoken = { day: "", letters: Infinity }; // the count as this copy of the Worker last saw it
/** Adds to today's count of spoken letters and returns the total. If it can't count, she doesn't spend. */
async function lettersUsed(env, more = 0) {
  try {
    const day = new Date().toISOString().slice(0, 10);
    if (spoken.day !== day) spoken = { day, letters: Infinity }; // not known yet
    const row = await env.DB.prepare("INSERT INTO voice (day, chars) VALUES (?1, ?2) ON CONFLICT (day) DO UPDATE SET chars = chars + ?2 RETURNING chars").bind(day, more).first();
    spoken = { day, letters: row.chars };
    return row.chars;
  } catch (err) {
    console.error("voice count", err.message);
    return Infinity;
  }
}

const lines = new Map(); // fixed lines this copy of the Worker has already read
async function keptLine(env, line) {
  if (lines.has(line)) return lines.get(line);
  try {
    const row = await env.DB.prepare("SELECT sound FROM lines WHERE line = ?1").bind(line).first();
    if (!row?.sound) return null;
    lines.set(line, new Uint8Array(row.sound));
    return lines.get(line);
  } catch {
    return null; // nothing kept yet
  }
}
async function keepLine(env, line, data) {
  try {
    await env.DB.batch([
      env.DB.prepare("CREATE TABLE IF NOT EXISTS lines (line TEXT PRIMARY KEY, sound BLOB)"),
      env.DB.prepare("INSERT OR REPLACE INTO lines (line, sound) VALUES (?1, ?2)").bind(line, data),
    ]);
  } catch (err) {
    console.error("keep line", err.message);
  }
}
async function say(request, env, ctx, cors, json) {
  const body = await request.json().catch(() => ({}));
  const text = typeof body.text === "string" ? body.text.trim().slice(0, 400) : "";
  if (!text) return json({ error: { message: "text is required" } }, 400);
  const rest = (why = "resting") => json({ error: { message: `Instant voice is ${why}` } }, 429);
  const sound = (data) => new Response(data, { headers: { ...cors, "Content-Type": "audio/mpeg" } });
  const newer = VOICES_2.has(body.voice);
  const speaker = newer ? body.voice : Object.hasOwn(VOICES, String(body.voice)) ? VOICES[body.voice] : VOICES.hannah;
  const cost = text.length * (newer ? 2 : 1);
  const fixed = FIXED_LINES.has(text);
  const line = `${newer ? "2:" : ""}${speaker}|${text}`;
  const kept = fixed && (await keptLine(env, line));
  if (kept) return sound(kept);
  if (resting(VOICE_MODEL)) return rest("used up");
  const count = lettersUsed(env, cost);
  // Well under the limit: count and speak at the same time. Near it, or unsure: count first.
  const room = spoken.day === new Date().toISOString().slice(0, 10) && spoken.letters + cost < VOICE_LETTERS_A_DAY - 500;
  if (!room && (await count) > VOICE_LETTERS_A_DAY) return rest("used up");
  try {
    const res = await env.AI.run(newer ? VOICE_MODEL_2 : VOICE_MODEL, { text, speaker }, { returnRawResponse: true });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
    if (!fixed) {
      ctx?.waitUntil?.(count);
      return sound(res.body);
    }
    const data = await res.arrayBuffer();
    ctx?.waitUntil?.(keepLine(env, line, data));
    return sound(data);
  } catch (err) {
    console.error(VOICE_MODEL, err.message);
    const used = /neuron|allocation/i.test(err.message);
    if (used) restUntil[VOICE_MODEL] = Date.now() + 3600e3; // a passing hiccup is simply tried again
    return rest(used ? "used up" : "resting");
  }
}
