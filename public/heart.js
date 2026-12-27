// Shared by her live voice (heart-worker.js) and her recorded lines (tools/record.mjs), so both sound the same.
import { tokenize } from "./vendor/heart-quick/frontend/tokenizer.mjs";

/** Her pitch: 1 is Heart as she comes, lower is deeper. Her speed isn't affected. Record her lines again after changing it. */
export const DEEPER = 0.94;

// Names the engine gets wrong, fixed by their sounds: [what it makes, what it should be]. The words arrive as say.js spells them.
const NAMES = [
  [/mˈ?əd[ˈˌ]?u[sz]ə/g, "mədˈusə"], // Medusa, with an s
  [/ˈɔfi jˈʊkəz/g, "ˌɔfi jˈukəs"], // Ophiuchus
  [/ˈɔfi jˈtkI/g, "ˌɔfi jˈukI"], // Ophiuchi
  [/ˌI ɐ jˈu(?![\p{L}ˈˌ])/gu, "ˌI ˌA jˈu"], // I. A. U.
];

/** Makes one line. Returns the sound, its rate, and the speech sounds spelled the way lips.js reads them. */
export async function makeLine(tts, text, speed = 1) {
  const sounds = [];
  const phonemes = [];
  for (const part of await tts.plan(text)) {
    const said = NAMES.reduce((p, [from, to]) => p.replace(from, to), part.phonemes);
    phonemes.push(said.replace(/T/g, "ɾ"));
    sounds.push(tts.engine.synth(tokenize(said), speed / DEEPER));
  }
  const data = new Float32Array(sounds.reduce((n, s) => n + s.length, 0));
  let at = 0;
  for (const s of sounds) {
    data.set(s, at);
    at += s.length;
  }
  return { data, sr: Math.round(tts.sampleRate * DEEPER), phonemes: phonemes.join(" ") };
}
