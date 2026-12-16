// Paths, environment, and the user-editable JSON config (profile, sources, taxonomy).
// Nothing here hardcodes personal data; defaults come from config/*.sample.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

loadDotEnv(path.join(ROOT, '.env'));

export const DEMO = process.env.DEMO_MODE === '1' || process.argv.includes('--demo');
export const HOST = process.env.HOST || '127.0.0.1';
export const PORT = Number((process.argv.find((a) => a.startsWith('--port=')) || '').slice(7) || process.env.PORT || (DEMO ? 4318 : 4317));
const argDir = (process.argv.find((a) => a.startsWith('--data-dir=')) || '').slice('--data-dir='.length);
export const DATA_DIR = path.resolve(argDir || process.env.DATA_DIR || path.join(ROOT, DEMO ? 'data-demo' : 'data'));
export const RESUME_DIR = path.join(DATA_DIR, 'resumes');
export const DB_PATH = path.join(DATA_DIR, 'finder.sqlite');
export const PROFILE_PATH = path.join(DATA_DIR, 'profile.json');
export const SOURCES_PATH = path.join(DATA_DIR, 'sources.json');
export const TAXONOMY_PATH = path.join(ROOT, 'config', 'taxonomy.json');
export const USER_AGENT = process.env.SCAN_USER_AGENT || 'internship-finder/0.1 (personal, non-commercial job search)';

fs.mkdirSync(RESUME_DIR, { recursive: true });

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

function readJson(file, fallbackFile) {
  if (!fs.existsSync(file)) {
    const seed = fs.readFileSync(fallbackFile, 'utf8');
    fs.writeFileSync(file, seed);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

let taxonomyCache = null;
export function getTaxonomy() {
  if (!taxonomyCache) taxonomyCache = JSON.parse(fs.readFileSync(TAXONOMY_PATH, 'utf8'));
  return taxonomyCache;
}
export function saveTaxonomy(t) {
  writeJson(TAXONOMY_PATH, t);
  taxonomyCache = t;
  bumpStamp();
}

// A stamp that changes whenever anything affecting analysis changes (profile, taxonomy, resumes).
let stamp = Date.now();
export const analysisStamp = () => stamp;
export const bumpStamp = () => { stamp = Date.now() + Math.random(); };

const profileSample = path.join(ROOT, 'config', DEMO ? 'profile.demo.json' : 'profile.sample.json');
const sourcesSample = path.join(ROOT, 'config', DEMO ? 'sources.demo.json' : 'sources.sample.json');

export function getProfile() {
  const p = readJson(PROFILE_PATH, profileSample);
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'profile.sample.json'), 'utf8'));
  return deepDefaults(p, base);
}
export function saveProfile(p) {
  delete p._note;
  writeJson(PROFILE_PATH, p);
  bumpStamp();
}

export function getSourcesConfig() {
  const cfg = readJson(SOURCES_PATH, sourcesSample);
  return mergeSampleSources(cfg, JSON.parse(fs.readFileSync(sourcesSample, 'utf8')), (c) => writeJson(SOURCES_PATH, c));
}

// Sources added to the sample after the user's copy was made are merged in exactly once.
// knownSampleIds remembers what was offered, so a source the user deleted is not re-added.
export function mergeSampleSources(cfg, sample, save) {
  const known = new Set(cfg.knownSampleIds || cfg.sources.map((s) => s.id));
  const have = new Set(cfg.sources.map((s) => s.id));
  let changed = !cfg.knownSampleIds;
  for (const s of sample.sources) {
    if (!known.has(s.id) && !have.has(s.id)) { cfg.sources.push(structuredClone(s)); changed = true; }
    if (!known.has(s.id)) { known.add(s.id); changed = true; }
  }
  for (const k of ['concurrency']) if (cfg[k] === undefined && sample[k] !== undefined) { cfg[k] = sample[k]; changed = true; }
  cfg.knownSampleIds = [...known];
  if (changed && save) save(cfg);
  return cfg;
}
export function saveSourcesConfig(cfg) {
  writeJson(SOURCES_PATH, cfg);
}

function deepDefaults(obj, defaults) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = { ...obj };
  for (const [k, v] of Object.entries(defaults)) {
    if (k === '_note') continue;
    if (!(k in out)) out[k] = structuredClone(v);
    else if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object') out[k] = deepDefaults(out[k], v);
  }
  return out;
}
