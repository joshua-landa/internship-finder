// Profiles (isolation of saved/applied/résumés/filters), electrical-engineering classification
// (positives and look-alike negatives), discipline-aware skills, and posting helpers.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-profiles-'));
process.env.DATA_DIR = tmp;
process.env.DEMO_MODE = '1';

const { getTaxonomy, getSourcesConfig } = await import('../src/config.js');
const { getDb } = await import('../src/db.js');
const { runScan } = await import('../src/scan.js');
const { listJobs, jobDetail } = await import('../src/analyze.js');
const { classify, primaryFor } = await import('../src/match/classify.js');
const { assessDifficulty } = await import('../src/match/difficulty.js');
const { scoreJob } = await import('../src/match/rank.js');
const { parsePay, detectSeasons, statesIn } = await import('../src/match/posting.js');
const P = await import('../src/profiles.js');
const { setTracker, trackerRows } = await import('../src/tracker.js');
const { addResume, listResumes } = await import('../src/resumes.js');

const tax = getTaxonomy();
const job = (title, description = '', extra = {}) => ({ title, description, company: 'Example', location: 'Austin, TX', ...extra });
const rolesOf = (title, description) => classify(job(title, description), tax).roles.map((r) => r.key);
const ALL = { difficulty: [], hideIneligible: false, includeOther: true, myCountries: false };

before(async () => {
  getSourcesConfig();
  const r = await runScan({ trigger: 'test' });
  assert.ok(r.results.every((x) => x.ok));
});

// ---------- EE classification ----------
test('EE titles map to the specific electrical roles', () => {
  assert.ok(rolesOf('Power Systems Engineering Intern', 'Support grid interconnection studies and protection relay settings.').includes('ee_power'));
  assert.ok(rolesOf('Power Electronics Intern', 'Design and test DC-DC converters and inverters.').includes('ee_powerelec'));
  assert.ok(rolesOf('FPGA Engineer Intern', 'Write Verilog for low-latency designs.').includes('fpga'));
  assert.ok(rolesOf('RF Engineering Intern', 'Characterize antennas and RF front ends.').includes('rf'));
  assert.ok(rolesOf('PCB Design Intern', 'Lay out boards in Altium.').includes('pcb'));
  const ee = classify(job('Electrical Engineering Intern', 'Design circuits, capture schematics, bring up PCBs with an oscilloscope and multimeter.'), tax);
  assert.equal(ee.primary, 'ee');
  assert.ok(ee.roles.some((r) => r.key === 'ee_circuits'), JSON.stringify(ee.roles));
});

test('one posting can carry several EE roles without duplicating the record', () => {
  const roles = rolesOf('Power Electronics Intern', 'Design inverter control loops, simulate converters in Simulink and lay out the PCB in Altium.');
  assert.ok(roles.includes('ee_powerelec'));
  assert.equal(new Set(roles).size, roles.length, 'role keys are unique');
});

test('"power", "control" and "systems" in software/business postings do not create EE roles', () => {
  const ee = new Set(['ee_power', 'ee_powerelec', 'ee_circuits', 'ee_controls', 'hardware', 'embedded_systems', 'fpga', 'semiconductor', 'dsp', 'rf', 'ee_test', 'pcb']);
  const cases = [
    ['Software Engineer Intern', 'Build features that power our platform. Use version control (Git). Work on distributed systems and access control. Power users love our dashboards.'],
    ['Product Manager Intern, Power Platform', 'Own the roadmap for Power Apps and Power BI. Partner with engineering on quality control.'],
    ['Data Analyst Intern', 'Build Power BI dashboards; monitor statistical process control charts for the business.'],
    ['Systems Analyst Intern', 'Maintain the control panel for internal systems and document workflows.'],
    ['Backend Engineer Intern', 'Design systems that scale. Rate limiting and flow control for high-throughput services.'],
  ];
  for (const [t, d] of cases) {
    const roles = rolesOf(t, d).filter((r) => ee.has(r));
    assert.deepEqual(roles, [], `${t} → ${roles}`);
    assert.notEqual(classify(job(t, d), tax).primary, 'ee', t);
  }
});

test('RF hardware text about transmission lines is not tagged Power & Energy', () => {
  const roles = rolesOf('RF Hardware Intern', 'Design matching networks and transmission lines; measure with a VNA; solar array interface to the payload.');
  assert.ok(roles.includes('rf'));
  assert.ok(!roles.includes('ee_power'), JSON.stringify(roles));
});

// ---------- discipline-aware skills and ranking ----------
test('a CS student is not penalized for EE skills on a CS posting, and vice versa', () => {
  const csProfile = { major: 'Computer Science', discipline: 'cs', experience: { skills: ['Python', 'SQL'] }, preferences: {} };
  const eeProfile = { major: 'Electrical Engineering', discipline: 'ee', experience: { skills: ['MATLAB', 'Circuit Analysis'] }, preferences: {} };
  const swe = job('Software Engineer Intern', 'Requirements:\n- Python\n- SQL\n- Verilog');
  const d1 = assessDifficulty(swe, csProfile, null, tax, { overall: 'likely', checks: [] }, { jobDiscipline: 'cs' });
  const verilog = d1.required.find((s) => s.skill === 'Verilog');
  assert.equal(verilog?.status, 'unrelated', 'EE skill on a CS posting is outside the CS student\'s discipline');
  const eePost = job('Electrical Engineering Intern', 'Requirements:\n- MATLAB\n- Circuit Analysis\n- React');
  const d2 = assessDifficulty(eePost, eeProfile, null, tax, { overall: 'likely', checks: [] }, { jobDiscipline: 'ee' });
  assert.equal(d2.required.find((s) => s.skill === 'React')?.status, 'unrelated');
  assert.notEqual(d2.label, 'Experienced');
});

test('primary category follows the profile: EE ranks first for an EE student, CS order unchanged', () => {
  const cls = classify(job('Embedded Systems Engineer Intern', 'Write C firmware for microcontrollers; read schematics; debug with an oscilloscope.'), tax);
  assert.ok(cls.categories.includes('swe') && cls.categories.includes('ee'), JSON.stringify(cls.categories));
  const cs = { preferences: { categories: { fde: 1, swe: 0.85, data: 0.8, quant: 0.65, systems: 0.6, ee: 0 } } };
  const ee = { preferences: { categories: { ee: 1, swe: 0.35, systems: 0.6 } } };
  assert.equal(primaryFor(cls, cs, tax).primary, 'swe');
  assert.equal(primaryFor(cls, ee, tax).primary, 'ee');
  // CS ranking regression: the demo FDE posting still outranks the SWE posting for the CS profile.
  const { jobs } = listJobs(ALL);
  const fde = jobs.find((j) => j.category === 'fde');
  const swe = jobs.find((j) => j.category === 'swe');
  assert.ok(fde && swe && fde.score.total > swe.score.total);
});

test('role weights and per-role preferences change the score, and weights normalize to 100', () => {
  const cls = classify(job('Power Electronics Intern', 'Design converters.'), tax);
  const base = { preferences: { categories: { ee: 0.6 }, roles: {} } };
  const elig = { overall: 'likely', checks: [] };
  const diff = { label: 'Beginner-friendly', required: [], preferred: [], coverage: null };
  const a = scoreJob({ job: job('x'), cls, elig, diff, profile: base });
  const b = scoreJob({ job: job('x'), cls, elig, diff, profile: { preferences: { categories: { ee: 0.6 }, roles: { ee_powerelec: 1 } } } });
  assert.ok(b.base > a.base, 'a 1.0 role preference raises the score');
  const w = scoreJob({ job: job('x'), cls, elig, diff, profile: { preferences: { categories: { ee: 0.6 }, weights: { role: 60, eligibility: 25, student: 15, skills: 15, preference: 10, freshness: 5 } } } });
  const total = Object.values(w.components).reduce((s, c) => s + c.weight, 0);
  assert.ok(Math.abs(total - 100) < 0.5, `weights sum to ${total}`);
});

// ---------- profiles ----------
test('profiles are isolated: saved, applied, résumés and filters', () => {
  const p1 = P.defaultProfileId();
  const p2 = P.createProfile({ name: 'Friend', template: 'ee' }).id;
  assert.notEqual(p1, p2);
  assert.equal(P.getProfile(p2).major, 'Electrical Engineering');
  assert.equal(P.getProfile(p2).name ?? '', '', 'template profiles start without personal details');
  const anyJob = listJobs(ALL).jobs[0].id;

  P.withProfile(p2, () => {
    setTracker(anyJob, { saved: true });
    setTracker(anyJob, { status: 'Applied', appliedDate: '2026-12-18' });
    addResume({ buffer: Buffer.from('Electrical Engineering student. MATLAB, Circuit Analysis.'), filename: 'friend.txt', name: 'Friend résumé' });
    P.saveFilters({ roles: ['ee_power'] });
  });

  P.withProfile(p1, () => {
    assert.equal(listJobs({ ...ALL, savedOnly: true }).total, 0, 'profile 1 has nothing saved');
    assert.equal(trackerRows().length, 0);
    assert.equal(listResumes().length, 0);
    assert.deepEqual(P.getSavedFilters().roles || [], []);
  });
  P.withProfile(p2, () => {
    assert.equal(listJobs({ ...ALL, savedOnly: true }).total, 1);
    assert.equal(trackerRows()[0].status, 'Applied');
    assert.equal(listResumes().length, 1);
    assert.deepEqual(P.getSavedFilters().roles, ['ee_power']);
    assert.equal(jobDetail(anyJob).tracker.status, 'Applied');
  });
  P.withProfile(p1, () => assert.equal(jobDetail(anyJob).tracker, null));

  const counts = P.listProfiles().find((x) => x.id === p2).counts;
  assert.deepEqual(counts, { saved: 1, applied: 1, resumes: 1 });

  const removed = P.deleteProfile(p2);
  assert.ok(Array.isArray(removed));
  assert.equal(getDb().prepare('SELECT COUNT(*) n FROM tracker WHERE profile_id = ?').get(p2).n, 0);
  assert.equal(getDb().prepare('SELECT COUNT(*) n FROM resumes WHERE profile_id = ?').get(p2).n, 0);
  assert.throws(() => P.deleteProfile(p1), /last|at least/i, 'the last profile cannot be deleted');
});

test('each profile gets its own analysis (difficulty depends on that student)', () => {
  const p3 = P.createProfile({ name: 'EE', template: 'ee' }).id;
  const ids = listJobs(ALL).jobs.map((j) => j.id);
  const csScores = P.withProfile(P.defaultProfileId(), () => Object.fromEntries(listJobs(ALL).jobs.map((j) => [j.id, j.score.total])));
  const eeScores = P.withProfile(p3, () => Object.fromEntries(listJobs({ ...ALL, includeOther: true }).jobs.map((j) => [j.id, j.score.total])));
  assert.ok(ids.some((id) => csScores[id] !== eeScores[id]), 'scores differ between a CS and an EE profile');
  P.deleteProfile(p3);
});

// ---------- filters ----------
test('list facets count each dimension and new filters narrow results', () => {
  const res = listJobs(ALL);
  for (const k of ['roles', 'industries', 'levels', 'seasons', 'locations']) assert.equal(typeof res.facets[k], 'object', k);
  const total = res.total;
  const levelSum = Object.values(res.facets.levels).reduce((a, b) => a + b, 0);
  assert.equal(levelSum, total, 'every posting has exactly one level');
  const lvl = Object.keys(res.facets.levels)[0];
  assert.equal(listJobs({ ...ALL, difficulty: [lvl] }).total, res.facets.levels[lvl]);
  const loc = Object.keys(res.facets.locations)[0];
  const byLoc = listJobs({ ...ALL, locations: [loc] });
  assert.equal(byLoc.total, res.facets.locations[loc]);
  assert.ok(listJobs({ ...ALL, minScore: 101 }).total === 0);
  assert.ok(listJobs({ ...ALL, sort: 'easiest' }).total === total);
});

// ---------- posting helpers ----------
test('pay is read only when stated, and normalized to hourly', () => {
  assert.deepEqual(parsePay('$30 - $45 per hour').hourlyMin, 30);
  assert.equal(parsePay('', 'The pay range for this role is $80,000 - $100,000 per year.').unit, 'year');
  assert.equal(parsePay('', 'Founded in 2015 with 300 employees.'), null);
  assert.equal(parsePay('Competitive'), null);
});

test('seasons and U.S. states are detected from titles and locations', () => {
  assert.deepEqual(detectSeasons('Software Engineer Intern (Summer 2027)'), ['Summer 2027']);
  assert.deepEqual(detectSeasons('Intern', 'This internship runs Fall 2027 in Austin.'), ['Fall 2027']);
  assert.deepEqual(statesIn('Austin, TX'), ['TX']);
  assert.deepEqual(statesIn('Hawthorne, California, United States'), ['CA']);
  assert.deepEqual(statesIn('Washington, DC'), ['DC']);
  assert.deepEqual(statesIn('London, UK'), []);
  assert.deepEqual(statesIn('Seattle; Redmond, WA').sort(), ['WA']);
});

test('a waived internship requirement is not treated as required', () => {
  const p = { major: 'Electrical Engineering', discipline: 'ee', experience: { skills: ['MATLAB', 'Circuit Analysis'], priorInternships: 0 }, preferences: {} };
  const grade = (text) => assessDifficulty(job('Power Electronics Intern', text), p, null, tax, { overall: 'likely', checks: [] }, { jobDiscipline: 'ee' });
  for (const text of [
    'Requirements:\n- Coursework in circuits\n- Willingness to learn; no prior internship required',
    'Requirements:\n- Coursework in circuits\n- Prior internship experience is not required',
    'Requirements:\n- Coursework in circuits\n- You do not need a previous internship',
    'Requirements:\n- Coursework in circuits\n- No previous internships needed',
  ]) {
    const d = grade(text);
    assert.equal(d.internshipRequired, false, text);
    assert.ok(!d.unmet.includes('requires a prior internship'), text);
  }
  // Still caught when it really is required, even next to an unrelated "no".
  for (const text of [
    'Requirements:\n- At least one prior internship in hardware design',
    'Requirements:\n- No relocation support. Prior internship required.',
  ]) assert.equal(grade(text).internshipRequired, true, text);
});
