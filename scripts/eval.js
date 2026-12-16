// Evaluation workflow from the command line.
//   node scripts/eval.js create eval 100 [seed]   draw the held-out set (once; it is frozen)
//   node scripts/eval.js create tune 50 [seed]    draw the separate tuning set
//   node scripts/eval.js status                   sizes, labels so far, composition
//   node scripts/eval.js report [eval|tune]       metrics against your labels (markdown)
// Labeling itself happens in the app's Evaluate tab.
import { createSet, setsOverview, metrics, reportMarkdown } from '../src/evaluation.js';
import { getDb } from '../src/db.js';

const [cmd, a, b, c] = process.argv.slice(2);
if (cmd === 'create') {
  const r = createSet(a, Number(b) || (a === 'tune' ? 50 : 100), c ? Number(c) : undefined);
  console.log(`Created ${r.set} set: ${r.size} postings from a pool of ${r.poolSize} open postings, seed ${r.seed}`);
  console.log('Per source:', r.strata);
} else if (cmd === 'status') {
  console.log(JSON.stringify(setsOverview().sets, null, 2));
  for (const s of getDb().prepare('SELECT set_name, company, COUNT(*) n FROM eval_samples GROUP BY set_name, company ORDER BY set_name, n DESC').all()) console.log(`${s.set_name.padEnd(5)} ${String(s.n).padStart(3)}  ${s.company}`);
} else if (cmd === 'report') {
  process.stdout.write(reportMarkdown(metrics(a || 'eval')));
} else {
  console.log('Usage: node scripts/eval.js create <eval|tune> <size> [seed] | status | report [eval|tune]');
  process.exit(1);
}
