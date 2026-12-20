// Local user profiles. Each profile has its own preferences, résumés, saved postings, tracker,
// difficulty/match analysis, saved filters and dismissed postings; the posting database and the
// scanner are shared, so nothing is scraped twice.
//
// The active profile is chosen per request (X-Profile header, or ?profile= for plain links) and
// carried through the call stack with AsyncLocalStorage, so library code keeps calling
// getProfile()/listResumes() without threading an id through every function.
//
// A profile is a convenience for sharing one local install, NOT authentication. Anyone who can
// reach the server can switch profiles. The server binds to 127.0.0.1 for that reason; remote
// guests (src/guests.js) are pinned to one profile by their key instead.
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { getDb, now, parseJson } from './db.js';
import { ROOT, DEMO, bumpStamp } from './config.js';

const als = new AsyncLocalStorage();

/** Run fn with `id` as the active profile (server requests, tests, scripts). */
export const withProfile = (id, fn) => als.run(Number(id), fn);

export function activeProfileId() {
  const id = als.getStore();
  if (id) return id;
  return defaultProfileId();
}

export function defaultProfileId() {
  return getDb().prepare('SELECT MIN(id) id FROM profiles').get().id || 1;
}

export function profileExists(id) {
  return Boolean(Number(id) && getDb().prepare('SELECT 1 FROM profiles WHERE id = ?').get(Number(id)));
}

// ---- Profile data ------------------------------------------------------------------
const readConfig = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'config', name), 'utf8'));
let baseCache = null;
const base = () => (baseCache ||= readConfig('profile.sample.json'));
export const TEMPLATES = () => readConfig('profile-templates.json');

export function getProfile(id = activeProfileId()) {
  const row = getDb().prepare('SELECT data FROM profiles WHERE id = ?').get(id);
  const p = row ? parseJson(row.data, {}) : {};
  return deepDefaults(p, base());
}

export function saveProfile(p, id = activeProfileId()) {
  const clean = { ...p };
  delete clean._note;
  const r = getDb().prepare('UPDATE profiles SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(clean), now(), id);
  if (!r.changes) throw new Error('Profile not found');
  bumpStamp();
}

export function listProfiles() {
  const db = getDb();
  return db.prepare('SELECT id, name, data, created_at, updated_at FROM profiles ORDER BY id').all().map((r) => {
    const d = parseJson(r.data, {});
    const count = (sql) => db.prepare(sql).get(r.id).n;
    return {
      id: r.id, name: r.name, major: d.major || '', discipline: d.discipline || null, createdAt: r.created_at, updatedAt: r.updated_at,
      counts: {
        saved: count('SELECT COUNT(*) n FROM tracker WHERE profile_id = ? AND saved = 1'),
        applied: count("SELECT COUNT(*) n FROM tracker WHERE profile_id = ? AND status IN ('Applied','Interviewing','Offer','Rejected')"),
        resumes: count('SELECT COUNT(*) n FROM resumes WHERE profile_id = ?'),
      },
    };
  });
}

const cleanName = (name) => {
  const n = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!n) throw new Error('Profile name is required');
  return n;
};

/** New profile from a template ('cs', 'ee' or 'blank'); never copies another profile's personal data. */
export function createProfile({ name, template = 'blank', major } = {}) {
  const t = TEMPLATES()[template] || TEMPLATES().blank;
  const data = structuredClone(base());
  delete data._note;
  mergeInto(data, structuredClone(t.profile));
  if (major) data.major = String(major).slice(0, 80);
  const at = now();
  const id = Number(getDb().prepare('INSERT INTO profiles (name, data, filters, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(cleanName(name), JSON.stringify(data), JSON.stringify(t.filters || {}), at, at).lastInsertRowid);
  bumpStamp();
  return listProfiles().find((p) => p.id === id);
}

export function renameProfile(id, name) {
  const r = getDb().prepare('UPDATE profiles SET name = ?, updated_at = ? WHERE id = ?').run(cleanName(name), now(), id);
  if (!r.changes) throw new Error('Profile not found');
  return listProfiles().find((p) => p.id === Number(id));
}

/** Deletes a profile and everything that belongs only to it. Résumé files are returned so the caller can remove them. */
export function deleteProfile(id) {
  const db = getDb();
  if (!profileExists(id)) throw new Error('Profile not found');
  if (db.prepare('SELECT COUNT(*) n FROM profiles').get().n <= 1) throw new Error('Keep at least one profile');
  const files = db.prepare('SELECT stored_name FROM resumes WHERE profile_id = ?').all(id).map((r) => r.stored_name);
  db.exec('BEGIN');
  try {
    for (const t of ['tracker', 'resume_defaults', 'saved_views', 'events', 'analysis', 'resumes']) db.prepare(`DELETE FROM ${t} WHERE profile_id = ?`).run(id);
    db.prepare('DELETE FROM profiles WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  bumpStamp();
  return files;
}

// ---- Remembered Discover filters (per profile) ----------------------------------------
export function getSavedFilters(id = activeProfileId()) {
  return parseJson(getDb().prepare('SELECT filters FROM profiles WHERE id = ?').get(id)?.filters, {});
}
export function saveFilters(filters, id = activeProfileId()) {
  const json = JSON.stringify(filters || {});
  if (json.length > 20_000) throw new Error('Filters too large');
  getDb().prepare('UPDATE profiles SET filters = ? WHERE id = ?').run(json, id);
  return getSavedFilters(id);
}

// ---- helpers ----------------------------------------------------------------------------------
export function deepDefaults(obj, defaults) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = { ...obj };
  for (const [k, v] of Object.entries(defaults)) {
    if (k === '_note') continue;
    if (!(k in out)) out[k] = structuredClone(v);
    else if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object') out[k] = deepDefaults(out[k], v);
  }
  return out;
}
function mergeInto(target, src) {
  for (const [k, v] of Object.entries(src || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) mergeInto(target[k], v);
    else target[k] = v;
  }
  return target;
}

export const isDemo = () => DEMO;
