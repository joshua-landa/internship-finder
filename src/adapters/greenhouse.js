// Greenhouse Job Board API (public, no key): https://developers.greenhouse.io/job-board.html
import { httpGet, htmlToText } from '../util.js';
import { makeJob } from '../model.js';

export const type = 'greenhouse';

export async function fetchJobs(source) {
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(source.token)}/jobs?content=true`;
  const data = await httpGet(url);
  return (data.jobs || []).map((j) => fromGreenhouse(j, source));
}

export function fromGreenhouse(j, source) {
  const meta = Object.fromEntries((j.metadata || []).filter((m) => m && m.name).map((m) => [m.name.toLowerCase(), m.value]));
  const employment = meta['employment type'] || meta['worker sub type'] || meta['job type'] || '';
  return makeJob({
    externalId: j.id,
    company: source.company || j.company_name,
    title: j.title,
    location: j.location?.name || (j.offices || []).map((o) => o.location || o.name).join('; '),
    employmentType: Array.isArray(employment) ? employment.join(', ') : String(employment || ''),
    department: (j.departments || []).map((d) => d.name).join(', '),
    description: htmlToText(j.content || ''),
    postedAt: j.first_published || j.updated_at,
    updatedAt: j.updated_at,
    closeDate: j.application_deadline || null,
    postingUrl: j.absolute_url,
    applyUrl: j.absolute_url,
    requisitionId: j.requisition_id || '',
  });
}

// Single-posting lookup for manually added Greenhouse URLs.
export async function fetchOne(token, id, source) {
  const j = await httpGet(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs/${encodeURIComponent(id)}`);
  return fromGreenhouse(j, source);
}
