// Greenhouse Job Board API (public, no key): https://developers.greenhouse.io/job-board.html
// Incremental by default: the board list without content is ~10x smaller than with content, so
// we read the list, and download the full posting only for internship-like postings that are new
// or whose updated_at changed. Postings already stored at the same updated_at are reused as-is.
// Set source.options.fullContent = true to fetch every description in one large request instead.
import { httpGet, htmlToText } from '../util.js';
import { makeJob, rowToJob } from '../model.js';

export const type = 'greenhouse';
const base = (token) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs`;
const sameTime = (a, b) => a && b && new Date(a).getTime() === new Date(b).getTime();

export async function fetchJobs(source, ctx = {}) {
  if (source.options?.fullContent || !ctx.isCandidate) {
    const data = await httpGet(`${base(source.token)}?content=true`);
    return (data.jobs || []).map((j) => fromGreenhouse(j, source));
  }
  const data = await httpGet(base(source.token));
  const out = [];
  for (const j of data.jobs || []) {
    const lite = fromGreenhouse(j, source);
    if (!ctx.isCandidate(lite)) { out.push(lite); continue; }
    const known = ctx.known?.(lite.externalId);
    if (known && sameTime(known.updated_at, lite.updatedAt)) { out.push(rowToJob(known)); ctx.reused = (ctx.reused || 0) + 1; continue; }
    try {
      out.push(await fetchOne(source.token, j.id, source));
      ctx.detailFetches = (ctx.detailFetches || 0) + 1;
    } catch (e) {
      if (e.status === 404) continue; // removed between the list and the detail request
      throw e;
    }
  }
  return out;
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

// Single-posting lookup (incremental scans and manually added Greenhouse URLs).
export async function fetchOne(token, id, source) {
  const j = await httpGet(`${base(token)}/${encodeURIComponent(id)}`);
  return fromGreenhouse(j, source);
}
