// Pipeline: job row -> classification -> resume choice -> eligibility -> difficulty -> score.
// Results are persisted in the `analysis` table keyed by everything they depend on, so listing
// postings reads stored results and recomputes only what changed. The freshness part of the
// score depends on today's date and is applied at read time.
// Also implements search, filters, sort and the built-in saved views.
import crypto from 'node:crypto';
import { getDb, now, parseJson } from './db.js';
import { getProfile, getTaxonomy } from './config.js';
import { classify } from './match/classify.js';
import { checkEligibility } from './match/eligibility.js';
import { assessDifficulty, findSkills } from './match/difficulty.js';
import { scoreJob, withFreshness } from './match/rank.js';
import { listResumes, getDefaults, recommendResume } from './resumes.js';

// Bump when matching code changes in a way that should invalidate stored analysis.
export const ANALYSIS_VERSION = 3;

export function analyzeRow(row, ctx) {
  const { profile, taxonomy, resumes, defaults } = ctx;
  const cls = classify(row, taxonomy);
  const jobSkills = findSkills(row.description || '', taxonomy);
  const rec = recommendResume({ cls, jobSkills, resumes, defaults, overrideId: row.tracker_resume_id });
  const elig = checkEligibility(row, profile, taxonomy);
  const diff = assessDifficulty(row, profile, rec.resume, taxonomy, elig);
  const score = scoreJob({ job: row, cls, elig, diff, profile });
  return { cls, elig, diff, score, resume: { id: rec.resume?.id || null, name: rec.resume?.name || null, filename: rec.resume?.filename || null, reason: rec.reason, source: rec.source, alternatives: rec.alternatives } };
}

// A content hash of every input the analysis depends on (profile and rules files can also be
// edited by hand, so this is derived from content rather than from an in-memory counter).
export function context() {
  const profile = getProfile();
  const taxonomy = getTaxonomy();
  const resumes = listResumes();
  const defaults = getDefaults();
  const stamp = crypto.createHash('sha1')
    .update(JSON.stringify([ANALYSIS_VERSION, profile, taxonomy, resumes.map((r) => [r.id, r.name, r.filename, r.tags, r.skills, r.parentId, r.uploadedAt]), defaults]))
    .digest('hex').slice(0, 16);
  return { profile, taxonomy, resumes, defaults, stamp };
}

const rowKey = (row, ctx) => `${ctx.stamp}|${row.content_hash || ''}|${row.tracker_resume_id || ''}`;

const SELECT = `SELECT j.*, t.status AS tracker_status, t.notes AS tracker_notes, t.applied_date AS tracker_applied_date,
  t.resume_id AS tracker_resume_id, t.updated_at AS tracker_updated_at FROM jobs j LEFT JOIN tracker t ON t.job_id = j.id`;

// The list view never loads descriptions; text search runs inside SQLite.
const LIGHT = `SELECT j.id, j.title, j.company, j.location, j.remote, j.employment_type, j.department, j.posted_at, j.close_date, j.pay, j.posting_url, j.apply_url,
  j.source_id, j.source_type, j.fetched_at, j.date_found, j.last_seen, j.status, j.closed_at, j.manual, j.alt_sources, j.content_hash, j.last_changed_at, j.reopened_count,
  t.status AS tracker_status, t.notes AS tracker_notes, t.applied_date AS tracker_applied_date, t.resume_id AS tracker_resume_id, a.key AS a_key, a.data AS a_data
  FROM jobs j LEFT JOIN tracker t ON t.job_id = j.id LEFT JOIN analysis a ON a.job_id = j.id`;

export function getJobRow(id) {
  return getDb().prepare(`${SELECT} WHERE j.id = ?`).get(id);
}

// What a list row needs from the analysis (no evidence quotes or skill lists beyond gaps).
function analysisPart(a) {
  return {
    category: a.cls.primary,
    categoryLabel: a.cls.primaryLabel,
    matchedOn: a.cls.matchedOn,
    categories: a.cls.categories,
    industries: a.cls.industries,
    country: a.cls.country,
    eligibility: { overall: a.elig.overall, label: a.elig.label, reason: a.elig.reason, missingProfile: a.elig.missingProfile },
    difficulty: { label: a.diff.label, explanation: a.diff.explanation },
    skillGaps: a.diff.required.filter((s) => s.status !== 'have' && s.status !== 'alternative').map((s) => ({ skill: s.skill, status: s.status })),
    score: { base: a.score.base, components: a.score.components },
    resume: { id: a.resume.id, name: a.resume.name, source: a.resume.source },
  };
}

function rowPart(row) {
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
    lastSeen: row.last_seen,
    lastChangedAt: row.last_changed_at || null,
    reopenedCount: row.reopened_count || 0,
    status: row.status,
    closedAt: row.closed_at,
    manual: Boolean(row.manual),
    altSources: parseJson(row.alt_sources, []),
    tracker: row.tracker_status ? { status: row.tracker_status, notes: row.tracker_notes, appliedDate: row.tracker_applied_date, resumeId: row.tracker_resume_id } : null,
  };
}

const finish = (row, part) => ({ ...rowPart(row), ...part, score: withFreshness(part.score, row) });
export const summarize = (row, a) => finish(row, analysisPart(a));

// In-memory copy of parsed analysis rows so warm requests skip JSON parsing entirely.
const memo = new Map(); // job_id -> { key, part }

/** Make sure every row has current analysis; compute and persist only the stale ones. */
export function ensureAnalysis(lightRows, ctx = context()) {
  const db = getDb();
  const stale = [];
  const parts = new Map();
  for (const r of lightRows) {
    const key = rowKey(r, ctx);
    const m = memo.get(r.id);
    if (m && m.key === key) { parts.set(r.id, m.part); continue; }
    if (r.a_key === key && r.a_data) { const part = JSON.parse(r.a_data); memo.set(r.id, { key, part }); parts.set(r.id, part); continue; }
    stale.push(r.id);
  }
  let computed = 0;
  if (stale.length) {
    const save = db.prepare('INSERT INTO analysis (job_id, key, computed_at, data) VALUES (?, ?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET key = excluded.key, computed_at = excluded.computed_at, data = excluded.data');
    const at = now();
    for (let i = 0; i < stale.length; i += 500) {
      const ids = stale.slice(i, i + 500);
      const full = db.prepare(`${SELECT} WHERE j.id IN (${ids.map(() => '?').join(',')})`).all(...ids);
      db.exec('BEGIN');
      try {
        for (const row of full) {
          const part = analysisPart(analyzeRow(row, ctx));
          const key = rowKey(row, ctx);
          save.run(row.id, key, at, JSON.stringify(part));
          memo.set(row.id, { key, part });
          parts.set(row.id, part);
          computed++;
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
  }
  if (memo.size > 200_000) memo.clear();
  return { parts, computed };
}

export const DEFAULT_FILTERS = {
  q: '', categories: [], industries: [], difficulty: ['Beginner-friendly'], eligibility: [], hideIneligible: true,
  remoteOnly: false, myCountries: true, trackerStatus: [], deadlineSoon: false, needsReview: false, includeClosed: false, includeOther: false,
  changedWithinDays: 0, sort: 'score',
};

export const BUILTIN_VIEWS = [
  { id: 'top-fde', name: 'Top FDE/FDSE', filters: { categories: ['fde'], difficulty: [] } },
  { id: 'beginner', name: 'Beginner-friendly', filters: { difficulty: ['Beginner-friendly'] } },
  { id: 'stretch', name: 'Beginner + Stretch', filters: { difficulty: ['Beginner-friendly', 'Stretch'] } },
  { id: 'defense', name: 'Defense', filters: { industries: ['defense'], difficulty: [] } },
  { id: 'manufacturing', name: 'Manufacturing', filters: { industries: ['manufacturing'], difficulty: [] } },
  { id: 'finance', name: 'Finance', filters: { industries: ['finance'], difficulty: [] } },
  { id: 'data', name: 'Data', filters: { categories: ['data'], difficulty: [] } },
  { id: 'remote', name: 'Remote', filters: { remoteOnly: true, difficulty: [] } },
  { id: 'needs-review', name: 'Needs review', filters: { needsReview: true, difficulty: [] } },
  { id: 'deadline', name: 'Deadline soon', filters: { deadlineSoon: true, difficulty: [], sort: 'deadline' } },
  { id: 'changed', name: 'New or changed (7 days)', filters: { changedWithinDays: 7, difficulty: [], sort: 'posted' } },
  { id: 'all', name: 'All levels', filters: { difficulty: [], hideIneligible: false, includeOther: true } },
];

export function listJobs(filtersIn = {}) {
  const f = { ...DEFAULT_FILTERS, ...filtersIn };
  const ctx = context();
  const db = getDb();
  const where = [];
  const args = [];
  if (!f.includeClosed) where.push("j.status = 'open'");
  const q = (f.q || '').toLowerCase().trim();
  if (q) { where.push("instr(lower(j.title || ' ' || j.company || ' ' || COALESCE(j.location, '') || ' ' || COALESCE(j.department, '') || ' ' || COALESCE(j.description, '')), ?) > 0"); args.push(q); }
  const rows = db.prepare(`${LIGHT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`).all(...args);
  const { parts, computed } = ensureAnalysis(rows, ctx);
  const myCountries = (ctx.profile.countries || []).map((c) => c.toLowerCase());
  const usOnly = myCountries.length === 1 && /united states|usa|^us$/.test(myCountries[0]);
  const since = f.changedWithinDays ? new Date(Date.now() - f.changedWithinDays * 86400000).toISOString() : null;

  const out = [];
  for (const row of rows) {
    const a = parts.get(row.id);
    if (f.categories.length && !f.categories.some((c) => a.categories.includes(c) || a.category === c)) continue;
    if (!f.includeOther && !f.categories.length && a.category === 'other') continue;
    if (f.industries.length && !f.industries.some((i) => a.industries.includes(i))) continue;
    if (f.difficulty.length && !f.difficulty.includes(a.difficulty.label)) continue;
    if (f.eligibility.length && !f.eligibility.includes(a.eligibility.overall)) continue;
    if (f.hideIneligible && a.eligibility.overall === 'no' && !f.eligibility.includes('no')) continue;
    if (f.needsReview && a.eligibility.overall !== 'review') continue;
    if (f.remoteOnly && row.remote !== 'remote') continue;
    if (f.myCountries && usOnly && a.country === 'intl') continue;
    if (since && !((row.date_found || '') >= since || (row.last_changed_at || '') >= since)) continue;
    if (f.trackerStatus.length) {
      const st = row.tracker_status || 'untracked';
      if (!f.trackerStatus.includes(st)) continue;
    } else if (row.tracker_status === 'Dismissed') continue;
    const s = finish(row, a);
    if (f.deadlineSoon && !s.score.deadlineSoon) continue;
    out.push(s);
  }

  const sorters = {
    score: (x, y) => y.score.total - x.score.total,
    posted: (x, y) => String(y.lastChangedAt || y.postedAt || y.dateFound).localeCompare(String(x.lastChangedAt || x.postedAt || x.dateFound)),
    deadline: (x, y) => (x.closeDate ? new Date(x.closeDate) : Infinity) - (y.closeDate ? new Date(y.closeDate) : Infinity) || y.score.total - x.score.total,
    company: (x, y) => x.company.localeCompare(y.company) || y.score.total - x.score.total,
  };
  out.sort(sorters[f.sort] || sorters.score);
  return { total: out.length, scanned: rows.length, computed, jobs: out, filters: f };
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

// Benchmarks: forget the in-memory copy, as after a restart (persisted rows remain).
export function resetMemo() { memo.clear(); }
