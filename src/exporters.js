// CSV export and a full local backup (.zip) of personal data.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { getDb } from './db.js';
import { DATA_DIR, RESUME_DIR, PROFILE_PATH, SOURCES_PATH } from './config.js';

export function toCsv(rows, columns) {
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    let s = Array.isArray(v) ? v.join('; ') : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // avoid spreadsheet formula injection
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = columns.map((c) => esc(c.label)).join(',');
  return '﻿' + [head, ...rows.map((r) => columns.map((c) => esc(typeof c.get === 'function' ? c.get(r) : r[c.get])).join(','))].join('\r\n') + '\r\n';
}

export const JOB_COLUMNS = [
  { label: 'Score', get: (j) => j.score.total },
  { label: 'Title', get: 'title' },
  { label: 'Company', get: 'company' },
  { label: 'Location', get: 'location' },
  { label: 'Remote', get: 'remote' },
  { label: 'Category', get: 'categoryLabel' },
  { label: 'Industries', get: 'industries' },
  { label: 'Eligibility', get: (j) => j.eligibility.label },
  { label: 'Eligibility reason', get: (j) => j.eligibility.reason },
  { label: 'Missing profile facts', get: (j) => j.eligibility.missingProfile },
  { label: 'Difficulty', get: (j) => j.difficulty.label },
  { label: 'Difficulty reason', get: (j) => j.difficulty.explanation },
  { label: 'Skill gaps', get: (j) => j.skillGaps.map((s) => `${s.skill} (${s.status})`) },
  { label: 'Posted', get: 'postedAt' },
  { label: 'Closes', get: 'closeDate' },
  { label: 'Pay', get: 'pay' },
  { label: 'Tracker status', get: (j) => j.tracker?.status || '' },
  { label: 'Resume', get: (j) => j.resume.name || '' },
  { label: 'Source', get: 'sourceId' },
  { label: 'Fetched', get: 'fetchedAt' },
  { label: 'Posting status', get: 'status' },
  { label: 'Posting URL', get: 'postingUrl' },
  { label: 'Apply URL', get: 'applyUrl' },
];

export const TRACKER_COLUMNS = [
  { label: 'Status', get: 'status' },
  { label: 'Applied date', get: 'applied_date' },
  { label: 'Title', get: 'title' },
  { label: 'Company', get: 'company' },
  { label: 'Location', get: 'location' },
  { label: 'Resume', get: (r) => (r.resume_name ? `${r.resume_name} (${r.resume_filename})` : '') },
  { label: 'Notes', get: 'notes' },
  { label: 'Posting status', get: 'job_status' },
  { label: 'Closes', get: 'close_date' },
  { label: 'Updated', get: 'updated_at' },
  { label: 'Posting URL', get: 'posting_url' },
  { label: 'Apply URL', get: 'apply_url' },
];

// ---- Backup zip (stored + deflated entries, no dependencies) ----------------
export function backupZip() {
  const tmp = path.join(os.tmpdir(), `finder-backup-${Date.now()}.sqlite`);
  getDb().exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  const files = [{ name: 'finder.sqlite', data: fs.readFileSync(tmp) }];
  fs.unlinkSync(tmp);
  for (const p of [PROFILE_PATH, SOURCES_PATH]) if (fs.existsSync(p)) files.push({ name: path.basename(p), data: fs.readFileSync(p) });
  for (const f of fs.readdirSync(RESUME_DIR)) files.push({ name: `resumes/${f}`, data: fs.readFileSync(path.join(RESUME_DIR, f)) });
  files.push({ name: 'README.txt', data: Buffer.from(`Internship finder backup from ${DATA_DIR}\nRestore: stop the app, unzip these files into your data folder, start the app.\nContains personal data. Do not publish.\n`) });
  return makeZip(files);
}

export function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  const d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const deflated = zlib.deflateRawSync(f.data);
    const useDeflate = deflated.length < f.data.length;
    const body = useDeflate ? deflated : f.data;
    const crc = zlib.crc32(f.data) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(useDeflate ? 8 : 0, 8);
    lh.writeUInt16LE(dosTime, 10); lh.writeUInt16LE(dosDate, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, name, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(useDeflate ? 8 : 0, 10);
    ch.writeUInt16LE(dosTime, 12); ch.writeUInt16LE(dosDate, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(f.data.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const cdSize = centrals.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}
