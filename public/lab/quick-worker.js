// VOICE LAB ONLY: Medusa herself doesn't use this file.
// Runs mesm-tts (Apache-2.0, https://huggingface.co/mesmertech/mesm-tts) off the main thread. The files come
// from one fixed revision and are checked against its published SHA-256 list before anything runs.
const REPO = "https://huggingface.co/mesmertech/mesm-tts/resolve/40a3b2aa25ac9f1eea64b7ecb1da39891590820e/";
const SUMS = {
  "web/v3/paradee.mjs": "6b964570039a01d72b3fa2fc1a3ca4d17e9ee0b0907cafb5343647797d982216",
  "web/v3/engine/pdn.mjs": "0d48f1ccecc514cdd37fd8b2893b780838a2e19156b34555cca451ab1cc1d3fe",
  "web/v3/engine/pdn.wasm": "365dd49e1199b20abb84dfafbc1239d1685d005fd6cac9c3ed8b2d3b8d25f609",
  "web/v3/engine/pdn_r.wasm": "cc76ad216722eb2f55b50e3407a2ff1263b4e6c94f7f1f2beb6a00bea5acbe12",
  "web/v3/frontend/plx2.mjs": "396892e5b8fc1756d41603dc9387ea3106fd6046a7cd87fd02cb99207f91d8f2",
  "web/v3/frontend/plx2_nn.wasm": "9c4e8ce5d0f93888e975ed70cf116e28c64f90a0896e5d49fa3d024000c88081",
  "web/v3/frontend/tokenizer.mjs": "f01427283e594601308c188902ac6bc132c964ab049e78dcfa9c4c57b34a0192",
  "web/v3/frontend/tokenizer.json": "77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34",
  "web/v3/frontend/espeak_chain.mjs": "5d2c1c339329c3fa9276e0e00b620ccfed1c6c36fcce001b0513b872a5798593",
  "web/v3/frontend/misaki_lite.mjs": "0972110a5a89eda1f73f25ae0c0e8f070443cdf5be6f1daa3e2f68e2caa3f300",
  "web/v3/frontend/misaki.js": "84072f9db03f1139448044ca2549271de1e29d9e7b43da09607cd2cc413a5e39",
  "web/v3/frontend/us.plx2": "a3e44ebb3d2c72cd6ac8cbd5b41382bfab169346486e1a44fc782718adee25ab",
  "web/v3/models/v2g_v3.pdn": "07de65a437ed61e66b1a7fc94936ec67b6c6c38eb7c3c033a4f27a8b53bcbfca",
  "web/v3/models/v3.pdn": "b851978ac240b355025d6d5279e84a2c96d3e1c052eec6d5bac17241ec8e91a0",
};
let bytes = 0;
const cache = new Map();
const realFetch = self.fetch.bind(self);
async function get(path) {
  const res = await realFetch(REPO + path);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  const data = await res.arrayBuffer();
  bytes += data.byteLength;
  if (SUMS[path]) {
    const sum = [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (sum !== SUMS[path]) throw new Error(`${path} isn't the file it should be`);
  } else if (path.startsWith("web/v3/")) throw new Error(`${path} isn't on the list`);
  return data;
}
const file = (path) => (cache.has(path) || cache.set(path, get(path)), cache.get(path));
self.fetch = async (input, init) => {
  const url = String(input?.url || input);
  return url.startsWith(REPO) ? new Response((await file(url.slice(REPO.length))).slice(0)) : realFetch(input, init);
};
// Loads a module and what it imports. (The host sends modules as plain text, which a browser won't import.)
const modules = new Map();
function module(path) {
  if (!modules.has(path)) {
    modules.set(path, (async () => {
      let code = new TextDecoder().decode(await file(path));
      for (const [whole, rel] of code.matchAll(/\bfrom\s+"(\.{1,2}\/[^"]+)"/g)) {
        code = code.replace(whole, `from "${await module(new URL(rel, "https://x/" + path).pathname.slice(1))}"`);
      }
      return URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    })());
  }
  return modules.get(path);
}

const noEspeak = async () => ({ phonemize: async (t) => t }); // unknown words are guessed by the engine's own rules
let tts;
async function load(voice) {
  const t0 = performance.now();
  if (voice === "v2g_v3" || voice === "v3") {
    const { loadParadee } = await import(await module("web/v3/paradee.mjs"));
    tts = await loadParadee({ base: REPO + "web/v3/", model: voice });
  } else {
    const { loadParadee } = await import(await module("web/pv/pv.mjs"));
    const list = JSON.parse(new TextDecoder().decode(await file("voices.json")));
    const about = JSON.stringify(list).includes(voice) ? find(list, voice) : null;
    tts = await loadParadee({ base: REPO + "web/pv/", model: `${REPO}web/voices/${voice}.pdn`, join: about?.join, espeak: noEspeak });
  }
  await tts.synth("Ready.");
  postMessage({ type: "ready", ms: performance.now() - t0, bytes, memory: tts.engine.memoryBytes() });
}
function find(o, name) {
  if (!o || typeof o !== "object") return null;
  if (o[name]?.join) return o[name];
  if ([o.id, o.name, o.voice].some((x) => String(x).toLowerCase() === name) && o.join) return o;
  for (const v of Object.values(o)) {
    const hit = find(v, name);
    if (hit) return hit;
  }
  return null;
}
let line = Promise.resolve();
onmessage = ({ data: m }) => {
  if (m.type === "load") load(m.voice).catch((e) => postMessage({ type: "error", message: String(e?.message || e) }));
  if (m.type === "speak")
    line = line.then(async () => {
      try {
        const t0 = performance.now();
        const data = await tts.synth(m.text, { speed: m.speed });
        postMessage({ type: "audio", id: m.id, data, sr: tts.sampleRate, ms: performance.now() - t0 }, [data.buffer]);
      } catch (e) {
        postMessage({ type: "audio-error", id: m.id, message: String(e?.message || e) });
      }
    });
};
