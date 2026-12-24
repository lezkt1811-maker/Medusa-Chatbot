// Medusa's free brain, on Cloudflare Workers. Visitors need no key.
//   GET  /api/health  what she can do right now
//   POST /api/chat    { history, snapshot? } -> streamed reply (SSE)
//   POST /api/stt     recorded audio -> { text }        (hears people in Brave, Firefox...)
//   POST /api/tts     { text, voice } -> audio/wav      (Gemini voice; needs GEMINI_API_KEY)
//
// She thinks with Google Gemini's free tier. When a model reaches its free limit she moves to the
// next one, then to Cloudflare's own free AI, so she keeps talking.
//
// GEMINI_API_KEY is a secret: Cloudflare -> Workers -> medusa-chatbot -> Settings ->
// Variables and Secrets. Never put it in this file.
import { MEDUSA_SYSTEM_PROMPT } from "../public/prompt.js";

const GOOGLE = "https://generativelanguage.googleapis.com/v1beta/";
const GEMINI_MODELS = [
  ["gemini-3.8-flash", "low"],
  ["gemini-3.5-flash-lite", "minimal"],
];
const BACKUP_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const HEARING_MODEL = "@cf/openai/whisper-large-v3-turbo";
const VOICE_MODEL = "gemini-3.8-flash-lite-tts";
const VOICES = { hannah: "Sulafat", autumn: "Despina", diana: "Kore" };
const ORIGINS = ["https://lezkt1811-maker.github.io", "https://starchart13.com", "https://www.starchart13.com"];
// Google's terms don't allow the free tier for visitors in the EEA, UK or Switzerland:
// they get the Cloudflare brain.
const NO_FREE_GEMINI = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB CH".split(" "));
const MAX_TURNS = 30;
const JPEG = "data:image/jpeg;base64,";

const restUntil = {}; // model -> time when it may be tried again
const resting = (m) => (restUntil[m] || 0) > Date.now();

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": ORIGINS.includes(origin) ? origin : ORIGINS[0],
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      Vary: "Origin",
    };
    const json = (data, status = 200) => Response.json(data, { status, headers: { ...cors, "Cache-Control": "no-store" } });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const { pathname } = new URL(request.url);
    const gemini = !!env.GEMINI_API_KEY && !NO_FREE_GEMINI.has(request.cf?.country);
    if (pathname === "/api/health") {
      return json({ ok: true, brain: gemini ? "gemini" : "cloudflare", stt: true, tts: gemini && !resting(VOICE_MODEL) });
    }
    if (request.method !== "POST") return json({ error: "Not found" }, 404);
    if (!ORIGINS.includes(origin)) return json({ error: "Medusa only answers on her own pages." }, 403);
    if (env.LIMITER) {
      const { success } = await env.LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") || "anon" });
      if (!success) return json({ error: "Ooh, you're fast! Give me one minute, the snakes are dizzy." }, 429);
    }

    try {
      if (pathname === "/api/chat") return await chat(request, env, gemini, cors, json);
      if (pathname === "/api/stt") return await hear(request, env, json);
      if (pathname === "/api/tts") return await say(request, env, gemini, cors, json);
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
  const system = `${MEDUSA_SYSTEM_PROMPT}\n\nToday's date is ${today}.${skyFacts(turns)}${frame ? "" : "\nThere is no camera frame: you can't see the caller, their clothes or their room, so don't mention them."}`;

  const { readable, writable } = new TransformStream();
  const out = writable.getWriter();
  const enc = new TextEncoder();
  let said = false;
  const send = (event, data) => out.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const onText = (t) => ((said = true), send("text", t));

  (async () => {
    const brains = [];
    if (gemini) for (const [m, level] of GEMINI_MODELS) if (!resting(m)) brains.push([m, () => askGemini(env, m, level, system, turns, frame, onText)]);
    if (!resting(BACKUP_MODEL)) brains.push([BACKUP_MODEL, () => askCloudflare(env, system, turns, onText)]);
    for (const [model, ask] of brains) {
      try {
        await ask();
        if (said) break;
      } catch (err) {
        console.error(model, err.message);
        restUntil[model] = Date.now() + (err.rest || 30) * 1000;
        if (said) break; // she already started: keep what she said
      }
    }
    if (said) await send("done", {});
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

async function askCloudflare(env, system, turns, onText) {
  const stream = await env.AI.run(BACKUP_MODEL, {
    messages: [{ role: "system", content: system }, ...turns],
    stream: true,
    max_tokens: 400,
    chat_template_kwargs: { enable_thinking: false },
  });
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

// ---------------- signs, worked out here so she never gets one wrong ----------------
// [month, first day, sign]: true-sky dates from starchart13.com/true-sky-zodiac-dates.html
const TRUE_SKY = [[1, 20, "Capricorn"], [2, 16, "Aquarius"], [3, 12, "Pisces"], [4, 19, "Aries"], [5, 14, "Taurus"], [6, 22, "Gemini"], [7, 21, "Cancer"], [8, 11, "Leo"], [9, 17, "Virgo"], [10, 31, "Libra"], [11, 23, "Scorpio"], [11, 29, "Ophiuchus"], [12, 18, "Sagittarius"]];
const TROPICAL = [[1, 20, "Aquarius"], [2, 19, "Pisces"], [3, 21, "Aries"], [4, 20, "Taurus"], [5, 21, "Gemini"], [6, 21, "Cancer"], [7, 23, "Leo"], [8, 23, "Virgo"], [9, 23, "Libra"], [10, 23, "Scorpio"], [11, 22, "Sagittarius"], [12, 22, "Capricorn"]];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth twenty-first twenty-second twenty-third twenty-fourth twenty-fifth twenty-sixth twenty-seventh twenty-eighth twenty-ninth thirtieth thirty-first".split(" ");
const signOn = (table, m, d) => (table.findLast(([sm, sd]) => m > sm || (m === sm && d >= sd)) || table.at(-1))[2];

function findDates(text) {
  const t = text.toLowerCase().replace(/(twenty|thirty) (?=[a-z]+(st|nd|rd|th)\b)/g, "$1-");
  const mon = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
  const day = `(\\d{1,2}(?!\\d)|${[...DAYS].reverse().join("|")})(?:st|nd|rd|th)?`;
  const month = (w) => MONTHS.findIndex((m) => m.toLowerCase().startsWith(w.slice(0, 3))) + 1;
  const num = (w) => Number(w) || DAYS.indexOf(w) + 1;
  const found = [];
  for (const m of t.matchAll(new RegExp(`\\b${mon}\\.? (?:the )?${day}\\b`, "g"))) found.push([month(m[1]), num(m[2])]);
  for (const m of t.matchAll(new RegExp(`\\b${day} (?:of )?${mon}\\b`, "g"))) found.push([month(m[2]), num(m[1])]);
  for (const m of t.matchAll(/\b(\d{1,2})[/-](\d{1,2})(?:[/-]\d{2,4})?\b/g)) found.push([Number(m[1]), Number(m[2])]);
  return found.filter(([m, d]) => m >= 1 && m <= 12 && d >= 1 && d <= 31);
}

/** Exact signs for today and for any dates the caller has mentioned. */
function skyFacts(turns) {
  const [tm, td] = new Date().toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "numeric", day: "numeric" }).split("/").map(Number);
  let facts = `\nThe Sun is in ${signOn(TRUE_SKY, tm, td)} today in the true sky.`;
  const dates = turns.filter((x) => x.role === "user").flatMap((x) => findDates(x.content)).slice(-4);
  for (const [m, d] of new Map(dates.map((x) => [x.join(), x])).values()) {
    const sky = signOn(TRUE_SKY, m, d);
    const edge = TRUE_SKY.some(([sm, sd]) => sm === m && (d === sd || d === sd - 1));
    facts += `\nCalculated fact, state it exactly: someone born ${MONTHS[m - 1]} ${d} has a true-sky Sun in ${sky}; the usual horoscope calls them ${signOn(TROPICAL, m, d)}.${edge ? " That day is on a boundary, so the exact year and time decide it." : ""}`;
  }
  return facts;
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
async function say(request, env, gemini, cors, json) {
  const { text, voice } = await request.json().catch(() => ({}));
  if (typeof text !== "string" || !text.trim()) return json({ error: { message: "text is required" } }, 400);
  if (!gemini || resting(VOICE_MODEL)) return json({ error: { message: "Instant voice is resting" } }, 429);
  const res = await fetch(`${GOOGLE}interactions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify({
      model: VOICE_MODEL,
      input: [{ type: "user_input", content: [{ type: "text", text: text.trim().slice(0, 400) }] }],
      response_format: { type: "audio" },
      generation_config: { speech_config: [{ voice: VOICES[voice] || VOICES.hannah }] },
    }),
  });
  let audio;
  if (res.ok) {
    const d = await res.json();
    audio = (d.steps || []).flatMap((s) => s.content || []).findLast((c) => c.type === "audio")?.data;
  }
  if (!audio) {
    const err = res.ok ? new Error("no audio in reply") : await googleError(res);
    console.error(VOICE_MODEL, err.message);
    restUntil[VOICE_MODEL] = Date.now() + (err.rest || 60) * 1000;
    return json({ error: { message: "Instant voice is resting" } }, 429);
  }
  return new Response(Uint8Array.from(atob(audio), (c) => c.charCodeAt(0)), { headers: { ...cors, "Content-Type": "audio/wav" } });
}
