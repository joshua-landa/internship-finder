// Scan orchestration: fetch each enabled source politely, normalize, dedupe, upsert,
// mark postings that disappeared as closed (kept in history), and record per-source status.
import { getDb, now, parseJson } from './db.js';
import { getSourcesConfig, getTaxonomy, getProfile, bumpStamp } from './config.js';
import { adapters } from './adapters/index.js';
import { dedupeKey, canonicalUrl, contentHash, isInternshipLike } from './model.js';
import { norm, sleep } from './util.js';

const ATS_TYPES = new Set(['greenhouse', 'lever', 'ashby', 'careerpage', 'usajobs', 'demo']);
let running = null;

export function scanState() {
  return { running: Boolean(running), startedAt: running?.startedAt || null, progress: running?.progress || null };
}

export async function runScan({ trigger = 'manual', onlySourceIds = null, adapterOverride = null } = {}) {
  if (running) return running.promise;
  const db = getDb();
  const cfg = getSourcesConfig();
  const taxonomy = getTaxonomy();
  const startedAt = now();
  const sources = cfg.sources.filter((s) => s.enabled && (!onlySourceIds || onlySourceIds.includes(s.id)));
  const scanId = Number(db.prepare('INSERT INTO scans (started_at, trigger) VALUES (?, ?)').run(startedAt, trigger).lastInsertRowid);
  const state = { startedAt, progress: { done: 0, total: sources.length, current: null } };
  running = state;

  state.promise = (async () => {
    const results = [];
    try {
      for (const source of sources) {
        state.progress.current = source.company;
        results.push(await scanSource(db, source, taxonomy, adapterOverride));
        state.progress.done++;
        await sleep(cfg.requestIntervalMs ?? 1500);
      }
    } finally {
      db.prepare('UPDATE scans SET finished_at = ?, summary = ? WHERE id = ?').run(now(), JSON.stringify(results), scanId);
      running = null;
      bumpStamp();
    }
    return { startedAt, finishedAt: now(), results };
  })();
  return state.promise;
}

export async function scanSource(db, source, taxonomy, adapterOverride) {
  const attempt = now();
  db.prepare(`INSERT INTO source_status (source_id, last_attempt_at) VALUES (?, ?)
              ON CONFLICT(source_id) DO UPDATE SET last_attempt_at = excluded.last_attempt_at`).run(source.id, attempt);
  try {
    const adapter = adapterOverride || adapters[source.type];
    if (!adapter) throw new Error(`Unknown source type "${source.type}"`);
    const jobs = await adapter.fetchJobs(source);
    const r = upsertJobs(db, source, jobs, attempt, taxonomy);
    db.prepare(`UPDATE source_status SET last_success_at = ?, last_error = NULL, last_count = ?, last_new = ?, last_closed = ? WHERE source_id = ?`)
      .run(attempt, r.kept, r.added, r.closed, source.id);
    return { sourceId: source.id, ok: true, fetched: jobs.length, ...r };
  } catch (e) {
    db.prepare('UPDATE source_status SET last_error = ? WHERE source_id = ?').run(String(e.message || e), source.id);
    return { sourceId: source.id, ok: false, error: String(e.message || e) };
  }
}

export function upsertJobs(db, source, jobs, fetchedAt, taxonomy, { manual = false } = {}) {
  let added = 0, updated = 0, kept = 0, merged = 0;
  const seen = new Set(jobs.map((j) => j.externalId));
  const get = db.prepare('SELECT * FROM jobs WHERE source_id = ? AND external_id = ?');
  const findDup = db.prepare(`SELECT * FROM jobs WHERE source_id != ? AND (dedupe_key = ? OR (canonical_url != '' AND canonical_url = ?)) ORDER BY manual ASC, id ASC LIMIT 1`);
  const findReq = db.prepare(`SELECT * FROM jobs WHERE source_id != ? AND requisition_id = ? AND requisition_id != '' LIMIT 50`);
  const insertedIds = [];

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
        db.prepare(`UPDATE jobs SET company=?, title=?, location=?, remote=?, employment_type=?, department=?, description=?, posted_at=COALESCE(?, posted_at),
          updated_at=?, close_date=?, pay=?, posting_url=?, apply_url=?, requisition_id=?, dedupe_key=?, canonical_url=?, industries=?, source_priority=?,
          fetched_at=?, last_seen=?, status='open', closed_at=NULL, content_hash=? WHERE id=?`)
          .run(job.company, job.title, job.location, job.remote, job.employmentType, job.department, job.description, job.postedAt,
            job.updatedAt, job.closeDate, job.pay, job.postingUrl, job.applyUrl, job.requisitionId, key, canon,
            JSON.stringify(source.industries || []), source.priority ?? 0.5, fetchedAt, fetchedAt, hash, existing.id);
        if (existing.content_hash !== hash) updated++;
        insertedIds.push(existing.id);
        continue;
      }
      let dup = findDup.get(source.id, key, canon);
      if (!dup && job.requisitionId) {
        dup = findReq.all(source.id, job.requisitionId).find((r) => norm(r.company) === norm(job.company)) || null;
      }
      if (dup) {
        // Same posting from another source: keep one canonical row, remember the alternate.
        const alts = parseJson(dup.alt_sources, []).filter((a) => !(a.sourceId === source.id && a.externalId === job.externalId));
        alts.push({ sourceId: source.id, sourceType: source.type, externalId: job.externalId, url: job.postingUrl, seenAt: fetchedAt });
        const newIsBetter = dup.manual && !manual && ATS_TYPES.has(source.type);
        if (newIsBetter) {
          // A manually added posting later found on the employer's official board: promote the official copy.
          db.prepare(`UPDATE jobs SET source_id=?, source_type=?, external_id=?, posting_url=?, apply_url=?, description=?, manual=0, alt_sources=?,
            fetched_at=?, last_seen=?, status='open', content_hash=? WHERE id=?`)
            .run(source.id, source.type, job.externalId, job.postingUrl, job.applyUrl, job.description,
              JSON.stringify(alts.concat([{ sourceId: dup.source_id, sourceType: dup.source_type, externalId: dup.external_id, url: dup.posting_url }])),
              fetchedAt, fetchedAt, hash, dup.id);
        } else {
          db.prepare('UPDATE jobs SET alt_sources = ?, last_seen = ? WHERE id = ?').run(JSON.stringify(alts), fetchedAt, dup.id);
        }
        merged++;
        insertedIds.push(dup.id);
        continue;
      }
      const info = db.prepare(`INSERT INTO jobs (source_id, source_type, external_id, company, title, location, remote, employment_type, department, description,
          posted_at, updated_at, close_date, pay, posting_url, apply_url, requisition_id, dedupe_key, canonical_url, manual, industries, source_priority,
          date_found, fetched_at, last_seen, status, content_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`)
        .run(source.id, source.type, job.externalId, job.company, job.title, job.location, job.remote, job.employmentType, job.department, job.description,
          job.postedAt, job.updatedAt, job.closeDate, job.pay, job.postingUrl, job.applyUrl, job.requisitionId, key, canon, manual ? 1 : 0,
          JSON.stringify(source.industries || []), source.priority ?? 0.5, fetchedAt, fetchedAt, fetchedAt, hash);
      insertedIds.push(Number(info.lastInsertRowid));
      added++;
    }

    // Closed detection: anything from this source that is no longer published.
    let closed = 0;
    if (!manual) {
      const open = db.prepare("SELECT id, external_id FROM jobs WHERE source_id = ? AND status = 'open' AND manual = 0").all(source.id);
      const closeStmt = db.prepare("UPDATE jobs SET status = 'closed', closed_at = ? WHERE id = ?");
      for (const row of open) if (!seen.has(row.external_id)) { closeStmt.run(fetchedAt, row.id); closed++; }
    }
    db.exec('COMMIT');
    return { added, updated, kept, merged, closed, ids: insertedIds };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function sourceStatuses() {
  const db = getDb();
  const rows = Object.fromEntries(db.prepare('SELECT * FROM source_status').all().map((r) => [r.source_id, r]));
  const counts = Object.fromEntries(db.prepare("SELECT source_id, COUNT(*) n FROM jobs WHERE status = 'open' GROUP BY source_id").all().map((r) => [r.source_id, r.n]));
  return getSourcesConfig().sources.map((s) => ({ ...s, status: rows[s.id] || null, openCount: counts[s.id] || 0 }));
}

export function lastScan() {
  return getDb().prepare('SELECT * FROM scans WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1').get() || null;
}

// Background schedule: checks every minute whether profile.scan.intervalHours has elapsed.
export function startScheduler() {
  const tick = () => {
    const hours = Number(getProfile().scan?.intervalHours || 0);
    if (!hours || running) return;
    const last = lastScan();
    if (!last || Date.now() - new Date(last.started_at).getTime() >= hours * 3600_000) {
      runScan({ trigger: 'schedule' }).catch((e) => console.error('Scheduled scan failed:', e));
    }
  };
  setInterval(tick, 60_000).unref();
  setTimeout(tick, 5_000).unref();
}
