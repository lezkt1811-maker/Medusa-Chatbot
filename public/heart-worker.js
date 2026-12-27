// Makes Medusa's voice, off the main thread so her face keeps moving. Used by voice.js.
//
// Her one voice is "Heart" (v2g+), an American woman, from mesm-tts (Apache-2.0, see vendor/heart-quick).
// It's about 3 MB, lives on this site and runs on the visitor's own device: no account, no limit, no cost.
import { loadParadee } from "./vendor/heart-quick/paradee.mjs";
import { makeLine } from "./heart.js";

let tts = null;
let queue = [];
let busy = false;

self.onmessage = ({ data: msg }) => {
  if (msg.type === "load") load();
  else if (msg.type === "speak") {
    queue.push(msg);
    pump();
  } else if (msg.type === "cancel") queue = []; // drop anything not started yet
};

async function load() {
  try {
    const t0 = performance.now();
    const made = await loadParadee({ model: "v2g_v3" });
    if (!hasSound(await made.synth("Hello. There you are."))) throw new Error("silent audio");
    tts = made;
    self.postMessage({ type: "ready", ms: Math.round(performance.now() - t0) });
    pump();
  } catch (err) {
    self.postMessage({ type: "error", message: String(err?.message || err) });
  }
}

function hasSound(data) {
  let peak = 0;
  for (const v of data) {
    if (!Number.isFinite(v)) return false;
    if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  return peak > 0.02 && peak < 4;
}

async function pump() {
  if (!tts || busy) return;
  const msg = queue.shift();
  if (!msg) return;
  busy = true;
  try {
    const t0 = performance.now();
    const { data, sr, phonemes } = await makeLine(tts, msg.text, msg.speed);
    if (!hasSound(data)) throw new Error("silent audio");
    const slowness = (performance.now() - t0) / 1000 / (data.length / sr); // over 1: slower than she talks
    self.postMessage({ type: "audio", id: msg.id, data, sr, phonemes, slowness }, [data.buffer]);
  } catch (err) {
    self.postMessage({ type: "audio-error", id: msg.id, message: String(err?.message || err) });
  }
  busy = false;
  pump();
}
