// Local resume library: versions, tags, per role/industry defaults, recommendation, tailored copies.
// Source files are never modified. Files live in DATA_DIR/resumes.
import fs from 'node:fs';
import path from 'node:path';
import { getDb, now, parseJson } from './db.js';
import { RESUME_DIR, getTaxonomy, bumpStamp } from './config.js';
import { extractText } from './extract.js';
import { findSkills } from './match/difficulty.js';

export const RESUME_TAGS = ['fde', 'swe', 'data', 'defense', 'finance', 'general'];
const ALLOWED = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', txt: 'text/plain', md: 'text/markdown' };
export const MAX_RESUME_BYTES = 10 * 1024 * 1024;

const CATEGORY_TAGS = { fde: ['fde'], swe: ['swe'], data: ['data'], quant: ['finance', 'data'], systems: ['defense', 'swe'], finops: ['finance'], other: ['general'] };

export function toResume(r) {
  if (!r) return null;
  const extracted = parseJson(r.extracted_skills, []);
  const extra = parseJson(r.extra_skills, []);
  return {
    id: r.id, name: r.name, filename: r.filename, mime: r.mime, size: r.size, uploadedAt: r.uploaded_at,
    tags: parseJson(r.tags, []), extractedSkills: extracted, extraSkills: extra, skills: [...new Set([...extracted, ...extra])],
    notes: r.notes, parseNote: r.parse_note, parentId: r.parent_id, textLength: (r.text || '').length,
  };
}

export function listResumes() {
  return getDb().prepare('SELECT * FROM resumes ORDER BY uploaded_at DESC').all().map(toResume);
}
export function getResume(id) {
  return toResume(getDb().prepare('SELECT * FROM resumes WHERE id = ?').get(id));
}
export function resumeFilePath(id) {
  const r = getDb().prepare('SELECT stored_name, filename, mime FROM resumes WHERE id = ?').get(id);
  if (!r) return null;
  return { file: path.join(RESUME_DIR, r.stored_name), filename: r.filename, mime: r.mime };
}

export function addResume({ buffer, filename, name, tags = [], parentId = null, notes = '' }) {
  const ext = (filename.split('.').pop() || '').toLowerCase();
  if (!ALLOWED[ext]) throw new Error('Upload a PDF, DOCX, TXT or MD file.');
  if (buffer.length > MAX_RESUME_BYTES) throw new Error('Resume is larger than 10 MB.');
  const { text, note } = extractText(buffer, filename);
  const skills = findSkills(text, getTaxonomy()).map((s) => s.skill);
  const safe = filename.replace(/[^\w.\-]+/g, '_').slice(-80);
  const db = getDb();
  const info = db.prepare(`INSERT INTO resumes (name, filename, stored_name, mime, size, uploaded_at, tags, text, extracted_skills, notes, parent_id, parse_note)
    VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(name || filename.replace(/\.[^.]+$/, ''), filename, ALLOWED[ext], buffer.length, now(), JSON.stringify(cleanTags(tags)), text, JSON.stringify(skills), notes, parentId, note);
  const id = Number(info.lastInsertRowid);
  const stored = `${id}-${safe}`;
  fs.writeFileSync(path.join(RESUME_DIR, stored), buffer);
  db.prepare('UPDATE resumes SET stored_name = ? WHERE id = ?').run(stored, id);
  bumpStamp();
  return getResume(id);
}

export function updateResume(id, { name, tags, extraSkills, notes }) {
  const r = getResume(id);
  if (!r) throw new Error('Resume not found');
  getDb().prepare('UPDATE resumes SET name = ?, tags = ?, extra_skills = ?, notes = ? WHERE id = ?')
    .run(name ?? r.name, JSON.stringify(cleanTags(tags ?? r.tags)), JSON.stringify(extraSkills ?? r.extraSkills), notes ?? r.notes, id);
  bumpStamp();
  return getResume(id);
}

export function deleteResume(id) {
  const f = resumeFilePath(id);
  const db = getDb();
  db.prepare('UPDATE tracker SET resume_id = NULL WHERE resume_id = ?').run(id);
  db.prepare('DELETE FROM resume_defaults WHERE resume_id = ?').run(id);
  db.prepare('DELETE FROM resumes WHERE id = ?').run(id);
  if (f && fs.existsSync(f.file)) fs.unlinkSync(f.file);
  bumpStamp();
}

// Tailored copy: duplicates the file byte-for-byte as a new version with the reviewed checklist
// as notes. The original stays untouched; the user edits the copy in their own editor and re-uploads.
export function createTailoredCopy(id, { name, tags, checklist = [] }) {
  const f = resumeFilePath(id);
  const r = getResume(id);
  if (!f || !r) throw new Error('Resume not found');
  const buffer = fs.readFileSync(f.file);
  const notes = ['Tailoring checklist (reviewed and accepted by you):', ...checklist.map((c) => `- ${c}`)].join('\n');
  return addResume({ buffer, filename: r.filename, name: name || `${r.name} (tailored)`, tags: tags || r.tags, parentId: id, notes });
}

export function getDefaults() {
  return getDb().prepare('SELECT * FROM resume_defaults').all();
}
export function setDefault(roleCategory, industry, resumeId) {
  const db = getDb();
  if (!resumeId) db.prepare('DELETE FROM resume_defaults WHERE role_category = ? AND industry = ?').run(roleCategory, industry);
  else db.prepare(`INSERT INTO resume_defaults (role_category, industry, resume_id) VALUES (?, ?, ?)
    ON CONFLICT(role_category, industry) DO UPDATE SET resume_id = excluded.resume_id`).run(roleCategory, industry, resumeId);
  bumpStamp();
}

/**
 * Pick the resume for a job: per-job override > role/industry default > best tag/skill match.
 * Returns { resume, reason, source } or { resume: null } when the library is empty.
 */
export function recommendResume({ cls, jobSkills, resumes, defaults, overrideId }) {
  if (!resumes.length) return { resume: null, reason: 'No resumes uploaded yet.', source: 'none', alternatives: [] };
  const byId = new Map(resumes.map((r) => [r.id, r]));
  const scored = rankResumes(cls, jobSkills, resumes);
  const alternatives = scored.slice(0, 3).map((s) => ({ id: s.resume.id, name: s.resume.name, score: s.score, reason: s.reason }));
  if (overrideId && byId.has(overrideId)) return { resume: byId.get(overrideId), reason: 'You chose this resume for this job.', source: 'override', alternatives };
  const combos = [];
  for (const ind of cls.industries) combos.push([cls.primary, ind]);
  combos.push([cls.primary, '*']);
  for (const ind of cls.industries) combos.push(['*', ind]);
  combos.push(['*', '*']);
  for (const [c, i] of combos) {
    const d = defaults.find((x) => x.role_category === c && x.industry === i);
    if (d && byId.has(d.resume_id)) {
      return { resume: byId.get(d.resume_id), reason: `Your default for ${c === '*' ? 'any role' : c.toUpperCase()} + ${i === '*' ? 'any industry' : i}.`, source: 'default', alternatives };
    }
  }
  return { resume: scored[0].resume, reason: scored[0].reason, source: 'recommended', alternatives };
}

export function rankResumes(cls, jobSkills, resumes) {
  const wantTags = new Set([...(CATEGORY_TAGS[cls.primary] || []), ...cls.industries]);
  const skillNames = new Set(jobSkills.map((s) => s.skill || s));
  return resumes
    .map((r) => {
      const tagHits = r.tags.filter((t) => wantTags.has(t));
      const skillHits = r.skills.filter((s) => skillNames.has(s));
      const score = tagHits.length * 3 + (r.tags.includes('general') ? 1 : 0) + skillHits.length * 0.5 + (r.parentId ? 0.2 : 0);
      const parts = [];
      if (tagHits.length) parts.push(`tagged ${tagHits.join(', ')}`);
      if (skillHits.length) parts.push(`shows ${skillHits.slice(0, 4).join(', ')} from this posting`);
      if (!parts.length) parts.push(r.tags.includes('general') ? 'general-purpose version' : 'closest available version');
      return { resume: r, score, reason: `Recommended: ${parts.join('; ')}.` };
    })
    .sort((a, b) => b.score - a.score || (b.resume.uploadedAt > a.resume.uploadedAt ? 1 : -1));
}

const cleanTags = (tags) => [...new Set((tags || []).map((t) => String(t).toLowerCase().trim()).filter(Boolean))];
