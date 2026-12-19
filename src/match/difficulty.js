// Experience-based difficulty: separates minimum requirements from preferred qualifications,
// compares them with the profile + selected resume, and explains the label with evidence.
import { phraseRegex, sentenceAround } from '../util.js';

export const DIFFICULTY = ['Beginner-friendly', 'Stretch', 'Experienced', 'Unclear'];

const PREF_HEAD = /(preferred|nice[- ]to[- ]have|bonus|pluses|a plus|desired|ideal(ly)?|extra credit|stand out|good to have)/i;
const REQ_HEAD = /(minimum|basic|required|requirements|qualifications|what you('| wi)ll need|what you need|you have|you bring|you'?ll bring|must[- ]haves?|who you are|what we('re| are)? look(ing)? for|we('re| are) looking for|about you|you should have|you might be a (good )?fit|skills( and experience)?|experience you|what it takes|ideal candidate)/i;
const OTHER_HEAD = /(responsibilit|what you('| wi)ll do|the role|about (us|the (team|company|role))|benefits|compensation|salary|perks|why join|our mission|location|how we work|interview process|the team|equal opportunity)/i;
const BEGINNER = /(coursework|class projects?|academic projects?|personal projects?|school projects?|side projects?|hackathons?|no (prior |previous )?(professional |work )?experience (is )?(required|necessary|needed)|no (prior |previous )?internships? (experience )?(is |are )?(required|necessary|needed)|eager to learn|willing(ness)? to learn|learn quickly|passion for learning|0\s*[-–]\s*1 years?|new grads?|first internship|early in (your|their) career|freshm[ae]n|sophomores?|foundational knowledge|basic (understanding|knowledge|familiarity)|familiarity with|exposure to)/i;
const SENIOR = /(expert[- ]level|subject[- ]matter expert|extensive (professional |industry )?experience|deep (expertise|experience)|proven track record|seasoned|senior[- ](level|engineers?|developers?|role|position)|led (a )?team|leading (a )?team|people management|published (research|papers)|first[- ]author|publications? (in|at) (top|leading))/i;

function isHeading(l) {
  const t = l.replace(/^[#*\s]+|[*:\s]+$/g, '');
  return t.length > 0 && t.length <= 80 && !/^•/.test(l) && !/[.!?]$/.test(t) && t.split(' ').length <= 10;
}

export function splitRequirements(text) {
  const req = [], pref = [], other = [];
  let mode = 'other', sawReqHeading = false;
  for (const raw of String(text || '').split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    if (isHeading(l)) {
      if (PREF_HEAD.test(l)) { mode = 'pref'; continue; }
      if (REQ_HEAD.test(l)) { mode = 'req'; sawReqHeading = true; continue; }
      if (OTHER_HEAD.test(l)) { mode = 'other'; continue; }
    }
    if (/(preferred|a plus\b|is a plus|nice to have|bonus points|bonus if|desirable|ideally)/i.test(l)) pref.push(l);
    else if (mode === 'req') req.push(l);
    else if (mode === 'pref') pref.push(l);
    else other.push(l);
  }
  // No requirement heading: fall back to requirement-like sentences anywhere.
  if (!sawReqHeading) {
    for (const l of other) if (/(experience|proficien|knowledge of|familiar|degree|skills?|ability to|must|required|you have|understanding of)/i.test(l)) req.push(l);
  }
  return { required: req.join('\n'), preferred: pref.join('\n'), other: other.join('\n'), structured: sawReqHeading };
}

export function findSkills(text, taxonomy) {
  const out = [];
  for (const [skill, aliases] of Object.entries(taxonomy.skills)) {
    for (const a of aliases) {
      const m = text.match(phraseRegex(a));
      if (m) {
        const ls = text.lastIndexOf('\n', m.index) + 1;
        const le = text.indexOf('\n', m.index);
        out.push({ skill, quote: sentenceAround(text, m.index, 160), line: text.slice(ls, le === -1 ? text.length : le) });
        break;
      }
    }
  }
  return out;
}

function yearsRequired(text) {
  let best = null;
  for (const m of text.matchAll(/(\d{1,2})\s*(?:\+|\s*(?:-|–|to)\s*\d{1,2})?\s*\+?\s*years?(?:'|’)?\s*(?:of\s+)?(?:[a-z/-]+\s+){0,4}?experience/gi)) {
    const n = Number(m[1]);
    if (n > 15) continue;
    if (!best || n > best.n) best = { n, quote: sentenceAround(text, m.index, 180) };
  }
  return best;
}

export function userSkillSet(profile, resume, taxonomy = null) {
  const map = new Map(); // skill -> where it was demonstrated
  const add = (s, where) => { if (s && !map.has(s)) map.set(s, where); };
  for (const s of profile.experience?.skills || []) add(s, 'your profile');
  for (const p of profile.experience?.projects || []) for (const s of p.skills || []) add(s, `project ${p.name}`);
  if (resume) {
    for (const s of resume.skills || []) add(s, `resume “${resume.name}”`);
  }
  // Coursework ("Circuit Analysis", "Signals and Systems w/ MATLAB") maps onto known skills.
  const courses = (profile.experience?.coursework || []).filter(Boolean);
  if (taxonomy && courses.length) {
    for (const c of courses) {
      if (taxonomy.skills[c]) add(c, 'your coursework');
      for (const s of findSkills(String(c), taxonomy)) add(s.skill, `coursework (${c})`);
    }
  }
  return map;
}

// Which discipline a skill belongs to (null = general, e.g. Python, C, MATLAB, Git).
export function skillDomain(skill, taxonomy) {
  for (const [d, list] of Object.entries(taxonomy.skillDomains || {})) if (list.includes(skill)) return d;
  return null;
}

// The five user-facing difficulty levels. The internal labels (used by ranking and by the
// human-labeled evaluation) are unchanged; levels add a split of "Experienced".
export const LEVELS = ['beginner', 'intermediate', 'advanced', 'competitive', 'unknown'];
export const LEVEL_LABELS = { beginner: 'Beginner Friendly', intermediate: 'Intermediate', advanced: 'Advanced', competitive: 'Highly Competitive', unknown: 'Unknown' };
const PHD_REQUIRED = /(ph\.?d\.?|doctoral)\b[^.\n]{0,60}\b(required|must|candidates? only)|currently (pursuing|enrolled in) (a )?ph\.?d/i;
export function levelFor(d, job) {
  if (d.label === 'Unclear') return 'unknown';
  if (d.label === 'Beginner-friendly') return 'beginner';
  if (d.label === 'Experienced') {
    const senior = d.evidence.some((e) => e.kind === 'senior');
    const manyYears = d.yearsRequired !== null && d.yearsRequired >= 3;
    return senior || manyYears || PHD_REQUIRED.test(d.requiredText || '') ? 'competitive' : 'advanced';
  }
  // Stretch: reachable gaps are Intermediate; several hard gaps at once are Advanced.
  const hardGaps = d.unmet.length;
  return hardGaps >= 3 || (d.internshipRequired && hardGaps >= 2) ? 'advanced' : 'intermediate';
}

// "Python, Java, or C++", "one or more of", "such as": the posting wants any one of the listed skills.
const ANY_OF = /(\bor\b|one or more|such as|e\.g\.|any of|at least one|similar|languages like)/i;
const RANK = { have: 0, adjacent: 1, learnable: 2, missing: 3, unrelated: 3 };
function anyOf(skills) {
  const byLine = new Map();
  for (const s of skills) if (s.line && ANY_OF.test(s.line) && s.status !== 'unrelated') byLine.set(s.line, [...(byLine.get(s.line) || []), s]);
  for (const group of byLine.values()) {
    if (group.length < 2) continue;
    const best = [...group].sort((a, b) => RANK[a.status] - RANK[b.status])[0];
    const names = group.map((g) => g.skill).join(' / ');
    for (const g of group) {
      if (g === best) { g.anyOf = names; continue; }
      g.status = 'alternative';
      g.via = `any one of ${names}`;
    }
  }
  return skills;
}

// "No prior internship required" names an internship but waives it. A match counts only when the
// words just before it ("no", "not", "without"…) or just after it ("not required", "isn't needed")
// don't negate it in the same clause.
const NEG_BEFORE = /\b(no|not|without|never|don'?t|do not|doesn'?t|does not|isn'?t|is not)\b[^.;:!?\n]{0,25}$/i;
const NEG_AFTER = /^[^.;:!?\n]{0,30}\b(not|isn'?t|aren'?t)\s+(required|necessary|needed|expected|mandatory)\b/i;
export function affirmedMatch(text, re) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  for (const m of text.matchAll(g)) {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
    if (!NEG_BEFORE.test(before) && !NEG_AFTER.test(after)) return m;
  }
  return null;
}

export function assessDifficulty(job, profile, resume, taxonomy, eligibility, { jobDiscipline = null } = {}) {
  const parts = splitRequirements(job.description);
  const reqSkills = findSkills(parts.required, taxonomy);
  const reqNames = new Set(reqSkills.map((s) => s.skill));
  const prefSkills = findSkills(parts.preferred, taxonomy).filter((s) => !reqNames.has(s.skill));
  const mine = userSkillSet(profile, resume, taxonomy);
  const adj = taxonomy.adjacentSkills || {};
  const learnable = new Set(taxonomy.learnableSkills || []);
  // A skill from another discipline than both the student's and the posting's is not held
  // against them (e.g. a CS student is not marked down for SPICE on a software posting).
  const myDiscipline = profile.discipline || null;
  const postingDiscipline = jobDiscipline || myDiscipline;
  const unrelated = (skill) => {
    const d = skillDomain(skill, taxonomy);
    return Boolean(d && myDiscipline && d !== myDiscipline && d !== postingDiscipline);
  };

  const grade = (s) => {
    if (mine.has(s.skill)) return { ...s, status: 'have', via: mine.get(s.skill) };
    const near = (adj[s.skill] || []).find((a) => mine.has(a));
    if (near) return { ...s, status: 'adjacent', via: `${near} (${mine.get(near)})` };
    if (unrelated(s.skill)) return { ...s, status: 'unrelated', via: 'outside your field and this role’s field' };
    if (learnable.has(s.skill)) return { ...s, status: 'learnable' };
    return { ...s, status: 'missing' };
  };
  const required = anyOf(reqSkills.map(grade));
  const preferred = anyOf(prefSkills.map(grade));

  const userYears = profile.experience?.professionalYears;
  const userInterns = profile.experience?.priorInternships;
  const yrsReq = yearsRequired(parts.required);
  const yrsPref = yearsRequired(parts.preferred);
  const internReq = affirmedMatch(parts.required, /(previous|prior|past|at least one|1\+?)\s+(\w+\s+){0,2}internships?|internship experience (is )?required/i);
  const internPref = affirmedMatch(parts.preferred, /(previous|prior|past)\s+(\w+\s+){0,2}internships?|internship experience/i);
  const beginner = job.description.match(BEGINNER);
  const senior = parts.required.match(SENIOR);

  const evidence = [];
  const unmet = [];
  const notes = [];
  const yrsHave = userYears ?? 0;
  const internsHave = userInterns ?? 0;
  if (userYears === null || userYears === undefined) notes.push('Professional experience not set in Profile; assuming none.');

  if (yrsReq && yrsReq.n > yrsHave) unmet.push(`requires ${yrsReq.n}+ years of experience`);
  if (internReq && internsHave < 1) unmet.push('requires a prior internship');
  const missingReq = required.filter((s) => s.status === 'missing');
  const counted = required.filter((s) => s.status !== 'alternative' && s.status !== 'unrelated');
  for (const s of missingReq) unmet.push(`requires ${s.skill}`);

  const coverage = counted.length
    ? counted.reduce((a, s) => a + (s.status === 'have' ? 1 : s.status === 'adjacent' ? 0.6 : s.status === 'learnable' ? 0.5 : 0), 0) / counted.length
    : null;

  let label;
  if (!parts.required.trim() && !parts.preferred.trim() && !beginner) label = 'Unclear';
  else if ((yrsReq && yrsReq.n >= 3) || (yrsReq && yrsReq.n >= 2 && yrsReq.n > yrsHave + 1) || senior) label = 'Experienced';
  else if (!unmet.length && (coverage === null || coverage >= 0.6) && (beginner || !yrsReq)) label = 'Beginner-friendly';
  else label = 'Stretch';

  if (label === 'Beginner-friendly' && eligibility?.overall === 'no') {
    label = 'Stretch';
    notes.push('Downgraded from Beginner-friendly because a hard eligibility requirement is not met.');
  }
  if (label === 'Beginner-friendly' && coverage === null && !beginner) label = 'Unclear';

  // Evidence lines
  if (beginner) evidence.push({ kind: 'beginner', text: sentenceAround(job.description, beginner.index, 180) });
  if (yrsReq) evidence.push({ kind: 'years', text: yrsReq.quote });
  if (yrsPref) evidence.push({ kind: 'preferred-years', text: yrsPref.quote });
  if (internReq) evidence.push({ kind: 'internship', text: sentenceAround(parts.required, internReq.index, 180) });
  if (internPref) evidence.push({ kind: 'preferred-internship', text: sentenceAround(parts.preferred, internPref.index, 180) });
  if (senior) evidence.push({ kind: 'senior', text: sentenceAround(parts.required, senior.index, 180) });

  const explanation = explain(label, { beginner, required, preferred, yrsReq, yrsPref, internReq, internPref, senior, unmet, resume, structured: parts.structured });

  return {
    label,
    explanation,
    evidence,
    unmet,
    notes,
    coverage,
    required,
    preferred,
    structured: parts.structured,
    requiredText: parts.required,
    preferredText: parts.preferred,
    yearsRequired: yrsReq ? yrsReq.n : null,
    internshipRequired: Boolean(internReq),
  };
}

function explain(label, x0) {
  const x = { ...x0, required: x0.required.filter((s) => s.status !== 'unrelated') };
  const have = x.required.filter((s) => s.status === 'have');
  const asks = x.required.slice(0, 3).map((s) => s.skill).join(', ');
  const shows = have.slice(0, 3).map((s) => `${s.skill} (${s.via})`).join(', ');
  const bits = [];
  if (label === 'Unclear') return 'Unclear: the posting does not list clear requirements, so difficulty is not guessed.';
  if (label === 'Experienced') {
    if (x.senior) bits.push(`asks for senior-level background (“${x.senior[0]}”)`);
    if (x.yrsReq) bits.push(`requires ${x.yrsReq.n}+ years of experience`);
    return `Experienced: ${bits.join('; ')}.`;
  }
  if (x.beginner) bits.push(`mentions “${x.beginner[0].toLowerCase()}”`);
  if (asks) bits.push(`asks for ${asks}`);
  if (!x.required.length) bits.push('lists no specific required tools');
  let s = `${label}: ${bits.join(' and ') || 'entry-level requirements'}`;
  if (shows) s += `; you show ${shows}`;
  if (label === 'Stretch') {
    const gaps = x.unmet.length ? x.unmet.slice(0, 3).join(', ') : '';
    const prefs = [x.yrsPref && `prefers ${x.yrsPref.n}+ years`, x.internPref && 'prefers a prior internship'].filter(Boolean).join(', ');
    s += `. Gaps: ${[gaps, prefs].filter(Boolean).join('; ') || 'some required skills are only adjacent/learnable'}`;
  }
  if (!x.structured) s += '. (No clear requirements section; parsed from the full text.)';
  return s + (s.endsWith('.') ? '' : '.');
}
