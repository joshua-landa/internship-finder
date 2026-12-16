// USAJOBS Search API (optional; requires a free key): https://developer.usajobs.gov/api-reference/get-api-search
// Set USAJOBS_API_KEY and USAJOBS_USER_AGENT (the email you registered) in .env.
import { httpGet } from '../util.js';
import { makeJob } from '../model.js';

export const type = 'usajobs';

export function configured() {
  return Boolean(process.env.USAJOBS_API_KEY && process.env.USAJOBS_USER_AGENT);
}

export async function fetchJobs(source) {
  if (!configured()) throw new Error('USAJOBS is not configured: set USAJOBS_API_KEY and USAJOBS_USER_AGENT in .env');
  const o = source.options || {};
  const params = new URLSearchParams({ Keyword: o.keyword || 'intern', ResultsPerPage: '250', WhoMayApply: 'public' });
  if (o.hiringPath) params.set('HiringPath', o.hiringPath);
  if (o.locationName) params.set('LocationName', o.locationName);
  const data = await httpGet(`https://data.usajobs.gov/api/search?${params}`, {
    headers: { Host: 'data.usajobs.gov', 'User-Agent': process.env.USAJOBS_USER_AGENT, 'Authorization-Key': process.env.USAJOBS_API_KEY },
  });
  return (data.SearchResult?.SearchResultItems || []).map((it) => fromUsajobs(it.MatchedObjectDescriptor, it.MatchedObjectId, source));
}

export function fromUsajobs(d, id, source) {
  const det = d.UserArea?.Details || {};
  const rem = (d.PositionRemuneration || [])[0];
  const description = [
    det.JobSummary,
    det.MajorDuties?.length ? 'Duties\n' + det.MajorDuties.map((x) => '• ' + x).join('\n') : '',
    d.QualificationSummary ? 'Qualifications\n' + d.QualificationSummary : '',
    det.Education ? 'Education\n' + det.Education : '',
    det.Requirements ? 'Requirements\n' + det.Requirements : '',
    det.SecurityClearance ? 'Security clearance: ' + det.SecurityClearance : '',
    det.WhoMayApply?.Name ? 'Who may apply: ' + det.WhoMayApply.Name : '',
  ].filter(Boolean).join('\n\n');
  const isStudent = /student|intern|pathways/i.test(`${d.PositionTitle} ${det.HiringPath || ''} ${(d.PositionOfferingType || []).map((x) => x.Name).join(' ')}`);
  return makeJob({
    externalId: id || d.PositionID,
    company: [d.OrganizationName, d.DepartmentName].filter(Boolean).join(' — '),
    title: d.PositionTitle,
    location: d.PositionLocationDisplay || '',
    employmentType: isStudent ? 'Internship (Pathways)' : (d.PositionSchedule || []).map((x) => x.Name).join(', '),
    department: d.JobCategory?.map((c) => c.Name).join(', ') || '',
    description,
    postedAt: d.PublicationStartDate,
    closeDate: d.ApplicationCloseDate,
    pay: rem ? `$${rem.MinimumRange}–$${rem.MaximumRange} ${rem.Description || rem.RateIntervalCode || ''}`.trim() : '',
    postingUrl: d.PositionURI,
    applyUrl: (d.ApplyURI || [])[0] || d.PositionURI,
    requisitionId: d.PositionID,
  });
}
