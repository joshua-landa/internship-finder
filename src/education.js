// Proposes education facts found in résumé text. Every proposal carries the line it came from
// and is only a suggestion: nothing here is written to the profile until the user reviews and
// accepts it field by field. Fields that are not clearly stated are left out (never guessed).
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12, spring: 5, summer: 8, fall: 12, winter: 12 };
const MONTH_RX = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|spring|summer|fall|winter)\\.?';

const lines = (text) => String(text || '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
const clean = (s) => s.replace(/\s+/g, ' ').replace(/[\s,;|–—-]+$/, '').trim();

function educationLines(text) {
  // Prefer the EDUCATION section when there is one; fall back to the whole text.
  const ls = lines(text);
  const i = ls.findIndex((l) => /^education\b/i.test(l));
  if (i < 0) return ls;
  const j = ls.findIndex((l, k) => k > i && /^(experience|work experience|projects|skills|technical skills|leadership|activities|awards|certifications|publications)\b/i.test(l) && l.length < 40);
  return ls.slice(i + 1, j < 0 ? undefined : j);
}

export function proposeEducation(text) {
  const edu = educationLines(text);
  const all = lines(text);
  const out = {};

  for (const l of edu) {
    const m = l.match(/([A-Z][\w.&'’-]*(?:\s+(?:of|at|and|&|[A-Z][\w.&'’-]*))*\s+(?:University|College|Institute|Polytechnic|School of [A-Z][\w]+)(?:\s+of\s+[A-Z][\w-]*(?:\s+[A-Z][\w-]*)*)?(?:,\s*[A-Z][\w-]+(?:\s+[A-Z][\w-]+)*)?)|((?:University|College|Institute) of [A-Z][\w-]*(?:\s+[A-Z][\w-]*)*(?:,\s*[A-Z][\w-]+(?:\s+[A-Z][\w-]+)*)?)/);
    if (m) { out.school = { value: clean((m[1] || m[2]).replace(/\s+(Expected|Anticipated|Graduat\w*|GPA)\b.*$/i, '')), quote: l }; break; }
  }

  for (const l of edu.length ? edu : all) {
    const m = l.match(/\b(Bachelor(?:'s|’s)?(?: of (?:Science|Arts|Engineering))?|B\.?\s?S\.?|B\.?\s?A\.?|B\.?\s?Eng\.?|Master(?:'s|’s)?(?: of (?:Science|Arts|Engineering))?|M\.?\s?S\.?|Ph\.?\s?D\.?|Associate(?:'s|’s)?(?: of (?:Science|Arts))?|A\.?\s?S\.?)(?=[\s,(]|$)\s*(?:degree\s*)?(?:in\s+|,\s*|\s+)?([A-Z][A-Za-z&/ ]{2,60}?)?(?=\s*(?:,|;|\||\(|–|—|-\s|\bExpected\b|\bAnticipated\b|\bGPA\b|\bminor\b|\d|$))/i);
    if (!m) continue;
    const deg = m[1].replace(/[\s.]/g, '').toLowerCase();
    const level = /^(bachelor|bs|ba|beng)/.test(deg) ? 'bachelor' : /^(master|ms)/.test(deg) ? 'master' : /^phd/.test(deg) ? 'phd' : /^(associate|as)/.test(deg) ? 'associate' : null;
    if (level) out.degreeLevel = { value: level, quote: l };
    const major = m[2] && clean(m[2]).replace(/^(in|of)\s+/i, '');
    if (major && !/^(Science|Arts|Engineering)$/i.test(major) && major.split(' ').length <= 6) out.major = { value: major, quote: l };
    const minor = l.match(/\bminors?\s+in\s+([A-Z][A-Za-z& ]{2,40}?)(?=\s*(?:,|;|\||\(|\d|$))/i);
    if (minor) out.minors = { value: [clean(minor[1])], quote: l };
    break;
  }

  const gradRx = new RegExp(`(expected|anticipated|graduat\\w*|class of|degree expected)[^\\n]{0,25}?\\b${MONTH_RX}\\s*,?\\s*(20\\d\\d)\\b`, 'i');
  const looseRx = new RegExp(`\\b${MONTH_RX}\\s*,?\\s*(20\\d\\d)\\b`, 'i');
  let g = null;
  for (const l of all) { const m = l.match(gradRx); if (m) { g = { month: m[2], year: m[3], quote: l }; break; } }
  if (!g) {
    // A lone date on the same line as the degree or school (common "School .... May 2028" layout),
    // only when it is in the future relative to the document's other dates is unknowable, so keep the quote.
    for (const l of edu) {
      if (!/(university|college|institute|bachelor|b\.?s\.?|master)/i.test(l) || /–|—|\bto\b|present/i.test(l)) continue;
      const m = l.match(looseRx);
      if (m) { g = { month: m[1], year: m[2], quote: l, loose: true }; break; }
    }
  }
  if (!g) {
    // Two-column layouts can wrap "Expected Graduation: December" and "2027" onto separate lines.
    for (let k = 0; k + 1 < all.length; k++) {
      const m = `${all[k]} ${all[k + 1]}`.match(gradRx);
      if (m && !all[k].match(gradRx)) { g = { month: m[2], year: m[3], quote: `${all[k]} ${all[k + 1]}` }; break; }
    }
  }
  if (g) {
    const mo = MONTHS[g.month.toLowerCase().replace(/\.$/, '').slice(0, g.month.toLowerCase().startsWith('sept') ? 4 : 3)] ?? MONTHS[g.month.toLowerCase()];
    if (mo) out.expectedGraduation = { value: `${g.year}-${String(mo).padStart(2, '0')}`, quote: g.quote, ...(g.loose ? { note: 'Date found next to the school or degree; confirm it is your graduation date.' } : {}) };
  }

  for (const l of all) {
    const m = l.match(/\bGPA\b\s*(?:[:\-–]\s*)?(?:of\s+)?([0-4]\.\d{1,3})(?:\s*\/\s*(4(?:\.0+)?|5(?:\.0+)?))?/i) || l.match(/\b([0-4]\.\d{1,3})\s*\/\s*4(?:\.0+)?\s*GPA\b/i);
    if (m) {
      const scale = m[2] ? Number(m[2]) : 4;
      if (scale === 4 && Number(m[1]) <= 4) out.gpa = { value: Number(m[1]), quote: l };
      break;
    }
  }
  return out;
}

// Which proposals differ from the current profile (so the review screen can say "already set").
export function compareWithProfile(proposed, profile) {
  const cmp = {};
  for (const [k, v] of Object.entries(proposed)) {
    const cur = profile[k];
    const same = Array.isArray(v.value) ? JSON.stringify(v.value) === JSON.stringify(cur || []) : String(cur ?? '') === String(v.value);
    cmp[k] = { ...v, current: cur ?? null, same };
  }
  return cmp;
}
