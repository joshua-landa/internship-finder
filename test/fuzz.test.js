// Résumé parser robustness: seeded corruptions of the fixture files (byte flips, truncation,
// spliced garbage) must either extract text or fail with an ordinary Error, quickly. Uploads are
// untrusted input, so a crash, hang or non-Error throw here would be a bug.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractText } from '../src/extract.js';
import { mulberry32 } from '../src/evaluation.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'resumes');
const FILES = ['single-column.pdf', 'two-column.pdf', 'classic-type1.pdf', 'scanned-image-only.pdf', 'word-table.docx'];

function mutate(buf, r) {
  const b = Buffer.from(buf);
  const kind = Math.floor(r() * 4);
  if (kind === 0) for (let i = 0; i < 1 + Math.floor(r() * 40); i++) b[Math.floor(r() * b.length)] = Math.floor(r() * 256);
  if (kind === 1) return b.subarray(0, Math.floor(r() * b.length));
  if (kind === 2) { const at = Math.floor(r() * b.length); return Buffer.concat([b.subarray(0, at), Buffer.from(Array.from({ length: 64 + Math.floor(r() * 512) }, () => Math.floor(r() * 256))), b.subarray(at)]); }
  if (kind === 3) { const s = Math.floor(r() * b.length), l = Math.floor(r() * 2000); b.copy(b, Math.floor(r() * b.length), s, Math.min(b.length, s + l)); }
  return b;
}

for (const f of FILES) {
  test(`fuzz: 150 corrupted variants of ${f} never crash or hang`, () => {
    const orig = fs.readFileSync(path.join(DIR, f));
    const r = mulberry32(f.length * 7919);
    let ok = 0, failed = 0, worst = 0;
    for (let i = 0; i < 150; i++) {
      const input = mutate(orig, r);
      const t = performance.now();
      try {
        const out = extractText(input, f);
        assert.equal(typeof (out.text ?? out), 'string');
        ok++;
      } catch (e) {
        assert.ok(e instanceof Error, `iteration ${i}: threw a non-Error`);
        assert.ok(!(e instanceof RangeError && /call stack/.test(e.message)), `iteration ${i}: stack overflow`);
        failed++;
      }
      worst = Math.max(worst, performance.now() - t);
    }
    assert.ok(worst < 2000, `slowest variant took ${Math.round(worst)} ms`);
    assert.equal(ok + failed, 150);
  });
}

test('decompression bombs are refused instead of exhausting memory', async () => {
  const zlib = await import('node:zlib');
  // A DOCX whose document.xml inflates to 200 MB from a few hundred KB.
  const bomb = zlib.deflateRawSync(Buffer.alloc(200 * 1024 * 1024, 0x20));
  const name = Buffer.from('word/document.xml');
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(bomb.length, 18); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(bomb.length, 20); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
  const cdStart = 30 + name.length + bomb.length;
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(46 + name.length, 12); eocd.writeUInt32LE(cdStart, 16);
  const docx = Buffer.concat([local, name, bomb, central, name, eocd]);
  const before = process.memoryUsage().rss;
  const out = extractText(docx, 'bomb.docx');
  assert.equal(out.text, '');
  assert.match(out.note, /too large|failed/i);
  assert.ok(process.memoryUsage().rss - before < 150 * 1024 * 1024, 'did not inflate the whole bomb');
});
