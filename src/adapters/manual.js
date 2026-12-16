// Manually added postings. A pasted URL is resolved through the employer's official ATS API
// when it is a Greenhouse/Lever/Ashby link, otherwise through JSON-LD on a robots-allowed page.
// If neither works, the user fills in the fields themselves.
import { httpGet, htmlToText } from '../util.js';
import { makeJob } from '../model.js';
import * as greenhouse from './greenhouse.js';
import * as lever from './lever.js';
import { fromAshby } from './ashby.js';
import { extractJobPostings } from './careerpage.js';
import { isAllowed } from './robots.js';
import { assertPublicUrl } from '../netguard.js';

export const type = 'manual';

export async function resolveUrl(urlStr, companyHint = '') {
  const url = await assertPublicUrl(urlStr);
  const parts = url.pathname.split('/').filter(Boolean);
  const host = url.host.toLowerCase();

  if (/greenhouse\.io$/.test(host)) {
    const token = url.searchParams.get('for') || parts[0];
    const id = url.searchParams.get('token') || parts[parts.indexOf('jobs') + 1];
    if (token && id) return greenhouse.fetchOne(token, id, { company: companyHint || titleCase(token) });
  }
  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
    if (parts[0] && parts[1]) return lever.fetchOne(parts[0], parts[1], { company: companyHint || titleCase(parts[0]) });
  }
  if (host === 'jobs.ashbyhq.com' && parts[0] && parts[1]) {
    const data = await httpGet(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(parts[0])}?includeCompensation=true`);
    const j = (data.jobs || []).find((x) => (x.id && x.id === parts[1]) || (x.jobUrl || '').includes(parts[1]));
    if (j) return fromAshby(j, { company: companyHint || titleCase(parts[0]) });
    throw new Error('Posting not found on that Ashby board (it may be closed)');
  }
  if (!(await isAllowed(urlStr))) throw new Error('This site’s robots.txt disallows automated access. Enter the posting details manually.');
  const html = await httpGet(urlStr, { as: 'text', guard: true });
  const found = extractJobPostings(html, urlStr, { company: companyHint });
  if (found.length) return { ...found[0], postingUrl: urlStr, applyUrl: found[0].applyUrl || urlStr };
  throw new Error('No structured job data found on that page. Enter the posting details manually.');
}

export function fromForm(f) {
  return makeJob({
    externalId: f.postingUrl || `manual-${Date.now()}`,
    company: f.company,
    title: f.title,
    location: f.location,
    employmentType: f.employmentType || 'Internship',
    department: f.department,
    description: /<[a-z][\s\S]*>/i.test(f.description || '') ? htmlToText(f.description) : f.description || '',
    postedAt: f.postedAt,
    closeDate: f.closeDate,
    pay: f.pay,
    postingUrl: f.postingUrl,
    applyUrl: f.applyUrl || f.postingUrl,
  });
}

const titleCase = (s) => s.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
