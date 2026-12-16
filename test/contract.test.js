// Adapter contract tests against recorded real provider responses (test/fixtures/providers,
// re-record with scripts/record-fixtures.js). Every adapter must produce NormalizedJobs with the
// fields the rest of the app relies on. Network is stubbed: these tests never go online.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'providers');
const load = (f) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
const { httpPolicy } = await import('../src/util.js');
const greenhouse = await import('../src/adapters/greenhouse.js');
const lever = await import('../src/adapters/lever.js');
const ashby = await import('../src/adapters/ashby.js');
const { extractJobPostings } = await import('../src/adapters/careerpage.js');
const { isInternshipLike, contentHash } = await import('../src/model.js');
const { getTaxonomy } = await import('../src/config.js');

httpPolicy.minIntervalMs = 0;
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Stub fetch with a URL -> JSON table; records every URL requested. */
function stubFetch(table) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const hit = Object.entries(table).find(([k]) => String(url).startsWith(k) && (k.includes('?') || !String(url).slice(k.length).includes('/')));
    if (!hit) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(hit[1]), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return calls;
}

function assertContract(job, label) {
  for (const k of ['externalId', 'company', 'title', 'postingUrl', 'description']) assert.ok(job[k], `${label}: ${k} missing`);
  assert.match(job.postingUrl, /^https:\/\//, `${label}: posting URL`);
  assert.match(job.applyUrl || job.postingUrl, /^https:\/\//, `${label}: apply URL`);
  if (job.postedAt) assert.ok(!Number.isNaN(Date.parse(job.postedAt)), `${label}: postedAt parses`);
  assert.ok(!/<[a-z][^>]*>/i.test(job.description), `${label}: description is plain text`);
  assert.ok(!/&(amp|lt|gt|quot|nbsp);/.test(job.description), `${label}: entities decoded`);
}

test('Greenhouse: full-content payload normalizes to the contract', async () => {
  const fx = load('greenhouse-content.json');
  stubFetch({ 'https://boards-api.greenhouse.io/v1/boards/figma/jobs?content=true': fx });
  const jobs = await greenhouse.fetchJobs({ id: 'gh-figma', type: 'greenhouse', token: 'figma', company: 'Figma', options: { fullContent: true } });
  assert.equal(jobs.length, fx.jobs.length);
  jobs.forEach((j, i) => assertContract(j, `greenhouse[${i}]`));
  assert.equal(jobs[0].externalId, String(fx.jobs[0].id));
});

test('Greenhouse incremental: details only for new or updated internship-like postings', async () => {
  const list = load('greenhouse-list.json');
  const detail = load('greenhouse-detail.json');
  const tax = getTaxonomy();
  const table = { 'https://boards-api.greenhouse.io/v1/boards/figma/jobs': { jobs: list.jobs, meta: list.meta } };
  for (const j of list.jobs) table[`https://boards-api.greenhouse.io/v1/boards/figma/jobs/${j.id}`] = { ...detail, id: j.id, title: j.title, updated_at: j.updated_at, absolute_url: j.absolute_url };
  const src = { id: 'gh-figma', type: 'greenhouse', token: 'figma', company: 'Figma' };
  const candidates = list.jobs.filter((j) => isInternshipLike(greenhouse.fromGreenhouse(j, src), tax));
  assert.ok(candidates.length >= 1, 'fixture has an internship');

  let calls = stubFetch(table);
  const ctx1 = { isCandidate: (j) => isInternshipLike(j, tax), known: () => undefined };
  const first = await greenhouse.fetchJobs(src, ctx1);
  assert.equal(first.length, list.jobs.length, 'every listed posting is returned (closed detection needs the full list)');
  assert.equal(ctx1.detailFetches, candidates.length);
  assert.equal(calls.length, 1 + candidates.length);
  for (const j of first.filter((x) => candidates.some((c) => String(c.id) === x.externalId))) assertContract(j, 'incremental detail');

  // Stored at the same updated_at: reused, no detail requests.
  const stored = Object.fromEntries(first.map((j) => [j.externalId, { external_id: j.externalId, company: j.company, title: j.title, location: j.location, description: j.description, posted_at: j.postedAt, updated_at: j.updatedAt, posting_url: j.postingUrl, apply_url: j.applyUrl, employment_type: j.employmentType, department: j.department }]));
  calls = stubFetch(table);
  const ctx2 = { isCandidate: ctx1.isCandidate, known: (id) => stored[id] };
  const second = await greenhouse.fetchJobs(src, ctx2);
  assert.equal(calls.length, 1, 'only the list was requested');
  assert.equal(ctx2.reused, candidates.length);
  assert.deepEqual(second.map(contentHash), first.map(contentHash), 'reused postings hash identically');

  // updated_at moved: that one posting is downloaded again.
  const moved = { ...table, 'https://boards-api.greenhouse.io/v1/boards/figma/jobs': { jobs: list.jobs.map((j) => (String(j.id) === String(candidates[0].id) ? { ...j, updated_at: '2030-01-01T00:00:00-05:00' } : j)) } };
  calls = stubFetch(moved);
  const ctx3 = { isCandidate: ctx1.isCandidate, known: (id) => stored[id] };
  await greenhouse.fetchJobs(src, ctx3);
  assert.equal(ctx3.detailFetches, 1);
});

test('Lever: payload normalizes to the contract, lists become bullet requirements', async () => {
  const fx = load('lever.json');
  stubFetch({ 'https://api.lever.co/v0/postings/palantir?mode=json': fx });
  const jobs = await lever.fetchJobs({ id: 'lever-palantir', type: 'lever', token: 'palantir', company: 'Palantir' });
  assert.equal(jobs.length, fx.length);
  jobs.forEach((j, i) => assertContract(j, `lever[${i}]`));
  const withLists = fx.findIndex((p) => (p.lists || []).length);
  if (withLists >= 0) assert.match(jobs[withLists].description, /\n• /);
  assert.equal(jobs[0].employmentType, fx[0].categories?.commitment || '');
});

test('Ashby: payload normalizes to the contract; unlisted postings are skipped', async () => {
  const fx = load('ashby.json');
  const hidden = { ...fx.jobs[0], id: 'unlisted-1', isListed: false };
  stubFetch({ 'https://api.ashbyhq.com/posting-api/job-board/first-resonance?includeCompensation=true': { ...fx, jobs: [...fx.jobs, hidden] } });
  const jobs = await ashby.fetchJobs({ id: 'ashby-first-resonance', type: 'ashby', token: 'first-resonance', company: 'First Resonance' });
  assert.equal(jobs.length, fx.jobs.length);
  jobs.forEach((j, i) => assertContract(j, `ashby[${i}]`));
  assert.ok(jobs.some((j) => /Forward Deployed Engineering Intern/.test(j.title)), 'the First Resonance FDE internship is present');
});

test('Career page JSON-LD: JobPosting objects in @graph and lists are extracted', () => {
  const html = `<html><head><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Example"},
    {"@type":"JobPosting","title":"Data Engineering Intern","description":"<p>Build pipelines &amp; dashboards.</p>","datePosted":"2026-11-01","validThrough":"2027-01-31",
     "employmentType":"INTERN","hiringOrganization":{"@type":"Organization","name":"Example Corp"},
     "jobLocation":{"@type":"Place","address":{"@type":"PostalAddress","addressLocality":"Austin","addressRegion":"TX","addressCountry":"US"}},"url":"https://careers.example.com/jobs/42"}]}</script>
    <script type="application/ld+json">not json</script></head></html>`;
  const jobs = extractJobPostings(html, 'https://careers.example.com/jobs', { company: '' });
  assert.equal(jobs.length, 1);
  assertContract(jobs[0], 'jsonld');
  assert.equal(jobs[0].title, 'Data Engineering Intern');
  assert.match(jobs[0].location, /Austin/);
  assert.match(jobs[0].description, /pipelines & dashboards/);
});
