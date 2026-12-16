// Internship Finder UI. Vanilla JS; all posting text is inserted as text nodes (never as HTML).

// ---------- helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = Boolean(v);
    else if (k === 'href') el.setAttribute('href', safeUrl(v));
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const safeUrl = (u) => { try { const x = new URL(u, location.origin); return ['http:', 'https:'].includes(x.protocol) ? x.href : '#'; } catch { return '#'; } };
const ext = (href, text, cls = '') => h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: cls }, text);

async function api(method, path, body, opts = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'X-Finder': '1', ...(body !== undefined && !opts.raw ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
    body: body === undefined ? undefined : opts.raw ? body : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
function toast(msg, kind = 'ok') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast ${kind}`;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 3500);
}
const fmtDate = (s) => (s ? new Date(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const fmtTime = (s) => (s ? new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never');
const ago = (d) => (d === null || d === undefined ? '' : d === 0 ? 'today' : `${d}d ago`);
const ELIG_CLASS = { confirmed: 'good', likely: 'ok', review: 'warn', no: 'bad' };
const DIFF_CLASS = { 'Beginner-friendly': 'good', Stretch: 'ok', Experienced: 'bad', Unclear: 'muted' };
const STATUS_CLASS = { pass: 'good', likely: 'ok', review: 'warn', fail: 'bad', na: 'muted' };
const SKILL_CLASS = { have: 'good', adjacent: 'ok', learnable: 'ok', missing: 'bad', alternative: 'muted' };
const PROFILE_LABELS = {
  major: 'Major', currentlyEnrolled: 'Enrollment status', expectedGraduation: 'Expected graduation', currentYear: 'Current class year',
  usCitizen: 'U.S. citizenship', usPerson: 'U.S. person status', hasClearance: 'Active clearance', clearanceEligible: 'Clearance eligibility',
  needsSponsorship: 'Needs visa sponsorship', workAuthorizedUS: 'U.S. work authorization', willingToRelocate: 'Relocation preference',
  preferredLocations: 'Preferred locations', gpa: 'GPA',
};

// ---------- state ----------
const S = {
  meta: null,
  tab: 'jobs',
  filters: null,
  jobs: [],
  total: 0,
  selected: null,
  detail: null,
  resumes: [],
  defaults: [],
  activeView: 'beginner',
};

async function loadMeta() {
  S.meta = await api('GET', '/api/state');
  if (!S.filters) S.filters = structuredClone(S.meta.defaultFilters);
  $('#demo-banner').hidden = !S.meta.demo;
  document.body.classList.toggle('demo', S.meta.demo);
  $('#scan-btn').hidden = S.meta.demo;
  renderScanStatus();
}

// ---------- scan ----------
function renderScanStatus() {
  const m = S.meta;
  const el = $('#scan-status');
  const btn = $('#scan-btn');
  if (m.scan.running) {
    const p = m.scan.progress;
    el.textContent = `Scanning ${p.current || ''} (${p.done}/${p.total})…`;
    btn.disabled = true;
  } else {
    const errs = m.sources.filter((s) => s.enabled && s.status?.last_error).length;
    const lastOk = m.sources.map((s) => s.status?.last_success_at).filter(Boolean).sort().pop();
    el.textContent = `Last successful scan: ${fmtTime(lastOk)}${errs ? ` · ${errs} source error${errs > 1 ? 's' : ''}` : ''}${m.scan.nextScheduledAt ? ` · next ${fmtTime(m.scan.nextScheduledAt)}` : ''}`;
    el.classList.toggle('err-text', errs > 0);
    btn.disabled = false;
  }
}
async function startScan(sourceIds) {
  await api('POST', '/api/scan', sourceIds ? { sourceIds } : {});
  pollScan();
}
async function pollScan() {
  const st = await api('GET', '/api/scan');
  S.meta.scan = { running: st.running, progress: st.progress, nextScheduledAt: st.nextScheduledAt };
  S.meta.sources = st.sources;
  renderScanStatus();
  if (st.running) setTimeout(pollScan, 1500);
  else {
    await loadMeta();
    toast('Scan finished');
    render();
  }
}
$('#scan-btn').addEventListener('click', () => startScan().catch((e) => toast(e.message, 'err')));

// ---------- tabs ----------
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  location.hash = b.dataset.tab;
});
// The open tab lives in the URL (#sources), so tabs can be linked and survive a reload.
function tabFromHash() {
  const [t, id] = location.hash.slice(1).split('/');
  S.openJobId = t === 'jobs' && Number(id) ? Number(id) : null;
  const btn = [...$('#tabs').children].find((x) => x.dataset.tab === t);
  S.tab = btn ? t : 'jobs';
  for (const x of $('#tabs').children) x.classList.toggle('active', x.dataset.tab === S.tab);
}
window.addEventListener('hashchange', () => { tabFromHash(); render(); });

async function render() {
  const app = $('#app');
  app.replaceChildren(h('div', { class: 'loading' }, 'Loading…'));
  try {
    const views = { jobs: renderJobs, tracker: renderTracker, resumes: renderResumes, profile: renderProfile, sources: renderSources, evaluate: renderEvaluate };
    const node = await views[S.tab]();
    app.replaceChildren(node);
  } catch (e) {
    app.replaceChildren(h('div', { class: 'error-box' }, e.message));
  }
}

// =====================================================================
// JOBS
// =====================================================================
async function fetchJobs() {
  const res = await api('GET', `/api/jobs?filters=${encodeURIComponent(JSON.stringify(S.filters))}`);
  S.jobs = res.jobs;
  S.total = res.total;
}

async function renderJobs() {
  await fetchJobs();
  const wrap = h('div', { class: 'jobs-layout' });
  const list = h('section', { class: 'results', id: 'results' });
  const detail = h('aside', { class: 'detail', id: 'detail' });
  wrap.append(renderFilters(), list, detail);
  fillResults(list);
  if (S.selected && S.jobs.some((j) => j.id === S.selected)) openDetail(S.selected, detail);
  else detail.append(emptyDetail());
  return wrap;
}

function emptyDetail() {
  const m = S.meta;
  const tips = [];
  if (!m.counts.total) tips.push('No postings yet. Press “Scan now” to fetch internships from the configured job boards.');
  const missing = ['expectedGraduation', 'usCitizen', 'workAuthorizedUS', 'willingToRelocate'].filter((k) => m.profile[k] === null || m.profile[k] === undefined || m.profile[k] === '');
  if (missing.length) tips.push(`Profile facts not set: ${missing.map((k) => PROFILE_LABELS[k]).join(', ')}. Postings that depend on them show “Needs review”.`);
  return h('div', { class: 'detail-empty' }, h('p', {}, 'Select a posting to see why it matched, eligibility evidence, and the resume that will be used.'), tips.map((t) => h('p', { class: 'tip' }, t)));
}

async function refreshResults() {
  await fetchJobs();
  const list = $('#results');
  if (list) fillResults(list);
  const count = $('#result-count');
  if (count) count.textContent = `${S.total} matching`;
}

function renderFilters() {
  const f = S.filters;
  const m = S.meta;
  const set = (patch, viewId = null) => { Object.assign(S.filters, patch); S.activeView = viewId; refreshResults().then(() => { const side = $('#filters'); if (side) side.replaceWith(renderFilters()); }); };

  const chip = (label, active, onclick, title) => h('button', { class: `chip ${active ? 'on' : ''}`, onclick, title }, label);
  const toggleIn = (key, val) => { const arr = new Set(f[key]); arr.has(val) ? arr.delete(val) : arr.add(val); set({ [key]: [...arr] }); };

  const views = [...m.builtinViews, ...m.savedViews.map((v) => ({ ...v, saved: true }))];
  const diffMode = JSON.stringify(f.difficulty);
  let search;
  const box = h('aside', { class: 'filters', id: 'filters' },
    h('div', { class: 'search' },
      (search = h('input', { type: 'search', placeholder: 'Search title, company, text…', value: f.q, onkeydown: (e) => { if (e.key === 'Enter') set({ q: search.value }); } })),
      h('button', { onclick: () => set({ q: search.value }) }, 'Go')),
    h('div', { class: 'count', id: 'result-count' }, `${S.total} matching`),

    h('h4', {}, 'Views'),
    h('div', { class: 'chips' }, views.map((v) => h('span', { class: 'view-chip' },
      chip(v.name, S.activeView === (v.saved ? `s${v.id}` : v.id), () => { S.filters = { ...structuredClone(m.defaultFilters), ...v.filters }; S.activeView = v.saved ? `s${v.id}` : v.id; refreshResults().then(() => $('#filters').replaceWith(renderFilters())); }),
      v.saved ? h('button', { class: 'x', title: 'Delete view', onclick: async () => { await api('DELETE', `/api/views/${v.id}`); await loadMeta(); $('#filters').replaceWith(renderFilters()); } }, '×') : null))),
    h('button', { class: 'link', onclick: async () => {
      const name = prompt('Name this view:');
      if (!name) return;
      await api('POST', '/api/views', { name, filters: S.filters });
      await loadMeta();
      $('#filters').replaceWith(renderFilters());
      toast('View saved');
    } }, '+ Save current filters as a view'),

    h('h4', {}, 'Difficulty'),
    h('div', { class: 'seg' },
      chip('Beginner-friendly', diffMode === '["Beginner-friendly"]', () => set({ difficulty: ['Beginner-friendly'] })),
      chip('+ Stretch', diffMode === '["Beginner-friendly","Stretch"]', () => set({ difficulty: ['Beginner-friendly', 'Stretch'] })),
      chip('All levels', !f.difficulty.length, () => set({ difficulty: [] }))),
    h('div', { class: 'chips small' }, ['Experienced', 'Unclear'].map((d) => chip(`Only ${d}`, diffMode === JSON.stringify([d]), () => set({ difficulty: [d] })))),

    h('h4', {}, 'Role'),
    h('div', { class: 'chips' }, Object.entries(m.categories).map(([k, label]) => chip(label, f.categories.includes(k), () => toggleIn('categories', k)))),
    h('h4', {}, 'Industry'),
    h('div', { class: 'chips' }, Object.entries(m.industries).map(([k, label]) => chip(label, f.industries.includes(k), () => toggleIn('industries', k)))),
    h('h4', {}, 'Eligibility'),
    h('div', { class: 'chips' }, [['confirmed', 'Confirmed'], ['likely', 'Likely'], ['review', 'Needs review'], ['no', 'Not eligible']].map(([k, l]) => chip(l, f.eligibility.includes(k), () => toggleIn('eligibility', k)))),

    h('h4', {}, 'Options'),
    checkbox('Remote only', f.remoteOnly, (v) => set({ remoteOnly: v })),
    checkbox(`Only my countries (${(m.profile.countries || []).join(', ') || 'any'})`, f.myCountries, (v) => set({ myCountries: v })),
    checkbox('Deadline within 14 days', f.deadlineSoon, (v) => set({ deadlineSoon: v })),
    checkbox('Needs review only', f.needsReview, (v) => set({ needsReview: v })),
    checkbox('Hide “Not eligible”', f.hideIneligible, (v) => set({ hideIneligible: v })),
    checkbox('Include other (non-target) roles', f.includeOther, (v) => set({ includeOther: v })),
    checkbox('Include closed postings', f.includeClosed, (v) => set({ includeClosed: v })),

    h('h4', {}, 'Tracker status'),
    h('div', { class: 'chips small' }, ['untracked', ...m.trackerStatuses].map((s) => chip(s, f.trackerStatus.includes(s), () => toggleIn('trackerStatus', s)))),

    h('h4', {}, 'Sort'),
    select([['score', 'Fit score'], ['posted', 'Newest'], ['deadline', 'Deadline'], ['company', 'Company']], f.sort, (v) => set({ sort: v })),

    h('div', { class: 'filter-actions' },
      h('a', { class: 'button', href: `/api/export/jobs.csv?filters=${encodeURIComponent(JSON.stringify(f))}` }, 'Export these to CSV'),
      h('button', { class: 'link', onclick: () => { S.filters = structuredClone(m.defaultFilters); S.activeView = 'beginner'; refreshResults().then(() => $('#filters').replaceWith(renderFilters())); } }, 'Reset filters')),
  );
  return box;
}

function checkbox(label, checked, onchange) {
  return h('label', { class: 'check' }, h('input', { type: 'checkbox', checked, onchange: (e) => onchange(e.target.checked) }), label);
}
function select(options, value, onchange, attrs = {}) {
  return h('select', { ...attrs, onchange: (e) => onchange(e.target.value) }, options.map(([v, l]) => h('option', { value: v, ...(String(v) === String(value) ? { selected: true } : {}) }, l)));
}

function fillResults(list) {
  list.replaceChildren();
  if (!S.jobs.length) {
    list.append(h('div', { class: 'empty' },
      h('p', {}, S.meta.counts.total ? 'No postings match these filters.' : 'No postings yet.'),
      S.meta.counts.total ? h('p', { class: 'muted' }, 'Beginner-friendly is the default. Try “+ Stretch” or “All levels”, or turn off “Only my countries”.') : h('button', { class: 'primary', onclick: () => startScan() }, 'Scan now')));
    return;
  }
  for (const j of S.jobs) list.append(jobCard(j));
}

function jobCard(j) {
  const missing = j.eligibility.missingProfile || [];
  const card = h('article', { class: `card ${S.selected === j.id ? 'selected' : ''} ${j.status === 'closed' ? 'closed' : ''}`, onclick: (e) => { if (e.target.closest('a,button,select')) return; selectJob(j.id); } },
    h('div', { class: 'card-top' },
      h('div', {},
        h('div', { class: 'title' }, j.title),
        h('div', { class: 'sub' }, j.company, ' · ', j.location || 'Location not listed', j.remote && j.remote !== 'onsite' && j.remote !== 'unknown' ? h('span', { class: 'pill' }, j.remote) : null)),
      h('div', { class: 'score', title: 'Explainable fit score (not a probability of being hired)' }, Math.round(j.score.total))),
    h('div', { class: 'badges' },
      h('span', { class: 'tag cat' }, j.categoryLabel),
      j.industries.filter((i) => i !== 'tech').map((i) => h('span', { class: 'tag' }, S.meta.industries[i] || i)),
      h('span', { class: `badge ${ELIG_CLASS[j.eligibility.overall]}` }, j.eligibility.label),
      h('span', { class: `badge ${DIFF_CLASS[j.difficulty.label]}` }, j.difficulty.label),
      j.score.deadlineSoon ? h('span', { class: 'badge bad' }, `Closes in ${j.score.daysToClose}d`) : null,
      j.status === 'closed' ? h('span', { class: 'badge muted' }, `Closed ${fmtDate(j.closedAt)}`) : null,
      changeBadge(j),
      j.tracker?.status ? h('span', { class: 'badge track' }, j.tracker.status) : null),
    h('p', { class: 'why' }, h('b', {}, 'Why it matched: '), j.matchedOn ? `${j.categoryLabel} title (“${j.matchedOn}”). ` : 'Not a target role family. ', j.difficulty.explanation),
    h('p', { class: 'why' }, h('b', {}, 'Eligibility: '), j.eligibility.reason),
    missing.length ? h('p', { class: 'missing' }, 'Missing profile facts: ', missing.map((k) => h('span', { class: 'mini warn' }, PROFILE_LABELS[k] || k))) : null,
    j.skillGaps.length ? h('p', { class: 'missing' }, 'Skill gaps: ', j.skillGaps.slice(0, 6).map((s) => h('span', { class: `mini ${SKILL_CLASS[s.status]}`, title: s.status }, s.skill))) : null,
    h('div', { class: 'card-foot' },
      h('span', { class: 'muted' }, `Posted ${j.postedAt ? fmtDate(j.postedAt) : 'date unknown'}${j.score.ageDays !== null ? ` (${ago(j.score.ageDays)})` : ''}${j.closeDate ? ` · closes ${fmtDate(j.closeDate)}` : ''} · ${j.sourceId}, fetched ${fmtTime(j.fetchedAt)}`),
      h('span', { class: 'muted' }, j.resume.name ? `Resume: ${j.resume.name}` : 'No resume selected'),
      h('span', { class: 'actions' },
        ext(j.postingUrl, 'Original posting ↗'),
        j.tracker?.status ? null : h('button', { class: 'small', onclick: () => quickTrack(j.id, 'Interested') }, 'Interested'),
        h('button', { class: 'small ghost', onclick: () => quickTrack(j.id, 'Dismissed') }, 'Dismiss'))),
  );
  return card;
}

function changeBadge(j) {
  const days = (s) => (s ? (Date.now() - new Date(s).getTime()) / 86400000 : Infinity);
  if (j.reopenedCount && j.status === 'open') return h('span', { class: 'badge ok', title: 'This posting closed and was published again' }, 'Reopened');
  if (days(j.dateFound) <= 2) return h('span', { class: 'badge ok', title: `First seen ${fmtTime(j.dateFound)}` }, 'New');
  if (j.lastChangedAt && j.lastChangedAt !== j.dateFound && days(j.lastChangedAt) <= 7) return h('span', { class: 'badge ok', title: 'Text changed since first seen; see History in the details' }, `Updated ${fmtDate(j.lastChangedAt)}`);
  return null;
}

async function quickTrack(id, status) {
  await api('PUT', `/api/tracker/${id}`, { status });
  toast(status === 'Dismissed' ? 'Dismissed (find it again under Tracker status → Dismissed)' : `Marked ${status}`);
  await refreshResults();
  if (S.selected === id) openDetail(id);
}

function selectJob(id) {
  S.selected = id;
  for (const c of document.querySelectorAll('.card')) c.classList.remove('selected');
  openDetail(id);
  const idx = S.jobs.findIndex((j) => j.id === id);
  const cards = document.querySelectorAll('.card');
  if (cards[idx]) cards[idx].classList.add('selected');
}

async function openDetail(id, host = $('#detail')) {
  if (!host) return;
  host.replaceChildren(h('div', { class: 'loading' }, 'Loading…'));
  const [d, lib, hist] = await Promise.all([api('GET', `/api/jobs/${id}`), api('GET', '/api/resumes'), api('GET', `/api/jobs/${id}/history`)]);
  d.postingHistory = hist;
  S.detail = d;
  S.resumes = lib.resumes;
  host.replaceChildren(renderDetail(d));
  host.scrollTop = 0;
}

function renderDetail(d) {
  const comp = d.score.components;
  const tr = d.tracker || {};
  const resumeSel = select([['', d.resume.source === 'override' ? 'Use recommendation' : `Recommended: ${d.resume.name || 'none'}`], ...S.resumes.map((r) => [r.id, `${r.name} (${r.filename})`])],
    d.tracker?.resumeId || '', async (v) => { await api('PUT', `/api/tracker/${d.id}`, { resumeId: v ? Number(v) : null }); toast('Resume for this job updated'); openDetail(d.id); refreshResults(); });

  return h('div', { class: 'detail-inner' },
    h('div', { class: 'detail-head' },
      h('button', { class: 'detail-close', title: 'Close', 'aria-label': 'Close details', onclick: () => { S.selected = null; document.querySelectorAll('.card.selected').forEach((c) => c.classList.remove('selected')); $('#detail').replaceChildren(emptyDetail()); } }, '×'),
      h('h2', {}, d.title),
      h('div', { class: 'sub' }, d.company, ' · ', d.location || 'Location not listed', ' · ', d.employmentType || 'type not stated', d.pay ? ` · ${d.pay}` : ''),
      h('div', { class: 'link-row' },
        ext(d.postingUrl, 'Open original posting ↗', 'button'),
        d.status === 'open' ? h('button', { class: 'primary', onclick: () => openApplyFlow(d.id) }, 'Prepare application') : h('span', { class: 'badge muted' }, 'Posting closed'),
      ),
      h('div', { class: 'muted small-text' }, `Source: ${d.sourceType} (${d.sourceId}) · fetched ${fmtTime(d.fetchedAt)} · first found ${fmtDate(d.dateFound)}${d.requisitionId ? ` · req ${d.requisitionId}` : ''}`,
        d.altSources.length ? ` · also listed on ${d.altSources.map((a) => a.sourceId).join(', ')}` : '')),

    section('Fit score', h('div', {},
      h('div', { class: 'score-big' }, Math.round(d.score.total), h('span', {}, ' / 100')),
      h('p', { class: 'muted small-text' }, 'A ranking aid built from the components below. It is not a probability of being hired.'),
      h('table', { class: 'components' }, Object.entries(comp).map(([k, c]) => h('tr', {},
        h('td', {}, { role: 'Role fit', eligibility: 'Eligibility confidence', student: 'Internship / beginner fit', skills: 'Skills fit', preference: 'Your priority / industry', freshness: 'Freshness / deadline' }[k]),
        h('td', { class: 'num' }, `${c.points} / ${c.weight}`),
        h('td', { class: 'muted' }, c.why)))))),

    section(`Eligibility: ${d.eligibility.label}`, h('div', {},
      h('p', {}, d.eligibility.reason),
      h('ul', { class: 'checks' }, d.eligibilityChecks.filter((c) => c.status !== 'na').map((c) => h('li', {},
        h('span', { class: `badge ${STATUS_CLASS[c.status]}` }, { pass: 'OK', likely: 'Likely', review: 'Needs review', fail: 'Blocker', na: '—' }[c.status]),
        h('b', {}, ` ${c.label}${c.hard ? '' : ' (preference)'}: `), c.reason,
        c.evidence ? h('blockquote', {}, c.evidence) : null))),
      d.eligibility.missingProfile.length ? h('p', { class: 'tip' }, 'Set these in Profile to resolve “Needs review”: ', d.eligibility.missingProfile.map((k) => PROFILE_LABELS[k] || k).join(', '), '. ', h('button', { class: 'link', onclick: () => gotoTab('profile') }, 'Open Profile')) : null,
    ), d.eligibility.overall),

    section(`Difficulty: ${d.difficulty.label}`, h('div', {},
      h('p', {}, d.difficulty.explanation),
      d.difficultyDetail.evidence.map((e) => h('blockquote', {}, e.text)),
      d.difficultyDetail.notes.map((n) => h('p', { class: 'muted small-text' }, n)),
      skillList('Required skills', d.difficultyDetail.required),
      skillList('Preferred skills', d.difficultyDetail.preferred),
      h('p', { class: 'muted small-text' }, 'Green = shown in your profile/resume, amber = adjacent or learnable, red = missing, grey = alternative in an “any of” list. ', h('button', { class: 'link', onclick: () => gotoTab('profile') }, 'Adjust your experience profile')),
    )),

    section('Resume for this job', h('div', {},
      d.resume.id ? h('p', {}, h('b', {}, d.resume.name), ` (${d.resume.filename}) — ${d.resume.reason}`) : h('p', {}, 'No resumes uploaded yet. ', h('button', { class: 'link', onclick: () => gotoTab('resumes') }, 'Upload one')),
      d.resume.id ? h('div', { class: 'link-row' },
        ext(`/api/resumes/${d.resume.id}/file`, 'Preview ↗'),
        h('a', { href: `/api/resumes/${d.resume.id}/file?download=1` }, 'Download'),
        h('button', { class: 'link', onclick: () => openTailoring(d) }, 'Suggest a tailored copy…')) : null,
      S.resumes.length ? h('label', { class: 'field' }, 'Override for this job', resumeSel) : null,
      d.resume.alternatives?.length > 1 ? h('p', { class: 'muted small-text' }, 'Other candidates: ', d.resume.alternatives.slice(1).map((a) => `${a.name} (${a.reason.replace('Recommended: ', '')})`).join(' · ')) : null,
    )),

    section('Tracker', trackerEditor(d, tr)),

    section('Posting text', h('pre', { class: 'desc' }, d.description || '(no description)'), null, true),

    section(`Posting history (${d.postingHistory.versions.length} version${d.postingHistory.versions.length === 1 ? '' : 's'})`, postingHistoryView(d), null, true),

    d.events?.length ? section('Your activity', h('ul', { class: 'events' }, d.events.map((e) => h('li', {}, `${fmtTime(e.at)} — ${e.kind === 'status' ? `status ${e.detail.from || 'none'} → ${e.detail.to || 'none'}` : e.kind === 'applied' ? `applied with ${e.detail.resume ? e.detail.resume.name : 'no resume recorded'}` : e.kind}`)))) : null,
  );
}

function postingHistoryView(d) {
  const ph = d.postingHistory;
  const label = { first_seen: 'First seen', changed: 'Changed', closed: 'Closed (no longer listed)', reopened: 'Reopened' };
  return h('div', {},
    h('p', { class: 'muted small-text' }, `First seen ${fmtTime(d.dateFound)} · last seen ${fmtTime(d.lastSeen)}${d.reopenedCount ? ` · reopened ${d.reopenedCount}×` : ''}`),
    h('ul', { class: 'events' }, ph.events.map((e) => h('li', {},
      h('b', {}, `${fmtTime(e.at)} — ${label[e.kind] || e.kind}`), e.detail.backfilled ? h('span', { class: 'muted small-text' }, ' (from the first scan)') : null,
      e.kind === 'changed' ? h('div', { class: 'small-text' }, e.detail.summary || '',
        (e.detail.requirementsAdded || []).map((l) => h('div', { class: 'diff add' }, '+ ', l)),
        (e.detail.requirementsRemoved || []).map((l) => h('div', { class: 'diff del' }, '− ', l))) : null))));
}

function section(title, body, tone, collapsed = false) {
  const det = h('details', { class: `section ${tone ? 'tone-' + tone : ''}`, ...(collapsed ? {} : { open: true }) }, h('summary', {}, title), body);
  return det;
}
function skillList(title, skills) {
  if (!skills.length) return h('p', { class: 'muted small-text' }, `${title}: none listed.`);
  return h('div', { class: 'skills' }, h('span', { class: 'label' }, `${title}: `), skills.map((s) => h('span', { class: `mini ${SKILL_CLASS[s.status]}`, title: `${s.status}${s.via ? ' — ' + s.via : ''}\n“${s.quote}”` }, s.skill)));
}
function trackerEditor(d, tr) {
  let notes, date, status;
  return h('div', { class: 'tracker-edit' },
    h('label', { class: 'field' }, 'Status', (status = select([['', '— not tracked —'], ...S.meta.trackerStatuses.map((s) => [s, s])], tr.status || '', () => {}))),
    h('label', { class: 'field' }, 'Application date', (date = h('input', { type: 'date', value: tr.appliedDate || '' }))),
    h('label', { class: 'field wide' }, 'Notes', (notes = h('textarea', { rows: 3 }, tr.notes || ''))),
    h('button', { onclick: async () => {
      await api('PUT', `/api/tracker/${d.id}`, { status: status.value || null, appliedDate: date.value || null, notes: notes.value });
      toast('Tracker saved');
      refreshResults();
      openDetail(d.id);
    } }, 'Save'),
    h('p', { class: 'muted small-text' }, 'Mark “Applied” here only if you applied outside the guided flow.'));
}
function gotoTab(tab) {
  if (location.hash.slice(1) === tab) { tabFromHash(); render(); } else location.hash = tab;
}

// ---------- modals ----------
function modal(title, body, { wide = false, onclose } = {}) {
  const root = $('#modal-root');
  const close = () => { root.replaceChildren(); onclose?.(); };
  const m = h('div', { class: 'backdrop', onclick: (e) => { if (e.target === m) close(); } },
    h('div', { class: `modal ${wide ? 'wide' : ''}`, role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'modal-head' }, h('h3', {}, title), h('button', { class: 'x', onclick: close, 'aria-label': 'Close' }, '×')),
      body));
  root.replaceChildren(m);
  return close;
}

// Guided application: review screen -> open official page -> explicit "I submitted" confirmation.
async function openApplyFlow(jobId, resumeId = null) {
  const p = await api('GET', `/api/apply/${jobId}/prepare${resumeId ? `?resumeId=${resumeId}` : ''}`);
  let reviewed, submitted, confirmBtn, openBtn;
  const answerInputs = [];
  const copyBtn = (text) => h('button', { class: 'small ghost', onclick: () => navigator.clipboard.writeText(text).then(() => toast('Copied')) }, 'Copy');
  const update = () => {
    openBtn.disabled = !reviewed.checked || !p.resume || p.job.status !== 'open';
    confirmBtn.disabled = !(reviewed.checked && submitted.checked);
  };
  const body = h('div', { class: 'apply' },
    h('p', { class: 'notice' }, p.note),
    h('div', { class: 'review-grid' },
      h('div', {}, h('div', { class: 'label' }, 'Employer'), h('div', { class: 'big' }, p.job.company)),
      h('div', {}, h('div', { class: 'label' }, 'Role'), h('div', { class: 'big' }, p.job.title), h('div', { class: 'muted' }, p.job.location)),
      h('div', {}, h('div', { class: 'label' }, 'Resume to attach'),
        p.resume ? [h('div', { class: 'big' }, p.resume.name), h('div', { class: 'muted' }, `${p.resume.filename} · uploaded ${fmtDate(p.resume.uploadedAt)}`), h('div', { class: 'muted small-text' }, p.resumeReason),
          h('div', { class: 'link-row' }, ext(`/api/resumes/${p.resume.id}/file`, 'Preview ↗'), h('a', { href: `/api/resumes/${p.resume.id}/file?download=1` }, 'Download to attach'))]
          : h('div', { class: 'err-text' }, 'No resume selected. Upload one in Resumes first.'),
        S.resumes.length > 1 ? h('label', { class: 'field' }, 'Change', select(S.resumes.map((r) => [r.id, `${r.name} (${r.filename})`]), p.resume?.id || '', (v) => openApplyFlow(jobId, Number(v)))) : null),
      h('div', {}, h('div', { class: 'label' }, 'Eligibility'), h('span', { class: `badge ${ELIG_CLASS[p.eligibility.overall]}` }, p.eligibility.label), h('div', { class: 'muted small-text' }, p.eligibility.reason)),
    ),
    h('h4', {}, 'Prepared fields (from your Profile)'),
    h('table', { class: 'fields' }, p.fields.map((f) => h('tr', {}, h('td', {}, f.label), h('td', {}, f.missing ? h('span', { class: 'muted' }, 'not set') : f.value), h('td', {}, f.missing ? null : copyBtn(f.value))))),
    p.answers.length ? h('h4', {}, 'Your saved answers (edit before copying)') : null,
    p.answers.map((a) => { const ta = h('textarea', { rows: 3 }, a.answer); answerInputs.push({ question: a.question, el: ta }); return h('div', { class: 'answer' }, h('div', { class: 'label' }, a.question), ta, copyBtn(a.answer)); }),
    h('p', { class: 'muted small-text' }, p.storeSensitiveAnswers ? 'Answers will be saved with this application record (enabled in Profile).' : 'Answers are not stored after you close this screen (change in Profile).'),
    h('div', { class: 'steps' },
      h('label', { class: 'check strong' }, (reviewed = h('input', { type: 'checkbox', onchange: () => update() })), 'I reviewed the employer, role, selected resume and answers above.'),
      (openBtn = h('button', { class: 'primary', disabled: true, onclick: async () => {
        window.open(safeUrl(p.job.applyUrl || p.job.postingUrl), '_blank', 'noopener,noreferrer');
        if (!S.meta.demo) await api('POST', `/api/apply/${jobId}/opened`, { resumeId: p.resume?.id || null }).catch(() => {});
        toast('Opened the official application page. Attach the resume and submit there.');
      } }, `Open official application at ${hostOf(p.job.applyUrl)} ↗`)),
      h('hr'),
      h('label', { class: 'check strong' }, (submitted = h('input', { type: 'checkbox', onchange: () => update() })), `I submitted this application to ${p.job.company} myself.`),
      (confirmBtn = h('button', { class: 'confirm', disabled: true, onclick: async () => {
        try {
          await api('POST', `/api/apply/${jobId}/confirm`, { confirmed: true, reviewed: true, resumeId: p.resume?.id || null, answers: answerInputs.map((a) => ({ question: a.question, answer: a.el.value })) });
          close();
          toast('Recorded as Applied');
          refreshResults();
          openDetail(jobId);
        } catch (e) { toast(e.message, 'err'); }
      } }, 'Confirm: mark as Applied')),
    ));
  const close = modal('Review before applying', body, { wide: true });
}
const hostOf = (u) => { try { return new URL(u).host; } catch { return 'employer site'; } };

async function openTailoring(d) {
  const t = await api('GET', `/api/jobs/${d.id}/tailoring?resumeId=${d.resume.id}`);
  const checks = t.suggestions.map((s) => ({ s, box: h('input', { type: 'checkbox', checked: s.kind !== 'preferred' }) }));
  let name;
  const body = h('div', {},
    h('p', {}, `Proposed changes for a copy of “${t.resume.name}”. Your original file is never edited. The copy is saved as a new version with your accepted checklist; edit the copy in your own editor and re-upload it if you change the file.`),
    checks.length ? h('ul', { class: 'suggest' }, checks.map(({ s, box }) => h('li', {}, h('label', { class: 'check' }, box, h('span', {}, h('span', { class: 'tag' }, s.kind), ' ', s.text)), s.quote ? h('blockquote', {}, s.quote) : null)))
      : h('p', { class: 'muted' }, 'No gaps found between this posting and the resume.'),
    h('label', { class: 'field' }, 'Name for the tailored copy', (name = h('input', { value: `${t.resume.name} — ${d.company}` }))),
    h('div', { class: 'link-row' },
      h('button', { class: 'primary', disabled: S.meta.demo, onclick: async () => {
        const r = await api('POST', `/api/resumes/${t.resume.id}/tailor`, { name: name.value, checklist: checks.filter((c) => c.box.checked).map((c) => c.s.text) });
        await api('PUT', `/api/tracker/${d.id}`, { resumeId: r.id });
        close();
        toast('Tailored copy created and selected for this job');
        openDetail(d.id);
      } }, 'Create tailored copy'),
      h('button', { class: 'ghost', onclick: () => close() }, 'Cancel')));
  const close = modal('Review proposed tailoring', body);
}

// =====================================================================
// TRACKER
// =====================================================================
async function renderTracker() {
  const rows = await api('GET', '/api/tracker');
  const byStatus = S.meta.trackerStatuses.map((s) => [s, rows.filter((r) => r.status === s).length]);
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h2', {}, 'Application tracker'),
      h('div', { class: 'link-row' }, h('a', { class: 'button', href: '/api/export/tracker.csv' }, 'Export tracker CSV'))),
    h('div', { class: 'chips' }, byStatus.map(([s, n]) => h('span', { class: 'tag' }, `${s}: ${n}`))),
    rows.length ? h('table', { class: 'grid' },
      h('thead', {}, h('tr', {}, ['Status', 'Applied', 'Role', 'Resume', 'Notes', 'Posting', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, rows.map((r) => {
        let notes, date, st;
        return h('tr', {},
          h('td', {}, (st = select(S.meta.trackerStatuses.map((s) => [s, s]), r.status, () => {}))),
          h('td', {}, (date = h('input', { type: 'date', value: r.applied_date || '' }))),
          h('td', {}, h('b', {}, r.title), h('div', { class: 'muted' }, `${r.company} · ${r.location || ''}`), r.job_status === 'closed' ? h('span', { class: 'badge muted' }, 'posting closed') : null),
          h('td', {}, r.resume_name ? `${r.resume_name}` : h('span', { class: 'muted' }, '—')),
          h('td', {}, (notes = h('textarea', { rows: 2 }, r.notes || ''))),
          h('td', {}, ext(r.posting_url, 'Posting ↗')),
          h('td', {}, h('button', { class: 'small', onclick: async () => {
            await api('PUT', `/api/tracker/${r.job_id}`, { status: st.value, appliedDate: date.value || null, notes: notes.value });
            toast('Saved');
          } }, 'Save'), h('button', { class: 'small ghost', onclick: () => { S.selected = r.job_id; S.filters = { ...structuredClone(S.meta.defaultFilters), difficulty: [], hideIneligible: false, includeOther: true, includeClosed: true, myCountries: false, trackerStatus: [r.status] }; S.activeView = null; gotoTab('jobs'); } }, 'Open')));
      })))
      : h('p', { class: 'empty' }, 'Nothing tracked yet. Mark postings as Interested from the Jobs tab.'));
}

// =====================================================================
// RESUMES
// =====================================================================
async function renderResumes() {
  const lib = await api('GET', '/api/resumes');
  S.resumes = lib.resumes;
  S.defaults = lib.defaults;
  const tags = S.meta.resumeTags;
  let file, name;
  const tagBoxes = tags.map((t) => ({ t, box: h('input', { type: 'checkbox' }) }));
  const upload = h('div', { class: 'panel' },
    h('h3', {}, 'Upload a resume version'),
    S.meta.demo ? h('p', { class: 'notice' }, 'Uploads are disabled in demo mode.') : null,
    h('div', { class: 'form-row' },
      h('label', { class: 'field' }, 'File (PDF, DOCX, TXT, MD; max 10 MB)', (file = h('input', { type: 'file', accept: '.pdf,.docx,.txt,.md' }))),
      h('label', { class: 'field' }, 'Version name', (name = h('input', { placeholder: 'e.g. FDE v3 — Dec 2026' })))),
    h('div', { class: 'chips' }, tagBoxes.map(({ t, box }) => h('label', { class: 'check inline' }, box, t))),
    h('button', { class: 'primary', disabled: S.meta.demo, onclick: async () => {
      const f = file.files[0];
      if (!f) return toast('Choose a file first', 'err');
      try {
        const r = await api('POST', '/api/resumes', await f.arrayBuffer(), { raw: true, headers: { 'X-Filename': encodeURIComponent(f.name), 'X-Name': encodeURIComponent(name.value || ''), 'X-Tags': encodeURIComponent(tagBoxes.filter((x) => x.box.checked).map((x) => x.t).join(',')), 'Content-Type': 'application/octet-stream' } });
        toast(`Uploaded “${r.name}”: ${r.extractedSkills.length} skills detected. Review what was extracted.`);
        await render();
        openResumeReview(r.id);
      } catch (e) { toast(e.message, 'err'); }
    } }, 'Upload'),
    h('p', { class: 'muted small-text' }, 'Files are stored only on this computer in your data folder. Text is extracted locally to detect skills; nothing is sent to any AI service.'));

  const list = h('div', { class: 'resume-list' }, S.resumes.length ? S.resumes.map(resumeCard) : h('p', { class: 'empty' }, 'No resumes yet.'));

  const cats = Object.entries(S.meta.categories);
  const inds = Object.entries(S.meta.industries);
  const current = (c, i) => S.defaults.find((d) => d.role_category === c && d.industry === i)?.resume_id || '';
  const opts = [['', '—'], ...S.resumes.map((r) => [r.id, r.name])];
  const matrix = h('div', { class: 'panel' },
    h('h3', {}, 'Default resume by role and industry'),
    h('p', { class: 'muted small-text' }, 'Most specific match wins: role + industry, then role + any, then any + industry, then the overall default. Without defaults, the best tag/skill match is recommended.'),
    h('table', { class: 'grid matrix' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Role \\ Industry'), h('th', {}, 'Any'), inds.map(([, l]) => h('th', {}, l)))),
      h('tbody', {}, [['*', 'Any role'], ...cats].map(([c, cl]) => h('tr', {}, h('th', {}, cl),
        ['*', ...inds.map(([i]) => i)].map((i) => h('td', {}, select(opts, current(c, i), async (v) => {
          await api('PUT', '/api/resume-defaults', { roleCategory: c, industry: i, resumeId: v ? Number(v) : null });
          toast('Default saved');
        }))))))));

  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h2', {}, 'Resume library'), h('a', { class: 'button', href: '/api/export/backup.zip', onclick: (e) => { if (!confirm('The backup contains your résumé files, profile (including any eligibility answers and GPA), and application tracker. Store it somewhere private and do not upload or share it. Continue?')) e.preventDefault(); } }, 'Export backup (.zip)')),
    upload, list, S.resumes.length ? matrix : null);
}

function resumeCard(r) {
  let name, extra;
  const tagBoxes = S.meta.resumeTags.map((t) => ({ t, box: h('input', { type: 'checkbox', checked: r.tags.includes(t) }) }));
  return h('div', { class: 'panel resume' },
    h('div', { class: 'resume-head' },
      h('div', {}, h('b', {}, r.name), ' ', r.reviewedAt ? h('span', { class: 'mini good' }, 'reviewed') : h('span', { class: 'mini warn' }, 'extraction not reviewed'), h('div', { class: 'muted' }, `${r.filename} · ${(r.size / 1024).toFixed(0)} KB · uploaded ${fmtDate(r.uploadedAt)}${r.parentId ? ` · tailored from #${r.parentId}` : ''}`)),
      h('div', { class: 'link-row' }, h('button', { class: 'small', onclick: () => openResumeReview(r.id) }, 'Review extraction'), ext(`/api/resumes/${r.id}/file`, 'Preview ↗'), h('a', { href: `/api/resumes/${r.id}/file?download=1` }, 'Download'),
        h('button', { class: 'small danger', onclick: async () => {
          if (!confirm(`Delete “${r.name}” (${r.filename}) from this computer? This permanently removes the stored file and cannot be undone.`)) return;
          await api('DELETE', `/api/resumes/${r.id}`);
          toast('Deleted');
          render();
        } }, 'Delete'))),
    r.parseNote ? h('p', { class: 'notice' }, r.parseNote) : null,
    h('label', { class: 'field' }, 'Version name', (name = h('input', { value: r.name }))),
    h('div', { class: 'chips' }, tagBoxes.map(({ t, box }) => h('label', { class: 'check inline' }, box, t))),
    h('div', { class: 'skills' }, h('span', { class: 'label' }, 'Skills used for matching: '), r.skills.length ? r.skills.map((s) => h('span', { class: 'mini good' }, s)) : h('span', { class: 'muted' }, 'none detected')),
    h('label', { class: 'field' }, 'Extra skills the parser missed (comma-separated)', (extra = h('input', { value: r.extraSkills.join(', ') }))),
    r.notes ? h('pre', { class: 'notes' }, r.notes) : null,
    h('button', { onclick: async () => {
      await api('PATCH', `/api/resumes/${r.id}`, { name: name.value, tags: tagBoxes.filter((x) => x.box.checked).map((x) => x.t), extraSkills: extra.value.split(',').map((s) => s.trim()).filter(Boolean) });
      toast('Saved');
      render();
    } }, 'Save'));
}

// Review what the parser extracted from a résumé: keep or reject each detected skill (with the
// line it came from), add missed skills, and choose which proposed education facts, if any, to
// copy into the profile. Nothing is applied until the user saves, and each field is opt-in.
async function openResumeReview(id) {
  const rv = await api('GET', `/api/resumes/${id}/review`);
  const r = rv.resume;
  const keep = new Map(rv.detected.map((d) => [d.skill, h('input', { type: 'checkbox', checked: d.kept })]));
  let extraEl;
  const LABELS = { school: 'School', degreeLevel: 'Degree level', major: 'Major', minors: 'Minors', expectedGraduation: 'Expected graduation (YYYY-MM)', gpa: 'GPA' };
  const eduRows = Object.entries(rv.education).map(([k, e]) => {
    const input = h('input', { value: Array.isArray(e.value) ? e.value.join(', ') : e.value, class: 'grow' });
    const apply = h('input', { type: 'checkbox', disabled: e.same });
    return { k, e, input, apply };
  });
  const body = h('div', { class: 'review' },
    r.parseNote ? h('p', { class: 'notice' }, r.parseNote) : null,
    h('p', { class: 'muted small-text' }, 'Everything below was read from your file on this computer. Uncheck anything wrong, add what was missed. Education facts are only copied to your profile if you tick them.'),
    h('div', { class: 'review-grid' },
      h('div', {},
        h('h4', {}, `Detected skills (${rv.detected.length})`),
        rv.detected.length ? h('div', { class: 'skill-review' }, rv.detected.map((d) => h('label', { class: 'check skill-row', title: d.quote }, keep.get(d.skill), h('b', {}, d.skill), h('span', { class: 'muted small-text' }, `“${d.quote}”`)))) : h('p', { class: 'muted' }, 'No skills from the matching rules were found in the text.'),
        h('label', { class: 'field' }, 'Skills the parser missed (comma-separated)', (extraEl = h('input', { value: r.extraSkills.join(', '), list: 'skill-names' }))),
        h('datalist', { id: 'skill-names' }, rv.taxonomySkills.map((x) => h('option', { value: x }))),
        h('h4', {}, 'Proposed education facts'),
        eduRows.length ? h('table', { class: 'grid' },
          h('thead', {}, h('tr', {}, ['Copy to profile', 'Field', 'Value (editable)', 'Currently in profile', 'Found in'].map((x) => h('th', {}, x)))),
          h('tbody', {}, eduRows.map(({ k, e, input, apply }) => h('tr', {},
            h('td', {}, apply, e.same ? h('span', { class: 'muted small-text' }, ' same') : null),
            h('td', {}, LABELS[k] || k),
            h('td', {}, input, e.note ? h('div', { class: 'warn-text small-text' }, e.note) : null),
            h('td', {}, e.current === null || e.current === '' ? h('span', { class: 'muted' }, 'not set') : String(e.current)),
            h('td', { class: 'small-text' }, `“${e.quote}”`))))) : h('p', { class: 'muted' }, 'No education facts were clearly stated, so none are proposed.')),
      h('div', {},
        h('h4', {}, `Extracted text (${rv.text.length.toLocaleString()} characters)`),
        h('pre', { class: 'extracted' }, rv.text || '(no text could be read)'))),
    h('div', { class: 'modal-actions' },
      h('button', { class: 'primary', onclick: async () => {
        try {
          await api('PATCH', `/api/resumes/${id}`, {
            rejectedSkills: [...keep].filter(([, box]) => !box.checked).map(([s]) => s),
            extraSkills: extraEl.value.split(',').map((x) => x.trim()).filter(Boolean),
            reviewed: true,
          });
          const chosen = eduRows.filter((x) => x.apply.checked);
          if (chosen.length) {
            const p = structuredClone(S.meta.profile);
            for (const { k, input } of chosen) {
              const v = input.value.trim();
              p[k] = k === 'gpa' ? (v === '' ? null : Number(v)) : k === 'minors' ? v.split(',').map((x) => x.trim()).filter(Boolean) : v || null;
            }
            await api('PUT', '/api/profile', p);
            await loadMeta();
          }
          close();
          toast(chosen.length ? `Review saved; ${chosen.length} profile field(s) updated` : 'Review saved');
          render();
        } catch (e) { toast(e.message, 'err'); }
      } }, 'Save review'),
      h('button', { onclick: () => close() }, 'Cancel')));
  const close = modal(`Review extraction — ${r.name}`, body, { wide: true });
}

// Profile completeness: which unset facts are holding postings at "Needs review".
async function profileImpact() {
  try {
    const imp = await api('GET', '/api/profile/impact');
    const rows = Object.entries(imp.missing).sort((a, b) => b[1] - a[1]);
    return h('div', { class: 'panel' }, h('h3', {}, 'What is still unset'),
      h('p', { class: 'muted small-text' }, `${imp.needsReview} of ${imp.open} open postings are “Needs review”. These unset facts are the reason; the app will not guess them.`),
      rows.length ? h('table', { class: 'grid' }, h('tbody', {}, rows.map(([k, n]) => h('tr', {}, h('td', {}, PROFILE_LABELS[k] || k), h('td', { class: 'num' }, `${n} posting${n === 1 ? '' : 's'}`)))))
        : h('p', {}, 'Every eligibility fact that open postings ask about is set.'));
  } catch { return null; }
}

// =====================================================================
// PROFILE
// =====================================================================
async function renderProfile() {
  await loadMeta();
  const p = structuredClone(S.meta.profile);
  const tri = (label, key, help) => {
    const v = p[key];
    return h('label', { class: 'field' }, label,
      select([['', 'Not set (Needs review)'], ['true', 'Yes'], ['false', 'No']], v === true ? 'true' : v === false ? 'false' : '', (x) => { p[key] = x === '' ? null : x === 'true'; }),
      help ? h('span', { class: 'help' }, help) : null);
  };
  const text = (label, get, set, attrs = {}) => h('label', { class: 'field' }, label, h('input', { value: get() ?? '', oninput: (e) => set(e.target.value), ...attrs }));
  const list = (label, get, set) => text(label, () => (get() || []).join(', '), (v) => set(v.split(',').map((s) => s.trim()).filter(Boolean)));
  const num = (label, get, set, attrs = {}) => h('label', { class: 'field' }, label, h('input', { type: 'number', value: get() ?? '', oninput: (e) => set(e.target.value === '' ? null : Number(e.target.value)), ...attrs }));

  const impact = await profileImpact();
  const projectsText = (p.experience.projects || []).map((x) => `${x.name}: ${(x.skills || []).join(', ')}`).join('\n');
  const answersText = (p.application.savedAnswers || []).map((a) => `${a.question}\n${a.answer}`).join('\n---\n');
  let projectsEl, answersEl;

  const form = h('div', { class: 'page profile' },
    h('div', { class: 'page-head' }, h('h2', {}, 'Profile'), h('span', { class: 'muted' }, 'Stored locally in ', S.meta.dataDir)),
    h('p', { class: 'notice' }, 'Leave anything you have not decided as “Not set”. The app never guesses these; requirements that depend on them are shown as Needs review.'),
    impact,
    h('div', { class: 'panel' }, h('h3', {}, 'Education'),
      h('div', { class: 'form-grid' },
        text('School', () => p.school, (v) => (p.school = v)),
        text('Major', () => p.major, (v) => (p.major = v)),
        list('Minors', () => p.minors, (v) => (p.minors = v)),
        h('label', { class: 'field' }, 'Degree level', select([['bachelor', 'Bachelor’s'], ['master', 'Master’s'], ['phd', 'PhD'], ['associate', 'Associate']], p.degreeLevel, (v) => (p.degreeLevel = v))),
        tri('Currently enrolled', 'currentlyEnrolled'),
        tri('Transfer student', 'transferStudent'),
        h('label', { class: 'field' }, 'Current class year', select([['', 'Not set (Needs review)'], ['freshman', 'Freshman'], ['sophomore', 'Sophomore'], ['junior', 'Junior'], ['senior', 'Senior']], p.currentYear || '', (v) => (p.currentYear = v || null))),
        text('Expected graduation (YYYY-MM)', () => p.expectedGraduation, (v) => (p.expectedGraduation = v || null), { placeholder: 'Not set', pattern: '\\d{4}-\\d{2}' }),
        num('GPA (optional)', () => p.gpa, (v) => (p.gpa = v), { step: '0.01', min: 0, max: 4.5, placeholder: 'Not set' }))),
    h('div', { class: 'panel' }, h('h3', {}, 'Work authorization & clearance'),
      h('div', { class: 'form-grid' },
        tri('Authorized to work in the U.S.', 'workAuthorizedUS'),
        tri('Will need visa sponsorship', 'needsSponsorship'),
        tri('U.S. citizen', 'usCitizen'),
        tri('U.S. person (citizen or permanent resident)', 'usPerson', 'Used for ITAR/EAR export-control requirements.'),
        tri('Hold an active security clearance', 'hasClearance'),
        tri('Eligible to obtain a clearance', 'clearanceEligible'))),
    h('div', { class: 'panel' }, h('h3', {}, 'Location'),
      h('div', { class: 'form-grid' },
        tri('Willing to relocate', 'willingToRelocate'),
        list('Preferred locations (comma-separated)', () => p.preferredLocations, (v) => (p.preferredLocations = v)),
        tri('Open to remote', 'remoteOk'),
        list('Countries to show by default', () => p.countries, (v) => (p.countries = v)))),
    h('div', { class: 'panel' }, h('h3', {}, 'Experience profile'),
      h('p', { class: 'muted small-text' }, 'Combined with the selected resume to compute difficulty labels. Use this when the resume parser misses something.'),
      h('div', { class: 'form-grid' },
        num('Years of professional experience', () => p.experience.professionalYears, (v) => (p.experience.professionalYears = v), { min: 0, step: 0.5, placeholder: 'Not set (assumed 0)' }),
        num('Prior internships', () => p.experience.priorInternships, (v) => (p.experience.priorInternships = v), { min: 0, placeholder: 'Not set (assumed 0)' }),
        list('Skills you can demonstrate (comma-separated)', () => p.experience.skills, (v) => (p.experience.skills = v))),
      h('label', { class: 'field wide' }, 'Projects (one per line: Name: skill, skill)', (projectsEl = h('textarea', { rows: 4, placeholder: 'AEGIS: Python, React, SQL' }, projectsText))),
      h('p', { class: 'muted small-text' }, 'Skill names should match the taxonomy (e.g. Python, SQL, React, AWS, Machine Learning).')),
    h('div', { class: 'panel' }, h('h3', {}, 'Ranking preferences (0–1)'),
      h('div', { class: 'form-grid' },
        Object.entries(S.meta.categories).map(([k, l]) => num(`Role: ${l}`, () => p.preferences.categories[k], (v) => (p.preferences.categories[k] = v), { min: 0, max: 1, step: 0.05 })),
        Object.entries(S.meta.industries).map(([k, l]) => num(`Industry: ${l}`, () => p.preferences.industries[k], (v) => (p.preferences.industries[k] = v), { min: 0, max: 1, step: 0.05 })))),
    h('div', { class: 'panel' }, h('h3', {}, 'Scanning'),
      h('div', { class: 'form-grid' },
        num('Automatic scan every N hours (0 = off)', () => p.scan.intervalHours, (v) => (p.scan.intervalHours = v || 0), { min: 0, step: 1 })),
      h('p', { class: 'muted small-text' }, 'Scheduled scans run only while the app is open. Daily (24) is plenty; job boards change slowly.')),
    h('div', { class: 'panel' }, h('h3', {}, 'Application helper'),
      h('div', { class: 'form-grid' },
        text('Full name', () => p.name, (v) => (p.name = v)),
        text('Email', () => p.email, (v) => (p.email = v), { type: 'email' }),
        text('LinkedIn URL', () => p.links.linkedin, (v) => (p.links.linkedin = v)),
        text('GitHub URL', () => p.links.github, (v) => (p.links.github = v)),
        text('Portfolio URL', () => p.links.portfolio, (v) => (p.links.portfolio = v)),
        h('label', { class: 'field' }, 'Store answers with each application record', select([['false', 'No (default)'], ['true', 'Yes']], String(Boolean(p.application.storeSensitiveAnswers)), (v) => (p.application.storeSensitiveAnswers = v === 'true')))),
      h('label', { class: 'field wide' }, 'Saved answers (question on first line, answer below, separate with ---; {company} and {role} are filled in)', (answersEl = h('textarea', { rows: 6 }, answersText)))),
    h('div', { class: 'sticky-save' }, h('button', { class: 'primary', onclick: async () => {
      p.experience.projects = projectsEl.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [n, s = ''] = l.split(/:(.*)/s); return { name: n.trim(), skills: s.split(',').map((x) => x.trim()).filter(Boolean) }; });
      p.application.savedAnswers = answersEl.value.split(/\n---\n/).map((b) => { const [q, ...a] = b.split('\n'); return { question: (q || '').trim(), answer: a.join('\n').trim() }; }).filter((a) => a.question);
      try { await api('PUT', '/api/profile', p); toast('Profile saved; matches recalculated'); await loadMeta(); }
      catch (e) { toast(e.message, 'err'); }
    } }, 'Save profile')),
  );
  return form;
}

// =====================================================================
// SOURCES
// =====================================================================
async function renderSources() {
  await loadMeta();
  const cfgSources = S.meta.sources.map(({ status, openCount, ...s }) => s);
  const save = async (next) => { await api('PUT', '/api/sources', { sources: next }); toast('Sources saved'); await loadMeta(); render(); };

  const table = h('table', { class: 'grid' },
    h('thead', {}, h('tr', {}, ['On', 'Employer', 'Type / board', 'Industries', 'Priority', 'Open', 'Last success', 'Last run', 'Problems', ''].map((x) => h('th', {}, x)))),
    h('tbody', {}, S.meta.sources.map((s, i) => h('tr', { class: s.status?.last_error ? 'row-err' : '' },
      h('td', {}, h('input', { type: 'checkbox', checked: s.enabled, onchange: (e) => { cfgSources[i].enabled = e.target.checked; save(cfgSources); } })),
      h('td', {}, h('b', {}, s.company), h('div', { class: 'muted' }, s.id)),
      h('td', {}, `${s.type} / ${s.token}`, s.type === 'usajobs' && !S.meta.usajobsConfigured ? h('div', { class: 'err-text small-text' }, 'Needs USAJOBS_API_KEY in .env') : null),
      h('td', {}, (s.industries || []).join(', ')),
      h('td', {}, h('input', { type: 'number', min: 0, max: 1, step: 0.1, value: s.priority ?? 0.5, class: 'tiny', onchange: (e) => { cfgSources[i].priority = Number(e.target.value); save(cfgSources); } })),
      h('td', { class: 'num' }, s.openCount),
      h('td', {}, fmtTime(s.status?.last_success_at), s.status?.last_count !== undefined && s.status?.last_count !== null ? h('div', { class: 'muted small-text' }, `${s.status.last_count} internships, +${s.status.last_new} new, ${s.status.last_closed} closed`) : null),
      h('td', { class: 'small-text' }, s.lastRun ? `${(s.lastRun.duration_ms / 1000).toFixed(1)}s · ${s.lastRun.attempts} request${s.lastRun.attempts === 1 ? '' : 's'}${JSON.parse(s.lastRun.retries || '[]').length ? ` (${JSON.parse(s.lastRun.retries).length} retried)` : ''}` : '—',
        s.health && s.health.runs > 1 ? h('div', { class: 'muted' }, `${s.health.ok}/${s.health.runs} runs OK, avg ${(s.health.avg_ms / 1000).toFixed(1)}s`) : null),
      h('td', { class: 'small-text' }, s.status?.last_error ? h('div', { class: 'err-text' }, s.status.last_error) : null, s.status?.last_warning ? h('div', { class: 'warn-text' }, s.status.last_warning) : null),
      h('td', {}, h('button', { class: 'small', disabled: !s.enabled, onclick: () => startScan([s.id]) }, 'Scan'),
        h('button', { class: 'small ghost', onclick: () => { if (confirm(`Remove ${s.company} from sources? Existing postings stay in history.`)) save(cfgSources.filter((_, j) => j !== i)); } }, 'Remove'))))));

  let type, token, company, inds, prio;
  const add = h('div', { class: 'panel' }, h('h3', {}, 'Add an employer board'),
    h('p', { class: 'muted small-text' }, 'The board token is the name in the public job-board URL: boards.greenhouse.io/', h('b', {}, 'anduril'), ', jobs.lever.co/', h('b', {}, 'palantir'), ', jobs.ashbyhq.com/', h('b', {}, 'ramp'), '. For “careerpage”, paste a careers URL that publishes schema.org JobPosting data (robots.txt is checked).'),
    h('div', { class: 'form-row' },
      h('label', { class: 'field' }, 'Type', (type = select(S.meta.sourceTypes.map((t) => [t, t]), 'greenhouse', () => {}))),
      h('label', { class: 'field' }, 'Board token or URL', (token = h('input', { placeholder: 'e.g. scaleai' }))),
      h('label', { class: 'field' }, 'Employer name', (company = h('input', {}))),
      h('label', { class: 'field' }, 'Industries (comma)', (inds = h('input', { placeholder: 'defense, finance, ai, tech' }))),
      h('label', { class: 'field' }, 'Priority 0–1', (prio = h('input', { type: 'number', value: 0.6, min: 0, max: 1, step: 0.1 })))),
    h('button', { class: 'primary', onclick: () => {
      if (!token.value || !company.value) return toast('Token and employer are required', 'err');
      const id = `${type.value}-${token.value.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`.slice(0, 50);
      save([...cfgSources, { id, type: type.value, token: token.value.trim(), company: company.value.trim(), industries: inds.value.split(',').map((x) => x.trim()).filter(Boolean), priority: Number(prio.value), enabled: true }]);
    } }, 'Add source'));

  let url, mt, mc, ml, md;
  const manual = h('div', { class: 'panel' }, h('h3', {}, 'Add a posting manually'),
    h('p', { class: 'muted small-text' }, 'Paste a posting URL. Greenhouse, Lever and Ashby links are read through their official APIs; other pages only if robots.txt allows and the page has structured job data. Otherwise fill in the fields.'),
    h('div', { class: 'form-row' }, h('label', { class: 'field grow' }, 'Posting URL', (url = h('input', { placeholder: 'https://…' }))),
      h('button', { onclick: async () => {
        try { const r = await api('POST', '/api/jobs/manual', { url: url.value }); toast(r.merged ? 'Already known; linked to the existing posting' : 'Posting added'); S.selected = r.id; }
        catch (e) { toast(e.message, 'err'); }
      } }, 'Fetch')),
    h('details', {}, h('summary', {}, 'Or enter details by hand'),
      h('div', { class: 'form-row' },
        h('label', { class: 'field' }, 'Title', (mt = h('input'))),
        h('label', { class: 'field' }, 'Company', (mc = h('input'))),
        h('label', { class: 'field' }, 'Location', (ml = h('input')))),
      h('label', { class: 'field wide' }, 'Description (paste the full posting text)', (md = h('textarea', { rows: 6 }))),
      h('button', { onclick: async () => {
        try { const r = await api('POST', '/api/jobs/manual', { url: url.value, title: mt.value, company: mc.value, location: ml.value, description: md.value }); toast('Posting added'); S.selected = r.id; }
        catch (e) { toast(e.message, 'err'); }
      } }, 'Add posting')));

  const tax = await api('GET', '/api/taxonomy');
  let taxEl;
  const taxonomy = h('details', { class: 'panel' }, h('summary', {}, 'Matching rules (advanced): title synonyms, skills, majors'),
    h('p', { class: 'muted small-text' }, 'Edit config/taxonomy.json here. Title phrases decide role categories; skills drive difficulty and resume matching; majors drive degree checks.'),
    (taxEl = h('textarea', { rows: 24, class: 'mono' }, JSON.stringify(tax, null, 2))),
    h('button', { onclick: async () => {
      try { await api('PUT', '/api/taxonomy', JSON.parse(taxEl.value)); toast('Matching rules saved'); }
      catch (e) { toast(e.message, 'err'); }
    } }, 'Save rules'));

  const [scans, settings] = await Promise.all([api('GET', '/api/scans'), scanSettingsPanel()]);
  const history = h('details', { class: 'panel' }, h('summary', {}, `Scan history (last ${scans.length})`),
    h('table', { class: 'grid' }, h('thead', {}, h('tr', {}, ['Started', 'Trigger', 'Duration', 'Parallel', 'Sources', 'Failed', 'Fetched', 'Internships', 'New', 'Changed', 'Closed', 'Reopened'].map((x) => h('th', {}, x)))),
      h('tbody', {}, scans.map((x) => h('tr', { class: x.failed ? 'row-err' : '' }, h('td', {}, fmtTime(x.startedAt)), h('td', {}, x.interrupted ? 'interrupted' : x.trigger), h('td', { class: 'num' }, x.durationMs !== null ? `${(x.durationMs / 1000).toFixed(1)}s` : '—'),
        [x.concurrency, x.sources, x.failed, x.fetched, x.kept, x.added, x.changed, x.closed, x.reopened].map((n) => h('td', { class: 'num' }, n)))))));
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h2', {}, 'Sources'), h('button', { class: 'primary', onclick: () => startScan() }, 'Scan all enabled')),
    h('p', { class: 'notice' }, 'Sources are official public job-board APIs (Greenhouse, Lever, Ashby), optional USAJOBS, and robots-allowed employer pages. The app never logs in, never bypasses CAPTCHAs, and waits between requests.'),
    settings, table, history, add, manual, taxonomy);
}

async function scanSettingsPanel() {
  const cfg = await api('GET', '/api/sources/config');
  const p = structuredClone(S.meta.profile);
  let conc, gap, every;
  const next = S.meta.scan.nextScheduledAt;
  return h('div', { class: 'panel' }, h('h3', {}, 'Scanning schedule and pace'),
    h('div', { class: 'form-row' },
      h('label', { class: 'field' }, 'Automatic scan every N hours (0 = off)', (every = h('input', { type: 'number', min: 0, step: 1, value: p.scan.intervalHours || 0, class: 'tiny' }))),
      h('label', { class: 'field' }, 'Sources fetched in parallel (1–8)', (conc = h('input', { type: 'number', min: 1, max: 8, value: cfg.concurrency ?? 3, class: 'tiny' }))),
      h('label', { class: 'field' }, 'Minimum gap between requests to one provider (ms)', (gap = h('input', { type: 'number', min: 250, step: 250, value: cfg.requestIntervalMs ?? 1000, class: 'tiny' }))),
      h('button', { onclick: async () => {
        try {
          await api('PUT', '/api/sources/settings', { concurrency: Number(conc.value), requestIntervalMs: Number(gap.value) });
          p.scan.intervalHours = Number(every.value) || 0;
          await api('PUT', '/api/profile', p);
          await loadMeta();
          toast('Scan settings saved');
          render();
        } catch (e) { toast(e.message, 'err'); }
      } }, 'Save')),
    h('p', { class: 'muted small-text' },
      p.scan.intervalHours ? `Next automatic scan: ${fmtTime(next)} — only while this app is running. If the app is closed when a scan is due, one runs about a minute after you start it again. ` : 'Automatic scans are off. ',
      'To scan while the app is closed, schedule “npm run scan” with Windows Task Scheduler (see the README). Parallel sources never send overlapping requests to the same provider; each provider gets one request at a time with the gap above.'));
}

// =====================================================================
// EVALUATE: blind human labeling and metrics
// =====================================================================
const EVAL_HELP = {
  eligibility: {
    confirmed: 'You meet every hard requirement the posting states.',
    likely: 'Requirements are broad (“related field”, “STEM”) and you very probably qualify.',
    review: 'The posting is ambiguous, or it depends on something you would have to check.',
    no: 'A stated hard requirement excludes you (degree field, citizenship, graduation window…).',
  },
  difficulty: {
    'Beginner-friendly': 'You meet the minimum qualifications today; it is aimed at students at your stage.',
    Stretch: 'Reachable, but you are missing some required skills or experience.',
    Experienced: 'Asks for years of experience, senior-level background, or prior internships you lack.',
    Unclear: 'The posting does not say enough to judge.',
  },
};
const pct = (x) => (x === null || x === undefined ? '—' : `${(x * 100).toFixed(1)}%`);

async function renderEvaluate() {
  const ov = await api('GET', '/api/eval');
  S.evalSet = S.evalSet || 'eval';
  const info = Object.fromEntries(ov.sets.map((s) => [s.set_name, s]));
  const setCard = (name, title, size, text) => {
    const s = info[name];
    return h('div', { class: 'panel' }, h('h3', {}, title), h('p', { class: 'muted small-text' }, text),
      s ? h('p', {}, `${s.labeled} of ${s.size} labeled · sampled ${fmtDate(s.sampled_at)} · seed ${s.seed}`, ' ', h('button', { class: S.evalSet === name ? 'small primary' : 'small', onclick: () => { S.evalSet = name; S.evalPos = null; render(); } }, S.evalSet === name ? 'Labeling this set' : 'Label this set'))
        : h('button', { disabled: S.meta.demo, onclick: async () => {
          if (!confirm(`Draw ${size} open postings for the ${name} set? The set is frozen once created so labels stay comparable.`)) return;
          try { const r = await api('POST', '/api/eval/sets', { set: name, size }); toast(`Sampled ${r.size} postings from ${Object.keys(r.strata).length} sources (seed ${r.seed})`); S.evalSet = name; render(); } catch (e) { toast(e.message, 'err'); }
        } }, `Create ${name} set (${size} postings)`));
  };
  const head = h('div', { class: 'eval-sets' },
    setCard('eval', 'Held-out evaluation set', 100, 'Reported metrics come from this set. Label it without looking at the app’s answers, and avoid changing rules based on its individual errors.'),
    setCard('tune', 'Tuning set', 50, 'A separate sample for developing rule changes. Inspect its errors freely; it never overlaps the evaluation set.'));
  const body = info[S.evalSet] ? await labelingPanel(S.evalSet, ov.classes) : h('p', { class: 'empty' }, 'Create a set to start labeling.');
  const met = info[S.evalSet]?.labeled ? metricsPanel(S.evalSet, ov.inspected) : null;
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h2', {}, 'Evaluate the matching rules')),
    h('p', { class: 'notice' }, 'You label real posting snapshots from your own judgment; the app’s predictions are never shown while labeling. Metrics compare the current rules to your labels. Samples are stratified by source with a recorded seed.'),
    head, body, met);
}

async function labelingPanel(set, classes) {
  const d = await api('GET', `/api/eval/${set}/sample${S.evalPos ? `?position=${S.evalPos}` : ''}`);
  if (!d.sample) return h('p', { class: 'empty' }, 'No postings in this set.');
  const s = d.sample;
  const cur = d.label || {};
  const choice = { role_category: cur.role_category || '', eligibility: cur.eligibility || '', difficulty: cur.difficulty || '' };
  let notes;
  const group = (task, title, opts) => h('fieldset', { class: 'label-group' }, h('legend', {}, title),
    opts.map(([v, l, help]) => h('label', { class: 'radio', title: help || '' },
      h('input', { type: 'radio', name: task, value: v, checked: choice[task] === v, onchange: () => (choice[task] = v) }), h('span', {}, l), help ? h('span', { class: 'muted small-text' }, help) : null)));
  const p = S.meta.profile;
  const yn = (v) => (v === true ? 'yes' : v === false ? 'no' : 'not set');
  const go = (pos) => { S.evalPos = pos; render(); };
  const save = async (advance) => {
    try {
      await api('PUT', `/api/eval/labels/${s.id}`, { ...choice, notes: notes.value });
      toast('Label saved');
      go(advance ? (d.position < d.total ? d.position + 1 : d.position) : d.position);
    } catch (e) { toast(e.message, 'err'); }
  };
  return h('div', { class: 'panel eval-label' },
    h('div', { class: 'eval-progress' },
      h('b', {}, `${set === 'eval' ? 'Evaluation' : 'Tuning'} set · posting ${d.position} of ${d.total}`), h('span', { class: 'muted' }, ` · ${d.labeled} labeled`),
      h('progress', { max: d.total, value: d.labeled }),
      h('span', { class: 'link-row' },
        h('button', { class: 'small', disabled: d.position <= 1, onclick: () => go(d.position - 1) }, '← Previous'),
        h('button', { class: 'small', disabled: d.position >= d.total, onclick: () => go(d.position + 1) }, 'Next →'),
        h('button', { class: 'small', onclick: () => go(null) }, 'Next unlabeled'))),
    h('div', { class: 'review-grid' },
      h('div', {},
        h('h3', {}, s.title), h('div', { class: 'sub' }, s.company, ' · ', s.location || 'Location not listed', s.employmentType ? ` · ${s.employmentType}` : '', s.pay ? ` · ${s.pay}` : ''),
        h('div', { class: 'muted small-text' }, `Snapshot taken ${fmtTime(s.sampledAt)} · `, ext(s.postingUrl, 'live posting ↗')),
        h('pre', { class: 'desc eval-desc' }, s.description || '(no description)')),
      h('div', {},
        h('p', { class: 'muted small-text' }, `For eligibility, judge from your real situation. Your profile says: major ${p.major || 'not set'}, graduating ${p.expectedGraduation || 'not set'}, U.S. work authorization ${yn(p.workAuthorizedUS)}, U.S. citizen ${yn(p.usCitizen)}, clearance-eligible ${yn(p.clearanceEligible)}.`),
        group('role_category', 'Role category (best single fit)', classes.role_category.map((c) => [c, S.meta.categories[c] || (c === 'other' ? 'Other (not a target role family)' : c)])),
        group('eligibility', 'Eligibility for you', classes.eligibility.map((c) => [c, { confirmed: 'Confirmed match', likely: 'Likely match', review: 'Needs review', no: 'Not eligible' }[c], EVAL_HELP.eligibility[c]])),
        group('difficulty', 'Difficulty for you', classes.difficulty.map((c) => [c, c, EVAL_HELP.difficulty[c]])),
        h('label', { class: 'field' }, 'Notes (optional: why, or what was ambiguous)', (notes = h('textarea', { rows: 2 }, cur.notes || ''))),
        h('div', { class: 'modal-actions' },
          h('button', { class: 'primary', disabled: S.meta.demo, onclick: () => save(true) }, 'Save and next'),
          h('button', { disabled: S.meta.demo, onclick: () => save(false) }, 'Save'),
          cur.labeled_at ? h('span', { class: 'muted small-text' }, `labeled ${fmtTime(cur.labeled_at)}`) : null))));
}

function metricsPanel(set, inspectedAt) {
  const out = h('div', {});
  const errorsBox = h('div', {});
  return h('div', { class: 'panel' }, h('h3', {}, 'Metrics against your labels'),
    h('div', { class: 'link-row' },
      h('button', { onclick: async () => { out.replaceChildren(h('div', { class: 'loading' }, 'Computing…')); out.replaceChildren(metricsView(await api('GET', `/api/eval/${set}/metrics`))); } }, 'Compute metrics'),
      h('a', { href: `/api/eval/${set}/report.md` }, 'Download report (.md)'),
      h('a', { href: `/api/eval/${set}/export.json` }, 'Export labels (.json)'),
      h('button', { class: 'small ghost', onclick: async () => {
        if (set === 'eval' && !confirm('Show the individual postings the rules got wrong in the held-out set? This is recorded, and reports will note that the set was inspected. Use the tuning set for rule development.')) return;
        const rows = await api('GET', `/api/eval/${set}/errors`);
        errorsBox.replaceChildren(h('table', { class: 'grid' }, h('thead', {}, h('tr', {}, ['#', 'Posting', 'Role (you / app)', 'Eligibility (you / app)', 'Difficulty (you / app)', 'Notes'].map((x) => h('th', {}, x)))),
          h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, r.position), h('td', {}, `${r.company} — ${r.title}`),
            ['role_category', 'eligibility', 'difficulty'].map((k) => h('td', { class: r[k].truth && r[k].truth !== r[k].pred ? 'err-text' : '', title: r[k].why || '' }, `${r[k].truth || '—'} / ${r[k].pred}`)),
            h('td', { class: 'small-text' }, r.notes || ''))))));
      } }, set === 'eval' ? 'Show disagreements (recorded)' : 'Show disagreements')),
    set === 'eval' && inspectedAt ? h('p', { class: 'warn-text small-text' }, `Individual held-out errors were viewed on ${fmtTime(inspectedAt)}.`) : null,
    out, errorsBox);
}

function metricsView(m) {
  const taskView = (t) => h('div', { class: 'metric-task' },
    h('h4', {}, `${t.label} — n=${t.n}, accuracy ${pct(t.accuracy)}, macro F1 ${pct(t.macroF1)}`),
    h('table', { class: 'grid' }, h('thead', {}, h('tr', {}, ['Class', 'Support', 'Predicted', 'Precision', 'Recall', 'F1'].map((x) => h('th', {}, x)))),
      h('tbody', {}, t.perClass.map((p) => h('tr', {}, h('td', {}, p.class), h('td', { class: 'num' }, p.support), h('td', { class: 'num' }, p.predicted), h('td', { class: 'num' }, pct(p.precision)), h('td', { class: 'num' }, pct(p.recall)), h('td', { class: 'num' }, pct(p.f1)))))),
    h('p', { class: 'muted small-text' }, 'Confusion matrix — rows: your label, columns: app'),
    h('table', { class: 'grid confusion' }, h('thead', {}, h('tr', {}, h('th', {}, ''), t.classes.map((c) => h('th', {}, c)))),
      h('tbody', {}, t.matrix.map((row, i) => h('tr', {}, h('th', {}, t.classes[i]), row.map((n, j) => h('td', { class: `num ${n && i === j ? 'hit' : n ? 'miss' : ''}` }, n)))))));
  return h('div', {},
    h('p', { class: 'muted small-text' }, `${m.labeled} labeled · analysis v${m.analysisVersion} · inputs ${m.contextStamp} · ${fmtTime(m.computedAt)}`),
    h('table', { class: 'grid' }, h('thead', {}, h('tr', {}, ['Decision', 'TP', 'FP', 'FN', 'Precision', 'Recall', 'F1'].map((x) => h('th', {}, x)))),
      h('tbody', {}, Object.entries(m.decisions).map(([k, d]) => h('tr', {}, h('td', { title: d.meaning }, `${k} — ${d.meaning}`), h('td', { class: 'num' }, d.tp), h('td', { class: 'num' }, d.fp), h('td', { class: 'num' }, d.fn), h('td', { class: 'num' }, pct(d.precision)), h('td', { class: 'num' }, pct(d.recall)), h('td', { class: 'num' }, pct(d.f1)))))),
    Object.values(m.tasks).map(taskView));
}

// ---------- boot ----------
(async () => {
  try {
    await loadMeta();
    if (S.meta.scan.running) pollScan();
    tabFromHash();
    await render();
    if (S.openJobId) openDetail(S.openJobId);
  } catch (e) {
    $('#app').replaceChildren(h('div', { class: 'error-box' }, `Could not reach the local server: ${e.message}`));
  }
})();
