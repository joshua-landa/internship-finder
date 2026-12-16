// Records small, trimmed copies of real public job-board API responses for the adapter
// contract tests (test/contract.test.js). Keeps every field the providers send, limits each
// board to a few postings and shortens descriptions. Re-run to detect provider format drift:
//   node scripts/record-fixtures.js && npm test
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', 'test', 'fixtures', 'providers');
const UA = { 'User-Agent': 'internship-finder fixture recorder (personal, non-commercial)' };
const get = async (u) => { const r = await fetch(u, { headers: UA }); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); };
const cut = (s, n = 1500) => (typeof s === 'string' && s.length > n ? s.slice(0, n) : s);
const pickInterns = (arr, title, n = 3) => { const i = arr.filter((x) => /intern/i.test(title(x))); return [...i.slice(0, 2), ...arr.filter((x) => !i.includes(x)).slice(0, n - Math.min(2, i.length))]; };
const save = (name, data) => { fs.writeFileSync(path.join(OUT, name), JSON.stringify(data, null, 1) + '\n'); console.log('wrote', name); };

const recordedAt = new Date().toISOString();
const ghList = await get('https://boards-api.greenhouse.io/v1/boards/figma/jobs');
const ghJobs = pickInterns(ghList.jobs, (j) => j.title);
save('greenhouse-list.json', { recordedAt, source: 'boards-api.greenhouse.io/v1/boards/figma/jobs', jobs: ghJobs, meta: ghList.meta });
const ghDetail = await get(`https://boards-api.greenhouse.io/v1/boards/figma/jobs/${ghJobs[0].id}`);
save('greenhouse-detail.json', { recordedAt, ...ghDetail, content: cut(ghDetail.content, 3000) });
const ghFull = await get('https://boards-api.greenhouse.io/v1/boards/figma/jobs?content=true');
save('greenhouse-content.json', { recordedAt, jobs: ghFull.jobs.filter((j) => ghJobs.some((x) => x.id === j.id)).map((j) => ({ ...j, content: cut(j.content, 3000) })) });
const lever = await get('https://api.lever.co/v0/postings/palantir?mode=json');
save('lever.json', pickInterns(lever, (p) => p.text).map((p) => ({ ...p, description: cut(p.description), descriptionPlain: cut(p.descriptionPlain), additional: cut(p.additional, 500), additionalPlain: cut(p.additionalPlain, 500), lists: (p.lists || []).map((l) => ({ ...l, content: cut(l.content, 800) })), opening: cut(p.opening, 300), openingPlain: cut(p.openingPlain, 300) })));
const ashby = await get('https://api.ashbyhq.com/posting-api/job-board/first-resonance?includeCompensation=true');
save('ashby.json', { ...ashby, recordedAt, jobs: pickInterns(ashby.jobs, (j) => j.title).map((j) => ({ ...j, descriptionHtml: cut(j.descriptionHtml, 3000), descriptionPlain: cut(j.descriptionPlain, 3000) })) });
