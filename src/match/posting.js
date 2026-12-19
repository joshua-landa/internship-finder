// Compensation and internship season, read from what the posting states. Nothing is estimated:
// when a posting gives no pay range or season, the result is null.

const NUM = String.raw`\$?\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d{1,2})?)\s?(k|K)?`;
const RANGE = new RegExp(`${NUM}\\s*(?:-|–|—|to)\\s*${NUM}`);
const SINGLE = new RegExp(`\\$\\s?(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d{1,2})?)\\s?(k|K)?`);
const UNIT = /(per hour|\/\s?h(ou)?r\b|hourly|an hour|\/hour|per hr|hr\b)|(per year|\/\s?y(ea)?r\b|annual(ly)?|a year|salary|per annum|yearly)|(per month|\/\s?mo(nth)?\b|monthly|a month)|(per week|\/\s?w(ee)?k\b|weekly|a week)/i;
const PAY_CONTEXT = /(\$|usd|pay|salary|compensation|wage|hourly|stipend|base)/i;

const toNum = (s, k) => {
  const n = Number(String(s).replace(/,/g, ''));
  return k ? n * 1000 : n;
};

/** { min, max, unit: 'hour'|'year'|'month'|'week', hourlyMin, hourlyMax, text } or null. */
export function parsePay(pay = '', description = '') {
  const candidates = [String(pay || '')];
  for (const line of String(description || '').split('\n')) {
    if (line.length < 400 && /\$\s?\d/.test(line) && PAY_CONTEXT.test(line)) candidates.push(line);
  }
  for (const text of candidates) {
    if (!text || !/\d/.test(text)) continue;
    const r = text.match(RANGE);
    const s = r ? null : text.match(SINGLE);
    if (!r && !s) continue;
    if (r && !/\$|usd/i.test(text)) continue;
    let min = r ? toNum(r[1], r[2]) : toNum(s[1], s[2]);
    let max = r ? toNum(r[3], r[4] || r[2]) : min;
    if (r && r[2] && !r[4]) max = toNum(r[3], r[2]);
    if (max < min) [min, max] = [max, min];
    const u = text.match(UNIT);
    let unit = u ? (u[1] ? 'hour' : u[3] ? 'year' : u[6] ? 'month' : 'week') : (max >= 15000 ? 'year' : max <= 300 ? 'hour' : null);
    if (!unit) continue;
    const perHour = unit === 'hour' ? 1 : unit === 'year' ? 1 / 2080 : unit === 'month' ? 12 / 2080 : 1 / 40;
    const hourlyMin = Math.round(min * perHour * 100) / 100;
    const hourlyMax = Math.round(max * perHour * 100) / 100;
    if (hourlyMin < 7 || hourlyMax > 400) continue; // not a wage (years, headcounts, funding rounds)
    return { min, max, unit, hourlyMin, hourlyMax, text: text.trim().slice(0, 160) };
  }
  return null;
}

const SEASONS = ['Summer', 'Fall', 'Spring', 'Winter'];
const SEASON_RX = /\b(summer|fall|autumn|spring|winter)\b/gi;
const YEAR_RX = /\b(20[2-3]\d)\b/;

/** Seasons named in the title (or, failing that, "Summer 2027"-style phrases in the text). */
export function detectSeasons(title = '', description = '') {
  const out = new Set();
  const fromText = (text, needYear) => {
    const year = (String(text).match(YEAR_RX) || [])[1] || '';
    for (const m of String(text).matchAll(SEASON_RX)) {
      const name = m[1].toLowerCase() === 'autumn' ? 'Fall' : m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
      const near = String(text).slice(m.index, m.index + 40).match(YEAR_RX)?.[1] || String(text).slice(Math.max(0, m.index - 12), m.index).match(YEAR_RX)?.[1] || year;
      if (needYear && !near) continue;
      out.add(near ? `${name} ${near}` : name);
    }
  };
  fromText(title, false);
  if (!out.size) {
    const d = String(description || '').slice(0, 3000);
    const hits = d.match(/\b(summer|fall|spring|winter)\s+(of\s+)?20[2-3]\d\b/gi) || [];
    for (const h of hits.slice(0, 2)) fromText(h, true);
  }
  return [...out].sort((a, b) => SEASONS.indexOf(a.split(' ')[0]) - SEASONS.indexOf(b.split(' ')[0]) || a.localeCompare(b));
}

// U.S. states named in a location string ("Austin, TX", "Hawthorne, California; Remote"), as
// two-letter codes. Used for the Location filter; locations it cannot read fall under "Other".
export const US_STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};
const CITY_STATE = {
  'new york city': 'NY', nyc: 'NY', 'san francisco': 'CA', 'los angeles': 'CA', 'bay area': 'CA', 'silicon valley': 'CA', seattle: 'WA',
  boston: 'MA', chicago: 'IL', austin: 'TX', denver: 'CO', atlanta: 'GA', 'washington dc': 'DC', 'washington, d.c.': 'DC',
};
const NAME_RX = new RegExp(`\\b(${Object.values(US_STATES).sort((a, b) => b.length - a.length).join('|')})\\b`, 'gi');
const BY_NAME = Object.fromEntries(Object.entries(US_STATES).map(([k, v]) => [v.toLowerCase(), k]));

export function statesIn(location = '') {
  const s = String(location || '');
  const out = new Set();
  for (const m of s.matchAll(/(?:,|\(|\s-)\s*([A-Z]{2})\b(?!\w)/g)) if (US_STATES[m[1]]) out.add(m[1]);
  for (const m of s.matchAll(NAME_RX)) {
    const name = m[1].toLowerCase();
    // "Washington" alone is ambiguous with D.C.; only count it when not followed by "DC"/"D.C.".
    if (name === 'washington' && /^\s*,?\s*d\.?\s?c\b/i.test(s.slice(m.index + m[0].length))) { out.add('DC'); continue; }
    out.add(BY_NAME[name]);
  }
  const low = s.toLowerCase();
  for (const [city, st] of Object.entries(CITY_STATE)) if (low.includes(city)) out.add(st);
  return [...out];
}
