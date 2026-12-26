// Counts taps on Medusa's links to Katy's pages, and shows Katy the totals. Separate from Medusa's own
// Worker on purpose: whatever happens here, she keeps talking.
//   POST /tap      "<link> <from>" -> adds one to today's number for that link
//   GET  /         the report page (an empty shell until the key is given)
//   GET  /report   the numbers, for whoever has the key
//
// Kept: day, link, where the link was, and a number. No names, words, addresses, cookies or browser
// details; nothing about a visitor is read, and this Worker's logs are switched off.
//
// REPORT_KEY is a secret (Cloudflare -> Workers -> medusa-taps -> Settings -> Variables and Secrets).
// Never put it in this file. To change the private link, change that secret.
const PAGE = "https://lezkt1811-maker.github.io"; // the only site whose taps are counted
const LINKS = {
  chart: "Free 13-sign chart",
  reading: "$25 full reading",
  lilith: "Lilith and Eve",
  book: "The Gospel of Lilith and Eve",
  ophiuchus: "13-sign astrology guide",
  house13: "13th House",
};
const FROM = ["talk", "button"]; // offered by Medusa in a conversation, or a button that's always there
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" }); // 2026-12-26, Kansas City time

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const private_ = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };

    if (pathname === "/tap" && request.method === "POST") {
      const [link, from] = (await request.text()).slice(0, 40).split(" ");
      if (request.headers.get("Origin") !== PAGE || !Object.hasOwn(LINKS, link) || !FROM.includes(from)) return new Response(null, { status: 400 });
      // a flood of fake taps is stopped per link, without looking at who sends them
      if (env.LIMITER && !(await env.LIMITER.limit({ key: link })).success) return new Response(null, { status: 429 });
      await env.DB.prepare("INSERT INTO taps (day, link, spot, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT DO UPDATE SET n = n + 1").bind(today(), link, from).run();
      return new Response(null, { status: 204 });
    }

    if (request.method !== "GET") return new Response("Not found", { status: 404, headers: private_ });
    if (pathname === "/report") {
      if (!(await sameKey(request.headers.get("Authorization") || "", `Bearer ${env.REPORT_KEY}`, env))) return Response.json({ error: "This report is private." }, { status: 401, headers: private_ });
      const { results } = await env.DB.prepare("SELECT day, link, spot, n FROM taps ORDER BY day DESC").all();
      return Response.json({ today: today(), links: LINKS, rows: results }, { headers: private_ });
    }
    if (pathname === "/") {
      return new Response(REPORT, {
        headers: { ...private_, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" },
      });
    }
    return new Response("Not found", { status: 404, headers: private_ });
  },
};

/** Compares without giving away, by how long it takes, how much of a guess was right. */
async function sameKey(given, real, env) {
  if (!env.REPORT_KEY) return false;
  const hash = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([hash(given), hash(real)]);
  return a.reduce((diff, x, i) => diff | (x ^ b[i]), 0) === 0;
}

const REPORT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Medusa's link report</title>
<style>
body{margin:0;background:#07041a;color:#f4ecff;font:16px/1.5 system-ui,sans-serif}
main{max-width:640px;margin:auto;padding:24px 16px 60px}
h1{font-size:22px;margin:0 0 4px} h2{font-size:17px;margin:32px 0 8px}
p{margin:0 0 12px} .soft{color:#b9aad8;font-size:14px}
.pick{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:18px 0}
button{min-height:44px;border-radius:999px;border:1px solid #ffffff2a;background:#120b2c;color:inherit;font:inherit;font-size:14px;font-weight:600;cursor:pointer}
button[aria-pressed=true]{border-color:#ff3d9a;background:#35124a} button:focus-visible{outline:2px solid #2be0c8;outline-offset:2px}
.big{font-size:44px;font-weight:700;line-height:1.1}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{padding:10px 0 10px 8px;border-bottom:1px solid #ffffff1c;text-align:right;vertical-align:top} th{font-size:13px;color:#b9aad8;font-weight:600}
th:first-child,td:first-child{text-align:left;padding-left:0} td.n{font-weight:700;font-size:18px}
details{border-bottom:1px solid #ffffff1c;padding:10px 0} summary{cursor:pointer;display:flex;justify-content:space-between;min-height:28px;align-items:center} summary b{font-size:18px}
details div{display:flex;justify-content:space-between;padding:6px 0 0 12px;color:#d9ccf3}
#out[hidden]{display:none}
</style></head><body><main>
<h1>Medusa's link report</h1>
<p class="soft" id="say">Loading…</p>
<div id="out" hidden>
<div class="pick" role="group" aria-label="Days"><button data-days="1">Today</button><button data-days="7">7 days</button><button data-days="30">30 days</button><button data-days="0">All</button></div>
<div class="big" id="total"></div><p class="soft" id="split"></p>
<h2>By link</h2>
<table><thead><tr><th>Link</th><th>Medusa offered it</th><th>Button</th><th>Total</th></tr></thead><tbody id="links"></tbody></table>
<h2>By day</h2><p class="soft">Tap a day to see its links.</p><div id="days"></div>
<h2>What this counts</h2>
<p class="soft">Taps that opened one of your pages from Medusa, your own included. Not visits, people or sales. Days run midnight to midnight, Kansas City time.</p>
<p><button id="forget" style="padding:0 18px">Lock the report on this phone</button></p>
</div>
<script>
const $=id=>document.getElementById(id),store={get(){try{return localStorage.getItem("key")||""}catch{return""}},set(v){try{v?localStorage.setItem("key",v):localStorage.removeItem("key")}catch{}}};
let key=location.hash.slice(1)||store.get(),data,days=30;
const el=(t,text,c)=>{const e=document.createElement(t);if(text!==undefined)e.textContent=text;if(c)e.className=c;return e};
const sum=(rows,f=()=>true)=>rows.filter(f).reduce((t,r)=>t+r.n,0);
function show(){
  document.querySelectorAll("[data-days]").forEach(b=>b.setAttribute("aria-pressed",String(+b.dataset.days===days)));
  const from=days?new Date(Date.parse(data.today+"T00:00:00Z")-(days-1)*864e5).toISOString().slice(0,10):"";
  const rows=data.rows.filter(r=>r.day>=from),all=sum(rows),talk=sum(rows,r=>r.spot==="talk");
  $("total").textContent=all+(all===1?" tap":" taps");
  $("split").textContent=talk+" from links Medusa offered in conversation, "+(all-talk)+" from the buttons that are always there.";
  $("links").replaceChildren(...Object.entries(data.links).map(([id,name])=>({name,t:sum(rows,r=>r.link===id&&r.spot==="talk"),b:sum(rows,r=>r.link===id&&r.spot==="button")})).sort((x,y)=>y.t+y.b-x.t-x.b).map(l=>{const tr=el("tr");tr.append(el("td",l.name),el("td",l.t),el("td",l.b),el("td",l.t+l.b,"n"));return tr}));
  const list=[...new Set(rows.map(r=>r.day))];
  $("days").replaceChildren(...list.map(d=>{const box=el("details"),s=el("summary"),on=rows.filter(r=>r.day===d);s.append(el("span",new Date(d+"T12:00:00").toLocaleDateString("en-US",{weekday:"short",month:"short",day:"numeric",year:"numeric"})),el("b",sum(on)));box.append(s);for(const id in data.links){const n=sum(on,r=>r.link===id);if(n){const row=el("div");row.append(el("span",data.links[id]),el("span",n));box.append(row)}}return box}));
  if(!list.length)$("days").append(el("p","No taps in this time yet."));
}
async function load(){
  if(!key)return $("say").textContent="This report is private. Open it with your private link.";
  try{
    const r=await fetch("/report",{headers:{Authorization:"Bearer "+key}});
    if(r.status===401){store.set("");$("out").hidden=true;return $("say").textContent="That private link isn't right, or it has been changed."}
    if(!r.ok)throw 0;
    data=await r.json();store.set(key);if(location.hash)history.replaceState(null,"",location.pathname);
    $("say").textContent="Taps on the links to your pages.";$("out").hidden=false;show();
  }catch{$("say").textContent="Couldn't load the numbers. Check your connection and reload."}
}
document.querySelectorAll("[data-days]").forEach(b=>b.addEventListener("click",()=>{days=+b.dataset.days;show()}));
$("forget").addEventListener("click",()=>{store.set("");key="";$("out").hidden=true;load()});
addEventListener("hashchange",()=>{if(location.hash){key=location.hash.slice(1);load()}});
load();
</script></main></body></html>`;
