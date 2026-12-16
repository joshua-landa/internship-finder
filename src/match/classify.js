// Role category, industry and location tagging. Driven entirely by config/taxonomy.json.
import { norm, hasPhrase } from '../util.js';
import { parseJson } from '../db.js';

export function classify(job, taxonomy) {
  const title = norm(job.title);
  const desc = job.description || '';
  const matches = [];
  for (const [key, cat] of Object.entries(taxonomy.roleCategories)) {
    const hit = cat.titles.find((t) => hasPhrase(title, norm(t)));
    if (hit) matches.push({ key, label: cat.label, roleFit: cat.roleFit, matchedOn: hit });
  }
  matches.sort((a, b) => b.roleFit - a.roleFit);

  // Finance ops/analyst roles only count when the posting shows technical/quant work or accepts CS/math.
  const notes = [];
  const quantHits = taxonomy.quantEvidence.filter((q) => hasPhrase(desc, q));
  let filtered = matches.filter((m) => {
    if (!taxonomy.roleCategories[m.key].requiresQuantEvidence) return true;
    const ok = quantHits.length >= 2 || /computer science|mathematics|\bmath\b|statistics|quantitative/i.test(desc);
    if (!ok) notes.push(`"${job.title}" looks like a finance operations role without clear technical/quant duties`);
    return ok;
  });

  // Hardware-discipline titles (Electrical, Flight Test, Manufacturing…) are not software roles
  // just because the posting mentions software, unless the title itself says so.
  const hardware = (taxonomy.hardwareTitleWords || []).some((w) => hasPhrase(title, norm(w)))
    && !(taxonomy.hardwareSoftwareWords || []).some((w) => hasPhrase(title, norm(w)));
  if (hardware) {
    const dropped = filtered.filter((m) => m.key !== 'systems');
    if (dropped.length) notes.push(`"${job.title}" is a hardware-discipline title, so it is not counted as ${dropped.map((m) => m.label).join('/')}.`);
    filtered = filtered.filter((m) => m.key === 'systems');
  }

  // Generic engineering titles whose duties are clearly software.
  if (!hardware && !filtered.length && /\b(engineer|engineering|technical|technology)\b/.test(title)) {
    const sw = ['software', 'python', 'c++', 'java', 'programming', 'code', 'coding', 'algorithms'].filter((w) => hasPhrase(desc, w));
    if (sw.length >= 3) filtered.push({ key: 'swe', label: taxonomy.roleCategories.swe.label, roleFit: 0.6, matchedOn: `software duties (${sw.slice(0, 3).join(', ')})` });
  }

  const primary = filtered[0] || { key: 'other', label: 'Other', roleFit: 0.15, matchedOn: null };

  // Industries: from the source registry plus strong keyword evidence in the posting.
  const industries = new Set(parseJson(job.industries, Array.isArray(job.industries) ? job.industries : []));
  for (const [key, ind] of Object.entries(taxonomy.industries)) {
    const hits = new Set(ind.keywords.filter((k) => hasPhrase(desc, k)));
    if (hits.size >= 3) industries.add(key);
  }
  if (!industries.size) industries.add('tech');

  return {
    primary: primary.key,
    primaryLabel: primary.label,
    roleFitBase: primary.roleFit,
    matchedOn: primary.matchedOn,
    categories: filtered.map((m) => m.key),
    industries: [...industries],
    country: detectCountry(job.location, job.remote),
    notes,
  };
}

const US_STATES = 'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' ');
const US_WORDS = /\b(united states|usa|u\.s\.|us remote|remote us|remote - us|new york|san francisco|seattle|austin|boston|chicago|los angeles|washington,? d\.?c|costa mesa|hawthorne|san diego|palo alto|mountain view|menlo park|sunnyvale|san jose|denver|atlanta|miami|arlington|huntsville|colorado springs|reston|herndon|mclean)\b/i;
const NON_US = /\b(united kingdom|uk|london|ireland|dublin|france|paris|germany|berlin|munich|netherlands|amsterdam|switzerland|zurich|australia|sydney|melbourne|canada|toronto|vancouver|montreal|india|bangalore|bengaluru|hyderabad|mumbai|singapore|hong kong|japan|tokyo|korea|seoul|israel|tel aviv|brazil|sao paulo|mexico|poland|warsaw|spain|madrid|italy|sweden|denmark|norway|taiwan|china|shanghai|uae|dubai)\b/i;

export function detectCountry(location = '', remote = '') {
  const parts = String(location || '').split(/;|\|/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return remote === 'remote' ? 'unknown' : 'unknown';
  let us = false, non = false;
  for (const p of parts) {
    const st = p.match(/,\s*([A-Z]{2})\b/);
    if (US_WORDS.test(p) || (st && US_STATES.includes(st[1]))) us = true;
    else if (NON_US.test(p)) non = true;
  }
  return us ? (non ? 'US+intl' : 'US') : non ? 'intl' : 'unknown';
}
