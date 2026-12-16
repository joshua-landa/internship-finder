// Reproducible performance benchmark.
//   node scripts/benchmark.js                       real data (a copy) + synthetic 1k, 10k, 50k
//   node scripts/benchmark.js --sizes=1000,10000    choose synthetic sizes
//   node scripts/benchmark.js --no-real             synthetic only (what CI can run)
// Every dataset runs in its own child process against a throwaway copy in the OS temp folder:
// the real data folder is only read (via SQLite VACUUM INTO), never written.
// Synthetic postings are generated from a fixed seed, are clearly fake (synthetic.invalid URLs,
// "Synthetic Co" employers), and are shaped like the live data (description length, sections).
// Results are written to benchmarks/results/<date>.json and .md. Nothing here is estimated:
// every number is a measurement from this run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : d; };

if (process.argv.includes('--child')) await child();
else await parent();

// ---------------------------------------------------------------------------------------------
async function parent() {
  const sizes = arg('sizes', '1000,10000,50000').split(',').map(Number).filter(Boolean);
  const datasets = [...(process.argv.includes('--no-real') ? [] : ['real']), ...sizes.map((n) => `synthetic-${n}`)];
  const env = {
    date: new Date().toISOString(),
    node: process.version,
    platform: `${os.type()} ${os.release()} ${os.arch()}`,
    cpu: os.cpus()[0]?.model?.trim(),
    cores: os.cpus().length,
    memoryGB: Math.round(os.totalmem() / 1e9),
    commit: (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }).toString().trim(); } catch { return null; } })(),
    dirty: (() => { try { return execFileSync('git', ['status', '--porcelain'], { cwd: ROOT }).toString().trim().length > 0; } catch { return null; } })(),
  };
  const results = [];
  for (const ds of datasets) {
    process.stderr.write(`\n== ${ds} ==\n`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-bench-'));
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(import.meta.url), '--child', `--dataset=${ds}`, `--dir=${dir}`], { cwd: ROOT, env: { ...process.env, DATA_DIR: dir, DEMO_MODE: '' }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    process.stderr.write(r.stderr || '');
    fs.rmSync(dir, { recursive: true, force: true });
    if (r.status !== 0) { results.push({ dataset: ds, error: `exit ${r.status}` }); continue; }
    results.push(JSON.parse(r.stdout.trim().split('\n').pop()));
  }
  const out = { environment: env, results };
  const dir = path.join(ROOT, 'benchmarks', 'results');
  fs.mkdirSync(dir, { recursive: true });
  const name = env.date.slice(0, 10);
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(out, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, `${name}.md`), markdown(out));
  process.stdout.write(markdown(out));
}

function fmtMs(x) { return x === null || x === undefined ? '—' : x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${x.toFixed(x < 10 ? 2 : 0)} ms`; }
function markdown({ environment: e, results }) {
  const L = [`# Benchmark results — ${e.date.slice(0, 10)}`, '', `Node ${e.node} · ${e.platform} · ${e.cpu} (${e.cores} logical cores) · ${e.memoryGB} GB RAM · commit ${e.commit}${e.dirty ? ' (uncommitted changes)' : ''}`, '',
    'All numbers are measured by `node scripts/benchmark.js` on the machine above; medians of repeated runs where noted. Synthetic datasets are generated from a fixed seed and labeled as synthetic.', ''];
  const ok = results.filter((r) => !r.error);
  const rows = [
    ['Open postings', (r) => r.postings.toLocaleString()],
    ['Database size', (r) => `${(r.dbBytes / 1e6).toFixed(1)} MB`],
    ['First ingest (all postings)', (r) => (r.ingest ? `${fmtMs(r.ingest.ms)} (${Math.round(r.ingest.perSec).toLocaleString()}/s)` : '—')],
    ['Re-ingest identical payload (idempotent)', (r) => (r.reingest ? `${fmtMs(r.reingest.ms)} · ${r.reingest.changed} changed / ${r.reingest.added} added` : '—')],
    ['Re-ingest with 1% edited', (r) => (r.incremental ? `${fmtMs(r.incremental.ms)} · ${r.incremental.changed} changed (expected ${r.incremental.expected})` : '—')],
    ['Full analysis, cold (nothing stored)', (r) => `${fmtMs(r.analysisCold.ms)} (${r.analysisCold.perPostingMs.toFixed(2)} ms/posting)`],
    ['List all, after restart (stored analysis)', (r) => fmtMs(r.listAfterRestart.medianMs)],
    ['List all, warm (median)', (r) => fmtMs(r.listWarm.medianMs)],
    ['Default view (Beginner-friendly), warm (median)', (r) => `${fmtMs(r.listDefault.medianMs)} · ${r.listDefault.count} shown`],
    ['Text search “python”, warm (median)', (r) => `${fmtMs(r.search.medianMs)} · ${r.search.count} hits`],
    ['Job detail (median)', (r) => fmtMs(r.detail.medianMs)],
    ['Peak RSS', (r) => `${Math.round(r.rssMB)} MB`],
  ];
  L.push(`| Measurement | ${ok.map((r) => r.dataset).join(' | ')} |`, `|---|${ok.map(() => '---:').join('|')}|`, ...rows.map(([label, f]) => `| ${label} | ${ok.map(f).join(' | ')} |`));
  for (const r of results.filter((x) => x.error)) L.push('', `${r.dataset}: failed (${r.error}).`);
  const real = ok.find((r) => r.dataset === 'real');
  if (real?.notes) L.push('', ...real.notes.map((n) => `- ${n}`));
  return L.join('\n') + '\n';
}

// ---------------------------------------------------------------------------------------------
async function child() {
  const ds = arg('dataset');
  const dir = arg('dir');
  const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const time = (fn) => { const t = performance.now(); const v = fn(); return { ms: performance.now() - t, v }; };
  const rep = (k, fn) => { const ms = []; let v; for (let i = 0; i < k; i++) { const r = time(fn); ms.push(r.ms); v = r.v; } return { medianMs: median(ms), runs: k, v }; };
  const log = (m) => process.stderr.write(`  ${m}\n`);
  let rss = 0;
  const sample = () => { rss = Math.max(rss, process.memoryUsage().rss / 1e6); };
  const out = { dataset: ds };

  if (ds === 'real') {
    // Consistent read-only copy of the live database + config; the original is never opened for writing.
    const { DatabaseSync } = await import('node:sqlite');
    const src = path.join(ROOT, 'data', 'finder.sqlite');
    if (!fs.existsSync(src)) throw new Error('No real data folder to benchmark (run a scan first).');
    const ro = new DatabaseSync(src, { readOnly: true });
    ro.exec(`VACUUM INTO '${path.join(dir, 'finder.sqlite').replace(/'/g, "''")}'`);
    ro.close();
    for (const f of ['profile.json', 'sources.json']) if (fs.existsSync(path.join(ROOT, 'data', f))) fs.copyFileSync(path.join(ROOT, 'data', f), path.join(dir, f));
  }

  const { getDb } = await import('../src/db.js');
  const { getTaxonomy } = await import('../src/config.js');
  const { upsertJobs } = await import('../src/scan.js');
  const { rowToJob } = await import('../src/model.js');
  const an = await import('../src/analyze.js');
  const db = getDb();
  const tax = getTaxonomy();
  const ALL = { difficulty: [], hideIneligible: false, includeOther: true, myCountries: false };

  if (ds.startsWith('synthetic-')) {
    const n = Number(ds.split('-')[1]);
    const { generate } = await import('./synthetic.js');
    const bySource = generate(n, 20261216);
    log(`generated ${n} postings in ${bySource.length} sources`);
    const t0 = performance.now();
    for (const { source, jobs } of bySource) upsertJobs(db, source, jobs, '2026-12-16T00:00:00.000Z', tax);
    const ms = performance.now() - t0;
    out.ingest = { ms, perSec: n / (ms / 1000) };
    log(`ingest ${fmtMs(ms)}`); sample();
    let changed = 0, added = 0;
    out.reingest = (() => { const t = performance.now(); for (const { source, jobs } of bySource) { const r = upsertJobs(db, source, jobs, '2026-12-17T00:00:00.000Z', tax); changed += r.updated; added += r.added; } return { ms: performance.now() - t, changed, added }; })();
    log(`re-ingest ${fmtMs(out.reingest.ms)}`);
    let expected = 0;
    const edited = bySource.map(({ source, jobs }) => ({ source, jobs: jobs.map((j, i) => (i % 100 === 0 ? (expected++, { ...j, description: j.description + '\nPreferred: experience with Kafka.' }) : j)) }));
    out.incremental = (() => { let c = 0; const t = performance.now(); for (const { source, jobs } of edited) c += upsertJobs(db, source, jobs, '2026-12-18T00:00:00.000Z', tax).updated; return { ms: performance.now() - t, changed: c, expected }; })();
    log(`1% edit re-ingest ${fmtMs(out.incremental.ms)}`); sample();
  } else {
    // Real data: replay the stored postings through the ingest path to measure idempotent re-ingest.
    const rows = db.prepare("SELECT * FROM jobs WHERE status = 'open' AND manual = 0").all();
    const groups = new Map();
    for (const r of rows) groups.set(r.source_id, [...(groups.get(r.source_id) || []), r]);
    let changed = 0, added = 0;
    const t = performance.now();
    for (const [sid, rs] of groups) { const r = upsertJobs(db, { id: sid, type: rs[0].source_type, company: rs[0].company, industries: JSON.parse(rs[0].industries || '[]'), priority: rs[0].source_priority }, rs.map(rowToJob), new Date().toISOString(), tax); changed += r.updated; added += r.added; }
    out.reingest = { ms: performance.now() - t, changed, added };
    // Live scan figures come from the per-source measurements recorded during each real scan.
    const runs = db.prepare('SELECT scan_id, SUM(requests) requests, SUM(bytes) bytes FROM source_runs GROUP BY scan_id').all();
    const scans = db.prepare("SELECT id, summary FROM scans WHERE finished_at IS NOT NULL AND trigger IN ('cli', 'manual', 'schedule') ORDER BY id DESC LIMIT 5").all()
      .map((s) => { const sum = JSON.parse(s.summary || '{}'); const r = runs.find((x) => x.scan_id === s.id); return { ...sum, requests: r?.requests, bytes: r?.bytes }; }).filter((s) => s.durationMs);
    out.notes = [
      `Real data: ${db.prepare('SELECT COUNT(*) n FROM jobs').get().n} postings stored (${rows.length} open), ${db.prepare('SELECT COUNT(*) n FROM job_versions').get().n} versions, ${db.prepare('SELECT COUNT(*) n FROM posting_events').get().n} history events.`,
      ...scans.slice(0, 3).map((s) => `Recorded live scan: ${(s.durationMs / 1000).toFixed(1)} s for ${s.results.length} sources, concurrency ${s.concurrency}, ${s.results.reduce((a, r) => a + (r.fetched || 0), 0).toLocaleString()} postings fetched, ${s.requests ?? 'n/a'} HTTP requests, ${s.bytes ? (s.bytes / 1e6).toFixed(1) + ' MB response text' : 'response size not recorded'}.`),
    ];
  }
  sample();
  out.postings = db.prepare("SELECT COUNT(*) n FROM jobs WHERE status = 'open'").get().n;

  db.exec('DELETE FROM analysis');
  an.resetMemo();
  const cold = time(() => an.listJobs(ALL));
  out.analysisCold = { ms: cold.ms, perPostingMs: cold.ms / Math.max(1, cold.v.computed), computed: cold.v.computed };
  log(`cold analysis ${fmtMs(cold.ms)} (${cold.v.computed} computed)`); sample();
  out.listAfterRestart = rep(3, () => { an.resetMemo(); return an.listJobs(ALL); });
  out.listWarm = rep(7, () => an.listJobs(ALL));
  const def = rep(7, () => an.listJobs({}));
  out.listDefault = { medianMs: def.medianMs, count: def.v.total };
  const s = rep(5, () => an.listJobs({ ...ALL, q: 'python' }));
  out.search = { medianMs: s.medianMs, count: s.v.total };
  const ids = db.prepare("SELECT id FROM jobs WHERE status = 'open' ORDER BY id LIMIT 25").all().map((r) => r.id);
  out.detail = rep(ids.length, (() => { let i = 0; return () => an.jobDetail(ids[i++ % ids.length]); })());
  for (const k of ['listAfterRestart', 'listWarm', 'detail']) delete out[k].v;
  sample();
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  out.dbBytes = fs.statSync(path.join(dir, 'finder.sqlite')).size;
  out.rssMB = rss;
  process.stdout.write(JSON.stringify(out) + '\n');
}
