// End-to-end checks against fictional postings (demo/sample-postings.json) and the demo profile.
// Run: npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-test-'));
process.env.DATA_DIR = tmp;
process.env.DEMO_MODE = '1';

const { getProfile, saveProfile, getSourcesConfig, getTaxonomy } = await import('../src/config.js');
const { getDb } = await import('../src/db.js');
const { runScan, upsertJobs } = await import('../src/scan.js');
const { listJobs, jobDetail } = await import('../src/analyze.js');
const { checkEligibility } = await import('../src/match/eligibility.js');
const { toCsv, JOB_COLUMNS } = await import('../src/exporters.js');
const { setTracker, trackerRows, confirmSubmitted } = await import('../src/tracker.js');
const { parseRobots, checkRules } = await import('../src/adapters/robots.js');
const { fromGreenhouse } = await import('../src/adapters/greenhouse.js');
const { fromLever } = await import('../src/adapters/lever.js');
const { fromAshby } = await import('../src/adapters/ashby.js');

const ALL = { difficulty: [], hideIneligible: false, includeOther: true, myCountries: false };
const byExt = (jobs, ext) => jobs.find((j) => getDb().prepare('SELECT external_id FROM jobs WHERE id = ?').get(j.id).external_id === ext);

before(async () => {
  getSourcesConfig();
  const r = await runScan({ trigger: 'test' });
  assert.ok(r.results.every((x) => x.ok), JSON.stringify(r.results));
});

test('scan stores postings with source and fetch time, deduped across sources', () => {
  const { jobs } = listJobs(ALL);
  assert.equal(jobs.length, 7, 'duplicate cross-post merged into the canonical posting');
  const fde = byExt(jobs, 'demo-fde-1');
  assert.equal(fde.sourceId, 'demo');
  assert.ok(fde.fetchedAt);
  assert.equal(fde.altSources.length, 1);
  assert.equal(fde.altSources[0].sourceId, 'demo-aggregator');
  assert.match(fde.postingUrl, /^https:\/\/careers\.example\.com\//);
});

test('FDE ranks above otherwise-similar SWE', () => {
  const { jobs } = listJobs(ALL);
  const fde = byExt(jobs, 'demo-fde-1');
  const swe = byExt(jobs, 'demo-swe-1');
  assert.equal(fde.category, 'fde');
  assert.equal(swe.category, 'swe');
  assert.ok(fde.score.total > swe.score.total, `${fde.score.total} > ${swe.score.total}`);
  assert.ok(jobs.indexOf(fde) < jobs.indexOf(swe));
});

test('CS/math-accepting defense posting is kept; citizenship/clearance shown as Needs review', () => {
  const d = jobDetail(byExt(listJobs(ALL).jobs, 'demo-def-1').id);
  assert.equal(d.eligibility.overall, 'review');
  const major = d.eligibilityChecks.find((c) => c.key === 'major');
  assert.equal(major.status, 'pass');
  assert.match(major.evidence, /Computer Science/);
  const cit = d.eligibilityChecks.find((c) => c.key === 'citizenship');
  assert.equal(cit.status, 'review');
  assert.match(cit.evidence, /U\.S\. citizen/);
  assert.ok(d.eligibility.missingProfile.includes('usCitizen'));
  assert.ok(d.eligibility.missingProfile.includes('clearanceEligible'));
  assert.ok(d.industries.includes('defense'));
  // EEO boilerplate mentioning citizenship status must not be used as evidence
  assert.doesNotMatch(cit.evidence, /without regard/);
});

test('hard degree mismatch is flagged Not eligible with evidence', () => {
  const d = jobDetail(byExt(listJobs(ALL).jobs, 'demo-mismatch-1').id);
  assert.equal(d.eligibility.overall, 'no');
  const major = d.eligibilityChecks.find((c) => c.key === 'major');
  assert.equal(major.status, 'fail');
  assert.match(major.evidence, /Mechanical Engineering/);
  // hidden by default, visible when asked
  assert.ok(!listJobs({ ...ALL, hideIneligible: true }).jobs.some((j) => j.id === d.id));
});

test('missing graduation date becomes Needs review, then resolves once configured', () => {
  let d = jobDetail(byExt(listJobs(ALL).jobs, 'demo-fin-1').id);
  const grad = d.eligibilityChecks.find((c) => c.key === 'graduation');
  assert.equal(grad.status, 'review');
  assert.match(grad.evidence, /December 2027 and June 2028/);
  assert.ok(d.eligibility.missingProfile.includes('expectedGraduation'));
  const major = d.eligibilityChecks.find((c) => c.key === 'major');
  assert.equal(major.status, 'pass');

  const p = getProfile();
  saveProfile({ ...p, expectedGraduation: '2028-05' });
  d = jobDetail(d.id);
  assert.equal(d.eligibilityChecks.find((c) => c.key === 'graduation').status, 'pass');
  assert.equal(d.eligibilityChecks.find((c) => c.key === 'workAuth').status, 'pass');
  saveProfile({ ...p, expectedGraduation: '2026-05' });
  d = jobDetail(d.id);
  assert.equal(d.eligibility.overall, 'no');
  saveProfile(p);
});

test('STEM / related field is a likely (lower-confidence) match, not excluded', () => {
  const d = jobDetail(byExt(listJobs(ALL).jobs, 'demo-data-1').id);
  const major = d.eligibilityChecks.find((c) => c.key === 'major');
  assert.equal(major.status, 'likely');
  assert.notEqual(d.eligibility.overall, 'no');
});

test('difficulty labels use requirements vs preferences and show evidence', () => {
  const { jobs } = listJobs(ALL);
  const fde = jobDetail(byExt(jobs, 'demo-fde-1').id);
  assert.equal(fde.difficulty.label, 'Beginner-friendly', fde.difficulty.explanation);
  assert.match(fde.difficulty.explanation, /class projects|coursework/i);
  assert.match(fde.difficulty.explanation, /Python/);
  // Docker/AWS are preferred, not required
  assert.ok(fde.difficultyDetail.preferred.some((s) => s.skill === 'Docker'));
  assert.ok(!fde.difficultyDetail.required.some((s) => s.skill === 'Docker'));

  const exp = jobDetail(byExt(jobs, 'demo-exp-1').id);
  assert.equal(exp.difficulty.label, 'Experienced');
  assert.ok(exp.difficultyDetail.evidence.some((e) => /3\+ years/.test(e.text)));

  const bf = listJobs({ ...ALL, difficulty: ['Beginner-friendly'] }).jobs;
  assert.ok(bf.every((j) => j.difficulty.label === 'Beginner-friendly'));
  assert.ok(bf.some((j) => j.id === fde.id));
});

test('beginner-friendly never assigned with an unmet hard requirement', () => {
  for (const j of listJobs(ALL).jobs) {
    if (j.difficulty.label !== 'Beginner-friendly') continue;
    const d = jobDetail(j.id);
    assert.equal(d.difficultyDetail.unmet.length, 0, `${j.title}: ${d.difficultyDetail.unmet}`);
    assert.notEqual(d.eligibility.overall, 'no');
  }
});

test('missing profile facts are never guessed', () => {
  const tax = getTaxonomy();
  const job = { description: 'Requirements\n• Must be a U.S. citizen\n• Graduating in 2028\n• Active Secret clearance required', location: 'Arlington, VA', remote: 'onsite' };
  const e = checkEligibility(job, { major: 'Computer Science', experience: {} }, tax);
  assert.equal(e.overall, 'review');
  for (const k of ['usCitizen', 'expectedGraduation', 'hasClearance', 'willingToRelocate']) assert.ok(e.missingProfile.includes(k), k);
});

test('closed postings are retained and marked closed on a later scan', () => {
  const db = getDb();
  const src = getSourcesConfig().sources[0];
  const ids = db.prepare("SELECT external_id FROM jobs WHERE source_id = 'demo'").all().map((r) => r.external_id);
  const fake = { fetchJobs: async () => [] };
  return import('../src/scan.js').then(async ({ scanSource }) => {
    const all = await (await import('../src/adapters/demo.js')).fetchJobs(src);
    const remaining = all.filter((j) => j.externalId !== 'demo-exp-1');
    const r = upsertJobs(db, src, remaining, new Date().toISOString(), getTaxonomy());
    assert.equal(r.closed, 1);
    const row = db.prepare("SELECT status, closed_at FROM jobs WHERE external_id = 'demo-exp-1'").get();
    assert.equal(row.status, 'closed');
    assert.ok(row.closed_at);
    assert.ok(!listJobs(ALL).jobs.some((j) => j.title.includes('Kubernetes')));
    assert.ok(listJobs({ ...ALL, includeClosed: true }).jobs.some((j) => j.title.includes('Kubernetes')));
    assert.ok(ids.length >= 7 && fake);
  });
});

test('tracker persists, requires explicit confirmation, and exports CSV', () => {
  const j = listJobs(ALL).jobs[0];
  setTracker(j.id, { status: 'Interested', notes: 'ask about team' });
  assert.throws(() => confirmSubmitted(j.id, { confirmed: false, reviewed: true }));
  assert.throws(() => confirmSubmitted(j.id, { confirmed: true }));
  confirmSubmitted(j.id, { confirmed: true, reviewed: true });
  const row = trackerRows().find((r) => r.job_id === j.id);
  assert.equal(row.status, 'Applied');
  assert.ok(row.applied_date);
  const csv = toCsv(listJobs(ALL).jobs, JOB_COLUMNS);
  assert.match(csv, /Posting URL/);
  assert.match(csv, /Applied/);
});

test('CSV escapes formulas and quotes', () => {
  const csv = toCsv([{ a: '=HYPERLINK("x")', b: 'a,b' }], [{ label: 'A', get: 'a' }, { label: 'B', get: 'b' }]);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  assert.match(csv, /"a,b"/);
});

test('robots.txt rules are respected', () => {
  const g = parseRobots('User-agent: *\nDisallow: /careers/search\nAllow: /careers/search/public\n');
  assert.equal(checkRules(g, 'internship-finder', '/careers/search?q=x'), false);
  assert.equal(checkRules(g, 'internship-finder', '/careers/search/public'), true);
  assert.equal(checkRules(g, 'internship-finder', '/jobs/1'), true);
});

test('ATS adapters normalize their public payloads', () => {
  const gh = fromGreenhouse({ id: 1, title: 'Software Engineer Intern', location: { name: 'Costa Mesa, CA' }, absolute_url: 'https://x/1', content: '&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Python&lt;/li&gt;&lt;/ul&gt;', updated_at: '2026-12-01T00:00:00Z', requisition_id: 'R1', departments: [{ name: 'Eng' }] }, { company: 'Acme' });
  assert.equal(gh.company, 'Acme');
  assert.match(gh.description, /Hello & welcome\n+• Python/);
  assert.equal(gh.requisitionId, 'R1');
  const lv = fromLever({ id: 'a', text: 'Deployment Strategist, Internship', categories: { commitment: 'Internship', location: 'NYC', allLocations: ['NYC', 'DC'] }, hostedUrl: 'https://jobs.lever.co/x/a', applyUrl: 'https://jobs.lever.co/x/a/apply', createdAt: 1767225600000, description: '<p>Hi</p>', lists: [{ text: 'Requirements', content: '<li>Python</li>' }], workplaceType: 'onsite' }, { company: 'X' });
  assert.equal(lv.location, 'NYC; DC');
  assert.equal(lv.remote, 'onsite');
  assert.match(lv.description, /Requirements\n• Python/);
  const ab = fromAshby({ id: 'z', title: 'Forward Deployed Engineer Intern', location: 'SF', secondaryLocations: [{ location: 'NYC' }], isRemote: false, workplaceType: 'Hybrid', descriptionHtml: '<p>x</p>', publishedAt: '2026-12-01', jobUrl: 'https://jobs.ashbyhq.com/a/z', applyUrl: 'https://jobs.ashbyhq.com/a/z/application', compensation: { compensationTierSummary: '$50/hr' } }, { company: 'A' });
  assert.equal(ab.remote, 'hybrid');
  assert.equal(ab.pay, '$50/hr');
  assert.equal(ab.location, 'SF; NYC');
});
