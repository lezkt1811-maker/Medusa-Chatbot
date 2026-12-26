// Counts taps on the links to Katy's pages: which link, and nothing about who tapped it.
// One real tap or key press sends one count. Showing a link, reloading the page or a script clicking
// it sends nothing, and a count that doesn't get through is never sent again.
// The other end is worker/taps-worker.js, a Worker of its own, so nothing here can hold Medusa up.
export const TAPS_URL = "https://medusa-taps.lezkt1811.workers.dev/tap";
const DOUBLE_TAP = 1500; // ms: a second tap on the same link this soon is the same tap
const last = {};

function count(e) {
  const a = e.target.closest?.("a[data-link]");
  const link = a?.dataset.link;
  if (!link || !e.isTrusted || (e.type === "auxclick" && e.button !== 1)) return;
  const now = Date.now();
  if (now - (last[link] || 0) < DOUBLE_TAP) return;
  last[link] = now;
  try {
    navigator.sendBeacon(TAPS_URL, `${link} ${a.dataset.from || "button"}`); // goes out even as the page is left
  } catch {} // an uncounted tap still opens the page
}
document.addEventListener("click", count, true);
document.addEventListener("auxclick", count, true); // a middle click opens a link too
