// HTTP-level checks: resume library, guided apply flow, exports, and localhost/CSRF guards.
// Starts the real server against a throwaway data folder with the fictional demo source.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-api-'));
const PORT = 4400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
let proc;

// Use the demo postings as a normal (non-demo) source so uploads/applications are enabled.
fs.writeFileSync(path.join(DATA, 'sources.json'), JSON.stringify({ requestIntervalMs: 500, sources: [
  { id: 'fixture', type: 'demo', token: 'demo/sample-postings.json', company: 'Fixture', industries: [], priority: 0.7, enabled: true, options: { board: 'main' } },
] }));
fs.writeFileSync(path.join(DATA, 'profile.json'), fs.readFileSync(path.join(ROOT, 'config', 'profile.demo.json')));

const api = async (method, p, body, headers = {}) => {
  const res = await fetch(BASE + p, { method, headers: { 'X-Finder': '1', ...(body && !(body instanceof Buffer) ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body instanceof Buffer ? body : body ? JSON.stringify(body) : undefined });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
};

function makePdf(text) {
  const content = zlib.deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td (${text}) Tj ET`, 'latin1'));
  const parts = ['%PDF-1.4\n', '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n', '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n', `4 0 obj << /Length ${content.length} /Filter /FlateDecode >>\nstream\n`];
  return Buffer.concat([Buffer.from(parts.join(''), 'latin1'), content, Buffer.from('\nendstream endobj\ntrailer << /Root 1 0 R >>\n%%EOF', 'latin1')]);
}

before(async () => {
  proc = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), DEMO_MODE: '' } });
  await new Promise((resolve, reject) => {
    proc.stdout.on('data', (d) => { if (String(d).includes('running at')) resolve(); });
    proc.stderr.on('data', (d) => process.stderr.write(d));
    proc.on('exit', (c) => reject(new Error('server exited ' + c)));
  });
  await api('POST', '/api/scan', {});
  for (let i = 0; i < 40; i++) {
    const s = await api('GET', '/api/scan');
    if (!s.data.running && s.data.lastScan) break;
    await new Promise((r) => setTimeout(r, 250));
  }
});
after(() => proc?.kill());

test('rejects foreign Host headers and cross-site writes', async () => {
  // fetch() cannot override Host, so use a raw request (simulates DNS rebinding).
  const { request } = await import('node:http');
  const status = await new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port: PORT, path: '/api/state', headers: { Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
  });
  assert.equal(status, 403);
  const r2 = await fetch(BASE + '/api/tracker/1', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"status":"Applied"}' });
  assert.equal(r2.status, 403);
});

test('resume library: upload versions, tag, recommend, override, preview, tailor, delete', async () => {
  const pdf = makePdf('Projects: Python, SQL, React, AWS. Customer-facing communication skills.');
  const up = await api('POST', '/api/resumes', pdf, { 'X-Filename': 'fde-resume.pdf', 'X-Name': 'FDE v1', 'X-Tags': 'fde,general', 'Content-Type': 'application/octet-stream' });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.deepEqual(up.data.tags, ['fde', 'general']);
  for (const s of ['Python', 'SQL', 'React', 'AWS']) assert.ok(up.data.extractedSkills.includes(s), `extracted ${s}: ${up.data.extractedSkills}`);

  const up2 = await api('POST', '/api/resumes', Buffer.from('Data resume: Python, pandas, statistics, Tableau'), { 'X-Filename': 'data.txt', 'X-Name': 'Data v1', 'X-Tags': 'data,finance', 'Content-Type': 'application/octet-stream' });
  assert.equal(up2.status, 200);

  const bad = await api('POST', '/api/resumes', Buffer.from('x'), { 'X-Filename': 'evil.exe', 'Content-Type': 'application/octet-stream' });
  assert.equal(bad.status, 400);

  const jobs = (await api('GET', `/api/jobs?filters=${encodeURIComponent(JSON.stringify({ difficulty: [], hideIneligible: false, includeOther: true }))}`)).data.jobs;
  const fde = jobs.find((j) => j.category === 'fde');
  const fin = jobs.find((j) => j.title.includes('Quantitative Data'));
  let d = (await api('GET', `/api/jobs/${fde.id}`)).data;
  assert.equal(d.resume.name, 'FDE v1');
  assert.match(d.resume.reason, /tagged fde/);
  assert.equal((await api('GET', `/api/jobs/${fin.id}`)).data.resume.name, 'Data v1');

  // Difficulty adapts to the selected resume (AWS now demonstrated).
  assert.ok(d.difficultyDetail.preferred.find((s) => s.skill === 'AWS').status === 'have');

  // Per-job override, then default by role/industry
  await api('PUT', `/api/tracker/${fde.id}`, { resumeId: up2.data.id });
  d = (await api('GET', `/api/jobs/${fde.id}`)).data;
  assert.equal(d.resume.name, 'Data v1');
  assert.equal(d.resume.source, 'override');
  await api('PUT', `/api/tracker/${fde.id}`, { resumeId: null });
  await api('PUT', '/api/resume-defaults', { roleCategory: 'fde', industry: '*', resumeId: up2.data.id });
  d = (await api('GET', `/api/jobs/${fde.id}`)).data;
  assert.equal(d.resume.source, 'default');
  await api('PUT', '/api/resume-defaults', { roleCategory: 'fde', industry: '*', resumeId: null });

  const file = await api('GET', `/api/resumes/${up.data.id}/file`);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  assert.ok(file.data.equals(pdf), 'preview serves the original bytes');

  const tail = await api('GET', `/api/jobs/${fde.id}/tailoring?resumeId=${up.data.id}`);
  assert.ok(Array.isArray(tail.data.suggestions));
  const copy = await api('POST', `/api/resumes/${up.data.id}/tailor`, { name: 'FDE v1 — Northwind', checklist: ['Lead with customer-facing work'] });
  assert.equal(copy.data.parentId, up.data.id);
  assert.match(copy.data.notes, /customer-facing/);
  const orig = await api('GET', `/api/resumes/${up.data.id}/file`);
  assert.ok(orig.data.equals(pdf), 'original never modified');

  const del = await api('DELETE', `/api/resumes/${copy.data.id}`);
  assert.equal(del.status, 200);
  assert.ok(!(await api('GET', '/api/resumes')).data.resumes.some((r) => r.id === copy.data.id));
});

test('guided apply: review payload, explicit confirmation required, then tracked', async () => {
  const jobs = (await api('GET', `/api/jobs?filters=${encodeURIComponent(JSON.stringify({ difficulty: [] }))}`)).data.jobs;
  const j = jobs[0];
  const prep = (await api('GET', `/api/apply/${j.id}/prepare`)).data;
  assert.equal(prep.job.company, j.company);
  assert.equal(prep.job.title, j.title);
  assert.ok(prep.resume?.filename);
  assert.ok(prep.fields.find((f) => f.label === 'Email').value);
  assert.equal(prep.integration, 'none');

  const noConfirm = await api('POST', `/api/apply/${j.id}/confirm`, { reviewed: true });
  assert.equal(noConfirm.status, 400);
  let t = (await api('GET', '/api/tracker')).data.find((r) => r.job_id === j.id);
  assert.ok(!t || t.status !== 'Applied', 'not tracked as applied before confirmation');

  await api('POST', `/api/apply/${j.id}/opened`, { resumeId: prep.resume.id });
  const ok = await api('POST', `/api/apply/${j.id}/confirm`, { confirmed: true, reviewed: true, resumeId: prep.resume.id, answers: [{ question: 'Why?', answer: 'secret' }] });
  assert.equal(ok.status, 200);
  t = (await api('GET', '/api/tracker')).data.find((r) => r.job_id === j.id);
  assert.equal(t.status, 'Applied');
  assert.equal(t.resume_id, prep.resume.id);
  assert.doesNotMatch(t.prepared, /secret/, 'answers not stored unless enabled');
  const ev = (await api('GET', `/api/jobs/${j.id}`)).data.events.map((e) => e.kind);
  assert.ok(ev.includes('applied') && ev.includes('opened-application'));
});

test('exports: jobs CSV, tracker CSV, backup zip; data survives restart', async () => {
  const csv = await api('GET', `/api/export/jobs.csv?filters=${encodeURIComponent('{"difficulty":[]}')}`);
  assert.match(csv.headers.get('content-disposition'), /attachment; filename="internships-/);
  assert.match(csv.data.toString('utf8'), /Posting URL/);
  const tr = await api('GET', '/api/export/tracker.csv');
  assert.match(tr.data.toString('utf8'), /Applied/);
  const zip = await api('GET', '/api/export/backup.zip');
  assert.equal(zip.data.readUInt32LE(0), 0x04034b50);
  assert.ok(zip.data.includes(Buffer.from('finder.sqlite')));
  assert.ok(zip.data.includes(Buffer.from('profile.json')));

  // Restart the server on the same data folder: tracker is still there.
  proc.kill();
  await new Promise((r) => proc.on('exit', r));
  proc = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), DEMO_MODE: '' } });
  await new Promise((r) => proc.stdout.on('data', (d) => String(d).includes('running at') && r()));
  const rows = (await api('GET', '/api/tracker')).data;
  assert.ok(rows.some((r) => r.status === 'Applied'));
});

test('profiles over HTTP: X-Profile scopes saved/applied/filters; deletion needs confirmation', async () => {
  const state = await api('GET', '/api/state');
  const p1 = state.data.activeProfileId;
  assert.ok(Array.isArray(state.data.roleGroups) && state.data.roleGroups.some((g) => g.key === 'ee'));
  const created = await api('POST', '/api/profiles', { name: 'Friend', template: 'ee' });
  assert.equal(created.status, 200);
  const p2 = created.data.id;
  const as = (pid) => ({ 'X-Profile': String(pid) });
  const s2 = await api('GET', '/api/state', undefined, as(p2));
  assert.equal(s2.data.activeProfileId, p2);
  assert.equal(s2.data.profile.major, 'Electrical Engineering');

  const p1Tracked = new Set((await api('GET', '/api/tracker', undefined, as(p1))).data.map((r) => r.job_id));
  const jobId = (await api('GET', `/api/jobs?filters=${encodeURIComponent(JSON.stringify({ difficulty: [], includeOther: true, hideIneligible: false, myCountries: false }))}`)).data.jobs.find((j) => !p1Tracked.has(j.id)).id;
  assert.equal((await api('PUT', `/api/tracker/${jobId}`, { saved: true, status: 'Applied' }, as(p2))).status, 200);
  assert.equal((await api('PUT', '/api/profile/filters', { roles: ['ee_power'] }, as(p2))).status, 200);

  const savedBefore = (await api('GET', `/api/jobs?filters=${encodeURIComponent(JSON.stringify({ savedOnly: true, difficulty: [], hideIneligible: false, myCountries: false }))}`, undefined, as(p1))).data.total;
  const saved = (pid) => api('GET', `/api/jobs?filters=${encodeURIComponent(JSON.stringify({ savedOnly: true, difficulty: [], hideIneligible: false, myCountries: false }))}`, undefined, as(pid));
  assert.equal((await saved(p2)).data.total, 1);
  assert.equal((await saved(p1)).data.total, savedBefore, 'another profile does not see it');
  assert.ok(!(await api('GET', '/api/tracker', undefined, as(p1))).data.some((r) => r.job_id === jobId && r.status === 'Applied'));
  assert.deepEqual((await api('GET', '/api/profile/filters', undefined, as(p2))).data.roles, ['ee_power']);
  // An unknown profile id falls back to the default profile rather than failing open to another.
  assert.equal((await api('GET', '/api/state', undefined, as(9999))).data.activeProfileId, p1);

  assert.equal((await api('DELETE', `/api/profiles/${p2}`, {})).status, 400, 'confirmation required');
  assert.equal((await api('DELETE', `/api/profiles/${p2}`, { confirm: true })).status, 200);
  assert.ok(!(await api('GET', '/api/profiles')).data.some((p) => p.id === p2));
});
