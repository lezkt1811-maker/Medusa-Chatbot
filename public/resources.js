// Katy's own pages, and when Medusa's screen offers one. She talks; a small link appears under her words
// only when it belongs to what was just said. It never appears when someone is hurting or afraid, and
// never twice for the same page in one call (unless Medusa names the site herself).
import { isSerious } from "./moods.js";

const page = (path, campaign, spot = "") => `https://starchart13.com/${path}?utm_source=medusa&utm_medium=chatbot&utm_campaign=${campaign}${spot}`;

// Most particular first: the first one that fits is used.
export const RESOURCES = [
  {
    id: "reading",
    label: "🔮 The full $25 reading",
    url: page("", "reading", "#sc13ReadingProduct"),
    asked:
      /\b(?:full|paid|personal(?:i[sz]ed)?|written|whole|\$ ?25|twenty[- ]five dollar|chart|astrology|star) (?:[\w-]+ ){0,2}readings?\b|\b(?:get|buy|order|want|book|purchase|offer|sell|do|does|cost|price|much) (?:(?!lot|lots|some|enough)[\w'-]+ ){0,4}readings?\b(?!\s+(?:a|the|my|this|that|more|about|list|glasses)\b)|\breadings? (?:cost|price)|\b(?:interpret|explain) (?:my|the) (?:whole |full )?(?:birth |natal )?chart\b|\bwhat does my (?:whole |full )?(?:birth |natal )?chart mean\b/i,
    said: /\b(?:full|written|twenty[- ]five[- ]dollar|\$25) readings?\b|\btwenty[- ]five dollars\b|\$25\b/i,
    money: true,
  },
  {
    id: "house13",
    label: "The 13th house, explained",
    url: page("13-house-astrology.html", "house13"),
    asked: /\b(?:13th|thirteenth|13|thirteen) houses?\b/i,
    said: /\b(?:13th|thirteenth) house\b/i,
  },
  {
    id: "lilith",
    label: "The story of Lilith and Eve",
    url: page("lilith-and-eve.html", "lilith-eve"),
    asked: /\bLilith\b|(?<!(?:Christmas|New Year'?s?|Years?|the) )\bEve\b(?! of\b)/,
    said: /\bLilith and Eve\b/,
  },
  {
    id: "book",
    label: "📖 The Gospel of Lilith and Eve",
    url: page("gospel-of-lilith-and-eve.html", "book"),
    asked: /\bgospel of (?:lilith|eve)\b|\b(?:book|gospel|read)\b.{0,40}\blilith\b|\blilith\b.{0,40}\b(?:book|gospel|read more)\b/i,
    said: /\bgospel of lilith\b/i,
  },
  {
    id: "ophiuchus",
    label: "⛎ The 13-sign guide",
    url: page("13-sign-astrology.html", "guide"),
    asked: /\bophiuchus\b|\b(?:13th|thirteenth) sign\b|\b(?:13|thirteen)[- ]signs?\b|\bserpent bearer\b|\btrue[- ]sky\b/i,
    said: /\b(?:13th|thirteenth) sign\b/i,
  },
  {
    id: "chart",
    label: "✨ Your free 13-sign chart",
    url: page("", "chart", "#sc13BirthForm"),
    asked: /\b(?:my|a|birth|natal|free) chart\b|\bmy (?:rising|ascendant|moon|sun|venus|mars|real|true|actual)(?: sign)?\b(?=.*\b(?:sign|astrolog|chart|zodiac|house)\b)|\bmy (?:sign|houses?|placements?)\b|\bwhat(?:'?s| is) my (?:sign|rising|moon)\b/i,
    said: /\bstar ?chart ?(?:13|thirteen)\b|\b(?:13|thirteen)[- ]sign chart\b/i,
  },
];
// "book" is more particular than "lilith"
RESOURCES.sort((a, b) => (a.id === "book" ? -1 : 0) - (b.id === "book" ? -1 : 0));

// Someone may be in danger, or in a bad place: nothing is offered for the rest of the call.
const DANGER =
  /\b(?:hits?|hitting|beats?|beating|chok\w*|shov\w*|push(?:es|ed) me|grab\w* me|hurts? me|slap\w*|punch\w*|threat\w*|stalk\w*|follows? me|track(?:s|ing) me|controls? (?:me|my)|won'?t let me|afraid of|scared of|unsafe|in danger|restraining order|shelter|kill|gun|knife|police)\b/i;
const HELPLINE = /1-?800|\b(?:988|911)\b|hotline|crisis line/i;
const BROKE = /\b(?:can'?t afford|can ?not afford|broke|no money|behind on|rent is|lost my job|laid off|fired|food stamps|bills)\b/i;

/** A helpline she just gave, as something to tap: shown at once, however slowly her voice arrives. */
export function helplineIn(reply) {
  if (/1-?800-?799-?7233/.test(reply)) return { label: "📞 Call 1-800-799-7233", url: "tel:+18007997233" };
  if (/\b988\b/.test(reply)) return { label: "📞 Call or text 988", url: "tel:988" };
  return null;
}

const words = (turns, role) => turns.filter((m) => m.role === role && typeof m.content === "string").map((m) => m.content.replace(/’/g, "'"));
/** True once anything in this call calls for care instead of a suggestion. */
export const isTender = (turns) => isSerious(turns, 99) || words(turns, "user").some((t) => DANGER.test(t)) || words(turns, "assistant").some((t) => HELPLINE.test(t));

/** The page that fits what was just said, or null. shown: ids already offered; quiet: turns since the last one. */
export function resourceFor(turns, shown = new Set(), quiet = 99) {
  if (isTender(turns)) return null;
  const asked = words(turns, "user").at(-1) || "";
  const reply = words(turns, "assistant").at(-1) || "";
  const broke = words(turns, "user").some((t) => BROKE.test(t));
  for (const r of RESOURCES) {
    if (r.money && broke) continue;
    const wanted = r.asked.test(asked);
    const named = r.said.test(reply);
    if (!wanted && !named) continue;
    // she pointed there herself, or they asked for it by name: always give them the way there
    if (named || (r.money && wanted)) return r;
    if (!shown.has(r.id) && quiet >= 2) return r;
  }
  return null;
}
