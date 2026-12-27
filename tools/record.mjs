// Records Medusa's set lines and daily reflections in her own voice. Run after changing FIXED_LINES in
// moods.js, reflections.js, say.js or her pitch in heart.js:   node tools/record.mjs   (needs Node 20+ and ffmpeg)
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { loadParadee } from "../public/vendor/heart-quick/paradee.mjs";
import { makeLine } from "../public/heart.js";
import { FIXED_LINES } from "../public/moods.js";
import { REFLECTIONS } from "../public/reflections.js";
import { sayable } from "../public/say.js";

const DIR = new URL("../public/voice/", import.meta.url).pathname;
const tts = await loadParadee({ model: "v2g_v3" });

async function record(text, speed, file, kbps) {
  const { data: all, sr: rate, phonemes } = await makeLine(tts, text, speed);
  const peak = all.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const from = Math.max(0, all.findIndex((v) => Math.abs(v) > peak * 0.03) - 0.04 * rate);
  const to = Math.min(all.length, all.findLastIndex((v) => Math.abs(v) > peak * 0.02) + 0.09 * rate);
  const cut = all.slice(from, to);
  const done = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "f32le", "-ar", String(rate), "-ac", "1", "-i", "-", "-ar", "24000", "-b:a", `${kbps}k`, file], { input: Buffer.from(cut.buffer) });
  if (done.status) throw new Error(String(done.stderr));
  return { phonemes, seconds: cut.length / rate, peak };
}

const set = {};
for (const [i, text] of [...new Set([...FIXED_LINES].map((l) => sayable(l.trim())))].entries()) {
  const file = `${String(i + 1).padStart(2, "0")}.mp3`;
  for (const p of [60, 70, 80, 90, 100, 110, 120]) set[text] = { file, phonemes: (await record(text, p / 100, `${DIR}${p}/${file}`, 64)).phonemes };
}
fs.writeFileSync(`${DIR}lines.json`, JSON.stringify(set, null, 1));

const daily = {};
let total = 0;
for (const [k, r] of REFLECTIONS.entries())
  for (const [text, q] of [[r[1], ""], [r[2], "q"]]) {
    const line = sayable(text.trim());
    const file = `${String(k).padStart(2, "0")}${q}.mp3`;
    const made = await record(line, 0.8, `${DIR}reflections/${file}`, 48);
    daily[line] = { file, phonemes: made.phonemes };
    total += made.seconds;
  }
fs.writeFileSync(`${DIR}reflections/lines.json`, JSON.stringify(daily, null, 0));
console.log(Object.keys(set).length, "set lines,", Object.keys(daily).length, "reflection lines,", Math.round(total), "seconds");
