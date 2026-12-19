// Pipeline: job row -> classification -> resume choice -> eligibility -> difficulty -> score.
// Results are persisted in the `analysis` table per profile, keyed by everything they depend on,
// so listing postings reads stored results and recomputes only what changed. The freshness part
// of the score depends on today's date and is applied at read time.
// Also implements search, filters, sort and the built-in saved views.
import crypto from 'node:crypto';
import { getDb, now, parseJson, disciplineForMajor } from './db.js';
import { getProfile, getTaxonomy } from './config.js';
import { activeProfileId } from './profiles.js';
import { classify, primaryFor, disciplineOf } from './match/classify.js';
import { checkEligibility, postingFlags } from './match/eligibility.js';
import { assessDifficulty, findSkills, levelFor, LEVELS, LEVEL_LABELS } from './match/difficulty.js';
import { scoreJob, withFreshness } from './match/rank.js';
import { parsePay, detectSeasons, statesIn } from './match/posting.js';
import { listResumes, getDefaults, recommendResume } from './resumes.js';

// Bump when matching code changes in a way that should invalidate stored analysis.
export const ANALYSIS_VERSION = 5;

export function analyzeRow(row, ctx) {
  const { profile, taxonomy, resumes, defaults } = ctx;
  const cls = primaryFor(classify(row, taxonomy), profile, taxonomy);
  const jobSkills = findSkills(row.description || '', taxonomy);
  const rec = recommendResume({ cls, jobSkills, resumes, defaults, overrideId: row.tracker_resume_id });
  const elig = checkEligibility(row, profile, taxonomy);
  const diff = assessDifficulty(row, profile, rec.resume, taxonomy, elig, { jobDiscipline: disciplineOf(cls.primary, taxonomy) });
  diff.level = levelFor(diff, row);
  const score = scoreJob({ job: row, cls, elig, diff, profile });
  const flags = postingFlags(row, elig.checks);
  const pay = parsePay(row.pay, row.description);
  const seasons = detectSeasons(row.title, row.description);
  return { cls, elig, diff, score, flags, pay, seasons, resume: { id: rec.resume?.id || null, name: rec.resume?.name || null, filename: rec.resume?.filename || null, reason: rec.reason, source: rec.source, alternatives: rec.alternatives } };
}

// A content hash of every input the analysis depends on (profile and rules files can also be
// edited by hand, so this is derived from content rather than from an in-memory counter).
export function context(profileId = activeProfileId()) {
  const profile = getProfile(profileId);
  if (!profile.discipline) profile.discipline = disciplineForMajor(profile.major);
  const taxonomy = getTaxonomy();
  const resumes = listResumes(profileId);
  const defaults = getDefaults(profileId);
  const stamp = crypto.createHash('sha1')
    .update(JSON.stringify([ANALYSIS_VERSION, profileId, profile, taxonomy, resumes.map((r) => [r.id, r.name, r.filename, r.tags, r.skills, r.parentId, r.uploadedAt]), defaults]))
    .digest('hex').slice(0, 16);
  return { profileId, profile, taxonomy, resumes, defaults, stamp };
}

const rowKey = (row, ctx) => `${ctx.stamp}|${row.content_hash || ''}|${row.tracker_resume_id || ''}`;

const select = (pid) => `SELECT j.*, t.status AS tracker_status, t.notes AS tracker_notes, t.applied_date AS tracker_applied_date,
  t.resume_id AS tracker_resume_id, t.updated_at AS tracker_updated_at, t.saved AS tracker_saved FROM jobs j LEFT JOIN tracker t ON t.job_id = j.id AND t.profile_id = ${Number(pid)}`;

// The list view never loads descriptions; text search runs inside SQLite.
const light = (pid) => `SELECT j.id, j.title, j.company, j.location, j.remote, j.employment_type, j.department, j.posted_at, j.close_date, j.pay, j.posting_url, j.apply_url,
  j.source_id, j.source_type, j.fetched_at, j.date_found, j.last_seen, j.status, j.closed_at, j.manual, j.alt_sources, j.content_hash, j.last_changed_at, j.reopened_count,
  t.status AS tracker_status, t.notes AS tracker_notes, t.applied_date AS tracker_applied_date, t.resume_id AS tracker_resume_id, t.saved AS tracker_saved, a.key AS a_key, a.data AS a_data
  FROM jobs j LEFT JOIN tracker t ON t.job_id = j.id AND t.profile_id = ${Number(pid)} LEFT JOIN analysis a ON a.job_id = j.id AND a.profile_id = ${Number(pid)}`;

export function getJobRow(id, pid = activeProfileId()) {
  return getDb().prepare(`${select(pid)} WHERE j.id = ?`).get(id);
}

// What a list row needs from the analysis (no evidence quotes or skill lists beyond gaps).
function analysisPart(a) {
  return {
    category: a.cls.primary,
    categoryLabel: a.cls.primaryLabel,
    matchedOn: a.cls.matchedOn,
    categories: a.cls.categories,
    roles: (a.cls.roles || []).map((r) => r.key),
    industries: a.cls.industries,
    country: a.cls.country,
    eligibility: { overall: a.elig.overall, label: a.elig.label, reason: a.elig.reason, missingProfile: a.elig.missingProfile },
    difficulty: { label: a.diff.label, level: a.diff.level, levelLabel: LEVEL_LABELS[a.diff.level], explanation: a.diff.explanation },
    skillGaps: a.diff.required.filter((s) => s.status !== 'have' && s.status !== 'alternative' && s.status !== 'unrelated').map((s) => ({ skill: s.skill, status: s.status })),
    score: { base: a.score.base, components: a.score.components },
    resume: { id: a.resume.id, name: a.resume.name, source: a.resume.source },
    flags: { ...a.flags, internshipRequired: Boolean(a.diff.internshipRequired), yearsRequired: a.diff.yearsRequired },
    comp: a.pay,
    seasons: a.seasons,
  };
}

const APPLIED = new Set(['Applied', 'Interviewing', 'Offer', 'Rejected']);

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
    saved: Boolean(row.tracker_saved),
    tracker: row.tracker_status ? { status: row.tracker_status, notes: row.tracker_notes, appliedDate: row.tracker_applied_date, resumeId: row.tracker_resume_id } : null,
  };
}

const finish = (row, part) => ({ ...rowPart(row), ...part, score: withFreshness(part.score, row) });
export const summarize = (row, a) => finish(row, analysisPart(a));

// In-memory copy of parsed analysis rows so warm requests skip JSON parsing entirely.
const memo = new Map(); // `${profile}:${job_id}` -> { key, part }

/** Make sure every row has current analysis; compute and persist only the stale ones. */
export function ensureAnalysis(lightRows, ctx = context()) {
  const db = getDb();
  const pid = ctx.profileId;
  const stale = [];
  const parts = new Map();
  for (const r of lightRows) {
    const key = rowKey(r, ctx);
    const m = memo.get(`${pid}:${r.id}`);
    if (m && m.key === key) { parts.set(r.id, m.part); continue; }
    if (r.a_key === key && r.a_data) { const part = JSON.parse(r.a_data); memo.set(`${pid}:${r.id}`, { key, part }); parts.set(r.id, part); continue; }
    stale.push(r.id);
  }
  let computed = 0;
  if (stale.length) {
    const save = db.prepare(`INSERT INTO analysis (profile_id, job_id, key, computed_at, data) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(profile_id, job_id) DO UPDATE SET key = excluded.key, computed_at = excluded.computed_at, data = excluded.data`);
    const at = now();
    for (let i = 0; i < stale.length; i += 500) {
      const ids = stale.slice(i, i + 500);
      const full = db.prepare(`${select(pid)} WHERE j.id IN (${ids.map(() => '?').join(',')})`).all(...ids);
      db.exec('BEGIN');
      try {
        for (const row of full) {
          const part = analysisPart(analyzeRow(row, ctx));
          const key = rowKey(row, ctx);
          save.run(pid, row.id, key, at, JSON.stringify(part));
          memo.set(`${pid}:${row.id}`, { key, part });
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
  q: '', categories: [], roles: [], industries: [], difficulty: ['Beginner-friendly'], eligibility: [], hideIneligible: true,
  remoteOnly: false, workModes: [], myCountries: true, trackerStatus: [], deadlineSoon: false, needsReview: false, includeClosed: false, includeOther: false,
  changedWithinDays: 0, postedWithinDays: 0, payMin: 0, payMax: 0, includeUnknownPay: true, seasons: [], locations: [], gradYears: [], majorFit: [],
  citizenship: 'any', clearance: 'any', sponsorship: 'any', noInternshipRequired: false, beginnerOnly: false,
  hideApplied: false, hideExpired: false, minScore: 0, savedOnly: false, sort: 'score',
};

export const BUILTIN_VIEWS = [
  { id: 'top-fde', name: 'Top FDE/FDSE', filters: { categories: ['fde'], difficulty: [] } },
  { id: 'beginner', name: 'Beginner-friendly', filters: { difficulty: ['Beginner-friendly'] } },
  { id: 'stretch', name: 'Beginner + Stretch', filters: { difficulty: ['Beginner-friendly', 'Stretch'] } },
  { id: 'defense', name: 'Defense', filters: { industries: ['defense'], difficulty: [] } },
  { id: 'manufacturing', name: 'Manufacturing', filters: { industries: ['manufacturing'], difficulty: [] } },
  { id: 'finance', name: 'Finance', filters: { industries: ['finance'], difficulty: [] } },
  { id: 'data', name: 'Data', filters: { categories: ['data'], difficulty: [] } },
  { id: 'ee', name: 'Electrical engineering', filters: { categories: ['ee'], difficulty: [] } },
  { id: 'remote', name: 'Remote', filters: { remoteOnly: true, difficulty: [] } },
  { id: 'needs-review', name: 'Needs review', filters: { needsReview: true, difficulty: [] } },
  { id: 'deadline', name: 'Deadline soon', filters: { deadlineSoon: true, difficulty: [], sort: 'deadline' } },
  { id: 'changed', name: 'New or changed (7 days)', filters: { changedWithinDays: 7, difficulty: [], sort: 'posted' } },
  { id: 'all', name: 'All levels', filters: { difficulty: [], hideIneligible: false, includeOther: true } },
];

const LEVEL_ORDER = Object.fromEntries(LEVELS.map((l, i) => [l, i === 4 ? 2.5 : i])); // unknown sorts between intermediate and advanced
const arr = (v) => (Array.isArray(v) ? v : []);

export function listJobs(filtersIn = {}) {
  const f = { ...DEFAULT_FILTERS, ...filtersIn };
  for (const k of ['categories', 'roles', 'industries', 'difficulty', 'eligibility', 'trackerStatus', 'workModes', 'seasons', 'locations', 'gradYears', 'majorFit']) f[k] = arr(f[k]);
  const ctx = context();
  const db = getDb();
  const where = [];
  const args = [];
  if (!f.includeClosed) where.push("j.status = 'open'");
  const q = (f.q || '').toLowerCase().trim();
  if (q) { where.push("instr(lower(j.title || ' ' || j.company || ' ' || COALESCE(j.location, '') || ' ' || COALESCE(j.department, '') || ' ' || COALESCE(j.description, '')), ?) > 0"); args.push(q); }
  if (f.savedOnly) where.push('t.saved = 1');
  const rows = db.prepare(`${light(ctx.profileId)} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`).all(...args);
  const { parts, computed } = ensureAnalysis(rows, ctx);
  const myCountries = (ctx.profile.countries || []).map((c) => c.toLowerCase());
  const usOnly = myCountries.length === 1 && /united states|usa|^us$/.test(myCountries[0]);
  const since = f.changedWithinDays ? new Date(Date.now() - f.changedWithinDays * 86400000).toISOString() : null;
  const postedSince = f.postedWithinDays ? new Date(Date.now() - f.postedWithinDays * 86400000).toISOString() : null;
  const catPrefs = ctx.profile.preferences?.categories || {};
  const today = new Date().toISOString().slice(0, 10);
  const roleFiltered = f.categories.length || f.roles.length;
  const seasonOf = (s) => s.toLowerCase();

  const out = [];
  const facets = { roles: {}, industries: {}, levels: {}, seasons: {}, locations: {}, total: 0 };
  for (const row of rows) {
    const a = parts.get(row.id);
    const roles = a.roles || [];
    // Role filter: broad families (categories) or specific roles; a posting matches if any applies.
    // Off-target families ("Other", or a family this profile ranks 0) stay hidden unless a role filter
    // asks for them (or on the Saved list). They still count toward the Role dropdown's numbers.
    const offTarget = !f.includeOther && !f.savedOnly && (a.category === 'other' || catPrefs[a.category] === 0);
    const roleOk = roleFiltered ? f.categories.some((c) => a.categories.includes(c) || a.category === c) || f.roles.some((r) => roles.includes(r)) : !offTarget;
    const industryOk = !f.industries.length || f.industries.some((i) => a.industries.includes(i));
    const levelOk = !f.difficulty.length || f.difficulty.includes(a.difficulty.label) || f.difficulty.includes(a.difficulty.level);
    if (f.beginnerOnly && a.difficulty.level !== 'beginner') continue;
    if (f.eligibility.length && !f.eligibility.includes(a.eligibility.overall)) continue;
    if (f.hideIneligible && a.eligibility.overall === 'no' && !f.eligibility.includes('no')) continue;
    if (f.needsReview && a.eligibility.overall !== 'review') continue;
    if (f.remoteOnly && row.remote !== 'remote') continue;
    if (f.workModes.length && !f.workModes.includes(row.remote || 'unknown')) continue;
    if (f.myCountries && usOnly && a.country === 'intl') continue;
    if (since && !((row.date_found || '') >= since || (row.last_changed_at || '') >= since)) continue;
    if (postedSince && (row.posted_at || row.date_found || '') < postedSince) continue;
    const fl = a.flags || {};
    if (f.citizenship === 'hide' && (fl.citizenship === 'required' || fl.citizenship === 'us-person')) continue;
    if (f.citizenship === 'only' && fl.citizenship === 'none') continue;
    if (f.clearance === 'hide' && (fl.clearance === 'active' || fl.clearance === 'obtain')) continue;
    if (f.clearance === 'hideActive' && fl.clearance === 'active') continue;
    if (f.clearance === 'only' && fl.clearance === 'none') continue;
    if (f.sponsorship === 'offered' && fl.sponsorship !== 'offered') continue;
    if (f.sponsorship === 'hideNone' && fl.sponsorship === 'none') continue;
    if (f.noInternshipRequired && fl.internshipRequired) continue;
    if (f.majorFit.length && !f.majorFit.includes(fl.majorStatus || 'likely')) continue;
    if (f.gradYears.length && fl.gradWindow) {
      const { lo, hi } = fl.gradWindow;
      if (!f.gradYears.some((y) => Number(y) >= lo && (hi === null || Number(y) <= hi))) continue;
    }
    if (f.payMin || f.payMax) {
      if (!a.comp) { if (!f.includeUnknownPay) continue; }
      else {
        if (f.payMin && a.comp.hourlyMax < f.payMin) continue;
        if (f.payMax && a.comp.hourlyMin > f.payMax) continue;
      }
    }
    if (f.hideExpired && (row.status === 'closed' || (row.close_date && row.close_date.slice(0, 10) < today))) continue;
    const st = row.tracker_status;
    if (f.hideApplied && APPLIED.has(st)) continue;
    if (f.trackerStatus.length) {
      if (!f.trackerStatus.includes(st || 'untracked')) continue;
    } else if (st === 'Dismissed' && !f.savedOnly) continue;
    const s = finish(row, a);
    if (f.deadlineSoon && !s.score.deadlineSoon) continue;
    if (f.minScore && s.score.total < f.minScore) continue;
    // Faceted dimensions: each dropdown's counts reflect every filter except its own, so the
    // numbers show what selecting an option would add.
    const seasonOk = !f.seasons.length || (a.seasons || []).some((x) => f.seasons.some((w) => seasonOf(x) === seasonOf(w) || seasonOf(x).startsWith(seasonOf(w) + ' ')));
    const locs = locationKeys(row, a);
    const locOk = !f.locations.length || locs.some((l) => f.locations.includes(l));
    const dims = [
      ['roles', roleOk, roles],
      ['industries', industryOk, a.industries],
      ['levels', levelOk, [a.difficulty.level]],
      ['seasons', seasonOk, a.seasons || []],
      ['locations', locOk, locs],
    ];
    const failing = dims.filter((d) => !d[1]);
    if (failing.length > 1) continue;
    for (const [name, ok, keys] of dims) {
      if (failing.length && (ok || failing[0][0] !== name)) continue; // only the one failing dimension can count
      for (const k of keys) facets[name][k] = (facets[name][k] || 0) + 1;
    }
    if (failing.length) continue;
    out.push(s);
  }

  const newest = (x) => String(x.postedAt || x.dateFound || '');
  const sorters = {
    score: (x, y) => y.score.total - x.score.total,
    posted: (x, y) => String(y.lastChangedAt || y.postedAt || y.dateFound).localeCompare(String(x.lastChangedAt || x.postedAt || x.dateFound)),
    newest: (x, y) => newest(y).localeCompare(newest(x)) || y.score.total - x.score.total,
    easiest: (x, y) => LEVEL_ORDER[x.difficulty.level] - LEVEL_ORDER[y.difficulty.level] || y.score.total - x.score.total,
    pay: (x, y) => (y.comp?.hourlyMax ?? -1) - (x.comp?.hourlyMax ?? -1) || y.score.total - x.score.total,
    deadline: (x, y) => (x.closeDate ? new Date(x.closeDate) : Infinity) - (y.closeDate ? new Date(y.closeDate) : Infinity) || y.score.total - x.score.total,
    company: (x, y) => x.company.localeCompare(y.company) || y.score.total - x.score.total,
  };
  out.sort(sorters[f.sort] || sorters.score);
  facets.total = out.length;
  return { total: out.length, scanned: rows.length, computed, jobs: out, filters: f, facets };
}

// Location buckets for the Location filter: U.S. state codes, "remote", "intl" or "other".
const locMemo = new Map();
function locationKeys(row, a) {
  const key = `${row.location}|${row.remote}|${a.country}`;
  let v = locMemo.get(key);
  if (!v) {
    const out = statesIn(row.location);
    if (row.remote === 'remote') out.push('remote');
    if (!out.length) out.push(a.country === 'intl' ? 'intl' : 'other');
    v = out;
    if (locMemo.size > 5000) locMemo.clear();
    locMemo.set(key, v);
  }
  return v;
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
    roleMatches: a.cls.roles,
    eligibilityChecks: a.elig.checks,
    difficultyDetail: {
      evidence: a.diff.evidence, unmet: a.diff.unmet, notes: a.diff.notes, required: a.diff.required, preferred: a.diff.preferred,
      structured: a.diff.structured, coverage: a.diff.coverage, requiredText: a.diff.requiredText, preferredText: a.diff.preferredText,
      yearsRequired: a.diff.yearsRequired, internshipRequired: a.diff.internshipRequired,
    },
    resume: a.resume,
    tracker: row.tracker_status !== null || row.tracker_notes ? { status: row.tracker_status, notes: row.tracker_notes || '', appliedDate: row.tracker_applied_date, resumeId: row.tracker_resume_id } : null,
  };
}

// Benchmarks: forget the in-memory copy, as after a restart (persisted rows remain).
export function resetMemo() { memo.clear(); }
