// The normalized job model every adapter must produce.
import crypto from 'node:crypto';
import { norm, normTitle, isoOrNull } from './util.js';

/**
 * @typedef {Object} NormalizedJob
 * @property {string} externalId   Stable id within its source
 * @property {string} company
 * @property {string} title
 * @property {string} location     Human-readable, may list several
 * @property {'remote'|'hybrid'|'onsite'|'unknown'} remote
 * @property {string} employmentType  intern | co-op | full-time | part-time | unknown (as stated by source)
 * @property {string} department
 * @property {string} description  Plain text (headings and bullets preserved as lines)
 * @property {string|null} postedAt
 * @property {string|null} updatedAt
 * @property {string|null} closeDate
 * @property {string} pay
 * @property {string} postingUrl   Canonical original posting on the employer's board
 * @property {string} applyUrl     Official application page
 * @property {string} requisitionId
 */

export function makeJob(fields) {
  const j = {
    externalId: String(fields.externalId ?? ''),
    company: (fields.company || '').trim(),
    title: (fields.title || '').trim(),
    location: (fields.location || '').trim(),
    remote: fields.remote || inferRemote(fields.location, fields.description),
    employmentType: fields.employmentType || '',
    department: fields.department || '',
    description: fields.description || '',
    postedAt: isoOrNull(fields.postedAt),
    updatedAt: isoOrNull(fields.updatedAt),
    closeDate: isoOrNull(fields.closeDate),
    pay: fields.pay || '',
    postingUrl: fields.postingUrl || '',
    applyUrl: fields.applyUrl || fields.postingUrl || '',
    requisitionId: fields.requisitionId ? String(fields.requisitionId) : '',
  };
  if (!j.externalId || !j.title || !j.company) throw new Error('job missing externalId/title/company');
  return j;
}

export function inferRemote(location = '', description = '') {
  const l = String(location).toLowerCase();
  if (/\bremote\b/.test(l)) return /hybrid/.test(l) ? 'hybrid' : 'remote';
  if (/\bhybrid\b/.test(l)) return 'hybrid';
  const d = String(description).toLowerCase().slice(0, 4000);
  if (/\b(this (role|position) is (fully )?remote|remote[- ]first|work from anywhere)\b/.test(d)) return 'remote';
  if (/\bhybrid\b/.test(d)) return 'hybrid';
  if (/\b(on-?site|in[- ]office|in person)\b/.test(d)) return 'onsite';
  return l ? 'onsite' : 'unknown';
}

export function canonicalUrl(u = '') {
  try {
    const url = new URL(u);
    url.hash = '';
    for (const k of [...url.searchParams.keys()]) if (/^(utm_|gh_src|source|lever-source|ref)/i.test(k)) url.searchParams.delete(k);
    return (url.host + url.pathname).replace(/\/+$/, '').toLowerCase();
  } catch {
    return String(u).toLowerCase();
  }
}

export function dedupeKey(job) {
  return [norm(job.company), normTitle(job.title), norm(job.location).split(' ').slice(0, 4).join(' ')].join('|');
}

export function contentHash(job) {
  return crypto.createHash('sha1').update([job.title, job.location, job.description, job.closeDate, job.pay].join('\u0001')).digest('hex');
}

export function isInternshipLike(job, taxonomy) {
  const hay = norm(`${job.title} ${job.employmentType}`);
  return taxonomy.internshipMarkers.some((m) => new RegExp(`(^| )${norm(m)}s?( |$)`).test(hay));
}

// Rebuild a NormalizedJob from a stored row (used when a source says a posting is unchanged).
export function rowToJob(r) {
  return makeJob({
    externalId: r.external_id, company: r.company, title: r.title, location: r.location, remote: r.remote, employmentType: r.employment_type,
    department: r.department, description: r.description, postedAt: r.posted_at, updatedAt: r.updated_at, closeDate: r.close_date, pay: r.pay,
    postingUrl: r.posting_url, applyUrl: r.apply_url, requisitionId: r.requisition_id,
  });
}
