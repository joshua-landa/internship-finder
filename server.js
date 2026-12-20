// Local web server. Binds to 127.0.0.1 by default; serves the UI and a small JSON API.
// With REMOTE_HOST or GUEST_PORT set it also listens for remote guests (see src/guests.js).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, HOST, PORT, DEMO, DATA_DIR, RESUME_DIR, getProfile, saveProfile, getSourcesConfig, saveSourcesConfig, getTaxonomy, saveTaxonomy, bumpStamp } from './src/config.js';
import { withProfile, activeProfileId, defaultProfileId, profileExists, listProfiles, createProfile, renameProfile, deleteProfile, getSavedFilters, saveFilters, TEMPLATES } from './src/profiles.js';
import { LEVELS, LEVEL_LABELS } from './src/match/difficulty.js';
import { US_STATES } from './src/match/posting.js';
import { getDb, now, parseJson } from './src/db.js';
import { runScan, scanState, sourceStatuses, lastScan, startScheduler, upsertJobs, scanHistory, postingHistory, otherProcessScan, scanIntervalHours } from './src/scan.js';
import { listJobs, jobDetail, BUILTIN_VIEWS, DEFAULT_FILTERS } from './src/analyze.js';
import { listResumes, getResume, addResume, updateResume, deleteResume, resumeFilePath, createTailoredCopy, resumeReview, getDefaults, setDefault, RESUME_TAGS, MAX_RESUME_BYTES } from './src/resumes.js';
import { setTracker, trackerRows, prepareApplication, recordOpened, confirmSubmitted, jobEvents, TRACKER_STATUSES } from './src/tracker.js';
import { toCsv, JOB_COLUMNS, TRACKER_COLUMNS, backupZip } from './src/exporters.js';
import { resolveUrl, fromForm } from './src/adapters/manual.js';
import { configured as usajobsConfigured } from './src/adapters/usajobs.js';
import { adapters } from './src/adapters/index.js';
import { setsOverview, createSet, sampleForLabeling, saveLabel, metrics, errors, reportMarkdown, exportSet } from './src/evaluation.js';
import { REMOTE_HOST, remoteHosts, isLoopback, guestForKey, readCookie, guestCookie, GUEST_COOKIE, GUEST_PORT, GUEST_URL, guestPortHosts } from './src/guests.js';

getDb();
const PUBLIC = path.join(ROOT, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const demoBlocked = (what) => { if (DEMO) throw new HttpError(403, `${what} is disabled in demo mode.`); };

// What a remote guest may call: their own profile's data and postings. Everything else is
// owner-only: managing profiles, shared settings (sources, schedule, matching rules), scans,
// adding postings (shared, and fetches URLs from this computer), evaluation, and the backup that
// holds every profile.
const GUEST_ROUTES = new Set([
  'GET /api/state', 'PUT /api/profile', 'GET /api/profiles', 'GET /api/profile/filters', 'PUT /api/profile/filters', 'GET /api/profile/impact',
  'GET /api/scan', 'GET /api/jobs', 'GET /api/jobs/:id', 'GET /api/jobs/:id/history', 'GET /api/jobs/:id/tailoring',
  'PUT /api/tracker/:jobId', 'GET /api/tracker', 'GET /api/apply/:jobId/prepare', 'POST /api/apply/:jobId/opened', 'POST /api/apply/:jobId/confirm',
  'POST /api/views', 'DELETE /api/views/:id',
  'GET /api/resumes', 'POST /api/resumes', 'GET /api/resumes/:id/review', 'PATCH /api/resumes/:id', 'DELETE /api/resumes/:id', 'POST /api/resumes/:id/tailor',
  'PUT /api/resume-defaults', 'GET /api/resumes/:id/file',
  'GET /api/export/jobs.csv', 'GET /api/export/tracker.csv',
]);
const routes = [];
const route = (method, pattern, handler, opts = {}) => {
  const keys = [];
  const rx = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, rx, keys, handler, maxBody: opts.maxBody, guest: GUEST_ROUTES.has(`${method} ${pattern}`) });
};
// A guest sees only their own profile in lists.
const visibleProfiles = (guest) => listProfiles().filter((p) => !guest || p.id === guest.profileId);

// ---- State & config -----------------------------------------------------------
route('GET', '/api/state', ({ guest }) => {
  const tax = getTaxonomy();
  return {
    demo: DEMO,
    guest: guest ? { name: guest.name } : null,
    dataDir: DEMO ? '(demo data)' : guest ? null : DATA_DIR,
    activeProfileId: activeProfileId(),
    profiles: visibleProfiles(guest),
    templates: Object.fromEntries(Object.entries(TEMPLATES()).filter(([k]) => k !== '_note').map(([k, v]) => [k, v.label])),
    profile: getProfile(),
    savedFilters: getSavedFilters(),
    roleGroups: (tax.roleGroups || []).map((g) => ({ key: g.key, label: g.label, roles: g.roles.filter((r) => tax.roles?.[r]).map((r) => ({ key: r, label: tax.roles[r].label, featured: Boolean(tax.roles[r].featured) })) })),
    levels: LEVELS.map((k) => ({ key: k, label: LEVEL_LABELS[k] })),
    usStates: US_STATES,
    scanIntervalHours: scanIntervalHours(),
    sources: sourceStatuses(),
    sourceTypes: Object.keys(adapters).filter((t) => DEMO || t !== 'demo'),
    usajobsConfigured: usajobsConfigured(),
    lastScan: lastScan(),
    scan: scanState(),
    categories: Object.fromEntries(Object.entries(tax.roleCategories).map(([k, v]) => [k, v.label])),
    industries: Object.fromEntries(Object.entries(tax.industries).map(([k, v]) => [k, v.label])),
    resumeTags: RESUME_TAGS,
    trackerStatuses: TRACKER_STATUSES,
    builtinViews: BUILTIN_VIEWS,
    savedViews: getDb().prepare('SELECT id, name, filters FROM saved_views WHERE profile_id = ? ORDER BY id').all(activeProfileId()).map((v) => ({ ...v, filters: parseJson(v.filters, {}) })),
    defaultFilters: DEFAULT_FILTERS,
    counts: getDb().prepare("SELECT SUM(status='open') open, SUM(status='closed') closed, COUNT(*) total FROM jobs").get(),
  };
});

route('PUT', '/api/profile', ({ body }) => {
  const p = body;
  if (typeof p !== 'object' || !p) throw new HttpError(400, 'Profile must be an object');
  if (p.expectedGraduation && !/^\d{4}(-\d{2})?$/.test(p.expectedGraduation)) throw new HttpError(400, 'Expected graduation must look like 2028-05');
  if (p.gpa !== null && p.gpa !== '' && p.gpa !== undefined && !(Number(p.gpa) >= 0 && Number(p.gpa) <= 4.5)) throw new HttpError(400, 'GPA must be a number between 0 and 4.5');
  saveProfile(p);
  return getProfile();
});

// ---- Profiles (local convenience, not authentication) ---------------------------------
route('GET', '/api/profiles', ({ guest }) => visibleProfiles(guest));
route('POST', '/api/profiles', ({ body }) => { try { return createProfile({ name: body?.name, template: body?.template, major: body?.major }); } catch (e) { throw new HttpError(400, e.message); } });
route('PATCH', '/api/profiles/:id', ({ params, body }) => { try { return renameProfile(Number(params.id), body?.name); } catch (e) { throw new HttpError(e.message === 'Profile not found' ? 404 : 400, e.message); } });
route('DELETE', '/api/profiles/:id', ({ params, body }) => {
  if (body?.confirm !== true) throw new HttpError(400, 'Deleting a profile needs explicit confirmation.');
  let files;
  try { files = deleteProfile(Number(params.id)); } catch (e) { throw new HttpError(400, e.message); }
  for (const name of files) { const file = path.join(RESUME_DIR, name); if (name && file.startsWith(RESUME_DIR) && fs.existsSync(file)) fs.unlinkSync(file); }
  return { ok: true, profiles: listProfiles() };
});
route('GET', '/api/profile/filters', () => getSavedFilters());
route('PUT', '/api/profile/filters', ({ body }) => { try { return saveFilters(body); } catch (e) { throw new HttpError(400, e.message); } });

// How many open postings are 'Needs review' because each profile fact is not set yet.
route('GET', '/api/profile/impact', () => {
  const all = listJobs({ difficulty: [], hideIneligible: false, includeOther: true, myCountries: false });
  const counts = {};
  for (const j of all.jobs) for (const k of j.eligibility.missingProfile || []) counts[k] = (counts[k] || 0) + 1;
  return { open: all.total, needsReview: all.jobs.filter((j) => j.eligibility.overall === 'review').length, missing: counts };
});

route('PUT', '/api/sources', ({ body }) => {
  const cfg = body;
  if (!Array.isArray(cfg?.sources)) throw new HttpError(400, 'sources must be an array');
  const ids = new Set();
  for (const s of cfg.sources) {
    if (!s.id || !s.type || !s.company) throw new HttpError(400, 'Each source needs id, type and company');
    if (!adapters[s.type]) throw new HttpError(400, `Unknown source type ${s.type}`);
    if (ids.has(s.id)) throw new HttpError(400, `Duplicate source id ${s.id}`);
    ids.add(s.id);
    s.industries = (s.industries || []).filter(Boolean);
    s.priority = Math.max(0, Math.min(1, Number(s.priority ?? 0.5)));
  }
  const cur = getSourcesConfig();
  saveSourcesConfig({
    ...cur,
    sources: cfg.sources,
    requestIntervalMs: Math.max(250, Number(cfg.requestIntervalMs ?? cur.requestIntervalMs ?? 1000)),
    concurrency: Math.max(1, Math.min(8, Number(cfg.concurrency ?? cur.concurrency ?? 3))),
  });
  return sourceStatuses();
});

route('PUT', '/api/sources/settings', ({ body }) => {
  const cur = getSourcesConfig();
  saveSourcesConfig({
    ...cur,
    ...(body?.scanIntervalHours !== undefined ? { scanIntervalHours: Math.max(0, Math.min(24 * 14, Number(body.scanIntervalHours) || 0)) } : {}),
    requestIntervalMs: Math.max(250, Number(body?.requestIntervalMs ?? cur.requestIntervalMs ?? 1000)),
    concurrency: Math.max(1, Math.min(8, Number(body?.concurrency ?? cur.concurrency ?? 3))),
  });
  const { sources, knownSampleIds, ...rest } = getSourcesConfig();
  return rest;
});
route('GET', '/api/sources/config', () => { const { sources, knownSampleIds, ...rest } = getSourcesConfig(); return rest; });
route('GET', '/api/taxonomy', () => getTaxonomy());
route('PUT', '/api/taxonomy', ({ body }) => {
  if (!body?.roleCategories || !body?.skills || !body?.majors) throw new HttpError(400, 'Taxonomy must keep roleCategories, skills and majors');
  saveTaxonomy(body);
  return getTaxonomy();
});

// ---- Scans ------------------------------------------------------------------
route('POST', '/api/scan', ({ body }) => {
  const st = scanState();
  const other = otherProcessScan();
  if (other) throw new HttpError(409, `Another scan (process ${other.pid}) is already running.`);
  if (!st.running) runScan({ trigger: 'manual', onlySourceIds: body?.sourceIds || null }).catch((e) => console.error(e));
  return scanState();
});
route('GET', '/api/scan', () => ({ ...scanState(), lastScan: lastScan(), sources: sourceStatuses() }));
route('GET', '/api/scans', () => scanHistory(30));
route('GET', '/api/jobs/:id/history', ({ params }) => postingHistory(Number(params.id)));

// ---- Jobs -------------------------------------------------------------------
const filtersFrom = (url) => parseJson(url.searchParams.get('filters'), {});
route('GET', '/api/jobs', ({ url }) => {
  const res = listJobs(filtersFrom(url));
  const limit = Math.min(2000, Number(url.searchParams.get('limit') || 200));
  return { ...res, jobs: res.jobs.slice(0, limit) };
});
route('GET', '/api/jobs/:id', ({ params }) => {
  const d = jobDetail(Number(params.id));
  if (!d) throw new HttpError(404, 'Job not found');
  return { ...d, events: jobEvents(d.id) };
});
route('POST', '/api/jobs/manual', async ({ body }) => {
  let job;
  if (body.url && !body.title) {
    if (DEMO) throw new HttpError(403, 'Fetching URLs is disabled in demo mode.');
    try { job = await resolveUrl(body.url, body.company || ''); }
    catch (e) { throw new HttpError(422, e.message); }
  } else {
    if (!body.title || !body.company) throw new HttpError(400, 'Title and company are required');
    job = fromForm({ ...body, postingUrl: body.url || body.postingUrl });
  }
  const r = upsertJobs(getDb(), { id: 'manual', type: 'manual', company: job.company, industries: body.industries || [], priority: 0.6 }, [job], now(), getTaxonomy(), { manual: true });
  bumpStamp();
  return { id: r.ids[0], merged: r.merged > 0 };
});
route('GET', '/api/jobs/:id/tailoring', ({ params, url }) => {
  const d = jobDetail(Number(params.id));
  if (!d) throw new HttpError(404, 'Job not found');
  const rid = Number(url.searchParams.get('resumeId')) || d.resume.id;
  const resume = rid ? getResume(rid) : null;
  if (!resume) throw new HttpError(400, 'Pick a resume first');
  const have = new Set(resume.skills);
  const suggestions = [];
  for (const s of d.difficultyDetail.required) if (!have.has(s.skill)) suggestions.push({ kind: 'required', text: `Posting requires ${s.skill}. If you have used it (class, project, job), add a concrete bullet showing it.`, quote: s.quote });
  for (const s of d.difficultyDetail.preferred) if (!have.has(s.skill)) suggestions.push({ kind: 'preferred', text: `Posting prefers ${s.skill}. Mention it only if you have real experience with it.`, quote: s.quote });
  for (const s of d.difficultyDetail.required) if (s.status === 'adjacent') suggestions.push({ kind: 'adjacent', text: `Call out ${s.via.split(' (')[0]} as transferable to ${s.skill}.`, quote: s.quote });
  if (d.category === 'fde') suggestions.push({ kind: 'role', text: 'For FDE/FDSE roles, lead with customer-facing or end-to-end delivery work: who used what you built and what changed for them.' });
  return { resume: { id: resume.id, name: resume.name, filename: resume.filename }, suggestions };
});

// ---- Tracker & application flow -------------------------------------------------
route('PUT', '/api/tracker/:jobId', ({ params, body }) => { try { return setTracker(Number(params.jobId), body || {}); } catch (e) { throw new HttpError(e.message.includes('not found') ? 404 : 400, e.message); } });
route('GET', '/api/tracker', () => trackerRows());
route('GET', '/api/apply/:jobId/prepare', ({ params, url }) => prepareApplication(Number(params.jobId), Number(url.searchParams.get('resumeId')) || null));
route('POST', '/api/apply/:jobId/opened', ({ params, body }) => { demoBlocked('Applying'); recordOpened(Number(params.jobId), body?.resumeId || null); return { ok: true }; });
route('POST', '/api/apply/:jobId/confirm', ({ params, body }) => {
  demoBlocked('Application tracking');
  try { return confirmSubmitted(Number(params.jobId), body || {}); }
  catch (e) { throw new HttpError(400, e.message); }
});

// ---- Saved views ------------------------------------------------------------------
route('POST', '/api/views', ({ body }) => {
  if (!body?.name) throw new HttpError(400, 'Name required');
  const id = getDb().prepare('INSERT INTO saved_views (profile_id, name, filters) VALUES (?, ?, ?)').run(activeProfileId(), String(body.name).slice(0, 60), JSON.stringify(body.filters || {})).lastInsertRowid;
  return { id: Number(id) };
});
route('DELETE', '/api/views/:id', ({ params }) => { getDb().prepare('DELETE FROM saved_views WHERE id = ? AND profile_id = ?').run(Number(params.id), activeProfileId()); return { ok: true }; });

// ---- Resumes -------------------------------------------------------------------------
route('GET', '/api/resumes', () => ({ resumes: listResumes(), defaults: getDefaults() }));
route('POST', '/api/resumes', ({ raw, req }) => {
  demoBlocked('Resume upload');
  const filename = decodeURIComponent(req.headers['x-filename'] || '');
  if (!filename) throw new HttpError(400, 'Missing filename');
  const tags = decodeURIComponent(req.headers['x-tags'] || '').split(',').filter(Boolean);
  try { return addResume({ buffer: raw, filename, name: decodeURIComponent(req.headers['x-name'] || ''), tags }); }
  catch (e) { throw new HttpError(400, e.message); }
}, { maxBody: MAX_RESUME_BYTES + 64 * 1024 });
route('GET', '/api/resumes/:id/review', ({ params }) => {
  const r = resumeReview(Number(params.id), getProfile());
  if (!r) throw new HttpError(404, 'Resume not found');
  return r;
});
route('PATCH', '/api/resumes/:id', ({ params, body }) => { try { return updateResume(Number(params.id), body); } catch (e) { throw new HttpError(404, e.message); } });
route('DELETE', '/api/resumes/:id', ({ params }) => { try { deleteResume(Number(params.id)); } catch (e) { throw new HttpError(404, e.message); } return { ok: true }; });
route('POST', '/api/resumes/:id/tailor', ({ params, body }) => { demoBlocked('Tailored copies'); return createTailoredCopy(Number(params.id), body || {}); });
route('PUT', '/api/resume-defaults', ({ body }) => { try { setDefault(body.roleCategory || '*', body.industry || '*', body.resumeId || null); } catch (e) { throw new HttpError(400, e.message); } return getDefaults(); });
route('GET', '/api/resumes/:id/file', ({ params, url, res }) => {
  const f = resumeFilePath(Number(params.id));
  if (!f || !fs.existsSync(f.file)) throw new HttpError(404, 'File not found');
  const disp = url.searchParams.get('download') ? 'attachment' : 'inline';
  res.writeHead(200, { 'Content-Type': f.mime || 'application/octet-stream', 'Content-Disposition': `${disp}; filename*=UTF-8''${encodeURIComponent(f.filename)}`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(f.file).pipe(res);
  return undefined;
});

// ---- Evaluation (human labels) -------------------------------------------------------
route('GET', '/api/eval', () => setsOverview());
route('POST', '/api/eval/sets', ({ body }) => { demoBlocked('Creating evaluation sets'); try { return createSet(body?.set, Number(body?.size) || (body?.set === 'tune' ? 50 : 100), body?.seed ? Number(body.seed) : undefined); } catch (e) { throw new HttpError(400, e.message); } });
route('GET', '/api/eval/:set/sample', ({ params, url }) => sampleForLabeling(params.set, url.searchParams.get('position')));
route('PUT', '/api/eval/labels/:sampleId', ({ params, body }) => { demoBlocked('Labeling'); try { saveLabel(Number(params.sampleId), body || {}); return { ok: true }; } catch (e) { throw new HttpError(400, e.message); } });
route('GET', '/api/eval/:set/metrics', ({ params }) => metrics(params.set));
route('GET', '/api/eval/:set/errors', ({ params }) => errors(params.set));
route('GET', '/api/eval/:set/report.md', ({ params, res }) => sendFile(res, 'text/markdown; charset=utf-8', `evaluation-${params.set}-${stampName()}.md`, reportMarkdown(metrics(params.set))));
route('GET', '/api/eval/:set/export.json', ({ params, res }) => sendFile(res, 'application/json', `evaluation-${params.set}-labels-${stampName()}.json`, JSON.stringify(exportSet(params.set), null, 2)));

// ---- Exports ------------------------------------------------------------------------------
const sendFile = (res, type, name, body) => {
  res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
  res.end(body);
};
const stampName = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
route('GET', '/api/export/jobs.csv', ({ url, res }) => sendFile(res, 'text/csv; charset=utf-8', `internships-${stampName()}.csv`, toCsv(listJobs(filtersFrom(url)).jobs, JOB_COLUMNS)));
route('GET', '/api/export/tracker.csv', ({ res }) => sendFile(res, 'text/csv; charset=utf-8', `tracker-${stampName()}.csv`, toCsv(trackerRows(), TRACKER_COLUMNS)));
route('GET', '/api/export/backup.zip', ({ res }) => sendFile(res, 'application/zip', `internship-finder-backup-${stampName()}.zip`, backupZip()));

// ---- HTTP plumbing ----------------------------------------------------------------------------
const MAX_JSON_BYTES = 1_000_000; // résumé upload declares its own, larger limit
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`, ...remoteHosts()]);
const GUEST_PORT_HOSTS = new Set(guestPortHosts());

// guestOnly: the request came in on GUEST_PORT (a public proxy), so it is never the owner.
async function handle(req, res, guestOnly = false) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    // DNS-rebinding guard: only answer requests addressed to this machine.
    if (!(guestOnly ? GUEST_PORT_HOSTS : ALLOWED_HOSTS).has(String(req.headers.host || '').toLowerCase())) throw new HttpError(403, 'Forbidden host');
    // Requests from another computer, or through the guest port, need a guest key; requests
    // from this computer on the owner's port are the owner.
    let guest = null;
    if (guestOnly || !isLoopback(req.socket.remoteAddress)) {
      if (url.pathname === '/join' && req.method === 'GET') return join(url, res, guestOnly && GUEST_URL?.protocol === 'https:');
      guest = guestForKey(readCookie(req, GUEST_COOKIE));
      if (!guest || !profileExists(guest.profileId)) { req.resume(); return denyGuest(url, res); }
    }
    if (url.pathname.startsWith('/api/')) {
      // CSRF guard: state-changing requests must carry a custom header (blocked cross-site without CORS).
      if (req.method !== 'GET' && req.headers['x-finder'] !== '1') throw new HttpError(403, 'Missing X-Finder header');
      // Demo mode is read-only: nothing a visitor does can change the stored data.
      if (DEMO && req.method !== 'GET') throw new HttpError(403, 'Demo mode is read-only.');
      const r = routes.find((x) => x.method === req.method && x.rx.test(url.pathname));
      if (!r) throw new HttpError(404, 'Not found');
      if (guest && !r.guest) throw new HttpError(403, 'Only the owner of this computer can do that.');
      const m = url.pathname.match(r.rx);
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const raw = req.method === 'GET' ? Buffer.alloc(0) : await readBody(req, r.maxBody || MAX_JSON_BYTES);
      const isJson = String(req.headers['content-type'] || '').includes('application/json');
      let body = {};
      if (isJson && raw.length) { try { body = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'Invalid JSON'); } }
      // The active profile: X-Profile header (fetch) or ?profile= (plain links such as downloads).
      // A guest always runs as the profile their key is bound to.
      const asked = Number(req.headers['x-profile'] || url.searchParams.get('profile') || 0);
      const pid = guest ? guest.profileId : asked && profileExists(asked) ? asked : defaultProfileId();
      const out = await withProfile(pid, () => r.handler({ req, res, url, params, body, raw, guest }));
      if (out !== undefined && !res.headersSent) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(out));
      }
      return;
    }
    serveStatic(url.pathname, res);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    req.resume(); // discard an unread request body so the client gets the answer, not a reset
    if (!res.headersSent) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message || 'Server error' }));
    }
  }
}
const server = http.createServer((req, res) => handle(req, res));

// /join?key=…: a guest's invitation link. A valid key becomes an HttpOnly cookie, and the key is
// dropped from the address bar by the redirect.
function join(url, res, secure) {
  const key = url.searchParams.get('key') || '';
  if (!guestForKey(key)) return denyGuest(url, res, 'This invitation link is not valid. It may have been removed; ask for a new one.');
  res.writeHead(303, { 'Set-Cookie': guestCookie(key, secure), Location: '/', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  res.end();
}
function denyGuest(url, res, msg = 'This Internship Finder is private. Open the invitation link you were sent to get access.') {
  if (url.pathname.startsWith('/api/')) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ error: msg }));
  }
  res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
  res.end(`<!doctype html><meta charset="utf-8"><title>Internship Finder</title><body style="font:16px system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#ddd;background:#111"><h1 style="font-size:1.3rem">Internship Finder</h1><p>${msg}</p></body>`);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    // Over the limit: stop keeping data, drain the rest (local client only) and answer 413 cleanly.
    req.on('data', (c) => { size += c.length; if (size <= limit) chunks.push(c); else chunks.length = 0; });
    req.on('end', () => (size > limit ? reject(new HttpError(413, 'Request body too large')) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

function serveStatic(pathname, res) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) throw new HttpError(404, 'Not found');
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-src 'self'; object-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'",
  });
  fs.createReadStream(file).pipe(res);
}

// Remote guests: a second listener on REMOTE_HOST only (normally the Tailscale address), so the
// app is never opened to the whole local network.
if (REMOTE_HOST) {
  http.createServer((req, res) => server.emit('request', req, res)).listen(PORT, REMOTE_HOST, () => {
    console.log(`Remote guests can connect at http://${REMOTE_HOST.includes(':') ? `[${REMOTE_HOST}]` : REMOTE_HOST}:${PORT} with an invitation link (npm run guest).`);
  });
}

// Guest-only port for a public HTTPS proxy such as Tailscale Funnel. Bound to 127.0.0.1 so only
// the proxy on this computer can reach it; every request on it is treated as a guest.
if (GUEST_PORT) {
  if (GUEST_PORT === PORT) throw new Error('GUEST_PORT must differ from the main port');
  http.createServer((req, res) => handle(req, res, true)).listen(GUEST_PORT, '127.0.0.1', () => {
    console.log(`Guest-only port 127.0.0.1:${GUEST_PORT}${GUEST_URL ? ` (public address ${GUEST_URL.origin})` : ''}. Point the proxy here, never at port ${PORT}.`);
  });
}

server.listen(PORT, HOST, () => {
  console.log(`Internship finder${DEMO ? ' (DEMO MODE)' : ''} running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`Data folder: ${DATA_DIR}`);
  if (HOST !== '127.0.0.1' && HOST !== 'localhost' && HOST !== '::1') console.warn('WARNING: HOST is not loopback; the app may be reachable from your network.');
  startScheduler();
  // Demo mode: the server loads the bundled fictional postings once; visitors cannot write anything.
  if (DEMO && !getDb().prepare('SELECT COUNT(*) n FROM jobs').get().n) runScan({ trigger: 'demo-seed' }).then(() => console.log('Demo data loaded.')).catch((e) => console.error('Demo seed failed:', e.message));
});
