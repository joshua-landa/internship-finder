// Role category, role, industry and location tagging. Driven entirely by config/taxonomy.json.
//
// Two levels:
//  - categories: the broad families used for ranking (fde, swe, data, quant, systems, finops,
//    ee, othertech). Matched from title phrases exactly as before for the original six.
//  - roles: finer, overlapping categories for the Role filter (Backend, Power Electronics, ...).
//    A posting can carry several roles; it is still one posting record.
//
// Electrical-engineering roles are matched from the title, or from description keywords when the
// title is an engineering title that is not a software/data/business title. Generic words such as
// "power", "control" and "systems" are never keywords on their own.
import { norm, hasPhrase } from '../util.js';
import { parseJson } from '../db.js';

const CS_KEYS = ['fde', 'swe', 'data', 'quant'];

export function classify(job, taxonomy) {
  const title = norm(job.title);
  const desc = job.description || '';
  const matches = [];
  for (const [key, cat] of Object.entries(taxonomy.roleCategories)) {
    if (cat.fromRoles) continue;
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

  // ---- Fine-grained roles (multi-label) ----
  const softwareTitle = filtered.some((m) => CS_KEYS.includes(m.key));
  const roles = detectRoles(job, title, desc, taxonomy, filtered, softwareTitle);

  // Role families that exist only through roles (Electrical / hardware, Other technical).
  for (const [key, cat] of Object.entries(taxonomy.roleCategories)) {
    if (!cat.fromRoles || filtered.some((m) => m.key === key)) continue;
    const r = roles.find((x) => taxonomy.roles[x.key]?.category === key);
    if (r) filtered.push({ key, label: cat.label, roleFit: cat.roleFit, matchedOn: r.matchedOn });
  }
  filtered.sort((a, b) => b.roleFit - a.roleFit);

  const primary = filtered[0] || { key: 'other', label: 'Other', roleFit: 0.15, matchedOn: null };

  // Industries: from the source registry plus strong keyword evidence in the posting. Secondary
  // industries (added with the EE expansion) never displace the Tech fallback.
  const industries = new Set(parseJson(job.industries, Array.isArray(job.industries) ? job.industries : []));
  let primaryIndustry = industries.size > 0;
  for (const [key, ind] of Object.entries(taxonomy.industries)) {
    const hits = new Set(ind.keywords.filter((k) => hasPhrase(desc, k)));
    if (hits.size >= 3) { industries.add(key); if (!ind.secondary) primaryIndustry = true; }
  }
  if (!primaryIndustry) industries.add('tech');

  return {
    primary: primary.key,
    primaryLabel: primary.label,
    roleFitBase: primary.roleFit,
    matchedOn: primary.matchedOn,
    categories: filtered.map((m) => m.key),
    categoryMatches: filtered.map((m) => ({ key: m.key, label: m.label, roleFit: m.roleFit, matchedOn: m.matchedOn })),
    roles,
    industries: [...industries],
    country: detectCountry(job.location, job.remote),
    notes,
  };
}

/**
 * Roles for one posting: [{ key, label, matchedOn, via: 'title'|'keywords'|'category' }].
 * aliasOf roles follow a broad category exactly; others match title phrases (minus titleExclude),
 * weak titles (need description evidence) or description keywords (engineering titles only).
 */
export function detectRoles(job, title, desc, taxonomy, categoryMatches, softwareTitle) {
  const out = [];
  const roles = taxonomy.roles || {};
  const cats = new Set(categoryMatches.map((m) => m.key));
  const engTitle = (taxonomy.engineeringTitleWords || []).some((w) => hasPhrase(title, norm(w)));
  const bizTitle = (taxonomy.businessTitleWords || []).some((w) => hasPhrase(title, norm(w)));
  const keywordEligible = engTitle && !bizTitle && !softwareTitle;
  for (const [key, r] of Object.entries(roles)) {
    const excluded = (r.titleExclude || []).some((w) => hasPhrase(title, norm(w)));
    if (r.aliasOf) {
      if (cats.has(r.aliasOf)) {
        const m = categoryMatches.find((c) => c.key === r.aliasOf);
        out.push({ key, label: r.label, matchedOn: m.matchedOn, via: 'category' });
        continue;
      }
    }
    if (excluded) continue;
    const t = (r.titles || []).find((p) => hasPhrase(title, norm(p)));
    if (t) { out.push({ key, label: r.label, matchedOn: t, via: 'title' }); continue; }
    if (!r.keywords) continue;
    const ev = keywordEvidence(desc, r);
    const weakT = (r.weakTitles || []).find((p) => hasPhrase(title, norm(p)));
    if (weakT && ev.strong >= 1) { out.push({ key, label: r.label, matchedOn: `${weakT} + ${ev.hits[0]}`, via: 'title' }); continue; }
    if (keywordEligible && ev.strong >= 1 && ev.score >= (r.minKeywords || 2)) out.push({ key, label: r.label, matchedOn: ev.hits.slice(0, 3).join(', '), via: 'keywords' });
  }
  return out;
}

// Distinct keyword hits; strong keywords count 1, weak keywords 0.5. Boilerplate lines
// (equal-opportunity statements and the like) are ignored.
const BOILER = /(equal (employment )?opportunity|without regard|reasonable accommodation|e-verify|pay transparency|benefits include)/i;
export function keywordEvidence(desc, r) {
  const text = String(desc || '').split('\n').filter((l) => !BOILER.test(l)).join('\n');
  const hits = [];
  let score = 0, strong = 0;
  const seen = new Set(); // singular/plural forms of one keyword count once
  const stem = (k) => k.replace(/e?s$/, '');
  for (const k of r.keywords || []) if (!seen.has(stem(k)) && hasPhrase(text, k)) { seen.add(stem(k)); hits.push(k); score += 1; strong += 1; }
  for (const k of r.weakKeywords || []) if (!seen.has(stem(k)) && hasPhrase(text, k)) { seen.add(stem(k)); hits.push(k); score += 0.5; }
  return { score, strong, hits };
}

/**
 * Pick the primary family for a profile: the matched family this person ranks highest
 * (ties: the classifier's role fit). With the original preferences the order is the same as
 * the classifier's, so existing rankings do not change.
 */
export function primaryFor(cls, profile, taxonomy) {
  const prefs = profile?.preferences?.categories || {};
  const ms = cls.categoryMatches || [];
  if (!ms.length) return cls;
  const pref = (k) => (typeof prefs[k] === 'number' ? prefs[k] : -1);
  const best = [...ms].sort((a, b) => pref(b.key) - pref(a.key) || b.roleFit - a.roleFit)[0];
  if (best.key === cls.primary) return cls;
  return { ...cls, primary: best.key, primaryLabel: best.label, roleFitBase: best.roleFit, matchedOn: best.matchedOn };
}

export const disciplineOf = (category, taxonomy) => taxonomy.roleCategories?.[category]?.discipline || null;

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
