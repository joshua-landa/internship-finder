// Run one scan from the command line and print a summary (useful for Task Scheduler too).
import { runScan } from '../src/scan.js';
import { listJobs } from '../src/analyze.js';

const r = await runScan({ trigger: 'cli' });
for (const x of r.results) {
  console.log(x.ok ? `ok   ${x.sourceId.padEnd(18)} fetched ${String(x.fetched).padStart(4)}  internships ${String(x.kept).padStart(3)}  new ${x.added}  merged ${x.merged}  closed ${x.closed}` : `FAIL ${x.sourceId.padEnd(18)} ${x.error}`);
}
const all = listJobs({ difficulty: [], hideIneligible: false, includeOther: true, myCountries: false });
const count = (k) => all.jobs.reduce((m, j) => ((m[k(j)] = (m[k(j)] || 0) + 1), m), {});
console.log('\nOpen internships:', all.total);
console.log('By category:', count((j) => j.category));
console.log('By difficulty:', count((j) => j.difficulty.label));
console.log('By eligibility:', count((j) => j.eligibility.label));
console.log('\nTop 10 by score:');
for (const j of all.jobs.slice(0, 10)) console.log(`${String(j.score.total).padStart(5)}  ${j.categoryLabel.padEnd(20)} ${j.difficulty.label.padEnd(17)} ${j.eligibility.label.padEnd(15)} ${j.company} — ${j.title} (${j.location})`);
