// Fails if anything personal is tracked by git: the data folders, databases, uploaded résumés,
// backups, or a real-looking e-mail address / phone number outside the fictional fixtures.
// Runs in CI and before you push:  node scripts/check-privacy.js
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const problems = [];
const BLOCKED_PATHS = [/^data\//, /^data-sandbox\//, /^backups\//, /\.sqlite(-wal|-shm)?$/, /^data-demo\/.*\.sqlite/, /(^|\/)profile\.json$/, /(^|\/)sources\.json$/];
for (const f of files) if (BLOCKED_PATHS.some((rx) => rx.test(f))) problems.push(`${f}: personal data folder or database is tracked`);

// Fixture and demo content is fictional and uses example domains; anything else is suspicious.
const ALLOWED_EMAIL = /@(example\.(com|org|net|edu)|test\.invalid|synthetic\.invalid|users\.noreply\.github\.com|anthropic\.com)$/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g;
const TEXT = /\.(js|json|md|html|css|txt|yml|yaml)$/i;
for (const f of files.filter((x) => TEXT.test(x) && !x.startsWith('test/fixtures/providers/'))) {
  const s = fs.readFileSync(f, 'utf8');
  for (const m of s.match(EMAIL) || []) if (!ALLOWED_EMAIL.test(m) && !/^[\w.-]+@\d/.test(m)) problems.push(`${f}: e-mail address ${m}`);
  for (const m of s.match(PHONE) || []) if (!/555[ .-]?\d{4}|555\)/.test(m) && !/\b0{3}\b/.test(m)) problems.push(`${f}: phone-like number ${m}`);
}
if (problems.length) { console.error('Privacy check failed:\n' + problems.map((p) => '  ' + p).join('\n')); process.exit(1); }
console.log(`Privacy check passed (${files.length} tracked files).`);
