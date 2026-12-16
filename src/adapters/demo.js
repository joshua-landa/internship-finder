// Demo/fixture source: reads fictional postings from demo/sample-postings.json.
// Each posting has a "board" so two demo sources can exercise cross-source dedupe.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.js';
import { makeJob } from '../model.js';

export const type = 'demo';

export async function fetchJobs(source) {
  const file = path.join(ROOT, source.token || 'demo/sample-postings.json');
  const board = source.options?.board || 'main';
  const items = JSON.parse(fs.readFileSync(file, 'utf8')).postings;
  return items.filter((p) => (p.board || 'main') === board).map((p) => makeJob(p));
}
