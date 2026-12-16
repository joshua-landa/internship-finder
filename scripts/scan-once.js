// Run one scan from the command line and print a summary. This is what Windows Task Scheduler
// (or cron) should run when you want scans while the app is closed:
//   node scripts/scan-once.js [--concurrency=N] [--only=id1,id2] [--quiet]
// Exit code 1 if every source failed, 2 if another scan is already running.
import { runScan } from '../src/scan.js';
import { listJobs } from '../src/analyze.js';

const arg = (k) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1];
const quiet = process.argv.includes('--quiet');
let r;
try {
  r = await runScan({ trigger: process.env.SCAN_TRIGGER || 'cli', concurrency: arg('concurrency') ? Number(arg('concurrency')) : null, onlySourceIds: arg('only') ? arg('only').split(',') : null });
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
for (const x of r.results) {
  if (quiet && x.ok && !x.warning) continue;
  console.log(x.ok
    ? `ok   ${x.sourceId.padEnd(24)} fetched ${String(x.fetched).padStart(5)}  internships ${String(x.kept).padStart(3)}  new ${String(x.added).padStart(3)}  changed ${String(x.updated).padStart(3)}  unchanged ${String(x.unchanged).padStart(3)}  closed ${x.closed}  reopened ${x.reopened}  ${x.fetchMs}ms fetch / ${x.ingestMs}ms ingest${x.retries ? `  (${x.retries} retries)` : ''}${x.warning ? `\n     WARNING ${x.warning}` : ''}`
    : `FAIL ${x.sourceId.padEnd(24)} ${x.error} (${x.attempts} attempts)`);
}
const sum = (k) => r.results.reduce((a, x) => a + (x[k] || 0), 0);
console.log(`\nScan ${r.scanId}: ${r.results.length} sources (${r.results.filter((x) => !x.ok).length} failed) in ${(r.durationMs / 1000).toFixed(1)}s; fetched ${sum('fetched')}, internships ${sum('kept')}, new ${sum('added')}, changed ${sum('updated')}, unchanged ${sum('unchanged')}, closed ${sum('closed')}, reopened ${sum('reopened')}`);
if (!quiet) {
  const all = listJobs({ difficulty: [], hideIneligible: false, includeOther: true, myCountries: false });
  const count = (k) => all.jobs.reduce((m, j) => ((m[k(j)] = (m[k(j)] || 0) + 1), m), {});
  console.log('\nOpen internships:', all.total);
  console.log('By category:', count((j) => j.category));
  console.log('By difficulty:', count((j) => j.difficulty.label));
  console.log('By eligibility:', count((j) => j.eligibility.label));
}
if (r.results.length && r.results.every((x) => !x.ok)) process.exit(1);
