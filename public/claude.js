// Talks to Claude in one of two ways:
//  - "server": the Node server (npm start) holds the API key and streams replies over SSE.
//  - "browser": static hosting such as GitHub Pages. The caller pastes their own Anthropic
//    API key; it is kept only in this browser and sent only to api.anthropic.com.
import { buildMessages, buildParams, REFUSAL_LINE } from "./request.js";

const SDK_URL = "https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.8.0/+esm";
const KEY_STORE = "medusa.anthropicKey";

let mode = null;
let info = {};
/** What the server (if any) offers, e.g. { tts: true } when it has an ElevenLabs key. */
export const serverInfo = () => info;
let memoryKey = ""; // used when localStorage is unavailable (private mode, etc.)
let sdkPromise = null;

export async function detectMode() {
  if (mode) return mode;
  try {
    const res = await fetch("api/health", { cache: "no-store" });
    const data = res.ok ? await res.json() : null;
    if (data?.ok) {
      info = data;
      return (mode = "server");
    }
  } catch {
    /* no server: static hosting */
  }
  return (mode = "browser");
}

/** Load the Claude SDK ahead of time so the first reply isn't delayed by it. */
export function warmup() {
  if (mode === "browser") sdkPromise ||= import(SDK_URL).catch((e) => ((sdkPromise = null), Promise.reject(e)));
  sdkPromise?.catch(() => {});
}

export function getKey() {
  try {
    return localStorage.getItem(KEY_STORE) || memoryKey;
  } catch {
    return memoryKey;
  }
}
export function setKey(key) {
  memoryKey = key.trim();
  try {
    localStorage.setItem(KEY_STORE, memoryKey);
  } catch {
    /* keep it in memory for this visit */
  }
}
export function clearKey() {
  memoryKey = "";
  try {
    localStorage.removeItem(KEY_STORE);
  } catch {}
}

export class KeyError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // "need-key" | "bad-key"
  }
}

const abortError = () => new DOMException("aborted", "AbortError");

/** Stream Medusa's reply. Calls onText(chunk) for each piece of text. */
export async function streamReply({ history, snapshot, signal, onText }) {
  await detectMode();
  return mode === "server"
    ? viaServer({ history, snapshot, signal, onText })
    : viaBrowser({ history, snapshot, signal, onText });
}

async function viaServer({ history, snapshot, signal, onText }) {
  const res = await fetch("api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ history, snapshot }),
    signal,
  });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n\n")) !== -1) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const event = raw.match(/^event: (.*)$/m)?.[1];
      const dataLine = raw.match(/^data: (.*)$/m)?.[1];
      if (!event || dataLine === undefined) continue;
      const data = JSON.parse(dataLine);
      if (event === "text") onText(data);
      else if (event === "error") throw new Error(data.message);
    }
  }
}

async function viaBrowser({ history, snapshot, signal, onText }) {
  const apiKey = getKey();
  if (!apiKey) throw new KeyError("need-key", "An Anthropic API key is needed to talk to Medusa here.");

  sdkPromise ||= import(SDK_URL);
  const { default: Anthropic } = await sdkPromise.catch((e) => {
    sdkPromise = null;
    throw new Error("Couldn't load the Claude SDK. Check your connection.", { cause: e });
  });
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

  try {
    const stream = client.beta.messages.stream(buildParams(buildMessages(history, snapshot)), { signal });
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") onText(event.delta.text);
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") onText(REFUSAL_LINE);
  } catch (err) {
    if (signal?.aborted || err instanceof Anthropic.APIUserAbortError) throw abortError();
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
      throw new KeyError("bad-key", "That API key was rejected.");
    }
    if (err instanceof Anthropic.RateLimitError) throw new Error("Too many seekers at once. Breathe, then ask again.");
    if (err instanceof Anthropic.APIConnectionError) throw new Error("Could not reach Claude. Check your connection.");
    if (err instanceof Anthropic.APIError) throw new Error(err.message);
    throw err;
  }
}
