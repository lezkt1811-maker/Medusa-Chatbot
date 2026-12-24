// The sign dates, worked out by code so Medusa never has to remember or guess them.
// Used by the Worker and by the page. Change a date here and she knows it everywhere.
// [month, first day, sign]: true-sky dates from starchart13.com/true-sky-zodiac-dates.html
export const TRUE_SKY = [[1, 20, "Capricorn"], [2, 16, "Aquarius"], [3, 12, "Pisces"], [4, 19, "Aries"], [5, 14, "Taurus"], [6, 22, "Gemini"], [7, 21, "Cancer"], [8, 11, "Leo"], [9, 17, "Virgo"], [10, 31, "Libra"], [11, 23, "Scorpio"], [11, 29, "Ophiuchus"], [12, 18, "Sagittarius"]];
const TROPICAL = [[1, 20, "Aquarius"], [2, 19, "Pisces"], [3, 21, "Aries"], [4, 20, "Taurus"], [5, 21, "Gemini"], [6, 21, "Cancer"], [7, 23, "Leo"], [8, 23, "Virgo"], [9, 23, "Libra"], [10, 23, "Scorpio"], [11, 22, "Sagittarius"], [12, 22, "Capricorn"]];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth twenty-first twenty-second twenty-third twenty-fourth twenty-fifth twenty-sixth twenty-seventh twenty-eighth twenty-ninth thirtieth thirty-first".split(" ");
export const signOn = (table, m, d) => (table.findLast(([sm, sd]) => m > sm || (m === sm && d >= sd)) || table.at(-1))[2];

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

/** "April 19 to May 13": from a sign's first day to the day before the next sign begins. */
export function datesOf(table, i) {
  const [m, d] = table[i];
  const [nm, nd] = table[(i + 1) % table.length];
  return `${MONTHS[m - 1]} ${d} to ${MONTHS[nm - 1]} ${nd - 1}`;
}

/** Exact dates for any sign the caller just mentioned, or all of them if they ask about dates. */
function signDates(text) {
  const all = /\b(dates?|when|list|every|all)\b/i.test(text) && /\b(signs?|zodiac|thirteen|13)\b/i.test(text);
  let out = "";
  TRUE_SKY.forEach(([, , name], i) => {
    if (!all && !new RegExp(`\\b${name.slice(0, 6)}`, "i").test(text)) return;
    const t = TROPICAL.findIndex((x) => x[2] === name);
    out += `\nExact dates for ${name}: ${datesOf(TRUE_SKY, i)} in the true sky; ${t < 0 ? "it has no dates in the usual horoscope, which leaves it out" : `${datesOf(TROPICAL, t)} in the usual horoscope`}.`;
  });
  return out;
}

/** Exact signs and dates for today, and for anything the caller has mentioned. */
export function skyFacts(turns) {
  const [tm, td] = new Date().toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "numeric", day: "numeric" }).split("/").map(Number);
  let facts = `\nThe Sun is in ${signOn(TRUE_SKY, tm, td)} today in the true sky.`;
  const said = turns.filter((x) => x.role === "user").slice(-2);
  facts += signDates(said.map((x) => x.content).join(" "));
  const dates = turns.filter((x) => x.role === "user").flatMap((x) => findDates(x.content)).slice(-4);
  for (const [m, d] of new Map(dates.map((x) => [x.join(), x])).values()) {
    const sky = signOn(TRUE_SKY, m, d);
    const edge = TRUE_SKY.some(([sm, sd]) => sm === m && (d === sd || d === sd - 1));
    facts += `\nCalculated fact, state it exactly: someone born ${MONTHS[m - 1]} ${d} has a true-sky Sun in ${sky}; the usual horoscope calls them ${signOn(TROPICAL, m, d)}.${edge ? " That day is on a boundary, so the exact year and time decide it." : ""}`;
  }
  return facts;
}
