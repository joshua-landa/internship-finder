// Application tracker and the guided, user-confirmed application flow.
// Nothing is ever submitted by this app: it prepares a review screen, opens the employer's
// official page, and records "Applied" only after the user explicitly confirms they submitted.
import { getDb, now, parseJson } from './db.js';
import { getProfile, bumpStamp } from './config.js';
import { jobDetail } from './analyze.js';
import { getResume } from './resumes.js';
import { activeProfileId } from './profiles.js';

export const TRACKER_STATUSES = ['Interested', 'Applied', 'Interviewing', 'Rejected', 'Offer', 'Dismissed'];

// Every row belongs to the active profile: saving, applying or dismissing is per person.
export function setTracker(jobId, patch) {
  const db = getDb();
  const pid = activeProfileId();
  if (!db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(jobId)) throw new Error('Job not found');
  const cur = db.prepare('SELECT * FROM tracker WHERE job_id = ? AND profile_id = ?').get(jobId, pid) || {};
  if (patch.status && !TRACKER_STATUSES.includes(patch.status)) throw new Error('Unknown status');
  if ('resumeId' in patch && patch.resumeId && !getResume(Number(patch.resumeId), pid)) throw new Error('Resume not found');
  const next = {
    status: 'status' in patch ? patch.status || null : cur.status ?? null,
    notes: 'notes' in patch ? String(patch.notes || '') : cur.notes ?? '',
    applied_date: 'appliedDate' in patch ? patch.appliedDate || null : cur.applied_date ?? null,
    resume_id: 'resumeId' in patch ? patch.resumeId || null : cur.resume_id ?? null,
    saved: 'saved' in patch ? (patch.saved ? 1 : 0) : cur.saved ?? 0,
  };
  if (next.status === 'Applied' && !next.applied_date) next.applied_date = now().slice(0, 10);
  db.prepare(`INSERT INTO tracker (profile_id, job_id, status, notes, applied_date, resume_id, saved, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(profile_id, job_id) DO UPDATE SET status = excluded.status, notes = excluded.notes, applied_date = excluded.applied_date, resume_id = excluded.resume_id, saved = excluded.saved, updated_at = excluded.updated_at`)
    .run(pid, jobId, next.status, next.notes, next.applied_date, next.resume_id, next.saved, now());
  if ('status' in patch && patch.status !== cur.status) logEvent(jobId, 'status', { from: cur.status || null, to: next.status });
  if ('saved' in patch && Boolean(patch.saved) !== Boolean(cur.saved)) logEvent(jobId, patch.saved ? 'saved' : 'unsaved');
  if ('resumeId' in patch) bumpStamp();
  return next;
}

export function logEvent(jobId, kind, detail = {}) {
  getDb().prepare('INSERT INTO events (profile_id, job_id, at, kind, detail) VALUES (?, ?, ?, ?, ?)').run(activeProfileId(), jobId, now(), kind, JSON.stringify(detail));
}

export function jobEvents(jobId) {
  return getDb().prepare('SELECT * FROM events WHERE job_id = ? AND profile_id = ? ORDER BY id DESC').all(jobId, activeProfileId()).map((e) => ({ ...e, detail: parseJson(e.detail, {}) }));
}

export function trackerRows() {
  return getDb().prepare(`SELECT t.job_id, t.status, t.notes, t.applied_date, t.resume_id, t.prepared, t.updated_at, t.saved, j.title, j.company, j.location, j.posting_url, j.apply_url, j.status AS job_status, j.close_date, r.name AS resume_name, r.filename AS resume_filename
    FROM tracker t JOIN jobs j ON j.id = t.job_id LEFT JOIN resumes r ON r.id = t.resume_id AND r.profile_id = t.profile_id
    WHERE t.status IS NOT NULL AND t.profile_id = ? ORDER BY t.updated_at DESC`).all(activeProfileId());
}

// Build the review screen payload. Answers come only from the user's own profile and saved answers.
export function prepareApplication(jobId, resumeId) {
  const job = jobDetail(jobId);
  if (!job) throw new Error('Job not found');
  const profile = getProfile();
  const resume = resumeId ? getResume(resumeId) : job.resume.id ? getResume(job.resume.id) : null;
  const fill = (s) => String(s || '').replaceAll('{company}', job.company).replaceAll('{role}', job.title);
  const yn = (v) => (v === true ? 'Yes' : v === false ? 'No' : null);
  const fields = [
    ['Full name', profile.name],
    ['Email', profile.email],
    ['School', profile.school],
    ['Major', profile.major],
    ['Degree level', profile.degreeLevel],
    ['Expected graduation', profile.expectedGraduation],
    ['LinkedIn', profile.links?.linkedin],
    ['GitHub', profile.links?.github],
    ['Portfolio', profile.links?.portfolio],
    ['Authorized to work in the U.S.?', yn(profile.workAuthorizedUS)],
    ['Will you require visa sponsorship?', yn(profile.needsSponsorship)],
  ].map(([label, value]) => ({ label, value: value || '', missing: !value, sensitive: /sponsorship|authorized/i.test(label) }));
  const answers = (profile.application?.savedAnswers || []).filter((a) => a.question).map((a) => ({ question: fill(a.question), answer: fill(a.answer), missing: !a.answer }));
  return {
    job: { id: job.id, title: job.title, company: job.company, location: job.location, applyUrl: job.applyUrl, postingUrl: job.postingUrl, status: job.status },
    resume: resume ? { id: resume.id, name: resume.name, filename: resume.filename, uploadedAt: resume.uploadedAt, tags: resume.tags } : null,
    resumeReason: resumeId ? 'Selected by you for this application.' : job.resume.reason,
    fields,
    answers,
    eligibility: job.eligibility,
    storeSensitiveAnswers: Boolean(profile.application?.storeSensitiveAnswers),
    integration: 'none',
    note: 'This app never submits applications. Review everything, open the official page, attach the resume, and submit there yourself.',
  };
}

export function recordOpened(jobId, resumeId) {
  logEvent(jobId, 'opened-application', { resumeId });
  const cur = getDb().prepare('SELECT status FROM tracker WHERE job_id = ? AND profile_id = ?').get(jobId, activeProfileId());
  if (!cur?.status) setTracker(jobId, { status: 'Interested', resumeId: resumeId || null });
}

// Called only from the explicit per-application "I submitted it" confirmation.
export function confirmSubmitted(jobId, { resumeId, confirmed, reviewed, answers }) {
  if (confirmed !== true || reviewed !== true) throw new Error('Explicit confirmation is required.');
  const job = jobDetail(jobId);
  if (!job) throw new Error('Job not found');
  const resume = resumeId ? getResume(resumeId) : null;
  const store = Boolean(getProfile().application?.storeSensitiveAnswers);
  setTracker(jobId, { status: 'Applied', appliedDate: now().slice(0, 10), resumeId: resumeId || null });
  getDb().prepare('UPDATE tracker SET prepared = ? WHERE job_id = ? AND profile_id = ?').run(JSON.stringify(store ? { answers } : { answersStored: false }), jobId, activeProfileId());
  logEvent(jobId, 'applied', { company: job.company, title: job.title, resume: resume ? { id: resume.id, name: resume.name, filename: resume.filename } : null, answersStored: store });
  return { ok: true };
}
