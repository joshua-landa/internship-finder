// Employer career pages that publish schema.org JobPosting JSON-LD (the structured data
// employers expose for search engines). Fetches only pages robots.txt allows.
// source.token = listing page URL; source.options.postingUrls = optional explicit posting URLs.
import { httpGet, htmlToText, sleep } from '../util.js';
import { makeJob } from '../model.js';
import { isAllowed } from './robots.js';

export const type = 'careerpage';

export async function fetchJobs(source, { intervalMs = 1500 } = {}) {
  const urls = [source.token, ...(source.options?.postingUrls || [])].filter(Boolean);
  const out = [];
  for (const u of urls) {
    if (!(await isAllowed(u))) throw new Error(`robots.txt disallows ${u}; add postings manually instead`);
    const html = await httpGet(u, { as: 'text', guard: true });
    out.push(...extractJobPostings(html, u, source));
    await sleep(intervalMs);
  }
  return out;
}

export function extractJobPostings(html, pageUrl, source = {}) {
  const jobs = [];
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch { continue; }
    const items = flatten(data).filter((x) => x && (x['@type'] === 'JobPosting' || (Array.isArray(x['@type']) && x['@type'].includes('JobPosting'))));
    for (const p of items) jobs.push(fromJsonLd(p, pageUrl, source));
  }
  return jobs;
}

function flatten(d) {
  if (Array.isArray(d)) return d.flatMap(flatten);
  if (d && d['@graph']) return flatten(d['@graph']);
  if (d && d.itemListElement) return [d, ...flatten(d.itemListElement.map((i) => i.item || i))];
  return [d];
}

function fromJsonLd(p, pageUrl, source) {
  const locs = [].concat(p.jobLocation || []).map((l) => {
    const a = l.address || {};
    return [a.addressLocality, a.addressRegion, a.addressCountry?.name || a.addressCountry].filter(Boolean).join(', ');
  });
  const remote = p.jobLocationType === 'TELECOMMUTE' ? 'remote' : undefined;
  const sal = p.baseSalary?.value;
  const pay = sal ? `${p.baseSalary.currency || ''} ${sal.minValue ?? sal.value ?? ''}${sal.maxValue ? '–' + sal.maxValue : ''} ${sal.unitText || ''}`.trim() : '';
  const url = p.url || pageUrl;
  return makeJob({
    externalId: p.identifier?.value || p.identifier || url,
    company: source.company || p.hiringOrganization?.name || '',
    title: p.title,
    location: locs.join('; ') || (remote ? 'Remote' : ''),
    remote,
    employmentType: [].concat(p.employmentType || []).join(', '),
    description: htmlToText(p.description || ''),
    postedAt: p.datePosted,
    closeDate: p.validThrough,
    pay,
    postingUrl: url,
    applyUrl: p.directApply === false ? url : url,
  });
}
