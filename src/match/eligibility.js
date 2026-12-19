// Eligibility evidence extraction. Every check returns a status, a plain-English reason, and
// (when the posting says something) an exact quote. Missing profile facts become "review",
// never a guess. Hard blockers drive the overall label; preferences are reported separately.
import { hasPhrase, phraseRegex, sentenceAround, norm } from '../util.js';

export const LABELS = { confirmed: 'Confirmed match', likely: 'Likely match', review: 'Needs review', no: 'Not eligible' };

const BOILERPLATE = /(without regard|regardless of|equal (employment )?opportunity|discriminat|protected (veteran|class)|affirmative action|e-verify|reasonable accommodation|pay transparency)/i;

function lines(text) {
  return String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
}

// Find the first non-boilerplate line matching rx; returns {line, match} or null.
function findLine(text, rx, { allowBoilerplate = false } = {}) {
  for (const l of lines(text)) {
    if (!allowBoilerplate && BOILERPLATE.test(l)) continue;
    const m = l.match(rx);
    if (m) return { line: l, match: m, quote: sentenceAround(l, m.index) };
  }
  return null;
}

const isPreferredLine = (l) => /(preferred|a plus|nice to have|bonus|desired|ideally)/i.test(l);
const isSet = (v) => v !== null && v !== undefined && v !== '';

export function checkEligibility(job, profile, taxonomy) {
  const text = job.description || '';
  const checks = [];
  const missing = new Set();
  const add = (c) => checks.push({ hard: true, evidence: '', ...c });

  // ---- Degree / major ----------------------------------------------------
  add(checkMajor(text, profile, taxonomy, missing));

  // ---- Degree level / student status -------------------------------------
  add(checkStudentStatus(text, job, profile, missing));

  // ---- Graduation window & class year --------------------------------------
  const grad = checkGraduation(text, profile, missing);
  if (grad) add(grad);
  const yr = checkClassYear(text, profile, missing);
  if (yr) add(yr);

  // ---- Citizenship / export control / clearance --------------------------
  for (const c of checkCitizenshipClearance(text, profile, missing)) add(c);

  // ---- Work authorization / sponsorship ------------------------------------
  const wa = checkWorkAuth(text, job, profile, missing);
  if (wa) add(wa);

  // ---- Location --------------------------------------------------------------
  add(checkLocation(job, profile, missing));

  // ---- Preferences (never blockers) ---------------------------------------
  const gpa = checkGpa(text, profile, missing);
  if (gpa) checks.push({ ...gpa, hard: false });

  const hard = checks.filter((c) => c.hard);
  let overall;
  if (hard.some((c) => c.status === 'fail')) overall = 'no';
  else if (hard.some((c) => c.status === 'review')) overall = 'review';
  else if (hard.find((c) => c.key === 'major')?.status === 'pass' && hard.every((c) => c.status === 'pass' || c.status === 'na')) overall = 'confirmed';
  else overall = 'likely';

  const lead = hard.filter((c) => c.status === (overall === 'no' ? 'fail' : overall === 'review' ? 'review' : overall === 'likely' ? 'likely' : 'pass'));
  const reason = lead.length ? lead.map((c) => c.reason).join(' ') : 'No eligibility requirements conflict with your profile.';
  return { overall, label: LABELS[overall], reason, checks, missingProfile: [...missing] };
}

// ---------------------------------------------------------------------------

function userMajorKey(profile, taxonomy) {
  const majors = [profile.major, ...(profile.minors || [])].filter(Boolean).map(norm);
  const keys = [];
  for (const [key, aliases] of Object.entries(taxonomy.majors.accepted)) {
    if (majors.some((m) => m === norm(key) || aliases.some((a) => norm(a) === m))) keys.push(key);
  }
  return keys;
}

function checkMajor(text, profile, taxonomy, missing) {
  const base = { key: 'major', label: 'Degree / major' };
  const degreeLines = lines(text).filter((l) => !BOILERPLATE.test(l) && /(degree|majoring|major in|majors\b|pursuing (a|an|your)\b|studying|enrolled|bachelor|\bb\.?s\.?\b|undergraduate|field of study|(technical|quantitative|related|stem|engineering) (discipline|field))/i.test(l));
  if (!degreeLines.length) return { ...base, status: 'likely', reason: 'The posting names no required major.' };

  if (!isSet(profile.major)) missing.add('major');
  const mine = userMajorKey(profile, taxonomy);
  const mineAliases = mine.flatMap((k) => [k, ...taxonomy.majors.accepted[k]]);

  let accepted = null, broad = null, other = null, generic = null, mineHit = null;
  for (const l of degreeLines) {
    // Remove unrelated-major phrases first so "Mechanical Engineering" doesn't count as "engineering".
    let stripped = l;
    for (const o of taxonomy.majors.other) {
      const m = l.match(phraseRegex(o));
      if (m && !other) other = { name: o, quote: sentenceAround(l, m.index), line: l };
      stripped = stripped.replace(phraseRegex(o, 'gi'), ' ');
    }
    for (const a of mineAliases) {
      const m = stripped.match(phraseRegex(a));
      if (m && !mineHit) mineHit = { name: a, quote: sentenceAround(l, l.search(phraseRegex(a)) >= 0 ? l.search(phraseRegex(a)) : 0) };
    }
    for (const [key, aliases] of Object.entries(taxonomy.majors.accepted)) {
      if (key === 'Engineering (general)') continue;
      const a = aliases.find((x) => phraseRegex(x).test(stripped));
      if (a && !accepted) accepted = { name: key, quote: sentenceAround(l, Math.max(0, l.search(phraseRegex(a)))) };
    }
    for (const b of taxonomy.majors.broad) {
      if (!broad && phraseRegex(b).test(l)) broad = { name: b, quote: sentenceAround(l, l.search(phraseRegex(b))) };
    }
    const rel = l.match(/\b(or|and|any|other) (a )?(similar|related|relevant|comparable)( \w+){0,2} (field|fields|discipline|disciplines|degree|degrees|major|majors|area|areas|program)\b/i);
    if (!broad && rel) broad = { name: rel[0].replace(/^(or|and|any|other) /i, ''), quote: sentenceAround(l, rel.index) };
    if (!generic && /\bengineering\b/i.test(stripped) && /(degree|major|pursuing|studying)/i.test(l)) generic = { quote: sentenceAround(l, l.search(/engineering/i)) };
  }

  if (!mine.length) {
    const q = (accepted || broad || other)?.quote || '';
    return { ...base, status: 'review', evidence: q, reason: 'Set your major in Profile to check the degree requirement.' };
  }
  if (mineHit) return { ...base, status: 'pass', evidence: mineHit.quote, reason: `Accepts your major (${profile.major}).` };
  if (broad) return { ...base, status: 'likely', evidence: broad.quote, reason: `Accepts “${broad.name}”, which likely includes ${profile.major}.` };
  if (accepted) return { ...base, status: 'review', evidence: accepted.quote, reason: `Lists ${accepted.name} but not ${profile.major} specifically; check whether ${profile.major} is accepted.` };
  if (generic) return { ...base, status: 'likely', evidence: generic.quote, reason: `Asks for an engineering degree; ${profile.major} is often accepted.` };
  // "majors such as X", "coursework in X" or "e.g. X" give examples, not a hard limit.
  if (other && /(such as|e\.g\.|for example|including|like|coursework in|courses in|exposure to)/i.test(other.line)) return { ...base, status: 'review', evidence: other.quote, reason: `Gives ${titleCase(other.name)} as an example major, not necessarily a strict limit; check whether ${profile.major} is accepted.` };
  if (other) return { ...base, status: 'fail', evidence: other.quote, reason: `Limits majors to ${titleCase(other.name)}, which is not your major.` };
  return { ...base, status: 'likely', evidence: sentenceAround(degreeLines[0], 0), reason: 'Mentions a degree but names no specific major.' };
}

function checkStudentStatus(text, job, profile, missing) {
  const base = { key: 'student', label: 'Student status / level' };
  const level = (profile.degreeLevel || '').toLowerCase();
  const gradOnly = findLine(text, /\b(ph\.?d\.?|doctoral|master'?s|m\.?s\.?\/ph\.?d|graduate student|mba)\b/i);
  const undergrad = findLine(text, /\b(bachelor'?s?|undergraduate|b\.?s\.?|b\.?a\.?|bs\/ms|college student|university student|sophomore|junior|senior)\b/i);
  const enrolled = findLine(text, /\b(currently enrolled|currently pursuing|actively pursuing|returning to (school|university|college)|must be (a )?(current )?student|enrolled (in|at) an? (accredited )?(university|college|degree))\b/i);

  if (gradOnly && !undergrad && level === 'bachelor' && !isPreferredLine(gradOnly.line) && /(must|require|pursuing|currently|enrolled|candidate|student)/i.test(gradOnly.line)) {
    return { ...base, status: 'fail', evidence: gradOnly.quote, reason: 'Appears limited to graduate (Master’s/PhD) students.' };
  }
  if (enrolled) {
    if (!isSet(profile.currentlyEnrolled)) { missing.add('currentlyEnrolled'); return { ...base, status: 'review', evidence: enrolled.quote, reason: 'Requires current enrollment; set enrollment status in Profile.' }; }
    if (profile.currentlyEnrolled === false) return { ...base, status: 'fail', evidence: enrolled.quote, reason: 'Requires current enrollment, but your profile says you are not enrolled.' };
    return { ...base, status: 'pass', evidence: enrolled.quote, reason: 'Requires current enrollment, which matches your profile.' };
  }
  if (undergrad) return { ...base, status: 'pass', evidence: undergrad.quote, reason: 'Open to undergraduates.' };
  return { ...base, status: 'na', reason: 'No student-status requirement found.' };
}

function checkGraduation(text, profile, missing) {
  const base = { key: 'graduation', label: 'Graduation window' };
  for (const l of lines(text)) {
    if (BOILERPLATE.test(l)) continue;
    const m = l.match(/(graduat\w*|grad(uation)? date|class of|degree completion|complet\w+ (your|their|a) degree)/i);
    if (!m) continue;
    const years = [...l.matchAll(/\b(20[2-4]\d)\b/g)].map((x) => Number(x[1]));
    if (!years.length) continue;
    const lo = Math.min(...years), hi = Math.max(...years);
    const quote = sentenceAround(l, m.index);
    const window = lo === hi ? `${lo}` : `${lo}–${hi}`;
    const orLater = /(or later|and beyond|or after|onward)/i.test(l);
    base.window = { lo, hi: orLater ? null : hi };
    if (!isSet(profile.expectedGraduation)) {
      missing.add('expectedGraduation');
      return { ...base, status: 'review', evidence: quote, reason: `Requires graduating in ${window}; set your expected graduation date in Profile.` };
    }
    const mine = Number(String(profile.expectedGraduation).slice(0, 4));
    if (mine >= lo && mine <= hi) return { ...base, status: 'pass', evidence: quote, reason: `Your expected graduation (${profile.expectedGraduation}) is inside the ${window} window.` };
    if (/(or later|and beyond|or after|onward)/i.test(l) && mine >= lo) return { ...base, status: 'pass', evidence: quote, reason: `Graduation ${window} or later; yours is ${profile.expectedGraduation}.` };
    return { ...base, status: 'fail', evidence: quote, reason: `Requires graduating in ${window}; yours is ${profile.expectedGraduation}.` };
  }
  return null;
}

const YEAR_WORDS = { freshman: 1, 'first-year': 1, 'first year': 1, sophomore: 2, 'second-year': 2, 'second year': 2, junior: 3, 'third-year': 3, 'third year': 3, penultimate: 3, senior: 4, 'final-year': 4, 'final year': 4, 'fourth-year': 4 };

function checkClassYear(text, profile, missing) {
  const base = { key: 'classYear', label: 'Class year' };
  const hit = findLine(text, /\b(rising\s+)?(freshm[ae]n|sophomores?|juniors?|seniors?|penultimate|final[- ]year|first[- ]year|second[- ]year|third[- ]year|fourth[- ]year)\b(?!\s+(engineer|developer|analyst|manager|scientist|level|staff))/i);
  if (!hit) return null;
  const wanted = new Set();
  for (const m of hit.line.matchAll(/\b(rising\s+)?(freshm[ae]n|sophomores?|juniors?|seniors?|penultimate|final[- ]year|first[- ]year|second[- ]year|third[- ]year|fourth[- ]year)\b/gi)) {
    const w = m[2].toLowerCase().replace(/s$/, '').replace('freshmen', 'freshman');
    const n = YEAR_WORDS[w] ?? YEAR_WORDS[w.replace('-', ' ')];
    if (n) wanted.add(m[1] ? n + 1 : n); // "rising junior" = current sophomore heading into junior year
  }
  if (!wanted.size) return null;
  const quote = hit.quote;
  if (!isSet(profile.currentYear)) {
    missing.add('currentYear');
    return { ...base, status: 'review', evidence: quote, reason: 'Mentions specific class years; set your current year in Profile.' };
  }
  const mine = YEAR_WORDS[String(profile.currentYear).toLowerCase()] ?? Number(profile.currentYear);
  // Postings usually describe the year during the internship; accept current or next year.
  const ok = [...wanted].some((w) => w === mine || w === mine + 1);
  return ok
    ? { ...base, status: 'pass', evidence: quote, reason: `Your class year (${profile.currentYear}) matches.` }
    : { ...base, status: 'review', evidence: quote, reason: `Targets other class years than yours (${profile.currentYear}); check the wording.` };
}

function checkCitizenshipClearance(text, profile, missing) {
  const out = [];
  const cit = findLine(text, /\b(u\.?\s?s\.?\s+citizen(ship)?|united states citizen(ship)?|american citizen)\b/i);
  const person = findLine(text, /\b(u\.?\s?s\.?\s+persons?|itar|export[- ]control(led)?|ear\b|lawful permanent resident|green card)/i);
  const clear = findLine(text, /\b(security clearance|clearance|ts\/sci|top secret|secret clearance|polygraph)\b/i);

  if (cit || person) {
    const base = { key: 'citizenship', label: 'Citizenship / export control', requirement: cit && !/(permanent resident|green card|u\.?s\.? person)/i.test((cit?.line || '') + ' ' + (person?.line || '')) ? 'citizenship' : 'us-person' };
    const preferred = (cit && isPreferredLine(cit.line)) && !person;
    const allowsPR = /(permanent resident|green card|u\.?s\.? person)/i.test((cit?.line || '') + ' ' + (person?.line || ''));
    const quote = (cit || person).quote;
    if (cit && !allowsPR) {
      if (!isSet(profile.usCitizen)) { missing.add('usCitizen'); out.push({ ...base, status: 'review', evidence: quote, reason: 'Requires U.S. citizenship; set citizenship in Profile.' }); }
      else if (profile.usCitizen) out.push({ ...base, status: 'pass', evidence: quote, reason: 'Requires U.S. citizenship, which your profile confirms.' });
      else out.push({ ...base, status: preferred ? 'likely' : 'fail', hard: !preferred, evidence: quote, reason: preferred ? 'Prefers U.S. citizens.' : 'Requires U.S. citizenship, which your profile says you do not have.' });
    } else {
      const ok = profile.usCitizen === true || profile.usPerson === true;
      const unknown = !isSet(profile.usPerson) && !isSet(profile.usCitizen);
      if (unknown) { missing.add('usPerson'); out.push({ ...base, status: 'review', evidence: quote, reason: 'Export-control / U.S. person requirement; set U.S. person status in Profile.' }); }
      else if (ok) out.push({ ...base, status: 'pass', evidence: quote, reason: 'U.S. person requirement matches your profile.' });
      else if (!isSet(profile.usPerson)) { missing.add('usPerson'); out.push({ ...base, status: 'review', evidence: quote, reason: 'U.S. person requirement; your U.S. person status is not set.' }); }
      else out.push({ ...base, status: 'fail', evidence: quote, reason: 'Requires U.S. person status (export control), which your profile says you do not have.' });
    }
  }

  if (clear && !/clearance (sale|rack|item)/i.test(clear.line)) {
    const base = { key: 'clearance', label: 'Security clearance', requirement: 'clearance' };
    const l = clear.line;
    const preferred = isPreferredLine(l);
    const active = /(active|current|existing|hold|possess|must have)\b[^.]{0,40}clearance|clearance[^.]{0,30}\b(required|is required|active)\b/i.test(l) && !/(ability|able|eligib|obtain|willing)/i.test(l);
    if (active && !preferred) {
      if (!isSet(profile.hasClearance)) { missing.add('hasClearance'); out.push({ ...base, status: 'review', evidence: clear.quote, reason: 'Requires an active clearance; set clearance status in Profile.' }); }
      else if (profile.hasClearance) out.push({ ...base, status: 'pass', evidence: clear.quote, reason: 'Requires an active clearance, which your profile says you hold.' });
      else out.push({ ...base, status: 'fail', evidence: clear.quote, reason: 'Requires an active security clearance, which your profile says you do not hold.' });
    } else if (preferred) {
      out.push({ ...base, status: 'likely', hard: false, evidence: clear.quote, reason: 'A clearance is preferred, not required.' });
    } else {
      if (profile.hasClearance === true || profile.clearanceEligible === true) out.push({ ...base, status: 'pass', evidence: clear.quote, reason: 'Must be able to obtain a clearance; your profile says you are eligible.' });
      else if (profile.clearanceEligible === false) out.push({ ...base, status: 'fail', evidence: clear.quote, reason: 'Must be able to obtain a clearance; your profile says you are not eligible.' });
      else { missing.add('clearanceEligible'); out.push({ ...base, status: 'review', evidence: clear.quote, reason: 'Must be able to obtain a security clearance; set clearance eligibility in Profile.' }); }
    }
  }
  return out;
}

function checkWorkAuth(text, job, profile, missing) {
  const base = { key: 'workAuth', label: 'Work authorization' };
  const noSponsor = findLine(text, /((will not|won'?t|unable to|cannot|can ?not|does not|do not|is not able to|are not able to|not able to)\s+(\w+\s+){0,2}(provide\s+|offer\s+)?(visa\s+|immigration\s+)?sponsor)|(without (the need for )?(current or future |future )?(visa |employer )?sponsorship)|(sponsorship (is )?not (available|offered|provided))/i);
  const authReq = findLine(text, /\b(must be|be) (legally )?(authorized|eligible) to work\b/i);
  if (noSponsor) {
    base.requirement = 'no-sponsorship';
    if (!isSet(profile.needsSponsorship)) { missing.add('needsSponsorship'); return { ...base, status: 'review', evidence: noSponsor.quote, reason: 'No visa sponsorship; set whether you need sponsorship in Profile.' }; }
    if (profile.needsSponsorship) return { ...base, status: 'fail', evidence: noSponsor.quote, reason: 'Does not sponsor visas, and your profile says you need sponsorship.' };
    return { ...base, status: 'pass', evidence: noSponsor.quote, reason: 'No sponsorship offered; your profile says you do not need it.' };
  }
  if (authReq) {
    base.requirement = 'work-authorization';
    if (!isSet(profile.workAuthorizedUS)) { missing.add('workAuthorizedUS'); return { ...base, status: 'review', evidence: authReq.quote, reason: 'Requires work authorization; set it in Profile.' }; }
    if (!profile.workAuthorizedUS) return { ...base, status: 'fail', evidence: authReq.quote, reason: 'Requires work authorization, which your profile says you lack.' };
    return { ...base, status: 'pass', evidence: authReq.quote, reason: 'Requires work authorization, which your profile confirms.' };
  }
  return null;
}

function checkLocation(job, profile, missing) {
  const base = { key: 'location', label: 'Location' };
  const loc = job.location || '';
  if (job.remote === 'remote' && profile.remoteOk !== false) return { ...base, status: 'pass', evidence: loc, reason: 'Remote role.' };
  const prefs = (profile.preferredLocations || []).filter(Boolean);
  const hit = prefs.find((p) => norm(loc).includes(norm(p)));
  if (hit) return { ...base, status: 'pass', evidence: loc, reason: `In one of your preferred locations (${hit}).` };
  if (profile.willingToRelocate === true) return { ...base, status: 'pass', evidence: loc, reason: `On-site/hybrid in ${loc || 'an unstated location'}; you are open to relocating.` };
  if (profile.willingToRelocate === false) {
    if (!prefs.length) { missing.add('preferredLocations'); return { ...base, status: 'review', evidence: loc, reason: 'You are not relocating; add preferred locations in Profile to check this.' }; }
    return { ...base, status: 'fail', evidence: loc, reason: `Located in ${loc}, outside your preferred locations, and you are not relocating.` };
  }
  missing.add('willingToRelocate');
  return { ...base, status: 'review', evidence: loc, reason: `${job.remote === 'hybrid' ? 'Hybrid' : 'On-site'} in ${loc || 'an unstated location'}; set relocation preference in Profile.` };
}

function checkGpa(text, profile, missing) {
  const hit = findLine(text, /(\b(\d\.\d{1,2})\s*\+?\s*(\/\s*4\.0\s*)?(cumulative\s+)?gpa\b)|(\bgpa\b[^.\n]{0,30}?\b(\d\.\d{1,2})\b)/i);
  if (!hit) return null;
  const num = Number((hit.line.match(/\b([1-4]\.\d{1,2})\b/) || [])[1]);
  if (!num || num > 4.0) return null;
  const base = { key: 'gpa', label: `GPA (${num})` };
  if (!isSet(profile.gpa)) { missing.add('gpa'); return { ...base, status: 'review', evidence: hit.quote, reason: `Mentions a ${num} GPA; add your GPA in Profile if you want this checked.` }; }
  return Number(profile.gpa) >= num
    ? { ...base, status: 'pass', evidence: hit.quote, reason: `Your GPA meets the ${num} mentioned.` }
    : { ...base, status: 'likely', evidence: hit.quote, reason: `Mentions ${num} GPA; yours is ${profile.gpa}. Treated as a preference, not a blocker.` };
}

const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());
export { hasPhrase };

// Profile-independent facts about what a posting asks for, used by filters. Derived from the
// same evidence as the checks above; 'none'/'unknown' means the posting does not say.
const SPONSOR_OFFERED = /(visa sponsorship (is )?(available|offered|provided)|(will|can|able to|happy to|open to) sponsor|we (do )?sponsor|sponsorship (is )?(available|offered|provided)|offers? (visa )?sponsorship)/i;
const SPONSOR_NEGATED = /(not|no|unable|cannot|won'?t|neither)\s+(\w+\s+){0,3}sponsor/i;
export function postingFlags(job, checks) {
  const by = (k) => checks.find((c) => c.key === k);
  const cit = by('citizenship');
  const clr = by('clearance');
  const wa = by('workAuth');
  const grad = by('graduation');
  const major = by('major');
  let sponsorship = 'unknown';
  if (wa?.requirement === 'no-sponsorship') sponsorship = 'none';
  else {
    const offered = findLine(job.description || '', SPONSOR_OFFERED);
    if (offered && !SPONSOR_NEGATED.test(offered.line)) sponsorship = 'offered';
  }
  return {
    citizenship: cit ? (cit.requirement === 'citizenship' ? (cit.hard === false ? 'preferred' : 'required') : 'us-person') : 'none',
    clearance: clr ? (clr.hard === false ? 'preferred' : /active/i.test(clr.reason) ? 'active' : 'obtain') : 'none',
    sponsorship,
    gradWindow: grad?.window || null,
    majorStatus: major?.status || 'likely',
    majorStated: Boolean(major && major.reason !== 'The posting names no required major.'),
  };
}
