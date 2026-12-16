// Ingestion pipeline: idempotency, version history, closed/reopened detection, outage guard,
// retries, per-host pacing, bounded concurrency, and the cross-process scan lock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-ingest-'));
process.env.DATA_DIR = tmp;
const FAKE = (n) => ({ id: `fake-${n}`, type: 'greenhouse', token: `t${n}`, company: `Fake ${n}`, industries: ['tech'], priority: 0.5, enabled: true });
fs.writeFileSync(path.join(tmp, 'sources.json'), JSON.stringify({ requestIntervalMs: 250, concurrency: 2, knownSampleIds: JSON.parse(fs.readFileSync(new URL('../config/sources.sample.json', import.meta.url))).sources.map((s) => s.id), sources: [1, 2, 3, 4].map(FAKE) }));

const { getDb } = await import('../src/db.js');
const { getTaxonomy } = await import('../src/config.js');
const { upsertJobs, runScan, scanHistory, postingHistory, sourceStatuses } = await import('../src/scan.js');
const { makeJob } = await import('../src/model.js');
const { httpGet, httpPolicy, requestContext, newRequestStats } = await import('../src/util.js');

const db = getDb();
const tax = getTaxonomy();
const SRC = { id: 'src-a', type: 'greenhouse', company: 'Acme', industries: ['tech'], priority: 0.5 };
const job = (id, extra = {}) => makeJob({ externalId: id, company: 'Acme', title: `Software Engineer Intern ${id}`, location: 'Austin, TX', postingUrl: `https://example.com/${id}`,
  description: 'About the role\nBuild things.\nMinimum Qualifications\n• Python\n• SQL', ...extra });
const count = (sql, ...a) => db.prepare(sql).get(...a).n;
const at = (d) => `2026-12-${String(d).padStart(2, '0')}T12:00:00.000Z`;

test('ingesting the same payload twice is idempotent', () => {
  const batch = [job('1'), job('2'), makeJob({ externalId: 'x', company: 'Acme', title: 'Senior Staff Engineer', description: 'Not an internship' })];
  const a = upsertJobs(db, SRC, batch, at(1), tax);
  assert.deepEqual([a.added, a.updated, a.unchanged, a.kept, a.closed], [2, 0, 0, 2, 0]);
  const snapshot = () => [count('SELECT COUNT(*) n FROM jobs'), count('SELECT COUNT(*) n FROM job_versions'), count('SELECT COUNT(*) n FROM posting_events')];
  const before = snapshot();
  const b = upsertJobs(db, SRC, batch, at(2), tax);
  assert.deepEqual([b.added, b.updated, b.unchanged, b.closed, b.reopened], [0, 0, 2, 0, 0]);
  assert.deepEqual(snapshot(), before, 'no new rows, versions or events');
  const row = db.prepare("SELECT * FROM jobs WHERE external_id = '1'").get();
  assert.equal(row.date_found, at(1), 'first seen is kept');
  assert.equal(row.last_seen, at(2), 'last seen moves');
});

test('a requirement change creates a version and a described change event', () => {
  const changed = job('1', { description: 'About the role\nBuild things.\nMinimum Qualifications\n• Python\n• SQL\n• 2+ years of experience with Kubernetes' });
  const r = upsertJobs(db, SRC, [changed, job('2')], at(3), tax);
  assert.equal(r.updated, 1);
  const id = db.prepare("SELECT id FROM jobs WHERE external_id = '1'").get().id;
  const h = postingHistory(id);
  assert.equal(h.versions.length, 2);
  const ev = h.events.find((e) => e.kind === 'changed');
  assert.deepEqual(ev.detail.requirementsAdded, ['2+ years of experience with Kubernetes']);
  assert.match(ev.detail.summary, /requirements \+1/);
  assert.equal(db.prepare('SELECT last_changed_at FROM jobs WHERE id = ?').get(id).last_changed_at, at(3));
});

test('postings that disappear are closed, and reopened when they return', () => {
  const r1 = upsertJobs(db, SRC, [job('2')], at(4), tax);
  assert.equal(r1.closed, 1);
  const id = db.prepare("SELECT id FROM jobs WHERE external_id = '1'").get().id;
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id = ?').get(id).status, 'closed');
  const r2 = upsertJobs(db, SRC, [job('1', { description: 'About the role\nBuild things.\nMinimum Qualifications\n• Python\n• SQL\n• 2+ years of experience with Kubernetes' }), job('2')], at(5), tax);
  assert.equal(r2.reopened, 1);
  assert.equal(r2.updated, 0, 'same content as before it closed');
  const row = db.prepare('SELECT status, reopened_count, closed_at FROM jobs WHERE id = ?').get(id);
  assert.deepEqual([row.status, row.reopened_count, row.closed_at], ['open', 1, null]);
  assert.deepEqual(postingHistory(id).events.map((e) => e.kind).slice(0, 2), ['reopened', 'closed']);
});

test('an empty or collapsed response does not mass-close postings', () => {
  const r = upsertJobs(db, SRC, [], at(6), tax);
  assert.equal(r.closed, 0);
  assert.match(r.warning, /no postings/);
  const many = Array.from({ length: 60 }, (_, i) => job(`m${i}`));
  upsertJobs(db, { ...SRC, id: 'src-b' }, many, at(6), tax, { prevFetched: null });
  const r2 = upsertJobs(db, { ...SRC, id: 'src-b' }, many.slice(0, 3), at(7), tax, { prevFetched: 60 });
  assert.equal(r2.closed, 0);
  assert.match(r2.warning, /previously 60/);
  const r3 = upsertJobs(db, { ...SRC, id: 'src-b' }, many.slice(0, 40), at(8), tax, { prevFetched: 60 });
  assert.equal(r3.closed, 20, 'a normal drop still closes');
});

// ---- HTTP: retries and pacing -----------------------------------------------------------
function stubFetch(responder) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push({ url: String(url), t: Date.now() }); return responder(calls.length, String(url)); };
  return { calls, restore: () => { globalThis.fetch = real; } };
}
const reply = (status, body = '{}', headers = {}) => new Response(body, { status, headers });

test('transient failures are retried with backoff; 4xx is final', async () => {
  Object.assign(httpPolicy, { baseBackoffMs: 20, minIntervalMs: 0 });
  let s = stubFetch((n) => (n < 3 ? reply(503) : reply(200, '{"ok":1}')));
  const stats = newRequestStats();
  assert.deepEqual(await requestContext.run(stats, () => httpGet('https://retry.example/a')), { ok: 1 });
  assert.equal(stats.attempts, 3);
  assert.equal(stats.retries.length, 2);
  s.restore();
  s = stubFetch(() => reply(404));
  await assert.rejects(httpGet('https://retry.example/b'), /HTTP 404/);
  assert.equal(s.calls.length, 1);
  s.restore();
  s = stubFetch((n) => (n === 1 ? reply(429, '', { 'Retry-After': '0.05' }) : reply(200)));
  await httpGet('https://retry.example/c');
  assert.ok(s.calls[1].t - s.calls[0].t >= 45, 'Retry-After honored');
  s.restore();
  s = stubFetch(() => reply(500));
  await assert.rejects(httpGet('https://retry.example/d'), /HTTP 500/);
  assert.equal(s.calls.length, httpPolicy.maxAttempts, 'bounded');
  s.restore();
});

test('requests to one host are spaced; different hosts run in parallel', async () => {
  httpPolicy.minIntervalMs = 120;
  const s = stubFetch(() => reply(200));
  await Promise.all([httpGet('https://pace.example/1'), httpGet('https://pace.example/2'), httpGet('https://other.example/1')]);
  const same = s.calls.filter((c) => c.url.includes('pace.example'));
  const other = s.calls.find((c) => c.url.includes('other.example'));
  assert.ok(same[1].t - same[0].t >= 110, `spacing ${same[1].t - same[0].t}ms`);
  assert.ok(other.t - same[0].t < 100, 'other host not blocked');
  s.restore();
});

// ---- Scan orchestration ---------------------------------------------------------------
test('sources run with bounded concurrency and every run is measured', async () => {
  let active = 0, peak = 0;
  const adapter = { fetchJobs: async (source) => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 80)); active--; return [makeJob({ externalId: `${source.id}-1`, company: source.company, title: 'Data Intern', description: 'x' })]; } };
  const r = await runScan({ trigger: 'test', adapterOverride: adapter, concurrency: 2 });
  assert.equal(peak, 2);
  assert.ok(r.results.every((x) => x.ok));
  const runs = db.prepare('SELECT * FROM source_runs WHERE scan_id = ?').all(r.scanId);
  assert.equal(runs.length, 4);
  assert.ok(runs.every((x) => x.duration_ms >= 70 && x.fetched === 1 && x.added === 1));
  const hist = scanHistory(1)[0];
  assert.equal(hist.concurrency, 2);
  assert.equal(hist.added, 4);
  assert.ok(sourceStatuses().find((s) => s.id === 'fake-1').lastRun);
  // A failing source is recorded with its error; the others still succeed.
  const flaky = { fetchJobs: async (s) => { if (s.id === 'fake-3') throw new Error('boom'); return adapter.fetchJobs(s); } };
  const r2 = await runScan({ trigger: 'test', adapterOverride: flaky });
  assert.deepEqual(r2.results.map((x) => x.ok), [true, true, false, true]);
  assert.equal(db.prepare("SELECT error FROM source_runs WHERE scan_id = ? AND source_id = 'fake-3'").get(r2.scanId).error, 'boom');
  assert.equal(db.prepare("SELECT status FROM jobs WHERE source_id = 'fake-3'").get().status, 'open', 'a failed fetch never closes postings');
});

test('a scan running in another process blocks a second one; a stale lock is cleared', async () => {
  const adapter = { fetchJobs: async () => [] };
  const id = db.prepare('INSERT INTO scans (started_at, trigger, pid) VALUES (?, ?, ?)').run(new Date().toISOString(), 'cli', 999999).lastInsertRowid;
  await assert.rejects(runScan({ adapterOverride: adapter }), /Another scan/);
  db.prepare('UPDATE scans SET started_at = ? WHERE id = ?').run(new Date(Date.now() - 3 * 3600_000).toISOString(), id);
  await runScan({ adapterOverride: adapter, onlySourceIds: ['fake-1'] });
  assert.ok(db.prepare('SELECT finished_at FROM scans WHERE id = ?').get(id).finished_at, 'stale lock marked interrupted');
});

test('analysis is persisted and recomputed only for what changed', async () => {
  const { listJobs } = await import('../src/analyze.js');
  const { saveProfile, getProfile } = await import('../src/config.js');
  const ALL = { difficulty: [], hideIneligible: false, includeOther: true, myCountries: false, includeClosed: true };
  const first = listJobs(ALL);
  assert.equal(count('SELECT COUNT(*) n FROM analysis'), count('SELECT COUNT(*) n FROM jobs'));
  assert.equal(listJobs(ALL).computed, 0, 'warm: nothing recomputed');
  // A changed posting recomputes just that posting.
  const one = db.prepare("SELECT * FROM jobs WHERE source_id = 'src-b' LIMIT 1").get();
  db.prepare('UPDATE jobs SET content_hash = ? WHERE id = ?').run('different', one.id);
  assert.equal(listJobs(ALL).computed, 1);
  // A profile change invalidates everything; results are identical to a fresh computation.
  const p = getProfile();
  saveProfile({ ...p, gpa: 3.5 });
  const after = listJobs(ALL);
  assert.equal(after.computed, first.total);
  const { analyzeRow, context, summarize, getJobRow } = await import('../src/analyze.js');
  const j = after.jobs[0];
  assert.equal(j.score.total, summarize(getJobRow(j.id), analyzeRow(getJobRow(j.id), context())).score.total);
  saveProfile(p);
});
