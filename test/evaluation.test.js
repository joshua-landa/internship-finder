// Evaluation: metric math, reproducible stratified sampling, disjoint frozen sets, blind labeling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-eval-'));
const { getDb } = await import('../src/db.js');
const { getTaxonomy } = await import('../src/config.js');
const { upsertJobs } = await import('../src/scan.js');
const { makeJob } = await import('../src/model.js');
const ev = await import('../src/evaluation.js');

test('precision, recall, F1 and the confusion matrix match a hand-computed example', () => {
  const classes = ['a', 'b', 'c'];
  // truth->pred: a->a x3, a->b x1, b->b x2, b->a x2, c->c x1, c->b x1
  const pairs = [...Array(3).fill({ truth: 'a', pred: 'a' }), { truth: 'a', pred: 'b' }, ...Array(2).fill({ truth: 'b', pred: 'b' }), ...Array(2).fill({ truth: 'b', pred: 'a' }), { truth: 'c', pred: 'c' }, { truth: 'c', pred: 'b' }];
  const m = ev.classMetrics(pairs, classes);
  assert.deepEqual(m.matrix, [[3, 1, 0], [2, 2, 0], [0, 1, 1]]);
  const a = m.perClass[0], b = m.perClass[1], c = m.perClass[2];
  assert.equal(a.precision, 3 / 5); assert.equal(a.recall, 3 / 4);
  assert.equal(b.precision, 2 / 4); assert.equal(b.recall, 2 / 4);
  assert.equal(c.precision, 1); assert.equal(c.recall, 1 / 2);
  assert.ok(Math.abs(a.f1 - (2 * 0.6 * 0.75) / 1.35) < 1e-12);
  assert.equal(m.accuracy, 6 / 10);
  assert.ok(Math.abs(m.macroF1 - (a.f1 + b.f1 + c.f1) / 3) < 1e-12);
  const bin = ev.binary(pairs, 'c');
  assert.deepEqual([bin.tp, bin.fp, bin.fn, bin.tn], [1, 0, 1, 8]);
  // A class never predicted has no precision; never present is excluded from macro averages.
  const m2 = ev.classMetrics([{ truth: 'a', pred: 'b' }], classes);
  assert.equal(m2.perClass[0].precision, null);
  assert.equal(m2.perClass[2].support, 0);
});

test('stratified sampling is reproducible, proportional and covers every source', () => {
  const rows = [];
  for (const [src, n] of [['big', 60], ['mid', 30], ['small', 8], ['tiny', 2]]) for (let i = 0; i < n; i++) rows.push({ id: rows.length + 1, source_id: src });
  const s1 = ev.stratifiedSample(rows, 20, 42), s2 = ev.stratifiedSample(rows, 20, 42), s3 = ev.stratifiedSample(rows, 20, 7);
  assert.deepEqual(s1.map((r) => r.id), s2.map((r) => r.id));
  assert.notDeepEqual(s1.map((r) => r.id), s3.map((r) => r.id));
  assert.equal(new Set(s1.map((r) => r.id)).size, 20);
  const by = (s) => s.reduce((m, r) => ((m[r.source_id] = (m[r.source_id] || 0) + 1), m), {});
  assert.deepEqual(by(s1), { big: 12, mid: 6, small: 1, tiny: 1 });
});

test('eval and tune sets are disjoint, frozen, and keep a snapshot of the text', () => {
  const db = getDb();
  const src = (id) => ({ id, type: 'demo', company: id, industries: [], priority: 0.5 });
  for (const s of ['s1', 's2', 's3']) upsertJobs(db, src(s), Array.from({ length: 30 }, (_, i) => makeJob({ externalId: `${s}-${i}`, company: s, title: `Software Engineer Intern ${i}`, description: `Original text ${i}` })), new Date().toISOString(), getTaxonomy());
  const e = ev.createSet('eval', 40, 1);
  const t = ev.createSet('tune', 30, 2);
  assert.equal(e.size, 40); assert.equal(t.size, 30);
  assert.deepEqual(Object.keys(e.strata).sort(), ['s1', 's2', 's3']);
  const ids = (set) => db.prepare('SELECT job_id FROM eval_samples WHERE set_name = ?').all(set).map((r) => r.job_id);
  assert.equal(ids('eval').filter((x) => ids('tune').includes(x)).length, 0);
  assert.throws(() => ev.createSet('eval', 10, 3), /frozen/);
  // The live posting changes; the snapshot does not.
  const first = ev.sampleForLabeling('eval', 1);
  db.prepare('UPDATE jobs SET description = ? WHERE id = (SELECT job_id FROM eval_samples WHERE id = ?)').run('Changed later', first.sample.id);
  assert.match(ev.sampleForLabeling('eval', 1).sample.description, /^Original text/);
});

test('labeling never exposes predictions; labels are validated; inspection is recorded', () => {
  const view = ev.sampleForLabeling('eval');
  const json = JSON.stringify(view);
  for (const leak of ['"cls"', '"elig"', '"diff"', '"score"', 'predicted', 'Beginner-friendly', 'Needs review', 'matchedOn']) assert.ok(!json.includes(leak), `labeling payload leaks ${leak}`);
  assert.throws(() => ev.saveLabel(view.sample.id, { role_category: 'astronaut' }), /Unknown/);
  ev.saveLabel(view.sample.id, { role_category: 'swe', eligibility: 'confirmed', difficulty: 'Beginner-friendly', notes: 'clear' });
  assert.equal(ev.sampleForLabeling('eval').labeled, 1);
  const m = ev.metrics('eval');
  assert.equal(m.labeled, 1);
  assert.equal(m.tasks.role_category.n, 1);
  assert.equal(m.evalInspectedAt, null);
  ev.errors('tune');
  assert.equal(ev.metrics('eval').evalInspectedAt, null, 'tune errors are free to inspect');
  ev.errors('eval');
  assert.ok(ev.metrics('eval').evalInspectedAt);
  assert.match(ev.reportMarkdown(ev.metrics('eval')), /were viewed on/);
});
