// Explainable ranking. Weights from the brief; the score is a fit ordering, not a hiring probability.
export const WEIGHTS = { role: 30, eligibility: 25, student: 15, skills: 15, preference: 10, freshness: 5 };

const ELIG_SCORE = { confirmed: 1, likely: 0.8, review: 0.6, no: 0 };
const DIFF_SCORE = { 'Beginner-friendly': 1, Stretch: 0.6, Unclear: 0.5, Experienced: 0.15 };

export function scoreJob({ job, cls, elig, diff, profile }) {
  const comp = {};
  const why = {};

  const catPref = profile.preferences?.categories?.[cls.primary];
  comp.role = cls.primary === 'other' ? cls.roleFitBase : typeof catPref === 'number' ? catPref : cls.roleFitBase;
  why.role = cls.primary === 'other' ? 'Title does not match a target role family.' : `${cls.primaryLabel} (matched “${cls.matchedOn}”).`;

  comp.eligibility = ELIG_SCORE[elig.overall];
  why.eligibility = elig.label;

  const internTitle = /\b(intern|internship|co-?op)\b/i.test(job.title);
  comp.student = DIFF_SCORE[diff.label] * (internTitle ? 1 : 0.85);
  why.student = `${diff.label}${internTitle ? '' : '; not titled as an internship'}`;

  if (diff.required.length || diff.preferred.length) {
    const prefCov = diff.preferred.length
      ? diff.preferred.reduce((a, s) => a + (s.status === 'have' ? 1 : s.status === 'adjacent' ? 0.6 : s.status === 'learnable' ? 0.4 : 0), 0) / diff.preferred.length
      : 0.5;
    comp.skills = (diff.coverage ?? 0.6) * 0.8 + prefCov * 0.2;
    const reqC = diff.required.filter((s) => s.status !== 'alternative');
    why.skills = `${reqC.filter((s) => s.status === 'have').length}/${reqC.length} required skills shown, ${reqC.filter((s) => s.status === 'adjacent' || s.status === 'learnable').length} adjacent/learnable.`;
  } else {
    comp.skills = 0.5;
    why.skills = 'No specific skills listed.';
  }

  const indPrefs = profile.preferences?.industries || {};
  const bestInd = Math.max(0.4, ...cls.industries.map((i) => indPrefs[i] ?? 0.5));
  comp.preference = Math.min(1, bestInd * 0.7 + (job.source_priority ?? 0.5) * 0.3);
  why.preference = `Industries: ${cls.industries.join(', ')}; employer priority ${job.source_priority ?? 0.5}.`;

  const f = freshness(job);
  comp.freshness = f.score;
  why.freshness = f.reason;

  const total = Object.entries(WEIGHTS).reduce((a, [k, w]) => a + w * (comp[k] ?? 0), 0);
  const base = total - WEIGHTS.freshness * comp.freshness; // everything except the clock-dependent part
  return {
    total: Math.round(total * 10) / 10,
    base,
    components: Object.fromEntries(Object.entries(WEIGHTS).map(([k, w]) => [k, { weight: w, value: Math.round((comp[k] ?? 0) * 100) / 100, points: Math.round(w * (comp[k] ?? 0) * 10) / 10, why: why[k] }])),
    deadlineSoon: f.deadlineSoon,
    ageDays: f.ageDays,
    daysToClose: f.daysToClose,
  };
}

export function freshness(job, nowMs = Date.now()) {
  if (job.status === 'closed') return { score: 0, reason: 'Closed.', deadlineSoon: false, ageDays: null, daysToClose: null };
  const ref = job.posted_at || job.date_found;
  const ageDays = ref ? Math.max(0, Math.floor((nowMs - new Date(ref).getTime()) / 86400000)) : null;
  const daysToClose = job.close_date ? Math.ceil((new Date(job.close_date).getTime() - nowMs) / 86400000) : null;
  let score = ageDays === null ? 0.5 : ageDays <= 7 ? 1 : ageDays <= 21 ? 0.75 : ageDays <= 45 ? 0.5 : 0.25;
  const deadlineSoon = daysToClose !== null && daysToClose >= 0 && daysToClose <= 14;
  if (deadlineSoon) score = Math.max(score, 0.9);
  const reason = [ageDays !== null ? `Posted ${ageDays}d ago` : 'Post date unknown', daysToClose !== null ? (daysToClose >= 0 ? `closes in ${daysToClose}d` : 'deadline passed') : null].filter(Boolean).join(', ') + '.';
  return { score, reason, deadlineSoon, ageDays, daysToClose };
}

// Re-apply the clock-dependent freshness component to a stored score.
export function withFreshness(stored, job, nowMs = Date.now()) {
  const f = freshness(job, nowMs);
  const total = stored.base + WEIGHTS.freshness * f.score;
  return {
    total: Math.round(total * 10) / 10,
    base: stored.base,
    components: { ...stored.components, freshness: { weight: WEIGHTS.freshness, value: Math.round(f.score * 100) / 100, points: Math.round(WEIGHTS.freshness * f.score * 10) / 10, why: f.reason } },
    deadlineSoon: f.deadlineSoon, ageDays: f.ageDays, daysToClose: f.daysToClose,
  };
}
