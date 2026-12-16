// Pipeline: job row -> classification -> resume choice -> eligibility -> difficulty -> score.
// Also implements search, filters, sort and the built-in saved views.
import { getDb, parseJson } from './db.js';
import { getProfile, getTaxonomy, analysisStamp } from './config.js';
import { classify } from './match/classify.js';
import { checkEligibility } from './match/eligibility.js';
import { assessDifficulty, findSkills } from './match/difficulty.js';
import { scoreJob } from './match/rank.js';
import { listResumes, getDefaults, recommendResume } from './resumes.js';

const cache = new Map();

export function analyzeRow(row, ctx) {
  const key = `${row.id}:${row.content_hash}:${row.status}:${row.tracker_resume_id || ''}:${ctx.stamp}`;
  if (cache.has(key)) return cache.get(key);
  const { profile, taxonomy, resumes, defaults } = ctx;
  const cls = classify(row, taxonomy);
  const jobSkills = findSkills(row.description || '', taxonomy);
  const rec = recommendResume({ cls, jobSkills, resumes, defaults, overrideId: row.tracker_resume_id });
  const elig = checkEligibility(row, profile, taxonomy);
  const diff = assessDifficulty(row, profile, rec.resume, taxonomy, elig);
  const score = scoreJob({ job: row, cls, elig, diff, profile });
  const result = { cls, elig, diff, score, resume: { id: rec.resume?.id || null, name: rec.resume?.name || null, filename: rec.resume?.filename || null, reason: rec.reason, source: rec.source, alternatives: rec.alternatives } };
  if (cache.size > 5000) cache.clear();
  cache.set(key, result);
  return result;
}

export function context() {
  return { profile: getProfile(), taxonomy: getTaxonomy(), resumes: listResumes(), defaults: getDefaults(), stamp: analysisStamp() };
}

const SELECT = `SELECT j.*, t.status AS tracker_status, t.notes AS tracker_notes, t.applied_date AS tracker_applied_date,
  t.resume_id AS tracker_resume_id, t.updated_at AS tracker_updated_at FROM jobs j LEFT JOIN tracker t ON t.job_id = j.id`;

export function getJobRow(id) {
  return getDb().prepare(`${SELECT} WHERE j.id = ?`).get(id);
}

export const DEFAULT_FILTERS = {
  q: '', categories: [], industries: [], difficulty: ['Beginner-friendly'], eligibility: [], hideIneligible: true,
  remoteOnly: false, myCountries: true, trackerStatus: [], deadlineSoon: false, needsReview: false, includeClosed: false, includeOther: false, sort: 'score',
};

export const BUILTIN_VIEWS = [
  { id: 'top-fde', name: 'Top FDE/FDSE', filters: { categories: ['fde'], difficulty: [] } },
  { id: 'beginner', name: 'Beginner-friendly', filters: { difficulty: ['Beginner-friendly'] } },
  { id: 'stretch', name: 'Beginner + Stretch', filters: { difficulty: ['Beginner-friendly', 'Stretch'] } },
  { id: 'defense', name: 'Defense', filters: { industries: ['defense'], difficulty: [] } },
  { id: 'finance', name: 'Finance', filters: { industries: ['finance'], difficulty: [] } },
  { id: 'data', name: 'Data', filters: { categories: ['data'], difficulty: [] } },
  { id: 'remote', name: 'Remote', filters: { remoteOnly: true, difficulty: [] } },
  { id: 'needs-review', name: 'Needs review', filters: { needsReview: true, difficulty: [] } },
  { id: 'deadline', name: 'Deadline soon', filters: { deadlineSoon: true, difficulty: [], sort: 'deadline' } },
  { id: 'all', name: 'All levels', filters: { difficulty: [], hideIneligible: false, includeOther: true } },
];

export function listJobs(filtersIn = {}) {
  const f = { ...DEFAULT_FILTERS, ...filtersIn };
  const ctx = context();
  const db = getDb();
  const rows = db.prepare(`${SELECT} ${f.includeClosed ? '' : "WHERE j.status = 'open'"}`).all();
  const q = (f.q || '').toLowerCase().trim();
  const myCountries = (ctx.profile.countries || []).map((c) => c.toLowerCase());
  const usOnly = myCountries.length === 1 && /united states|usa|^us$/.test(myCountries[0]);

  const out = [];
  for (const row of rows) {
    if (q && !`${row.title} ${row.company} ${row.location} ${row.department} ${row.description}`.toLowerCase().includes(q)) continue;
    const a = analyzeRow(row, ctx);
    if (f.categories.length && !f.categories.some((c) => a.cls.categories.includes(c) || a.cls.primary === c)) continue;
    if (!f.includeOther && !f.categories.length && a.cls.primary === 'other') continue;
    if (f.industries.length && !f.industries.some((i) => a.cls.industries.includes(i))) continue;
    if (f.difficulty.length && !f.difficulty.includes(a.diff.label)) continue;
    if (f.eligibility.length && !f.eligibility.includes(a.elig.overall)) continue;
    if (f.hideIneligible && a.elig.overall === 'no' && !f.eligibility.includes('no')) continue;
    if (f.needsReview && a.elig.overall !== 'review') continue;
    if (f.remoteOnly && row.remote !== 'remote') continue;
    if (f.myCountries && usOnly && a.cls.country === 'intl') continue;
    if (f.deadlineSoon && !a.score.deadlineSoon) continue;
    if (f.trackerStatus.length) {
      const st = row.tracker_status || 'untracked';
      if (!f.trackerStatus.includes(st)) continue;
    } else if (row.tracker_status === 'Dismissed') continue;
    out.push(summarize(row, a));
  }

  const sorters = {
    score: (x, y) => y.score.total - x.score.total,
    posted: (x, y) => String(y.postedAt || y.dateFound).localeCompare(String(x.postedAt || x.dateFound)),
    deadline: (x, y) => (x.closeDate ? new Date(x.closeDate) : Infinity) - (y.closeDate ? new Date(y.closeDate) : Infinity) || y.score.total - x.score.total,
    company: (x, y) => x.company.localeCompare(y.company) || y.score.total - x.score.total,
  };
  out.sort(sorters[f.sort] || sorters.score);
  return { total: out.length, scanned: rows.length, jobs: out, filters: f };
}

export function summarize(row, a) {
  return {
    id: row.id,
    title: row.title,
    company: row.company,
    location: row.location,
    remote: row.remote,
    employmentType: row.employment_type,
    department: row.department,
    postedAt: row.posted_at,
    closeDate: row.close_date,
    pay: row.pay,
    postingUrl: row.posting_url,
    applyUrl: row.apply_url,
    sourceId: row.source_id,
    sourceType: row.source_type,
    fetchedAt: row.fetched_at,
    dateFound: row.date_found,
    status: row.status,
    closedAt: row.closed_at,
    manual: Boolean(row.manual),
    altSources: parseJson(row.alt_sources, []),
    tracker: row.tracker_status ? { status: row.tracker_status, notes: row.tracker_notes, appliedDate: row.tracker_applied_date, resumeId: row.tracker_resume_id } : null,
    category: a.cls.primary,
    categoryLabel: a.cls.primaryLabel,
    matchedOn: a.cls.matchedOn,
    categories: a.cls.categories,
    industries: a.cls.industries,
    country: a.cls.country,
    eligibility: { overall: a.elig.overall, label: a.elig.label, reason: a.elig.reason, missingProfile: a.elig.missingProfile },
    difficulty: { label: a.diff.label, explanation: a.diff.explanation },
    skillGaps: a.diff.required.filter((s) => s.status !== 'have' && s.status !== 'alternative').map((s) => ({ skill: s.skill, status: s.status })),
    score: a.score,
    resume: { id: a.resume.id, name: a.resume.name, source: a.resume.source },
  };
}

export function jobDetail(id) {
  const row = getJobRow(id);
  if (!row) return null;
  const ctx = context();
  const a = analyzeRow(row, ctx);
  return {
    ...summarize(row, a),
    description: row.description,
    requisitionId: row.requisition_id,
    classificationNotes: a.cls.notes,
    eligibilityChecks: a.elig.checks,
    difficultyDetail: {
      evidence: a.diff.evidence, unmet: a.diff.unmet, notes: a.diff.notes, required: a.diff.required, preferred: a.diff.preferred,
      structured: a.diff.structured, coverage: a.diff.coverage,
    },
    resume: a.resume,
    tracker: row.tracker_status !== null || row.tracker_notes ? { status: row.tracker_status, notes: row.tracker_notes || '', appliedDate: row.tracker_applied_date, resumeId: row.tracker_resume_id } : null,
  };
}
