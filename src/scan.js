// Scan orchestration: fetch enabled sources with bounded concurrency (and per-host pacing in
// httpGet), normalize, dedupe, upsert idempotently, keep a version history of every posting,
// mark postings that disappeared as closed (and reopened if they come back), and record per-source
// measurements for every run.
import { getDb, now, parseJson } from './db.js';
import { getSourcesConfig, getTaxonomy, getProfile, bumpStamp, DEMO } from './config.js';
import { adapters } from './adapters/index.js';
import { dedupeKey, canonicalUrl, contentHash, isInternshipLike } from './model.js';
import { norm, requestContext, newRequestStats, httpPolicy } from './util.js';
import { diffPosting, describeChange } from './history.js';
import { defaultProfileId } from './profiles.js';

const ATS_TYPES = new Set(['greenhouse', 'lever', 'ashby', 'careerpage', 'usajobs', 'demo']);
const LOCK_STALE_MS = 2 * 3600_000;
let running = null;

export function scanState() {
  return { running: Boolean(running), startedAt: running?.startedAt || null, progress: running?.progress || null, nextScheduledAt: nextScheduledAt() };
}

// Another process (the CLI, Task Scheduler) may be scanning the same database.
export function otherProcessScan(db = getDb()) {
  const row = db.prepare('SELECT * FROM scans WHERE finished_at IS NULL ORDER BY id DESC LIMIT 1').get();
  if (!row || row.pid === process.pid) return null;
  if (Date.now() - new Date(row.started_at).getTime() > LOCK_STALE_MS) {
    db.prepare("UPDATE scans SET finished_at = ?, summary = '{\"interrupted\":true}' WHERE id = ?").run(now(), row.id);
    return null;
  }
  return row;
}

export async function runScan({ trigger = 'manual', onlySourceIds = null, adapterOverride = null, concurrency = null } = {}) {
  if (running) return running.promise;
  const db = getDb();
  const other = otherProcessScan(db);
  if (other) throw new Error(`Another scan (process ${other.pid}, started ${other.started_at}) is still running.`);
  const cfg = getSourcesConfig();
  const taxonomy = getTaxonomy();
  httpPolicy.minIntervalMs = Math.max(250, Number(cfg.requestIntervalMs ?? 1000));
  const workers = Math.max(1, Math.min(8, Number(concurrency ?? cfg.concurrency ?? 3)));
  const startedAt = now();
  const t0 = performance.now();
  const sources = cfg.sources.filter((s) => s.enabled && (!onlySourceIds || onlySourceIds.includes(s.id)));
  const scanId = Number(db.prepare('INSERT INTO scans (started_at, trigger, pid) VALUES (?, ?, ?)').run(startedAt, trigger, process.pid).lastInsertRowid);
  const inFlight = new Set();
  const state = { startedAt, progress: { done: 0, total: sources.length, current: null } };
  running = state;

  state.promise = (async () => {
    const results = new Array(sources.length);
    let next = 0;
    const worker = async () => {
      while (next < sources.length) {
        const i = next++;
        inFlight.add(sources[i].company);
        state.progress.current = [...inFlight].join(', ');
        results[i] = await scanSource(db, sources[i], taxonomy, adapterOverride, scanId);
        inFlight.delete(sources[i].company);
        state.progress.done++;
        state.progress.current = [...inFlight].join(', ') || null;
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(workers, sources.length) }, worker));
    } finally {
      const summary = { durationMs: Math.round(performance.now() - t0), concurrency: workers, requestIntervalMs: httpPolicy.minIntervalMs, results: results.filter(Boolean).map(({ ids, ...r }) => r) };
      db.prepare('UPDATE scans SET finished_at = ?, summary = ? WHERE id = ?').run(now(), JSON.stringify(summary), scanId);
      running = null;
      bumpStamp();
    }
    return { scanId, startedAt, finishedAt: now(), durationMs: Math.round(performance.now() - t0), results };
  })();
  return state.promise;
}

export async function scanSource(db, source, taxonomy, adapterOverride, scanId = null) {
  const attempt = now();
  const t0 = performance.now();
  const stats = newRequestStats();
  db.prepare(`INSERT INTO source_status (source_id, last_attempt_at) VALUES (?, ?)
              ON CONFLICT(source_id) DO UPDATE SET last_attempt_at = excluded.last_attempt_at`).run(source.id, attempt);
  const prev = db.prepare('SELECT last_fetched FROM source_status WHERE source_id = ?').get(source.id);
  const run = { scan_id: scanId, source_id: source.id, started_at: attempt };
  try {
    const adapter = adapterOverride || adapters[source.type];
    if (!adapter) throw new Error(`Unknown source type "${source.type}"`);
    const knownStmt = db.prepare('SELECT * FROM jobs WHERE source_id = ? AND external_id = ?');
    const actx = { isCandidate: (j) => isInternshipLike(j, taxonomy), known: (ext) => knownStmt.get(source.id, String(ext)) };
    const jobs = await requestContext.run(stats, () => adapter.fetchJobs(source, actx));
    const fetchMs = performance.now() - t0;
    const t1 = performance.now();
    const r = upsertJobs(db, source, jobs, attempt, taxonomy, { scanId, prevFetched: prev?.last_fetched ?? null });
    const ingestMs = performance.now() - t1;
    db.prepare(`UPDATE source_status SET last_success_at = ?, last_error = NULL, last_count = ?, last_new = ?, last_closed = ?, last_fetched = ?, last_warning = ? WHERE source_id = ?`)
      .run(attempt, r.kept, r.added, r.closed, jobs.length, r.warning, source.id);
    Object.assign(run, { ok: 1, fetched: jobs.length, ...pick(r), fetch_ms: Math.round(fetchMs), ingest_ms: Math.round(ingestMs), warning: r.warning });
    return { sourceId: source.id, ok: true, fetched: jobs.length, ...r, fetchMs: Math.round(fetchMs), ingestMs: Math.round(ingestMs), requests: stats.requests, bytes: stats.bytes, detailFetches: actx.detailFetches || 0, reused: actx.reused || 0, attempts: stats.attempts, retries: stats.retries.length };
  } catch (e) {
    const error = String(e.message || e);
    db.prepare('UPDATE source_status SET last_error = ? WHERE source_id = ?').run(error, source.id);
    Object.assign(run, { ok: 0, error });
    return { sourceId: source.id, ok: false, error, attempts: stats.attempts, retries: stats.retries.length };
  } finally {
    Object.assign(run, { duration_ms: Math.round(performance.now() - t0), requests: stats.requests, attempts: stats.attempts, bytes: stats.bytes, http_status: stats.status, retries: JSON.stringify(stats.retries) });
    const cols = Object.keys(run);
    db.prepare(`INSERT INTO source_runs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => run[c] ?? null));
  }
}
const pick = (r) => ({ kept: r.kept, added: r.added, changed: r.updated, unchanged: r.unchanged, merged: r.merged, closed: r.closed, reopened: r.reopened });

/**
 * Idempotent upsert of one source's postings. Running it twice on the same payload changes
 * nothing except last_seen/fetched_at: no new rows, versions or events.
 */
export function upsertJobs(db, source, jobs, fetchedAt, taxonomy, { manual = false, scanId = null, prevFetched = null } = {}) {
  let added = 0, updated = 0, unchanged = 0, kept = 0, merged = 0, reopened = 0;
  const seen = new Set(jobs.map((j) => j.externalId));
  const get = db.prepare('SELECT * FROM jobs WHERE source_id = ? AND external_id = ?');
  const findDup = db.prepare(`SELECT * FROM jobs WHERE source_id != ? AND (dedupe_key = ? OR (canonical_url != '' AND canonical_url = ?)) ORDER BY manual ASC, id ASC LIMIT 1`);
  const findReq = db.prepare(`SELECT * FROM jobs WHERE source_id != ? AND requisition_id = ? AND requisition_id != '' LIMIT 50`);
  const update = db.prepare(`UPDATE jobs SET company=?, title=?, location=?, remote=?, employment_type=?, department=?, description=?, posted_at=COALESCE(?, posted_at),
    updated_at=?, close_date=?, pay=?, posting_url=?, apply_url=?, requisition_id=?, dedupe_key=?, canonical_url=?, industries=?, source_priority=?,
    fetched_at=?, last_seen=?, status='open', closed_at=NULL, content_hash=?, reopened_count=reopened_count+?, last_changed_at=COALESCE(?, last_changed_at) WHERE id=?`);
  const touch = db.prepare('UPDATE jobs SET last_seen = ?, fetched_at = ?, source_priority = ?, industries = ? WHERE id = ?');
  const insert = db.prepare(`INSERT INTO jobs (source_id, source_type, external_id, company, title, location, remote, employment_type, department, description,
      posted_at, updated_at, close_date, pay, posting_url, apply_url, requisition_id, dedupe_key, canonical_url, manual, industries, source_priority,
      date_found, fetched_at, last_seen, status, content_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`);
  const addVersion = db.prepare('INSERT INTO job_versions (job_id, seen_at, content_hash, title, location, close_date, pay, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const addEvent = db.prepare('INSERT INTO posting_events (job_id, scan_id, at, kind, detail) VALUES (?, ?, ?, ?, ?)');
  const version = (id, job, hash) => addVersion.run(id, fetchedAt, hash, job.title, job.location, job.closeDate, job.pay, job.description);
  const event = (id, kind, detail = {}) => addEvent.run(id, scanId, fetchedAt, kind, JSON.stringify(detail));
  const insertedIds = [];
  const industries = JSON.stringify(source.industries || []);
  const priority = source.priority ?? 0.5;

  db.exec('BEGIN');
  try {
    for (const job of jobs) {
      if (!manual && !isInternshipLike(job, taxonomy)) continue;
      kept++;
      const key = dedupeKey(job);
      const canon = canonicalUrl(job.postingUrl);
      const hash = contentHash(job);
      const existing = get.get(source.id, job.externalId);
      if (existing) {
        const wasClosed = existing.status === 'closed';
        const changed = existing.content_hash !== hash;
        if (!changed && !wasClosed && existing.dedupe_key === key && existing.posting_url === job.postingUrl && existing.apply_url === job.applyUrl) {
          touch.run(fetchedAt, fetchedAt, priority, industries, existing.id);
          unchanged++;
        } else {
          update.run(job.company, job.title, job.location, job.remote, job.employmentType, job.department, job.description, job.postedAt,
            job.updatedAt, job.closeDate, job.pay, job.postingUrl, job.applyUrl, job.requisitionId, key, canon,
            industries, priority, fetchedAt, fetchedAt, hash, wasClosed ? 1 : 0, changed ? fetchedAt : null, existing.id);
          if (wasClosed) { reopened++; event(existing.id, 'reopened', { closedAt: existing.closed_at }); }
          if (changed) {
            updated++;
            version(existing.id, job, hash);
            const d = diffPosting(existing, { title: job.title, location: job.location, close_date: job.closeDate, pay: job.pay, description: job.description });
            event(existing.id, 'changed', { ...d, summary: describeChange(d) });
          } else if (!wasClosed) unchanged++;
        }
        insertedIds.push(existing.id);
        continue;
      }
      let dup = findDup.get(source.id, key, canon);
      if (!dup && job.requisitionId) {
        dup = findReq.all(source.id, job.requisitionId).find((r) => norm(r.company) === norm(job.company)) || null;
      }
      if (dup) {
        // Same posting from another source: keep one canonical row, remember the alternate.
        const prevAlts = parseJson(dup.alt_sources, []);
        const known = prevAlts.some((a) => a.sourceId === source.id && a.externalId === job.externalId);
        const alts = prevAlts.filter((a) => !(a.sourceId === source.id && a.externalId === job.externalId));
        alts.push({ sourceId: source.id, sourceType: source.type, externalId: job.externalId, url: job.postingUrl, seenAt: fetchedAt });
        const newIsBetter = dup.manual && !manual && ATS_TYPES.has(source.type);
        if (newIsBetter) {
          // A manually added posting later found on the employer's official board: promote the official copy.
          db.prepare(`UPDATE jobs SET source_id=?, source_type=?, external_id=?, posting_url=?, apply_url=?, description=?, manual=0, alt_sources=?,
            fetched_at=?, last_seen=?, status='open', content_hash=?, last_changed_at=? WHERE id=?`)
            .run(source.id, source.type, job.externalId, job.postingUrl, job.applyUrl, job.description,
              JSON.stringify(alts.filter((a) => a.sourceId !== source.id).concat([{ sourceId: dup.source_id, sourceType: dup.source_type, externalId: dup.external_id, url: dup.posting_url }])),
              fetchedAt, fetchedAt, hash, fetchedAt, dup.id);
          if (dup.content_hash !== hash) version(dup.id, job, hash);
          event(dup.id, 'changed', { summary: 'Linked to the official posting on the employer’s board', promotedFrom: dup.source_id });
        } else {
          db.prepare('UPDATE jobs SET alt_sources = ?, last_seen = ? WHERE id = ?').run(JSON.stringify(alts), fetchedAt, dup.id);
        }
        if (!known || newIsBetter) merged++; else unchanged++;
        insertedIds.push(dup.id);
        continue;
      }
      const info = insert.run(source.id, source.type, job.externalId, job.company, job.title, job.location, job.remote, job.employmentType, job.department, job.description,
        job.postedAt, job.updatedAt, job.closeDate, job.pay, job.postingUrl, job.applyUrl, job.requisitionId, key, canon, manual ? 1 : 0,
        industries, priority, fetchedAt, fetchedAt, fetchedAt, hash);
      const id = Number(info.lastInsertRowid);
      version(id, job, hash);
      event(id, 'first_seen', { sourceId: source.id });
      insertedIds.push(id);
      added++;
    }

    // Closed detection: anything from this source that is no longer published, unless the
    // response looks like an outage (empty, or a >90% drop from a sizable board).
    let closed = 0, warning = null;
    if (!manual) {
      const open = db.prepare("SELECT id, external_id FROM jobs WHERE source_id = ? AND status = 'open' AND manual = 0").all(source.id);
      const missing = open.filter((row) => !seen.has(row.external_id));
      if (missing.length && jobs.length === 0) warning = `Board returned no postings; kept ${missing.length} open posting(s) instead of closing them.`;
      else if (missing.length && prevFetched >= 50 && jobs.length < prevFetched * 0.1) warning = `Board returned ${jobs.length} postings (previously ${prevFetched}); not closing ${missing.length} posting(s) until a normal response.`;
      else {
        const closeStmt = db.prepare("UPDATE jobs SET status = 'closed', closed_at = ? WHERE id = ?");
        for (const row of missing) { closeStmt.run(fetchedAt, row.id); event(row.id, 'closed'); closed++; }
      }
    }
    db.exec('COMMIT');
    return { added, updated, unchanged, kept, merged, closed, reopened, warning, ids: insertedIds };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function sourceStatuses() {
  const db = getDb();
  const rows = Object.fromEntries(db.prepare('SELECT * FROM source_status').all().map((r) => [r.source_id, r]));
  const counts = Object.fromEntries(db.prepare("SELECT source_id, COUNT(*) n FROM jobs WHERE status = 'open' GROUP BY source_id").all().map((r) => [r.source_id, r.n]));
  const lastRuns = Object.fromEntries(db.prepare(`SELECT r.* FROM source_runs r JOIN (SELECT source_id, MAX(id) id FROM source_runs GROUP BY source_id) m ON m.id = r.id`).all().map((r) => [r.source_id, r]));
  const health = Object.fromEntries(db.prepare(`SELECT source_id, COUNT(*) runs, SUM(ok) ok, ROUND(AVG(duration_ms)) avg_ms FROM (SELECT * FROM source_runs ORDER BY id DESC LIMIT 2000) GROUP BY source_id`).all().map((r) => [r.source_id, r]));
  return getSourcesConfig().sources.map((s) => ({ ...s, status: rows[s.id] || null, openCount: counts[s.id] || 0, lastRun: lastRuns[s.id] || null, health: health[s.id] || null }));
}

export function lastScan() {
  return getDb().prepare('SELECT * FROM scans WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1').get() || null;
}

export function scanHistory(limit = 20) {
  return getDb().prepare('SELECT id, started_at, finished_at, trigger, summary FROM scans ORDER BY id DESC LIMIT ?').all(limit).map((s) => {
    const sum = parseJson(s.summary, {});
    const results = Array.isArray(sum) ? sum : sum.results || [];
    return {
      id: s.id, startedAt: s.started_at, finishedAt: s.finished_at, trigger: s.trigger, interrupted: Boolean(sum.interrupted),
      durationMs: sum.durationMs ?? (s.finished_at ? new Date(s.finished_at) - new Date(s.started_at) : null), concurrency: sum.concurrency ?? 1,
      sources: results.length, failed: results.filter((r) => !r.ok).length,
      fetched: results.reduce((a, r) => a + (r.fetched || 0), 0), kept: results.reduce((a, r) => a + (r.kept || 0), 0),
      added: results.reduce((a, r) => a + (r.added || 0), 0), changed: results.reduce((a, r) => a + (r.changed ?? r.updated ?? 0), 0),
      closed: results.reduce((a, r) => a + (r.closed || 0), 0), reopened: results.reduce((a, r) => a + (r.reopened || 0), 0),
    };
  });
}

export function postingHistory(jobId) {
  const db = getDb();
  return {
    events: db.prepare('SELECT id, scan_id, at, kind, detail FROM posting_events WHERE job_id = ? ORDER BY id DESC').all(jobId).map((e) => ({ ...e, detail: parseJson(e.detail, {}) })),
    versions: db.prepare('SELECT id, seen_at, content_hash, title, location, close_date, pay, length(description) AS description_length FROM job_versions WHERE job_id = ? ORDER BY id DESC').all(jobId),
  };
}

// ---- Scheduling -----------------------------------------------------------------------
// Scheduled scans run inside the app process, so they happen only while the app is running.
// If the app was closed when a scan was due, one runs shortly after the next start.
// The scan schedule is shared by all profiles (one posting database). It lives in sources.json;
// installs from before profiles keep the interval that was set on the first profile.
export function scanIntervalHours() {
  const cfg = getSourcesConfig();
  if (cfg.scanIntervalHours !== undefined && cfg.scanIntervalHours !== null) return Math.max(0, Number(cfg.scanIntervalHours) || 0);
  return Number(getProfile(defaultProfileId()).scan?.intervalHours || 0);
}
export function nextScheduledAt() {
  const hours = scanIntervalHours();
  if (!hours) return null;
  const last = getDb().prepare('SELECT started_at FROM scans ORDER BY id DESC LIMIT 1').get();
  if (!last) return new Date().toISOString();
  return new Date(Math.max(Date.now(), new Date(last.started_at).getTime() + hours * 3600_000)).toISOString();
}

export function startScheduler() {
  if (DEMO) return; // demo data never changes
  const tick = () => {
    if (running) return;
    const at = nextScheduledAt();
    if (at && new Date(at).getTime() <= Date.now()) {
      runScan({ trigger: 'schedule' }).catch((e) => console.error('Scheduled scan skipped:', e.message));
    }
  };
  setInterval(tick, 60_000).unref();
  setTimeout(tick, 5_000).unref();
}
