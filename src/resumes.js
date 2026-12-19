// Local resume library: versions, tags, per role/industry defaults, recommendation, tailored copies.
// Source files are never modified. Files live in DATA_DIR/resumes.
import fs from 'node:fs';
import path from 'node:path';
import { getDb, now, parseJson } from './db.js';
import { RESUME_DIR, getTaxonomy, bumpStamp } from './config.js';
import { extractText } from './extract.js';
import { findSkills } from './match/difficulty.js';
import { proposeEducation, compareWithProfile } from './education.js';
import { activeProfileId } from './profiles.js';

export const RESUME_TAGS = ['fde', 'swe', 'data', 'ee', 'hardware', 'power', 'controls', 'defense', 'finance', 'manufacturing', 'energy', 'general'];
const ALLOWED = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', txt: 'text/plain', md: 'text/markdown' };
export const MAX_RESUME_BYTES = 10 * 1024 * 1024;

const CATEGORY_TAGS = { fde: ['fde'], swe: ['swe'], data: ['data'], quant: ['finance', 'data'], systems: ['defense', 'swe'], finops: ['finance'], ee: ['ee', 'hardware'], othertech: ['general'], other: ['general'] };

export function toResume(r) {
  if (!r) return null;
  const extracted = parseJson(r.extracted_skills, []);
  const extra = parseJson(r.extra_skills, []);
  const rejected = new Set(parseJson(r.rejected_skills, []));
  return {
    id: r.id, name: r.name, filename: r.filename, mime: r.mime, size: r.size, uploadedAt: r.uploaded_at,
    tags: parseJson(r.tags, []), extractedSkills: extracted, extraSkills: extra, rejectedSkills: [...rejected], skills: [...new Set([...extracted.filter((x) => !rejected.has(x)), ...extra])], reviewedAt: r.reviewed_at || null,
    notes: r.notes, parseNote: r.parse_note, parentId: r.parent_id, textLength: (r.text || '').length,
  };
}

// Every lookup is limited to the active profile: one person's résumés are never visible to another.
export function listResumes(pid = activeProfileId()) {
  return getDb().prepare('SELECT * FROM resumes WHERE profile_id = ? ORDER BY uploaded_at DESC').all(pid).map(toResume);
}
export function getResume(id, pid = activeProfileId()) {
  return toResume(getDb().prepare('SELECT * FROM resumes WHERE id = ? AND profile_id = ?').get(id, pid));
}
export function resumeFilePath(id, pid = activeProfileId()) {
  const r = getDb().prepare('SELECT stored_name, filename, mime FROM resumes WHERE id = ? AND profile_id = ?').get(id, pid);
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
  const info = db.prepare(`INSERT INTO resumes (profile_id, name, filename, stored_name, mime, size, uploaded_at, tags, text, extracted_skills, notes, parent_id, parse_note)
    VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(activeProfileId(), name || filename.replace(/\.[^.]+$/, ''), filename, ALLOWED[ext], buffer.length, now(), JSON.stringify(cleanTags(tags)), text, JSON.stringify(skills), notes, parentId, note);
  const id = Number(info.lastInsertRowid);
  const stored = `${id}-${safe}`;
  fs.writeFileSync(path.join(RESUME_DIR, stored), buffer);
  db.prepare('UPDATE resumes SET stored_name = ? WHERE id = ?').run(stored, id);
  bumpStamp();
  return getResume(id);
}

export function updateResume(id, { name, tags, extraSkills, rejectedSkills, notes, reviewed }) {
  const r = getResume(id);
  if (!r) throw new Error('Resume not found');
  const list = (v, cur) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))] : cur);
  getDb().prepare('UPDATE resumes SET name = ?, tags = ?, extra_skills = ?, rejected_skills = ?, notes = ?, reviewed_at = COALESCE(?, reviewed_at) WHERE id = ? AND profile_id = ?')
    .run(name ?? r.name, JSON.stringify(cleanTags(tags ?? r.tags)), JSON.stringify(list(extraSkills, r.extraSkills)), JSON.stringify(list(rejectedSkills, r.rejectedSkills)),
      notes ?? r.notes, reviewed ? now() : null, id, activeProfileId());
  bumpStamp();
  return getResume(id);
}

// Everything the review screen needs: the extracted text, each detected skill with the line it
// was found on, and education facts proposed from the text (compared with the current profile).
export function resumeReview(id, profile) {
  const row = getDb().prepare('SELECT * FROM resumes WHERE id = ? AND profile_id = ?').get(id, activeProfileId());
  if (!row) return null;
  const r = toResume(row);
  const text = row.text || '';
  const detected = findSkills(text, getTaxonomy()).map((s) => ({ skill: s.skill, quote: s.quote, kept: !r.rejectedSkills.includes(s.skill) }));
  return { resume: r, text, detected, education: compareWithProfile(proposeEducation(text), profile), taxonomySkills: Object.keys(getTaxonomy().skills) };
}

export function deleteResume(id) {
  const pid = activeProfileId();
  const f = resumeFilePath(id, pid);
  if (!f) throw new Error('Resume not found');
  const db = getDb();
  db.prepare('UPDATE tracker SET resume_id = NULL WHERE resume_id = ? AND profile_id = ?').run(id, pid);
  db.prepare('DELETE FROM resume_defaults WHERE resume_id = ? AND profile_id = ?').run(id, pid);
  db.prepare('DELETE FROM resumes WHERE id = ? AND profile_id = ?').run(id, pid);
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

export function getDefaults(pid = activeProfileId()) {
  return getDb().prepare('SELECT role_category, industry, resume_id FROM resume_defaults WHERE profile_id = ?').all(pid);
}
export function setDefault(roleCategory, industry, resumeId) {
  const db = getDb();
  const pid = activeProfileId();
  if (resumeId && !getResume(resumeId, pid)) throw new Error('Resume not found');
  if (!resumeId) db.prepare('DELETE FROM resume_defaults WHERE role_category = ? AND industry = ? AND profile_id = ?').run(roleCategory, industry, pid);
  else db.prepare(`INSERT INTO resume_defaults (profile_id, role_category, industry, resume_id) VALUES (?, ?, ?, ?)
    ON CONFLICT(profile_id, role_category, industry) DO UPDATE SET resume_id = excluded.resume_id`).run(pid, roleCategory, industry, resumeId);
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
