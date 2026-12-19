// Local SQLite storage (Node's built-in node:sqlite). One file in DATA_DIR.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DB_PATH, DATA_DIR, PROFILE_PATH, loadLegacyProfile } from './config.js';

let db;
export function getDb(file = DB_PATH) {
  if (db) return db;
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  backupBeforeMigrating(db, file);
  migrate(db);
  return db;
}

// An existing database with pending migrations is copied (consistently, via VACUUM INTO) to
// DATA_DIR/backups before anything changes, together with the legacy profile.json.
export function backupBeforeMigrating(d, file) {
  if (!file || file === ':memory:') return null;
  const from = d.prepare('PRAGMA user_version').get().user_version;
  const hasJobs = d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'jobs'").get();
  if (!hasJobs || from >= MIGRATIONS.length) return null;
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const dir = path.join(DATA_DIR, 'backups', `before-migration-v${from}-to-v${MIGRATIONS.length}-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  d.exec(`VACUUM INTO '${path.join(dir, 'finder.sqlite').replace(/'/g, "''")}'`);
  if (fs.existsSync(PROFILE_PATH)) fs.copyFileSync(PROFILE_PATH, path.join(dir, 'profile.json'));
  return dir;
}

// For tests: open a fresh database (e.g. ':memory:').
export function openDb(file) {
  db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

function migrate(d) {
  d.exec(`
  CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id TEXT NOT NULL,
    source_type TEXT NOT NULL,
    external_id TEXT NOT NULL,
    company TEXT NOT NULL,
    title TEXT NOT NULL,
    location TEXT,
    remote TEXT,
    employment_type TEXT,
    department TEXT,
    description TEXT,
    posted_at TEXT,
    updated_at TEXT,
    close_date TEXT,
    pay TEXT,
    posting_url TEXT,
    apply_url TEXT,
    requisition_id TEXT,
    dedupe_key TEXT,
    canonical_url TEXT,
    manual INTEGER DEFAULT 0,
    industries TEXT DEFAULT '[]',
    source_priority REAL DEFAULT 0.5,
    alt_sources TEXT DEFAULT '[]',
    date_found TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    closed_at TEXT,
    content_hash TEXT,
    UNIQUE (source_id, external_id)
  );
  CREATE INDEX IF NOT EXISTS jobs_dedupe ON jobs(dedupe_key);
  CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status);

  CREATE TABLE IF NOT EXISTS tracker (
    job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    status TEXT,
    notes TEXT DEFAULT '',
    applied_date TEXT,
    resume_id INTEGER,
    prepared TEXT DEFAULT '{}',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS resumes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    filename TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    mime TEXT,
    size INTEGER,
    uploaded_at TEXT NOT NULL,
    tags TEXT DEFAULT '[]',
    text TEXT DEFAULT '',
    extracted_skills TEXT DEFAULT '[]',
    extra_skills TEXT DEFAULT '[]',
    notes TEXT DEFAULT '',
    parent_id INTEGER,
    parse_note TEXT DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS resume_defaults (
    role_category TEXT NOT NULL,
    industry TEXT NOT NULL,
    resume_id INTEGER NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
    PRIMARY KEY (role_category, industry)
  );

  CREATE TABLE IF NOT EXISTS source_status (
    source_id TEXT PRIMARY KEY,
    last_attempt_at TEXT,
    last_success_at TEXT,
    last_error TEXT,
    last_count INTEGER,
    last_new INTEGER,
    last_closed INTEGER
  );

  CREATE TABLE IF NOT EXISTS scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    trigger TEXT,
    summary TEXT
  );

  CREATE TABLE IF NOT EXISTS saved_views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    filters TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    detail TEXT DEFAULT '{}'
  );
  `);
  runMigrations(d);
}

// Versioned, additive migrations tracked with PRAGMA user_version. Each step must be safe to
// re-run (columns are added only when missing), so an interrupted upgrade can simply restart.
export const MIGRATIONS = [];
export function addColumn(d, table, column, decl) {
  const cols = d.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
}
function runMigrations(d) {
  let v = d.prepare('PRAGMA user_version').get().user_version;
  for (; v < MIGRATIONS.length; v++) {
    d.exec('BEGIN');
    try { MIGRATIONS[v](d); d.exec(`PRAGMA user_version = ${v + 1}`); d.exec('COMMIT'); }
    catch (e) { d.exec('ROLLBACK'); throw e; }
  }
}
// 1: résumé review (skills the user rejected, when the extraction was reviewed).
MIGRATIONS.push((d) => {
  addColumn(d, 'resumes', 'rejected_skills', "TEXT DEFAULT '[]'");
  addColumn(d, 'resumes', 'reviewed_at', 'TEXT');
});

export const now = () => new Date().toISOString();
export const parseJson = (s, fallback) => {
  try { return s ? JSON.parse(s) : fallback; } catch { return fallback; }
};
// 2: posting history, per-source run metrics, reopen tracking, cross-process scan lock.
MIGRATIONS.push((d) => {
  addColumn(d, 'jobs', 'reopened_count', 'INTEGER DEFAULT 0');
  addColumn(d, 'jobs', 'last_changed_at', 'TEXT');
  addColumn(d, 'source_status', 'last_fetched', 'INTEGER');
  addColumn(d, 'source_status', 'last_warning', 'TEXT');
  addColumn(d, 'scans', 'pid', 'INTEGER');
  d.exec(`
  CREATE TABLE IF NOT EXISTS job_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    seen_at TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    title TEXT, location TEXT, close_date TEXT, pay TEXT,
    description TEXT
  );
  CREATE INDEX IF NOT EXISTS job_versions_job ON job_versions(job_id, id);
  CREATE TABLE IF NOT EXISTS posting_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    scan_id INTEGER,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,           -- first_seen | changed | closed | reopened
    detail TEXT DEFAULT '{}'
  );
  CREATE INDEX IF NOT EXISTS posting_events_job ON posting_events(job_id, id);
  CREATE INDEX IF NOT EXISTS posting_events_at ON posting_events(at);
  CREATE TABLE IF NOT EXISTS source_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scan_id INTEGER,
    source_id TEXT NOT NULL,
    started_at TEXT NOT NULL,
    duration_ms INTEGER, fetch_ms INTEGER, ingest_ms INTEGER,
    requests INTEGER, attempts INTEGER, bytes INTEGER, http_status INTEGER,
    fetched INTEGER, kept INTEGER, added INTEGER, changed INTEGER, unchanged INTEGER,
    merged INTEGER, closed INTEGER, reopened INTEGER,
    ok INTEGER NOT NULL, error TEXT, warning TEXT, retries TEXT DEFAULT '[]'
  );
  CREATE INDEX IF NOT EXISTS source_runs_source ON source_runs(source_id, id);
  CREATE INDEX IF NOT EXISTS jobs_source_status ON jobs(source_id, status);
  `);
  // Backfill: every existing posting gets its first version and a first_seen event dated when it was found.
  d.exec(`INSERT INTO job_versions (job_id, seen_at, content_hash, title, location, close_date, pay, description)
          SELECT id, date_found, COALESCE(content_hash, ''), title, location, close_date, pay, description FROM jobs
          WHERE id NOT IN (SELECT job_id FROM job_versions)`);
  d.exec(`INSERT INTO posting_events (job_id, at, kind, detail)
          SELECT id, date_found, 'first_seen', '{"backfilled":true}' FROM jobs
          WHERE id NOT IN (SELECT job_id FROM posting_events WHERE kind = 'first_seen')`);
  d.exec(`INSERT INTO posting_events (job_id, at, kind, detail)
          SELECT id, closed_at, 'closed', '{"backfilled":true}' FROM jobs
          WHERE status = 'closed' AND closed_at IS NOT NULL AND id NOT IN (SELECT job_id FROM posting_events WHERE kind = 'closed')`);
});
// 3: persisted analysis. One row per posting; `key` says which inputs produced it, so a row is
// reused until the posting, the profile, the résumés, the rules or the analysis code change.
MIGRATIONS.push((d) => {
  d.exec(`
  CREATE TABLE IF NOT EXISTS analysis (
    job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    computed_at TEXT NOT NULL,
    data TEXT NOT NULL
  );`);
});
// 4: evaluation sets and human labels. Samples keep a snapshot of the posting text, so labels
// always refer to exactly what the labeler read, even if the live posting changes or closes.
MIGRATIONS.push((d) => {
  d.exec(`
  CREATE TABLE IF NOT EXISTS eval_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL UNIQUE,
    set_name TEXT NOT NULL,            -- 'eval' (held out, for reporting) | 'tune' (for rule changes)
    position INTEGER NOT NULL,
    sampled_at TEXT NOT NULL,
    seed INTEGER NOT NULL,
    stratum TEXT,
    content_hash TEXT,
    source_id TEXT, company TEXT, title TEXT, location TEXT, remote TEXT, employment_type TEXT, department TEXT,
    posted_at TEXT, close_date TEXT, pay TEXT, industries TEXT, source_priority REAL, posting_url TEXT, description TEXT
  );
  CREATE INDEX IF NOT EXISTS eval_samples_set ON eval_samples(set_name, position);
  CREATE TABLE IF NOT EXISTS eval_labels (
    sample_id INTEGER PRIMARY KEY REFERENCES eval_samples(id) ON DELETE CASCADE,
    role_category TEXT, eligibility TEXT, difficulty TEXT,
    notes TEXT DEFAULT '',
    labeled_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS eval_meta (key TEXT PRIMARY KEY, value TEXT);
  `);
});
// 5: indexes for cross-source dedupe lookups (canonical URL, requisition id).
MIGRATIONS.push((d) => {
  d.exec(`CREATE INDEX IF NOT EXISTS jobs_canonical ON jobs(canonical_url);
          CREATE INDEX IF NOT EXISTS jobs_requisition ON jobs(requisition_id);`);
});
// 6: profiles. Everything personal (tracker, résumés, résumé defaults, saved views, activity,
// analysis) gains a profile_id; postings, scans and evaluation snapshots stay shared. The
// existing data/profile.json becomes profile 1 and every existing row is assigned to it.
export const disciplineForMajor = (major = '') => {
  const m = String(major).toLowerCase();
  if (/electrical|electronics?\b|\bee\b|\bece\b/.test(m)) return 'ee';
  if (/computer|software|data|informat|math|statistic|cs\b/.test(m)) return 'cs';
  return null;
};
MIGRATIONS.push((d) => {
  d.exec(`CREATE TABLE IF NOT EXISTS profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    data TEXT NOT NULL,
    filters TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`);
  if (!d.prepare('SELECT COUNT(*) n FROM profiles').get().n) {
    const legacy = loadLegacyProfile();
    delete legacy._note;
    legacy.discipline ??= disciplineForMajor(legacy.major);
    legacy.preferences ||= {};
    legacy.preferences.categories ||= {};
    // Electrical/hardware and other non-software roles used to fall into "Other" and were hidden
    // from the default list. 0 keeps them hidden unless explicitly filtered for.
    for (const k of ['ee', 'othertech']) if (legacy.preferences.categories[k] === undefined) legacy.preferences.categories[k] = 0;
    const name = String(legacy.name || '').trim().split(/\s+/)[0] || 'My profile';
    const at = now();
    d.prepare('INSERT INTO profiles (id, name, data, filters, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)').run(name, JSON.stringify(legacy), '{}', at, at);
  }

  // tracker: primary key becomes (profile_id, job_id); a "saved" bookmark is added.
  d.exec(`CREATE TABLE tracker_v6 (
    profile_id INTEGER NOT NULL DEFAULT 1 REFERENCES profiles(id) ON DELETE CASCADE,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    status TEXT,
    notes TEXT DEFAULT '',
    applied_date TEXT,
    resume_id INTEGER,
    prepared TEXT DEFAULT '{}',
    updated_at TEXT NOT NULL,
    saved INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (profile_id, job_id)
  );
  INSERT INTO tracker_v6 (profile_id, job_id, status, notes, applied_date, resume_id, prepared, updated_at, saved)
    SELECT 1, job_id, status, notes, applied_date, resume_id, prepared, updated_at, CASE WHEN status = 'Interested' THEN 1 ELSE 0 END FROM tracker;
  DROP TABLE tracker;
  ALTER TABLE tracker_v6 RENAME TO tracker;

  CREATE TABLE resume_defaults_v6 (
    profile_id INTEGER NOT NULL DEFAULT 1 REFERENCES profiles(id) ON DELETE CASCADE,
    role_category TEXT NOT NULL,
    industry TEXT NOT NULL,
    resume_id INTEGER NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
    PRIMARY KEY (profile_id, role_category, industry)
  );
  INSERT INTO resume_defaults_v6 (profile_id, role_category, industry, resume_id) SELECT 1, role_category, industry, resume_id FROM resume_defaults;
  DROP TABLE resume_defaults;
  ALTER TABLE resume_defaults_v6 RENAME TO resume_defaults;

  DROP TABLE IF EXISTS analysis;
  CREATE TABLE analysis (
    profile_id INTEGER NOT NULL DEFAULT 1,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    computed_at TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (profile_id, job_id)
  );`);
  addColumn(d, 'resumes', 'profile_id', 'INTEGER NOT NULL DEFAULT 1');
  addColumn(d, 'saved_views', 'profile_id', 'INTEGER NOT NULL DEFAULT 1');
  addColumn(d, 'events', 'profile_id', 'INTEGER NOT NULL DEFAULT 1');
  d.exec(`CREATE INDEX IF NOT EXISTS resumes_profile ON resumes(profile_id);
          CREATE INDEX IF NOT EXISTS events_profile_job ON events(profile_id, job_id);
          CREATE INDEX IF NOT EXISTS tracker_profile_status ON tracker(profile_id, status);`);
});
