// Upgrading a pre-profiles database (schema v5): a backup is written first, every record is kept,
// and existing tracker/résumé/view/event rows belong to the first profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-migrate-'));
process.env.DATA_DIR = tmp;
delete process.env.DEMO_MODE;
fs.writeFileSync(path.join(tmp, 'profile.json'), JSON.stringify({ name: 'Sam Student', major: 'Computer Science', preferences: { categories: { fde: 1, swe: 0.8 } } }));

const db = await import('../src/db.js');
const file = path.join(tmp, 'finder.sqlite');

test('v5 database migrates to profiles with a backup and no data loss', () => {
  // Build a v5 database with the migrations that existed before profiles.
  const later = db.MIGRATIONS.splice(5);
  const old = db.openDb(file);
  assert.equal(old.prepare('PRAGMA user_version').get().user_version, 5);
  const now = new Date().toISOString();
  old.prepare(`INSERT INTO jobs (source_id, source_type, external_id, company, title, date_found, fetched_at, last_seen) VALUES ('s', 'demo', 'a', 'Acme', 'Software Engineer Intern', ?, ?, ?)`).run(now, now, now);
  old.prepare(`INSERT INTO jobs (source_id, source_type, external_id, company, title, date_found, fetched_at, last_seen) VALUES ('s', 'demo', 'b', 'Volt', 'Electrical Engineering Intern', ?, ?, ?)`).run(now, now, now);
  old.prepare(`INSERT INTO resumes (name, filename, stored_name, uploaded_at) VALUES ('Main', 'main.pdf', 'x.pdf', ?)`).run(now);
  old.prepare(`INSERT INTO tracker (job_id, status, notes, applied_date, resume_id, updated_at) VALUES (1, 'Applied', 'sent', '2026-12-01', 1, ?)`).run(now);
  old.prepare(`INSERT INTO tracker (job_id, status, updated_at) VALUES (2, 'Interested', ?)`).run(now);
  old.prepare(`INSERT INTO resume_defaults (role_category, industry, resume_id) VALUES ('*', '*', 1)`).run();
  old.prepare(`INSERT INTO saved_views (name, filters) VALUES ('Mine', '{}')`).run();
  old.prepare(`INSERT INTO events (job_id, at, kind) VALUES (1, ?, 'applied')`).run(now);
  old.close();
  db.MIGRATIONS.push(...later);

  // Upgrade the way getDb() does: back up first, then migrate.
  const raw = new DatabaseSync(file);
  const backupDir = db.backupBeforeMigrating(raw, file);
  raw.close();
  assert.ok(backupDir && fs.existsSync(path.join(backupDir, 'finder.sqlite')), 'database backed up before migrating');
  assert.ok(fs.existsSync(path.join(backupDir, 'profile.json')), 'legacy profile.json backed up');
  const bk = new DatabaseSync(path.join(backupDir, 'finder.sqlite'));
  assert.equal(bk.prepare('PRAGMA user_version').get().user_version, 5, 'backup is the untouched v5 copy');
  bk.close();

  const d = db.openDb(file);
  assert.equal(d.prepare('PRAGMA user_version').get().user_version, db.MIGRATIONS.length);
  assert.equal(d.prepare('SELECT COUNT(*) n FROM jobs').get().n, 2);
  const p = d.prepare('SELECT * FROM profiles').all();
  assert.equal(p.length, 1);
  assert.equal(p[0].name, 'Sam');
  const data = JSON.parse(p[0].data);
  assert.equal(data.major, 'Computer Science');
  assert.equal(data.discipline, 'cs');
  assert.equal(data.preferences.categories.ee, 0, 'new EE family stays hidden for the existing CS profile');
  const tr = d.prepare('SELECT * FROM tracker ORDER BY job_id').all();
  assert.equal(tr.length, 2);
  assert.ok(tr.every((r) => r.profile_id === p[0].id));
  assert.equal(tr[0].status, 'Applied');
  assert.equal(tr[0].notes, 'sent');
  assert.equal(tr[0].resume_id, 1);
  assert.equal(tr[1].saved, 1, '"Interested" becomes saved');
  assert.equal(d.prepare('SELECT profile_id FROM resumes').get().profile_id, p[0].id);
  assert.equal(d.prepare('SELECT profile_id FROM resume_defaults').get().profile_id, p[0].id);
  assert.equal(d.prepare('SELECT profile_id FROM saved_views').get().profile_id, p[0].id);
  assert.equal(d.prepare('SELECT profile_id FROM events').get().profile_id, p[0].id);
  // Running the upgrade again changes nothing.
  assert.equal(db.backupBeforeMigrating(d, file), null);
});
