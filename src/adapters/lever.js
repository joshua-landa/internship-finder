// Lever Postings API (public, no key): https://github.com/lever/postings-api
import { httpGet, htmlToText } from '../util.js';
import { makeJob } from '../model.js';

export const type = 'lever';

export async function fetchJobs(source) {
  const host = source.options?.eu ? 'api.eu.lever.co' : 'api.lever.co';
  const data = await httpGet(`https://${host}/v0/postings/${encodeURIComponent(source.token)}?mode=json`);
  return (Array.isArray(data) ? data : []).map((p) => fromLever(p, source));
}

export function fromLever(p, source) {
  const lists = (p.lists || []).map((l) => `\n${l.text}\n${htmlToText(l.content || '').split('\n').map((x) => (x.startsWith('•') ? x : '• ' + x)).join('\n')}`).join('\n');
  const description = [htmlToText(p.description || p.descriptionPlain || ''), lists, htmlToText(p.additional || '')].filter(Boolean).join('\n\n');
  const c = p.categories || {};
  const pay = p.salaryRange ? `${p.salaryRange.currency || ''} ${p.salaryRange.min ?? ''}–${p.salaryRange.max ?? ''} ${p.salaryRange.interval || ''}`.trim() : '';
  const wp = String(p.workplaceType || '').toLowerCase();
  return makeJob({
    externalId: p.id,
    company: source.company,
    title: p.text,
    location: (c.allLocations && c.allLocations.length ? c.allLocations : [c.location]).filter(Boolean).join('; '),
    remote: wp === 'remote' ? 'remote' : wp === 'hybrid' ? 'hybrid' : wp === 'onsite' ? 'onsite' : undefined,
    employmentType: c.commitment || '',
    department: [c.department, c.team].filter(Boolean).join(' / '),
    description,
    postedAt: p.createdAt,
    updatedAt: p.updatedAt || p.createdAt,
    pay,
    postingUrl: p.hostedUrl,
    applyUrl: p.applyUrl || p.hostedUrl,
  });
}

export async function fetchOne(site, id, source) {
  const p = await httpGet(`https://api.lever.co/v0/postings/${encodeURIComponent(site)}/${encodeURIComponent(id)}?mode=json`);
  return fromLever(p, source);
}
