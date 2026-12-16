// Synthetic postings for benchmarks only. Deterministic for a given seed, obviously fake
// (employers "Synthetic Co NNN", URLs on synthetic.invalid), and shaped like real board data:
// mixed role families, requirement/preferred sections, EEO boilerplate, ~3–9 KB descriptions.
import { makeJob } from '../src/model.js';
import { mulberry32 } from '../src/evaluation.js';

const TITLES = ['Software Engineer Intern', 'Forward Deployed Engineer Intern', 'Data Engineering Intern', 'Data Science Intern', 'Backend Engineering Intern',
  'Quantitative Trader Intern', 'Quantitative Researcher Intern', 'Machine Learning Engineer Intern', 'Mechanical Engineering Intern', 'Electrical Engineering Intern',
  'Manufacturing Engineering Intern', 'Product Management Intern', 'Marketing Intern', 'Finance Intern', 'Deployment Strategist Intern', 'Embedded Software Intern',
  'Systems Engineering Intern', 'Business Analyst Intern', 'Security Engineering Intern', 'Infrastructure Engineer Intern'];
const SEASONS = ['Summer 2027', 'Fall 2027', 'Winter 2027', 'Spring 2027'];
const CITIES = ['New York, NY', 'San Francisco, CA', 'Austin, TX', 'Seattle, WA', 'Los Angeles, CA', 'Chicago, IL', 'Boston, MA', 'Denver, CO', 'Remote - US', 'London, UK', 'Toronto, Canada'];
const SKILLS = ['Python', 'Java', 'C++', 'SQL', 'TypeScript', 'React', 'Go', 'Rust', 'Kubernetes', 'Docker', 'AWS', 'Spark', 'Airflow', 'Kafka', 'PostgreSQL', 'Pandas', 'MATLAB', 'Linux', 'Git', 'machine learning', 'statistics', 'distributed systems'];
const FILLER = ['Our team works closely with customers to understand their hardest operational problems and ships software that changes how they work.',
  'You will own projects end to end, from scoping with stakeholders to deploying in production and measuring the outcome.',
  'We value clear writing, curiosity, and the ability to learn quickly in a fast-moving environment.',
  'Interns are paired with a mentor and present their work to the company at the end of the program.',
  'This role sits on a team responsible for data pipelines that process millions of records each day.'];
const EEO = 'We are an equal opportunity employer and do not discriminate on the basis of race, religion, color, national origin, sex, sexual orientation, age, veteran status, or disability status. Reasonable accommodations are available on request.';

export function generate(n, seed = 1) {
  const r = mulberry32(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const some = (a, k) => Array.from({ length: k }, () => pick(a));
  const nSources = Math.max(5, Math.min(60, Math.round(n / 200)));
  const sources = Array.from({ length: nSources }, (_, i) => ({ source: { id: `synthetic-${String(i).padStart(3, '0')}`, type: 'demo', company: `Synthetic Co ${String(i).padStart(3, '0')}`, industries: [pick(['defense', 'finance', 'tech', 'manufacturing', 'ai'])], priority: Math.round(r() * 10) / 10 }, jobs: [] }));
  for (let i = 0; i < n; i++) {
    const s = sources[i % nSources];
    const title = `${pick(TITLES)}${r() < 0.6 ? ` (${pick(SEASONS)})` : ''}`;
    const years = r() < 0.15 ? `${1 + Math.floor(r() * 4)}+ years of professional experience with ${pick(SKILLS)}` : null;
    const req = [
      `Currently pursuing a Bachelor's or Master's degree in ${pick(['Computer Science', 'Computer Science, Mathematics, or a related field', 'Mechanical Engineering', 'a STEM field', 'Finance or Economics'])}`,
      `Experience with ${some(SKILLS, 2 + Math.floor(r() * 3)).join(', ')}`,
      years,
      r() < 0.2 ? 'Must be a U.S. citizen and able to obtain a security clearance' : null,
      r() < 0.3 ? `Expected graduation between December 2027 and June 2028` : null,
      r() < 0.4 ? 'Class projects, hackathons, or personal projects count as experience' : null,
    ].filter(Boolean);
    const pref = [`Familiarity with ${some(SKILLS, 2).join(' or ')}`, r() < 0.5 ? 'Previous internship experience is a plus' : null].filter(Boolean);
    const paras = Array.from({ length: 6 + Math.floor(r() * 14) }, () => pick(FILLER));
    const description = [`About ${s.source.company}`, paras.slice(0, 3).join(' '), 'What you will do', ...paras.slice(3).map((p) => `• ${p}`),
      'Minimum Qualifications', ...req.map((x) => `• ${x}`), 'Preferred Qualifications', ...pref.map((x) => `• ${x}`), 'Equal Opportunity', EEO].join('\n');
    s.jobs.push(makeJob({
      externalId: `syn-${seed}-${i}`, company: s.source.company, title, location: pick(CITIES), employmentType: 'Internship',
      description, postedAt: new Date(Date.UTC(2026, 8 + Math.floor(r() * 3), 1 + Math.floor(r() * 28))).toISOString(),
      closeDate: r() < 0.1 ? new Date(Date.UTC(2027, Math.floor(r() * 4), 1 + Math.floor(r() * 28))).toISOString() : null,
      postingUrl: `https://synthetic.invalid/${s.source.id}/${i}`, requisitionId: r() < 0.5 ? `SYN-${i}` : '',
    }));
  }
  return sources;
}
