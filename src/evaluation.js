// Evaluation against human labels.
//
// Ground truth comes only from the user labeling posting snapshots in the Evaluate tab, without
// seeing the algorithm's output. Two disjoint sets are drawn with a recorded seed, stratified by
// source so no single employer dominates (strata never use the algorithm's predictions):
//   eval: held out; its metrics are what gets reported.
//   tune: for developing rule changes; inspect its errors freely.
// Looking at individual eval errors is recorded, so a report can say whether the held-out set
// was inspected (after which its numbers may be optimistic).
import { getDb, now, parseJson } from './db.js';
import { getTaxonomy, DEMO } from './config.js';
import { analyzeRow, context, ANALYSIS_VERSION } from './analyze.js';
import { LABELS as ELIG_LABELS } from './match/eligibility.js';
import { DIFFICULTY } from './match/difficulty.js';

export const TASKS = {
  role_category: { label: 'Role category', predicted: (a) => a.cls.primary },
  eligibility: { label: 'Eligibility', predicted: (a) => a.elig.overall },
  difficulty: { label: 'Difficulty', predicted: (a) => a.diff.label },
};

export function classesFor(task) {
  if (task === 'role_category') return [...Object.keys(getTaxonomy().roleCategories), 'other'];
  if (task === 'eligibility') return Object.keys(ELIG_LABELS);
  return DIFFICULTY;
}

// Deterministic PRNG so a sample can be reproduced from its seed.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Proportional stratified sample by source (largest-remainder allocation, at least one per
 * source while the budget allows), from open postings not already in any evaluation set.
 */
export function stratifiedSample(rows, n, seed) {
  const rand = mulberry32(seed);
  const shuffle = (arr) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const by = new Map();
  for (const r of rows) by.set(r.source_id, [...(by.get(r.source_id) || []), r]);
  const strata = [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const total = rows.length;
  n = Math.min(n, total);
  const alloc = new Map(strata.map(([k, v]) => [k, Math.min(v.length, Math.floor((v.length / total) * n))]));
  // At least one per stratum when there is room, then largest remainders.
  for (const [k, v] of strata) if (alloc.get(k) === 0 && [...alloc.values()].reduce((a, b) => a + b, 0) < n && v.length) alloc.set(k, 1);
  const rem = strata.map(([k, v]) => ({ k, r: (v.length / total) * n - Math.floor((v.length / total) * n), cap: v.length })).sort((a, b) => b.r - a.r || a.k.localeCompare(b.k));
  let used = [...alloc.values()].reduce((a, b) => a + b, 0);
  for (let i = 0; used < n && i < rem.length * 4; i++) {
    const x = rem[i % rem.length];
    if (alloc.get(x.k) < x.cap) { alloc.set(x.k, alloc.get(x.k) + 1); used++; }
  }
  const picked = [];
  for (const [k, v] of strata) for (const r of shuffle(v).slice(0, alloc.get(k))) picked.push({ ...r, stratum: k });
  return shuffle(picked);
}

export function createSet(setName, n, seed = Math.floor(Date.now() % 2147483647)) {
  if (!['eval', 'tune'].includes(setName)) throw new Error('set must be eval or tune');
  const db = getDb();
  if (db.prepare('SELECT COUNT(*) n FROM eval_samples WHERE set_name = ?').get(setName).n) throw new Error(`The ${setName} set already exists; it is frozen so labels stay comparable.`);
  const rows = db.prepare("SELECT * FROM jobs WHERE status = 'open' AND id NOT IN (SELECT job_id FROM eval_samples)").all();
  const sample = stratifiedSample(rows, n, seed);
  const at = now();
  const ins = db.prepare(`INSERT INTO eval_samples (job_id, set_name, position, sampled_at, seed, stratum, content_hash, source_id, company, title, location, remote,
    employment_type, department, posted_at, close_date, pay, industries, source_priority, posting_url, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  db.exec('BEGIN');
  try {
    sample.forEach((r, i) => ins.run(r.id, setName, i + 1, at, seed, r.stratum, r.content_hash, r.source_id, r.company, r.title, r.location, r.remote,
      r.employment_type, r.department, r.posted_at, r.close_date, r.pay, r.industries, r.source_priority, r.posting_url, r.description));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { set: setName, size: sample.length, seed, poolSize: rows.length, strata: countBy(sample, (r) => r.stratum) };
}

const countBy = (arr, f) => arr.reduce((m, x) => ((m[f(x)] = (m[f(x)] || 0) + 1), m), {});

export function setsOverview() {
  const db = getDb();
  const sets = db.prepare(`SELECT s.set_name, COUNT(*) size, SUM(l.sample_id IS NOT NULL) labeled, MIN(s.sampled_at) sampled_at, MIN(s.seed) seed
    FROM eval_samples s LEFT JOIN eval_labels l ON l.sample_id = s.id GROUP BY s.set_name`).all();
  return { sets, inspected: getMeta('eval_inspected_at'), classes: Object.fromEntries(Object.keys(TASKS).map((t) => [t, classesFor(t)])) };
}

// The labeling view: the posting snapshot and any existing label. Never the algorithm's output.
export function sampleForLabeling(setName, position) {
  const db = getDb();
  const total = db.prepare('SELECT COUNT(*) n FROM eval_samples WHERE set_name = ?').get(setName).n;
  if (!total) return { total: 0 };
  let pos = Number(position);
  if (!pos) {
    const next = db.prepare('SELECT s.position FROM eval_samples s LEFT JOIN eval_labels l ON l.sample_id = s.id WHERE s.set_name = ? AND l.sample_id IS NULL ORDER BY s.position LIMIT 1').get(setName);
    pos = next ? next.position : 1;
  }
  const s = db.prepare('SELECT * FROM eval_samples WHERE set_name = ? AND position = ?').get(setName, pos);
  if (!s) return { total };
  const label = db.prepare('SELECT role_category, eligibility, difficulty, notes, labeled_at FROM eval_labels WHERE sample_id = ?').get(s.id) || null;
  const labeled = db.prepare('SELECT COUNT(*) n FROM eval_labels l JOIN eval_samples s ON s.id = l.sample_id WHERE s.set_name = ?').get(setName).n;
  return {
    total, labeled, position: pos,
    sample: { id: s.id, company: s.company, title: s.title, location: s.location, remote: s.remote, employmentType: s.employment_type, department: s.department, postedAt: s.posted_at, closeDate: s.close_date, pay: s.pay, postingUrl: s.posting_url, description: s.description, sampledAt: s.sampled_at },
    label,
  };
}

export function saveLabel(sampleId, { role_category, eligibility, difficulty, notes = '' }) {
  const check = (task, v) => { if (v !== null && v !== undefined && v !== '' && !classesFor(task).includes(v)) throw new Error(`Unknown ${task} label "${v}"`); return v || null; };
  getDb().prepare(`INSERT INTO eval_labels (sample_id, role_category, eligibility, difficulty, notes, labeled_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(sample_id) DO UPDATE SET role_category = excluded.role_category, eligibility = excluded.eligibility, difficulty = excluded.difficulty, notes = excluded.notes, labeled_at = excluded.labeled_at`)
    .run(sampleId, check('role_category', role_category), check('eligibility', eligibility), check('difficulty', difficulty), String(notes || '').slice(0, 2000), now());
}

const getMeta = (k) => getDb().prepare('SELECT value FROM eval_meta WHERE key = ?').get(k)?.value || null;
const setMeta = (k, v) => getDb().prepare('INSERT INTO eval_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);

// ---- Metrics ------------------------------------------------------------------------------
export function confusion(pairs, classes) {
  const idx = new Map(classes.map((c, i) => [c, i]));
  const m = classes.map(() => classes.map(() => 0));
  for (const { truth, pred } of pairs) if (idx.has(truth) && idx.has(pred)) m[idx.get(truth)][idx.get(pred)]++;
  return m;
}

export function classMetrics(pairs, classes) {
  const m = confusion(pairs, classes);
  const n = pairs.length;
  const per = classes.map((c, i) => {
    const tp = m[i][i];
    const support = m[i].reduce((a, b) => a + b, 0);
    const predicted = m.reduce((a, row) => a + row[i], 0);
    const precision = predicted ? tp / predicted : null;
    const recall = support ? tp / support : null;
    const f1 = precision !== null && recall !== null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : precision === 0 || recall === 0 ? 0 : null;
    return { class: c, support, predicted, tp, precision, recall, f1 };
  });
  const scored = per.filter((p) => p.support > 0);
  const macro = (k) => (scored.length && scored.every((p) => p[k] !== null) ? scored.reduce((a, p) => a + p[k], 0) / scored.length : null);
  const correct = pairs.filter((p) => p.truth === p.pred).length;
  return { n, accuracy: n ? correct / n : null, macroPrecision: macro('precision'), macroRecall: macro('recall'), macroF1: macro('f1'), perClass: per, matrix: m, classes };
}

// One-vs-rest view for a decision that matters on its own (e.g. "Not eligible", "Beginner-friendly").
export function binary(pairs, positive) {
  const tp = pairs.filter((p) => p.truth === positive && p.pred === positive).length;
  const fp = pairs.filter((p) => p.truth !== positive && p.pred === positive).length;
  const fn = pairs.filter((p) => p.truth === positive && p.pred !== positive).length;
  const precision = tp + fp ? tp / (tp + fp) : null;
  const recall = tp + fn ? tp / (tp + fn) : null;
  return { positive, tp, fp, fn, tn: pairs.length - tp - fp - fn, precision, recall, f1: precision && recall ? (2 * precision * recall) / (precision + recall) : precision === 0 || recall === 0 ? 0 : null };
}

const snapshotRow = (s) => ({
  id: -s.id, external_id: `eval-${s.id}`, source_id: s.source_id, company: s.company, title: s.title, location: s.location, remote: s.remote,
  employment_type: s.employment_type, department: s.department, description: s.description, posted_at: s.posted_at, close_date: s.close_date,
  pay: s.pay, industries: s.industries, source_priority: s.source_priority, status: 'open', date_found: s.sampled_at, content_hash: s.content_hash,
});

/** Predictions for every labeled sample in a set, using the current rules, profile and résumés. */
function labeledPairs(setName) {
  const db = getDb();
  const rows = db.prepare('SELECT s.*, l.role_category AS l_role, l.eligibility AS l_elig, l.difficulty AS l_diff, l.notes AS l_notes FROM eval_samples s JOIN eval_labels l ON l.sample_id = s.id WHERE s.set_name = ? ORDER BY s.position').all(setName);
  const ctx = context();
  return { ctx, items: rows.map((s) => ({ s, a: analyzeRow(snapshotRow(s), ctx), truth: { role_category: s.l_role, eligibility: s.l_elig, difficulty: s.l_diff } })) };
}

export function metrics(setName) {
  const { ctx, items } = labeledPairs(setName);
  const out = { set: setName, computedAt: now(), analysisVersion: ANALYSIS_VERSION, contextStamp: ctx.stamp, labeled: items.length, evalInspectedAt: setName === 'eval' ? getMeta('eval_inspected_at') : null, tasks: {} };
  for (const [task, def] of Object.entries(TASKS)) {
    const pairs = items.filter((x) => x.truth[task]).map((x) => ({ truth: x.truth[task], pred: def.predicted(x.a) }));
    const classes = classesFor(task);
    out.tasks[task] = { label: def.label, ...classMetrics(pairs, classes) };
  }
  const el = items.filter((x) => x.truth.eligibility).map((x) => ({ truth: x.truth.eligibility, pred: x.a.elig.overall }));
  const df = items.filter((x) => x.truth.difficulty).map((x) => ({ truth: x.truth.difficulty, pred: x.a.diff.label }));
  const rc = items.filter((x) => x.truth.role_category).map((x) => ({ truth: x.truth.role_category, pred: x.a.cls.primary }));
  out.decisions = {
    notEligible: { ...binary(el, 'no'), meaning: 'Hard-blocker detection (hidden by default in the Jobs list).' },
    beginnerFriendly: { ...binary(df, 'Beginner-friendly'), meaning: 'The default Jobs filter.' },
    fde: { ...binary(rc, 'fde'), meaning: 'Forward-deployed role detection (top priority).' },
    targetRole: { ...binary(rc.map((p) => ({ truth: p.truth === 'other' ? 'other' : 'target', pred: p.pred === 'other' ? 'other' : 'target' })), 'target'), meaning: 'Any target role family vs Other (Other is hidden by default).' },
  };
  return out;
}

// Per-item disagreements. For the held-out eval set this is recorded as an inspection.
export function errors(setName) {
  if (setName === 'eval' && !getMeta('eval_inspected_at') && !DEMO) setMeta('eval_inspected_at', now());
  const { items } = labeledPairs(setName);
  return items.map(({ s, a, truth }) => ({
    position: s.position, title: s.title, company: s.company, notes: s.l_notes,
    role_category: { truth: truth.role_category, pred: a.cls.primary, why: a.cls.matchedOn },
    eligibility: { truth: truth.eligibility, pred: a.elig.overall, why: a.elig.reason },
    difficulty: { truth: truth.difficulty, pred: a.diff.label, why: a.diff.explanation },
  })).filter((x) => ['role_category', 'eligibility', 'difficulty'].some((k) => x[k].truth && x[k].truth !== x[k].pred));
}

const pct = (x) => (x === null || x === undefined ? '—' : `${(x * 100).toFixed(1)}%`);
export function reportMarkdown(m) {
  const lines = [`# Evaluation report (${m.set} set)`, '', `Computed ${m.computedAt} · analysis version ${m.analysisVersion} · inputs ${m.contextStamp} · ${m.labeled} labeled postings`];
  if (m.set === 'eval') lines.push('', m.evalInspectedAt ? `Note: individual eval-set errors were viewed on ${m.evalInspectedAt}; numbers computed after rule changes made since then may be optimistic.` : 'Held-out set: individual errors have not been viewed.');
  if (!m.labeled) return lines.concat('', 'No labels yet. Label postings in the Evaluate tab first.').join('\n');
  for (const t of Object.values(m.tasks)) {
    lines.push('', `## ${t.label}`, '', `n = ${t.n} · accuracy ${pct(t.accuracy)} · macro precision ${pct(t.macroPrecision)} · macro recall ${pct(t.macroRecall)} · macro F1 ${pct(t.macroF1)}`, '',
      '| Class | Support | Predicted | Precision | Recall | F1 |', '|---|---:|---:|---:|---:|---:|',
      ...t.perClass.map((p) => `| ${p.class} | ${p.support} | ${p.predicted} | ${pct(p.precision)} | ${pct(p.recall)} | ${pct(p.f1)} |`),
      '', 'Confusion matrix (rows = human label, columns = predicted):', '', `| | ${t.classes.join(' | ')} |`, `|---|${t.classes.map(() => '---:').join('|')}|`,
      ...t.matrix.map((row, i) => `| **${t.classes[i]}** | ${row.join(' | ')} |`));
  }
  lines.push('', '## Key decisions (one-vs-rest)', '', '| Decision | TP | FP | FN | Precision | Recall | F1 |', '|---|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(m.decisions).map(([k, d]) => `| ${k} — ${d.meaning} | ${d.tp} | ${d.fp} | ${d.fn} | ${pct(d.precision)} | ${pct(d.recall)} | ${pct(d.f1)} |`));
  return lines.join('\n') + '\n';
}

export function exportSet(setName) {
  const db = getDb();
  return db.prepare(`SELECT s.position, s.sampled_at, s.seed, s.stratum, s.source_id, s.company, s.title, s.posting_url, s.content_hash,
    l.role_category, l.eligibility, l.difficulty, l.notes, l.labeled_at FROM eval_samples s LEFT JOIN eval_labels l ON l.sample_id = s.id WHERE s.set_name = ? ORDER BY s.position`).all(setName);
}
