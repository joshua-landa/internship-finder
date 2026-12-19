// Explainable ranking. Weights from the brief; the score is a fit ordering, not a hiring probability.
export const WEIGHTS = { role: 30, eligibility: 25, student: 15, skills: 15, preference: 10, freshness: 5 };

const ELIG_SCORE = { confirmed: 1, likely: 0.8, review: 0.6, no: 0 };
const DIFF_SCORE = { 'Beginner-friendly': 1, Stretch: 0.6, Unclear: 0.5, Experienced: 0.15 };

// Per-profile ranking weights (Settings > Ranking). Any subset may be given; they are scaled to 100.
export function weightsFor(profile) {
  const w = profile?.preferences?.weights;
  if (!w || typeof w !== 'object') return WEIGHTS;
  const merged = Object.fromEntries(Object.entries(WEIGHTS).map(([k, v]) => [k, Number.isFinite(Number(w[k])) && Number(w[k]) >= 0 ? Number(w[k]) : v]));
  const sum = Object.values(merged).reduce((a, b) => a + b, 0);
  if (!sum) return WEIGHTS;
  return Object.fromEntries(Object.entries(merged).map(([k, v]) => [k, Math.round((v * 100 / sum) * 10) / 10]));
}

export function scoreJob({ job, cls, elig, diff, profile }) {
  const comp = {};
  const why = {};
  const W = weightsFor(profile);

  // Role fit: the profile's preference for the best matching specific role, else for the broad
  // family, else the classifier's default fit.
  const catPref = profile.preferences?.categories?.[cls.primary];
  const rolePrefs = profile.preferences?.roles || {};
  const ranked = (cls.roles || []).filter((r) => typeof rolePrefs[r.key] === 'number').sort((a, b) => rolePrefs[b.key] - rolePrefs[a.key]);
  if (cls.primary === 'other' && !ranked.length) {
    comp.role = cls.roleFitBase;
    why.role = 'Title does not match a target role family.';
  } else if (ranked.length) {
    comp.role = rolePrefs[ranked[0].key];
    why.role = `${ranked[0].label} (matched “${ranked[0].matchedOn}”).`;
  } else {
    // 0 is a visibility setting (hide unless filtered for); such postings rank like 'Other'.
    comp.role = catPref === 0 ? Math.min(0.15, cls.roleFitBase) : typeof catPref === 'number' ? catPref : cls.roleFitBase;
    why.role = `${cls.primaryLabel} (matched “${cls.matchedOn}”).`;
  }

  comp.eligibility = ELIG_SCORE[elig.overall];
  why.eligibility = elig.label;

  const internTitle = /\b(intern|internship|co-?op)\b/i.test(job.title);
  comp.student = DIFF_SCORE[diff.label] * (internTitle ? 1 : 0.85);
  why.student = `${diff.label}${internTitle ? '' : '; not titled as an internship'}`;

  // Skills from another discipline (status 'unrelated') are left out entirely.
  const prefs = diff.preferred.filter((s) => s.status !== 'unrelated');
  const reqs = diff.required.filter((s) => s.status !== 'unrelated');
  if (reqs.length || prefs.length) {
    const prefCov = prefs.length
      ? prefs.reduce((a, s) => a + (s.status === 'have' ? 1 : s.status === 'adjacent' ? 0.6 : s.status === 'learnable' ? 0.4 : 0), 0) / prefs.length
      : 0.5;
    comp.skills = (diff.coverage ?? 0.6) * 0.8 + prefCov * 0.2;
    const reqC = diff.required.filter((s) => s.status !== 'alternative' && s.status !== 'unrelated');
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

  const total = Object.entries(W).reduce((a, [k, w]) => a + w * (comp[k] ?? 0), 0);
  const base = total - W.freshness * comp.freshness; // everything except the clock-dependent part
  return {
    total: Math.round(total * 10) / 10,
    base,
    components: Object.fromEntries(Object.entries(W).map(([k, w]) => [k, { weight: w, value: Math.round((comp[k] ?? 0) * 100) / 100, points: Math.round(w * (comp[k] ?? 0) * 10) / 10, why: why[k] }])),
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
  const fw = stored.components?.freshness?.weight ?? WEIGHTS.freshness;
  const total = stored.base + fw * f.score;
  return {
    total: Math.round(total * 10) / 10,
    base: stored.base,
    components: { ...stored.components, freshness: { weight: fw, value: Math.round(f.score * 100) / 100, points: Math.round(fw * f.score * 10) / 10, why: f.reason } },
    deadlineSoon: f.deadlineSoon, ageDays: f.ageDays, daysToClose: f.daysToClose,
  };
}
