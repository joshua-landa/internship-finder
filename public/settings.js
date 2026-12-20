// Settings: profile facts, ranking preferences, profiles, data sources, evaluation, backup.
import { h, icon, S, api, toast, confirmDialog, promptDialog, modal, badge, ext, fmtDate, fmtTime, selectEl, field, emptyState, go,
  PROFILE_LABELS, withProfileParam, setActiveProfile, store, flatProfiles } from './core.js';

const TABS = [['profile', 'Profile'], ['preferences', 'Preferences'], ['profiles', 'Profiles'], ['sources', 'Data sources'], ['evaluation', 'Evaluation'], ['data', 'Backup & data']];

// A remote guest only sees settings for their own profile; the rest belongs to the host.
const GUEST_TABS = new Set(['profile', 'preferences', 'data']);
const visibleTabs = () => TABS.filter(([k]) => !S.meta.guest || GUEST_TABS.has(k));

export async function settingsPage(main, tab = 'profile') {
  if (!visibleTabs().some(([k]) => k === tab)) tab = 'profile';
  const body = h('div');
  main.replaceChildren(h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Settings'), h('p', {}, `Editing ${S.meta.profiles.find((p) => p.id === S.meta.activeProfileId)?.name || 'this profile'} · ${S.meta.guest ? 'stored on the host computer, visible only to this profile' : 'stored only on this computer'}`))),
    h('nav', { class: 'tabs', role: 'tablist' }, visibleTabs().map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(k === tab), class: k === tab ? 'active' : '', onclick: () => go(`settings/${k}`) }, l))),
    body));
  const views = { profile: profileTab, preferences: preferencesTab, profiles: profilesTab, sources: sourcesTab, evaluation: evaluationTab, data: dataTab };
  body.replaceChildren(h('div', { class: 'boot' }, h('div', { class: 'spinner' })));
  try { body.replaceChildren(await views[tab](() => settingsPage(main, tab))); }
  catch (e) { body.replaceChildren(emptyState('alert', 'Could not load this section', e.message)); }
}

async function saveProfile(p, msg = 'Saved — matches recalculated') {
  S.meta.profile = await api('PUT', '/api/profile', p);
  S.jobsKey = null;
  toast(msg);
  window.dispatchEvent(new CustomEvent('finder:meta'));
}

// ---------- Profile ----------
async function profileTab() {
  const p = structuredClone(S.meta.profile);
  p.experience = p.experience || {};
  const tri = (label, key, help) => field(label, selectEl([['', 'Not set'], ['true', 'Yes'], ['false', 'No']], p[key] === true ? 'true' : p[key] === false ? 'false' : '', (x) => { p[key] = x === '' ? null : x === 'true'; }), help);
  const text = (label, get, set, attrs = {}, help) => field(label, h('input', { class: 'input', value: get() ?? '', oninput: (e) => set(e.target.value), ...attrs }), help);
  const list = (label, get, set, attrs, help) => text(label, () => (get() || []).join(', '), (v) => set(v.split(',').map((s) => s.trim()).filter(Boolean)), attrs, help);
  const num = (label, get, set, attrs = {}) => field(label, h('input', { class: 'input', type: 'number', value: get() ?? '', oninput: (e) => set(e.target.value === '' ? null : Number(e.target.value)), ...attrs }));
  const impact = await api('GET', '/api/profile/impact').catch(() => null);
  const missing = impact ? Object.entries(impact.missing).sort((a, b) => b[1] - a[1]) : [];
  const projectsText = (p.experience.projects || []).map((x) => `${x.name}: ${(x.skills || []).join(', ')}`).join('\n');
  const answersText = (p.application?.savedAnswers || []).map((a) => `${a.question}\n${a.answer}`).join('\n---\n');
  let projectsEl, answersEl;
  const panel = (title, sub, ...kids) => h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, title), sub ? h('p', {}, sub) : null)), ...kids);
  return h('div', {},
    missing.length ? h('div', { class: 'notice warn', style: 'margin-bottom:14px' }, icon('info', 15), h('span', {}, `${impact.needsReview} of ${impact.open} open postings say “check eligibility” because these are not set: `, missing.map(([k, n]) => `${PROFILE_LABELS[k] || k} (${n})`).join(', '), '. The app never guesses them.')) : null,
    panel('Education', 'Used for degree, graduation and class-year requirements.',
      h('div', { class: 'form-grid' },
        text('School', () => p.school, (v) => (p.school = v)),
        text('Major', () => p.major, (v) => (p.major = v), { placeholder: 'e.g. Electrical Engineering' }),
        list('Minors', () => p.minors, (v) => (p.minors = v)),
        field('Degree level', selectEl([['bachelor', 'Bachelor’s'], ['master', 'Master’s'], ['phd', 'PhD'], ['associate', 'Associate']], p.degreeLevel, (v) => (p.degreeLevel = v))),
        tri('Currently enrolled', 'currentlyEnrolled'),
        field('Class year', selectEl([['', 'Not set'], ['freshman', 'Freshman'], ['sophomore', 'Sophomore'], ['junior', 'Junior'], ['senior', 'Senior']], p.currentYear || '', (v) => (p.currentYear = v || null))),
        text('Expected graduation', () => p.expectedGraduation, (v) => (p.expectedGraduation = v || null), { placeholder: 'YYYY-MM', pattern: '\\d{4}-\\d{2}' }),
        num('GPA (optional)', () => p.gpa, (v) => (p.gpa = v), { step: '0.01', min: 0, max: 4.5, placeholder: 'Not set' }),
        tri('Transfer student', 'transferStudent'))),
    panel('Skills & experience', 'Combined with your résumé for difficulty and skills matching. Add what the parser misses.',
      h('div', { class: 'form-grid' },
        list('Skills you can demonstrate', () => p.experience.skills, (v) => (p.experience.skills = v), { placeholder: 'Python, MATLAB, Circuit Analysis' }, 'Comma-separated; names should match common skills.'),
        list('Relevant coursework', () => p.experience.coursework, (v) => (p.experience.coursework = v), { placeholder: 'Signals and Systems, Power Electronics' }, 'Course topics count as skills when they name one.'),
        num('Prior internships', () => p.experience.priorInternships, (v) => (p.experience.priorInternships = v), { min: 0, placeholder: '0' }),
        num('Years of professional experience', () => p.experience.professionalYears, (v) => (p.experience.professionalYears = v), { min: 0, step: 0.5, placeholder: '0' }),
        field('Projects (one per line — Name: skill, skill)', (projectsEl = h('textarea', { class: 'input', rows: 4, placeholder: 'Solar charge controller: Power Electronics, PCB Design, C' }, projectsText))))),
    panel('Work authorization & clearance', 'Leave anything you are unsure about as “Not set”; those postings show “check eligibility”.',
      h('div', { class: 'form-grid' },
        tri('Authorized to work in the U.S.', 'workAuthorizedUS'),
        tri('Will need visa sponsorship', 'needsSponsorship'),
        tri('U.S. citizen', 'usCitizen'),
        tri('U.S. person (citizen or permanent resident)', 'usPerson', 'Used for ITAR/EAR export-control requirements.'),
        tri('Hold an active security clearance', 'hasClearance'),
        tri('Eligible to obtain a clearance', 'clearanceEligible'))),
    panel('Location', null,
      h('div', { class: 'form-grid' },
        list('Preferred locations', () => p.preferredLocations, (v) => (p.preferredLocations = v), { placeholder: 'Los Angeles, Remote' }),
        tri('Willing to relocate', 'willingToRelocate'),
        tri('Open to remote', 'remoteOk'),
        list('Countries to show by default', () => p.countries, (v) => (p.countries = v)))),
    panel('Application helper', 'Prefills the review screen before you apply. Nothing is submitted for you.',
      h('div', { class: 'form-grid' },
        text('Full name', () => p.name, (v) => (p.name = v)),
        text('Email', () => p.email, (v) => (p.email = v), { type: 'email' }),
        text('LinkedIn URL', () => p.links?.linkedin, (v) => (p.links = { ...p.links, linkedin: v })),
        text('GitHub URL', () => p.links?.github, (v) => (p.links = { ...p.links, github: v })),
        text('Portfolio URL', () => p.links?.portfolio, (v) => (p.links = { ...p.links, portfolio: v })),
        field('Store answers with each application', selectEl([['false', 'No (default)'], ['true', 'Yes']], String(Boolean(p.application?.storeSensitiveAnswers)), (v) => (p.application = { ...p.application, storeSensitiveAnswers: v === 'true' }))),
        h('label', { class: 'field wide' }, h('span', { class: 'field-label' }, 'Saved answers — question on the first line, answer below, separate with ---. {company} and {role} are filled in.'), (answersEl = h('textarea', { class: 'input', rows: 6 }, answersText))))),
    h('div', { class: 'sticky-save' }, h('button', { class: 'btn primary', onclick: async () => {
      p.experience.projects = projectsEl.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [n, s = ''] = l.split(/:(.*)/s); return { name: n.trim(), skills: s.split(',').map((x) => x.trim()).filter(Boolean) }; });
      p.application = { ...p.application, savedAnswers: answersEl.value.split(/\n---\n/).map((b) => { const [q, ...a] = b.split('\n'); return { question: (q || '').trim(), answer: a.join('\n').trim() }; }).filter((a) => a.question) };
      try { await saveProfile(p); } catch (e) { toast(e.message, 'err'); }
    } }, 'Save profile')));
}

// ---------- Preferences ----------
const WEIGHT_LABELS = { role: 'Role fit', eligibility: 'Eligibility', student: 'Student level', skills: 'Skills', preference: 'Industry & priorities', freshness: 'Freshness' };
const DEFAULT_WEIGHTS = { role: 30, eligibility: 25, student: 15, skills: 15, preference: 10, freshness: 5 };

async function preferencesTab() {
  const p = structuredClone(S.meta.profile);
  p.preferences = p.preferences || {};
  p.preferences.roles = p.preferences.roles || {};
  p.preferences.categories = p.preferences.categories || {};
  p.preferences.industries = p.preferences.industries || {};
  const weights = { ...DEFAULT_WEIGHTS, ...(p.preferences.weights || {}) };
  const slider = (label, get, set, { max = 1, step = 0.05, fmt = (v) => (v === undefined || v === null ? 'auto' : Number(v).toFixed(2)) } = {}) => {
    const out = h('output', {}, fmt(get()));
    return h('label', { class: 'pref' }, h('span', {}, label), h('input', { type: 'range', min: 0, max, step, value: get() ?? 0, 'aria-label': label, oninput: (e) => { set(Number(e.target.value)); out.textContent = fmt(Number(e.target.value)); } }), out);
  };
  const roleGroups = S.meta.roleGroups.map((g) => [h('div', { class: 'pref-group-title' }, g.label), g.roles.map((r) => slider(r.label, () => p.preferences.roles[r.key], (v) => { p.preferences.roles[r.key] = v; }))]);
  const weightOut = h('span', { class: 'faint small' });
  const sumWeights = () => { const s = Object.values(weights).reduce((a, b) => a + b, 0); weightOut.textContent = `Total ${s} — scores are scaled so the weights always add up to 100.`; };
  sumWeights();
  return h('div', {},
    h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Roles you want'), h('p', {}, 'Higher ranks a role higher. 0 = not interested. Roles you leave unset follow their family below.'))),
      h('div', { class: 'pref-grid' }, roleGroups)),
    h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Role families'), h('p', {}, 'Broad defaults. A family at 0 is hidden from Discover unless you filter for it.'))),
      h('div', { class: 'pref-grid' }, Object.entries(S.meta.categories).map(([k, l]) => slider(l, () => p.preferences.categories[k], (v) => { p.preferences.categories[k] = v; })))),
    h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Industries'), h('p', {}, 'How much each industry matters to you.'))),
      h('div', { class: 'pref-grid' }, Object.entries(S.meta.industries).map(([k, l]) => slider(l, () => p.preferences.industries[k], (v) => { p.preferences.industries[k] = v; })))),
    h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Match score weights'), h('p', {}, 'What the match score emphasizes. Difficulty stays separate from the score.')),
      h('button', { class: 'btn sm ghost', onclick: (e) => { Object.assign(weights, DEFAULT_WEIGHTS); p.preferences.weights = null; toast('Weights reset — save to apply'); e.currentTarget.closest('.panel').querySelectorAll('input[type=range]').forEach((r, i) => { r.value = Object.values(DEFAULT_WEIGHTS)[i]; r.dispatchEvent(new Event('input')); }); } }, 'Reset')),
      h('div', { class: 'pref-grid' }, Object.keys(DEFAULT_WEIGHTS).map((k) => slider(WEIGHT_LABELS[k], () => weights[k], (v) => { weights[k] = v; p.preferences.weights = { ...weights }; sumWeights(); }, { max: 50, step: 1, fmt: (v) => String(v) }))),
      h('div', { style: 'margin-top:8px' }, weightOut)),
    h('div', { class: 'sticky-save' }, h('button', { class: 'btn primary', onclick: async () => { try { await saveProfile(p); } catch (e) { toast(e.message, 'err'); } } }, 'Save preferences')));
}

// ---------- Profiles ----------
async function profilesTab(rerender) {
  const profiles = flatProfiles(await api('GET', '/api/profiles'));
  S.meta.profiles = profiles;
  const templates = S.meta.templates || {};
  let nameEl, tplEl;
  const switchTo = (id) => window.dispatchEvent(new CustomEvent('finder:switch-profile', { detail: { id, to: 'settings/profiles' } }));
  return h('div', {},
    h('div', { class: 'notice', style: 'margin-bottom:14px' }, icon('info', 15), h('span', {}, 'Profiles keep separate résumés, saved internships, applications, preferences and filters on this computer. They share the posting database. A profile is a convenience, not a login: anyone who can open this app can switch profiles.')),
    h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Profiles'))),
      h('div', { class: 'profile-list' }, profiles.map((pr) => {
        const active = pr.id === S.meta.activeProfileId;
        return h('div', { class: `profile-item ${active ? 'active' : ''}` },
          h('span', { class: 'avatar', style: `--hue:${(pr.id * 137) % 360}` }, initials(pr.name)),
          h('div', { class: 'who' }, h('b', {}, pr.name, active ? h('span', { class: 'faint small', style: 'font-weight:400' }, ' · active') : null),
            h('span', {}, [pr.major || 'Major not set', `${pr.saved || 0} saved`, `${pr.applied || 0} applied`, `${pr.resumes || 0} résumé${pr.resumes === 1 ? '' : 's'}`].join(' · '))),
          active ? null : h('button', { class: 'btn sm', onclick: () => switchTo(pr.id) }, 'Switch'),
          h('button', { class: 'icon-btn', 'aria-label': `Rename ${pr.name}`, title: 'Rename', onclick: async () => {
            const name = await promptDialog({ title: 'Rename profile', label: 'Name', value: pr.name });
            if (!name) return;
            try { await api('PATCH', `/api/profiles/${pr.id}`, { name }); toast('Renamed'); window.dispatchEvent(new CustomEvent('finder:meta')); rerender(); } catch (e) { toast(e.message, 'err'); }
          } }, icon('pencil', 14)),
          profiles.length > 1 ? h('button', { class: 'icon-btn', 'aria-label': `Delete ${pr.name}`, title: 'Delete', onclick: () => deleteProfileDialog(pr, rerender) }, icon('trash', 14)) : null);
      }))),
    h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Add a profile'), h('p', {}, 'For a friend or a second major. Starts empty: no résumés, saved jobs or applications are copied.'))),
      h('div', { class: 'form-grid' },
        field('Name', (nameEl = h('input', { class: 'input', placeholder: 'e.g. Alex' }))),
        field('Start from', (tplEl = selectEl(Object.entries(templates).map(([k, l]) => [k, l]), 'ee', () => {})), 'Sets the major, role preferences and industries. Everything can be changed later.'),
        h('div', { class: 'field', style: 'justify-content:flex-end' }, h('button', { class: 'btn primary', onclick: async () => {
          if (!nameEl.value.trim()) return toast('Enter a name', 'err');
          try { const pr = await api('POST', '/api/profiles', { name: nameEl.value.trim(), template: tplEl.value }); toast(`Created ${pr.name}`); switchTo(pr.id); } catch (e) { toast(e.message, 'err'); }
        } }, icon('plus', 14), 'Create profile')))));
}
export const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

async function deleteProfileDialog(pr, rerender) {
  const ok = await confirmDialog({ title: `Delete ${pr.name}?`, text: `This permanently deletes ${pr.name}’s preferences, ${pr.saved || 0} saved internships, ${pr.applied || 0} applications and ${pr.resumes || 0} résumé file(s) from this computer. Postings stay. This cannot be undone. Consider exporting a backup first.`, confirm: 'Delete profile', danger: true });
  if (!ok) return;
  try {
    await api('DELETE', `/api/profiles/${pr.id}`, { confirm: true });
    toast(`Deleted ${pr.name}`);
    if (pr.id === S.meta.activeProfileId) window.dispatchEvent(new CustomEvent('finder:switch-profile', { detail: { id: null, to: 'settings/profiles' } }));
    else { window.dispatchEvent(new CustomEvent('finder:meta')); rerender(); }
  } catch (e) { toast(e.message, 'err'); }
}

// ---------- Data sources ----------
async function sourcesTab(rerender) {
  const [meta, cfg, scans] = await Promise.all([api('GET', '/api/state'), api('GET', '/api/sources/config'), api('GET', '/api/scans')]);
  Object.assign(S.meta, { sources: meta.sources, scan: meta.scan, scanIntervalHours: meta.scanIntervalHours });
  const cfgSources = meta.sources.map(({ status, openCount, lastRun, health, ...s }) => s);
  const save = async (next) => { try { await api('PUT', '/api/sources', { sources: next }); toast('Sources saved'); rerender(); } catch (e) { toast(e.message, 'err'); } };
  const scan = (ids) => window.dispatchEvent(new CustomEvent('finder:scan', { detail: { sourceIds: ids } }));
  let every, conc, gap;
  const schedule = h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Refresh schedule'), h('p', {}, 'Applies to every profile — postings are shared.'))),
    h('div', { class: 'form-grid' },
      field('Refresh automatically every (hours, 0 = off)', (every = h('input', { class: 'input', type: 'number', min: 0, step: 1, value: meta.scanIntervalHours || 0 }))),
      field('Sources fetched in parallel (1–8)', (conc = h('input', { class: 'input', type: 'number', min: 1, max: 8, value: cfg.concurrency ?? 3 }))),
      field('Minimum gap between requests to one provider (ms)', (gap = h('input', { class: 'input', type: 'number', min: 250, step: 250, value: cfg.requestIntervalMs ?? 1000 }))),
      h('div', { class: 'field', style: 'justify-content:flex-end' }, h('button', { class: 'btn', onclick: async () => {
        try { await api('PUT', '/api/sources/settings', { concurrency: Number(conc.value), requestIntervalMs: Number(gap.value), scanIntervalHours: Number(every.value) || 0 }); toast('Schedule saved'); window.dispatchEvent(new CustomEvent('finder:meta')); rerender(); } catch (e) { toast(e.message, 'err'); }
      } }, 'Save'))),
    h('p', { class: 'faint small', style: 'margin-top:10px' }, meta.scanIntervalHours ? `Next automatic refresh: ${fmtTime(meta.scan.nextScheduledAt)} (only while the app is running).` : 'Automatic refresh is off.', ' To refresh while the app is closed, schedule “npm run scan” with Windows Task Scheduler.'));

  const table = h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
    h('thead', {}, h('tr', {}, ['On', 'Employer', 'Board', 'Open', 'Last success', 'Problems', ''].map((x) => h('th', {}, x)))),
    h('tbody', {}, meta.sources.map((s, i) => h('tr', { class: s.status?.last_error ? 'row-err' : '' },
      h('td', {}, h('input', { type: 'checkbox', checked: s.enabled, 'aria-label': `Enable ${s.company}`, onchange: (e) => { cfgSources[i].enabled = e.target.checked; save(cfgSources); } })),
      h('td', {}, h('b', { style: 'font-weight:550' }, s.company), h('div', { class: 'faint small' }, (s.industries || []).map((x) => S.meta.industries[x] || x).join(', '))),
      h('td', { class: 'small' }, `${s.type} / ${s.token}`, s.type === 'usajobs' && !meta.usajobsConfigured ? h('div', { class: 'err-text small' }, 'Needs USAJOBS_API_KEY in .env') : null),
      h('td', { class: 'num' }, s.openCount),
      h('td', { class: 'small' }, fmtTime(s.status?.last_success_at), s.status?.last_count !== undefined && s.status?.last_count !== null ? h('div', { class: 'faint' }, `${s.status.last_count} internships · +${s.status.last_new} new`) : null),
      h('td', { class: 'small' }, s.status?.last_error ? h('div', { class: 'err-text' }, s.status.last_error) : null, s.status?.last_warning ? h('div', { class: 'warn-text' }, s.status.last_warning) : null),
      h('td', { class: 'num', style: 'white-space:nowrap' },
        h('button', { class: 'btn sm ghost', disabled: !s.enabled, onclick: () => scan([s.id]) }, 'Refresh'),
        h('button', { class: 'icon-btn', 'aria-label': `Remove ${s.company}`, onclick: async () => { if (await confirmDialog({ title: `Remove ${s.company}?`, text: 'Existing postings stay in history; new ones stop arriving.', confirm: 'Remove', danger: true })) save(cfgSources.filter((_, j) => j !== i)); } }, icon('trash', 14))))))));

  let type, token, company, inds, prio;
  const add = h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Add an employer'), h('p', {}, 'Use the name from the public job-board URL: boards.greenhouse.io/spacex, jobs.lever.co/zoox, jobs.ashbyhq.com/ramp. For “careerpage”, paste a careers URL with schema.org JobPosting data.'))),
    h('div', { class: 'form-grid' },
      field('Type', (type = selectEl(meta.sourceTypes.map((t) => [t, t]), 'greenhouse', () => {}))),
      field('Board token or URL', (token = h('input', { class: 'input', placeholder: 'e.g. spacex' }))),
      field('Employer name', (company = h('input', { class: 'input' }))),
      field('Industries (comma-separated keys)', (inds = h('input', { class: 'input', placeholder: Object.keys(S.meta.industries).slice(0, 4).join(', ') }))),
      field('Priority 0–1', (prio = h('input', { class: 'input', type: 'number', value: 0.6, min: 0, max: 1, step: 0.1 }))),
      h('div', { class: 'field', style: 'justify-content:flex-end' }, h('button', { class: 'btn primary', onclick: () => {
        if (!token.value || !company.value) return toast('Token and employer are required', 'err');
        const id = `${type.value}-${token.value.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`.slice(0, 50);
        save([...cfgSources, { id, type: type.value, token: token.value.trim(), company: company.value.trim(), industries: inds.value.split(',').map((x) => x.trim()).filter(Boolean), priority: Number(prio.value), enabled: true }]);
      } }, icon('plus', 14), 'Add'))));

  let url, mt, mc, ml, md;
  const manual = h('details', { class: 'section' }, h('summary', {}, icon('chevron-right', 14, 'chev'), 'Add a single posting'),
    h('div', { class: 'section-body', style: 'display:flex;flex-direction:column;gap:10px' },
      h('p', { class: 'muted small' }, 'Greenhouse, Lever and Ashby links are read through their public APIs; other pages only if robots.txt allows and the page has structured job data. Otherwise fill in the fields.'),
      h('div', { class: 'row-flex' }, (url = h('input', { class: 'input', placeholder: 'https://…', style: 'flex:1;min-width:220px' })),
        h('button', { class: 'btn', onclick: async () => { try { const r = await api('POST', '/api/jobs/manual', { url: url.value }); toast(r.merged ? 'Already known; linked to the existing posting' : 'Posting added'); S.jobsKey = null; } catch (e) { toast(e.message, 'err'); } } }, 'Fetch')),
      h('div', { class: 'form-grid' }, field('Title', (mt = h('input', { class: 'input' }))), field('Company', (mc = h('input', { class: 'input' }))), field('Location', (ml = h('input', { class: 'input' })))),
      field('Description (paste the full posting)', (md = h('textarea', { class: 'input', rows: 5 }))),
      h('div', {}, h('button', { class: 'btn', onclick: async () => { try { await api('POST', '/api/jobs/manual', { url: url.value, title: mt.value, company: mc.value, location: ml.value, description: md.value }); toast('Posting added'); S.jobsKey = null; } catch (e) { toast(e.message, 'err'); } } }, 'Add posting'))));

  const history = h('details', { class: 'section' }, h('summary', {}, icon('chevron-right', 14, 'chev'), 'Refresh history', h('span', { class: 'count' }, `${scans.length} runs`)),
    h('div', { class: 'section-body' }, h('div', { class: 'table-wrap' }, h('table', { class: 'grid' }, h('thead', {}, h('tr', {}, ['Started', 'Trigger', 'Duration', 'Sources', 'Failed', 'Internships', 'New', 'Changed', 'Closed'].map((x) => h('th', {}, x)))),
      h('tbody', {}, scans.map((x) => h('tr', { class: x.failed ? 'row-err' : '' }, h('td', {}, fmtTime(x.startedAt)), h('td', {}, x.interrupted ? 'interrupted' : x.trigger), h('td', { class: 'num' }, x.durationMs !== null ? `${(x.durationMs / 1000).toFixed(1)}s` : '—'),
        [x.sources, x.failed, x.kept, x.added, x.changed, x.closed].map((n) => h('td', { class: 'num' }, n)))))))));

  const tax = await api('GET', '/api/taxonomy');
  let taxEl;
  const taxonomy = h('details', { class: 'section' }, h('summary', {}, icon('chevron-right', 14, 'chev'), 'Matching rules (advanced)', h('span', { class: 'count' }, 'config/taxonomy.json')),
    h('div', { class: 'section-body', style: 'display:flex;flex-direction:column;gap:10px' },
      h('p', { class: 'muted small' }, 'Title phrases and keywords decide roles; skills drive difficulty and résumé matching; majors drive degree checks.'),
      (taxEl = h('textarea', { class: 'input mono', rows: 22 }, JSON.stringify(tax, null, 2))),
      h('div', {}, h('button', { class: 'btn', onclick: async () => { try { await api('PUT', '/api/taxonomy', JSON.parse(taxEl.value)); toast('Matching rules saved'); S.jobsKey = null; } catch (e) { toast(e.message, 'err'); } } }, 'Save rules'))));

  return h('div', {},
    h('div', { class: 'notice', style: 'margin-bottom:14px' }, icon('info', 15), h('span', {}, 'Postings come from official public job-board APIs (Greenhouse, Lever, Ashby), optional USAJOBS, and robots-allowed career pages. The app never logs in or bypasses CAPTCHAs, and it waits between requests.')),
    schedule,
    h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, `Employers (${meta.sources.length})`)), h('button', { class: 'btn primary', onclick: () => scan() }, icon('refresh', 14), 'Refresh all')), table),
    add, manual, history, taxonomy);
}

// ---------- Evaluation ----------
const EVAL_HELP = {
  eligibility: { confirmed: 'You meet every hard requirement the posting states.', likely: 'Broad requirements (“related field”) you very probably meet.', review: 'Ambiguous, or depends on something you would have to check.', no: 'A stated hard requirement excludes you.' },
  difficulty: { 'Beginner-friendly': 'You meet the minimum qualifications today.', Stretch: 'Reachable, but missing some required skills or experience.', Experienced: 'Asks for years of experience or senior background.', Unclear: 'Not enough information to judge.' },
};
const pct = (x) => (x === null || x === undefined ? '—' : `${(x * 100).toFixed(1)}%`);

async function evaluationTab(rerender) {
  const ov = await api('GET', '/api/eval');
  S.evalSet = S.evalSet || 'eval';
  const info = Object.fromEntries(ov.sets.map((s) => [s.set_name, s]));
  const setCard = (name, title, size, text) => {
    const s = info[name];
    return h('div', { class: 'panel', style: 'margin:0' }, h('h2', {}, title), h('p', { class: 'muted small' }, text),
      s ? h('div', { class: 'row-flex' }, h('span', { class: 'small' }, `${s.labeled} of ${s.size} labeled · sampled ${fmtDate(s.sampled_at)}`), h('button', { class: `btn sm ${S.evalSet === name ? 'on' : ''}`, onclick: () => { S.evalSet = name; S.evalPos = null; rerender(); } }, S.evalSet === name ? 'Labeling this set' : 'Label this set'))
        : h('button', { class: 'btn sm', disabled: S.meta.demo, onclick: async () => {
          if (!(await confirmDialog({ title: `Create ${name} set?`, text: `Draws ${size} open postings. The set is frozen once created so labels stay comparable.`, confirm: 'Create' }))) return;
          try { const r = await api('POST', '/api/eval/sets', { set: name, size }); toast(`Sampled ${r.size} postings (seed ${r.seed})`); S.evalSet = name; rerender(); } catch (e) { toast(e.message, 'err'); }
        } }, `Create ${name} set (${size})`));
  };
  const body = info[S.evalSet] ? await labelingPanel(S.evalSet, ov.classes, rerender) : null;
  const met = info[S.evalSet]?.labeled ? metricsPanel(S.evalSet, ov.inspected) : null;
  return h('div', {},
    h('div', { class: 'notice', style: 'margin-bottom:14px' }, icon('info', 15), h('span', {}, 'Label real posting snapshots from your own judgment; the app’s predictions are hidden while labeling. Metrics compare the current rules to your labels.')),
    h('div', { class: 'two-col', style: 'margin-bottom:14px' },
      setCard('eval', 'Held-out evaluation set', 100, 'Reported metrics come from this set. Avoid tuning rules on its individual errors.'),
      setCard('tune', 'Tuning set', 50, 'A separate sample for developing rule changes.')),
    body, met);
}

async function labelingPanel(set, classes, rerender) {
  const d = await api('GET', `/api/eval/${set}/sample${S.evalPos ? `?position=${S.evalPos}` : ''}`);
  if (!d.sample) return emptyState('inbox', 'No postings in this set', null);
  const s = d.sample;
  const cur = d.label || {};
  const choice = { role_category: cur.role_category || '', eligibility: cur.eligibility || '', difficulty: cur.difficulty || '' };
  let notes;
  const group = (task, title, opts) => h('fieldset', { class: 'label-group' }, h('legend', {}, title),
    opts.map(([v, l, help]) => h('label', { class: 'radio' }, h('input', { type: 'radio', name: task, value: v, checked: choice[task] === v, onchange: () => (choice[task] = v) }), h('span', {}, l), help ? h('span', { class: 'faint small' }, help) : null)));
  const p = S.meta.profile;
  const yn = (v) => (v === true ? 'yes' : v === false ? 'no' : 'not set');
  const goPos = (pos) => { S.evalPos = pos; rerender(); };
  const save = async (advance) => {
    try { await api('PUT', `/api/eval/labels/${s.id}`, { ...choice, notes: notes.value }); toast('Label saved'); goPos(advance ? (d.position < d.total ? d.position + 1 : d.position) : d.position); } catch (e) { toast(e.message, 'err'); }
  };
  return h('div', { class: 'panel' },
    h('div', { class: 'spread', style: 'margin-bottom:12px;flex-wrap:wrap' },
      h('div', { class: 'row-flex' }, h('b', {}, `Posting ${d.position} of ${d.total}`), h('span', { class: 'muted small' }, `${d.labeled} labeled`), h('progress', { max: d.total, value: d.labeled })),
      h('div', { class: 'row-flex' },
        h('button', { class: 'btn sm', disabled: d.position <= 1, onclick: () => goPos(d.position - 1) }, 'Previous'),
        h('button', { class: 'btn sm', disabled: d.position >= d.total, onclick: () => goPos(d.position + 1) }, 'Next'),
        h('button', { class: 'btn sm ghost', onclick: () => goPos(null) }, 'Next unlabeled'))),
    h('div', { class: 'two-col' },
      h('div', { style: 'min-width:0' }, h('h3', {}, s.title), h('div', { class: 'muted small' }, s.company, ' · ', s.location || 'Location not listed', s.pay ? ` · ${s.pay}` : ''),
        h('div', { class: 'faint small', style: 'margin:4px 0 8px' }, `Snapshot ${fmtTime(s.sampledAt)} · `, ext(s.postingUrl, 'live posting')),
        h('pre', { class: 'extracted', style: 'max-height:520px' }, s.description || '(no description)')),
      h('div', {},
        h('p', { class: 'faint small' }, `Judge from your real situation. Profile: major ${p.major || 'not set'}, graduating ${p.expectedGraduation || 'not set'}, U.S. work authorization ${yn(p.workAuthorizedUS)}, U.S. citizen ${yn(p.usCitizen)}.`),
        group('role_category', 'Role category (best single fit)', classes.role_category.map((c) => [c, S.meta.categories[c] || (c === 'other' ? 'Other' : c)])),
        group('eligibility', 'Eligibility for you', classes.eligibility.map((c) => [c, { confirmed: 'Confirmed', likely: 'Likely', review: 'Needs review', no: 'Not eligible' }[c], EVAL_HELP.eligibility[c]])),
        group('difficulty', 'Difficulty for you', classes.difficulty.map((c) => [c, c, EVAL_HELP.difficulty[c]])),
        field('Notes (optional)', (notes = h('textarea', { class: 'input', rows: 2 }, cur.notes || ''))),
        h('div', { class: 'modal-actions' },
          cur.labeled_at ? h('span', { class: 'faint small' }, `labeled ${fmtTime(cur.labeled_at)}`) : null,
          h('button', { class: 'btn', disabled: S.meta.demo, onclick: () => save(false) }, 'Save'),
          h('button', { class: 'btn primary', disabled: S.meta.demo, onclick: () => save(true) }, 'Save and next')))));
}

function metricsPanel(set, inspectedAt) {
  const out = h('div');
  const errorsBox = h('div');
  return h('div', { class: 'panel' }, h('h2', { style: 'margin-bottom:10px' }, 'Metrics against your labels'),
    h('div', { class: 'row-flex', style: 'margin-bottom:10px' },
      h('button', { class: 'btn sm', onclick: async () => { out.replaceChildren(h('div', { class: 'spinner' })); out.replaceChildren(metricsView(await api('GET', `/api/eval/${set}/metrics`))); } }, 'Compute metrics'),
      h('a', { class: 'btn sm ghost', href: withProfileParam(`/api/eval/${set}/report.md`) }, 'Report (.md)'),
      h('a', { class: 'btn sm ghost', href: withProfileParam(`/api/eval/${set}/export.json`) }, 'Labels (.json)'),
      h('button', { class: 'btn sm ghost', onclick: async () => {
        if (set === 'eval' && !(await confirmDialog({ title: 'Show held-out errors?', text: 'Viewing individual errors in the held-out set is recorded, and reports will note it. Use the tuning set for rule development.', confirm: 'Show' }))) return;
        const rows = await api('GET', `/api/eval/${set}/errors`);
        errorsBox.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'grid' }, h('thead', {}, h('tr', {}, ['#', 'Posting', 'Role (you / app)', 'Eligibility', 'Difficulty', 'Notes'].map((x) => h('th', {}, x)))),
          h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, r.position), h('td', {}, `${r.company} — ${r.title}`),
            ['role_category', 'eligibility', 'difficulty'].map((k) => h('td', { class: r[k].truth && r[k].truth !== r[k].pred ? 'err-text' : '', title: r[k].why || '' }, `${r[k].truth || '—'} / ${r[k].pred}`)),
            h('td', { class: 'small' }, r.notes || '')))))));
      } }, 'Show disagreements')),
    set === 'eval' && inspectedAt ? h('p', { class: 'warn-text small' }, `Held-out errors were viewed on ${fmtTime(inspectedAt)}.`) : null,
    out, errorsBox);
}

function metricsView(m) {
  const taskView = (t) => h('div', { style: 'margin-top:14px' },
    h('h3', {}, `${t.label} — n=${t.n}, accuracy ${pct(t.accuracy)}, macro F1 ${pct(t.macroF1)}`),
    h('div', { class: 'table-wrap', style: 'margin-top:6px' }, h('table', { class: 'grid' }, h('thead', {}, h('tr', {}, ['Class', 'Support', 'Predicted', 'Precision', 'Recall', 'F1'].map((x) => h('th', {}, x)))),
      h('tbody', {}, t.perClass.map((p) => h('tr', {}, h('td', {}, p.class), h('td', { class: 'num' }, p.support), h('td', { class: 'num' }, p.predicted), h('td', { class: 'num' }, pct(p.precision)), h('td', { class: 'num' }, pct(p.recall)), h('td', { class: 'num' }, pct(p.f1))))))),
    h('p', { class: 'faint small', style: 'margin:8px 0 4px' }, 'Confusion matrix — rows: your label, columns: app'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'grid confusion' }, h('thead', {}, h('tr', {}, h('th', {}, ''), t.classes.map((c) => h('th', {}, c)))),
      h('tbody', {}, t.matrix.map((row, i) => h('tr', {}, h('th', {}, t.classes[i]), row.map((n, j) => h('td', { class: `num ${n && i === j ? 'hit' : n ? 'miss' : ''}` }, n))))))));
  return h('div', {},
    h('p', { class: 'faint small' }, `${m.labeled} labeled · analysis v${m.analysisVersion} · ${fmtTime(m.computedAt)}`),
    h('div', { class: 'table-wrap' }, h('table', { class: 'grid' }, h('thead', {}, h('tr', {}, ['Decision', 'TP', 'FP', 'FN', 'Precision', 'Recall', 'F1'].map((x) => h('th', {}, x)))),
      h('tbody', {}, Object.entries(m.decisions).map(([k, d]) => h('tr', {}, h('td', { title: d.meaning }, `${k} — ${d.meaning}`), h('td', { class: 'num' }, d.tp), h('td', { class: 'num' }, d.fp), h('td', { class: 'num' }, d.fn), h('td', { class: 'num' }, pct(d.precision)), h('td', { class: 'num' }, pct(d.recall)), h('td', { class: 'num' }, pct(d.f1))))))),
    Object.values(m.tasks).map(taskView));
}

// ---------- Backup & data ----------
async function dataTab() {
  const theme = store.get('finder.theme', 'dark');
  return h('div', {},
    h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Appearance'))),
      h('div', { class: 'seg' }, [['dark', 'Dark'], ['light', 'Light']].map(([k, l]) => h('button', { class: theme === k ? 'on' : '', onclick: () => { store.set('finder.theme', k); document.documentElement.dataset.theme = k; go('settings/data'); } }, l)))),
    S.meta.guest ? null : h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Backup'), h('p', {}, 'A zip with the database (every profile), résumé files and settings. It contains personal information — keep it private.'))),
      h('a', { class: 'btn', href: '/api/export/backup.zip', onclick: async (e) => {
        e.preventDefault();
        if (await confirmDialog({ title: 'Export backup?', text: 'The backup contains résumé files, profiles (including eligibility answers and GPA) and application history for every profile. Store it somewhere private and do not upload or share it.', confirm: 'Download backup' })) location.href = '/api/export/backup.zip';
      } }, icon('download', 14), 'Export backup (.zip)')),
    h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Exports'))),
      h('div', { class: 'row-flex' },
        h('a', { class: 'btn', href: withProfileParam(`/api/export/jobs.csv?filters=${encodeURIComponent(JSON.stringify(S.filters || {}))}`) }, icon('download', 14), 'Current Discover results (.csv)'),
        h('a', { class: 'btn', href: withProfileParam('/api/export/tracker.csv') }, icon('download', 14), 'Applications (.csv)'))),
    S.meta.guest ? null : h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Storage'))),
      h('dl', { class: 'kv' }, h('dt', {}, 'Data folder'), h('dd', { class: 'mono' }, S.meta.dataDir), h('dt', {}, 'Postings'), h('dd', {}, `${S.meta.counts.open || 0} open · ${S.meta.counts.closed || 0} closed`), h('dt', {}, 'Profiles'), h('dd', {}, S.meta.profiles.length)),
      h('p', { class: 'faint small', style: 'margin-top:10px' }, 'Before each database upgrade the app saves a copy under data/backups automatically.')));
}
