// Ashby Public Job Posting API (no key): https://developers.ashbyhq.com/docs/public-job-posting-api
import { httpGet, htmlToText } from '../util.js';
import { makeJob } from '../model.js';

export const type = 'ashby';

export async function fetchJobs(source) {
  const data = await httpGet(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(source.token)}?includeCompensation=true`);
  return (data.jobs || []).filter((j) => j.isListed !== false).map((j) => fromAshby(j, source));
}

export function fromAshby(j, source) {
  const locations = [j.location, ...(j.secondaryLocations || []).map((l) => l.location)].filter(Boolean);
  const wp = String(j.workplaceType || '').toLowerCase();
  return makeJob({
    externalId: j.id || j.jobUrl,
    company: source.company,
    title: j.title,
    location: [...new Set(locations)].join('; '),
    remote: j.isRemote || wp === 'remote' ? 'remote' : wp === 'hybrid' ? 'hybrid' : wp === 'onsite' ? 'onsite' : undefined,
    employmentType: j.employmentType || '',
    department: [j.department, j.team].filter(Boolean).join(' / '),
    description: htmlToText(j.descriptionHtml || '') || j.descriptionPlain || '',
    postedAt: j.publishedAt,
    updatedAt: j.updatedAt || j.publishedAt,
    pay: j.shouldDisplayCompensationOnJobPostings === false ? '' : j.compensation?.compensationTierSummary || '',
    postingUrl: j.jobUrl,
    applyUrl: j.applyUrl || j.jobUrl,
  });
}
