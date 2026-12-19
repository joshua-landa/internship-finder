// Discover and Saved: sticky search + filter row, a 40/60 list/detail split, and keyboard control.
import { $, $$, h, icon, S, api, toast, debounce, badge, logo, ext, section, go, emptyState, fmtDate, fmtTime, ageLabel, selectEl,
  LEVEL_TONE, ELIG_TONE, STATUS_TONE, PROFILE_LABELS, withProfileParam, store, modal } from './core.js';
import { multiSelect, menuSelect, openPopover, closePopover } from './dropdown.js';
import { openApplyFlow, openTailoring } from './apply.js';

const LEVEL_KEYS = ['beginner', 'intermediate', 'advanced', 'competitive', 'unknown'];
const LABEL_TO_LEVELS = { 'Beginner-friendly': ['beginner'], Stretch: ['intermediate', 'advanced'], Experienced: ['advanced', 'competitive'], Unclear: ['unknown'] };
const SORTS = [
  { value: 'score', label: 'Best match' }, { value: 'newest', label: 'Newest' }, { value: 'easiest', label: 'Easiest' },
  { value: 'pay', label: 'Highest pay' }, { value: 'company', label: 'Company' }, { value: 'deadline', label: 'Deadline' },
];
const SKILL_LABEL = { have: 'You have this', adjacent: 'Related skill', learnable: 'Quick to learn', missing: 'Missing', alternative: 'Alternative in an “any of” list' };
const isTyping = (e) => e.target.closest?.('input, textarea, select, [contenteditable]');
const levelLabel = (k) => S.meta.levels.find((l) => l.key === k)?.label || k;
const roleLabel = (k) => S.roleIndex[k] || k;
// Multi-site postings list every office; show the first two and a count (full text in the tooltip).
export function shortLoc(loc) {
  if (!loc) return 'Location not listed';
  const parts = String(loc).split(/\s*;\s*|\s+\|\s+/).map((p) => p.replace(/,\s*(United States( of America)?|USA|US)$/i, '').trim()).filter(Boolean);
  return parts.length > 2 ? `${parts.slice(0, 2).join('; ')} +${parts.length - 2} more` : parts.join('; ');
}

// Saved filters may use the older difficulty labels; the dropdown works in levels.
export function normalizeFilters(f = {}) {
  const out = { ...structuredClone(S.meta.defaultFilters), ...f };
  const lv = new Set();
  for (const d of out.difficulty || []) for (const x of LABEL_TO_LEVELS[d] || [d]) if (LEVEL_KEYS.includes(x)) lv.add(x);
  out.difficulty = [...lv];
  return out;
}
const baseFilters = () => ({ ...normalizeFilters({}), difficulty: [] });

const persist = debounce(() => {
  const { savedOnly, ...rest } = S.filters;
  api('PUT', '/api/profile/filters', rest).catch(() => {});
}, 600);

// ---------- chips for every active filter ----------
function activeChips(f) {
  const b = baseFilters();
  const out = [];
  const listChip = (key, labelOf, kind) => (f[key] || []).forEach((v) => out.push({ kind, label: labelOf(v), clear: () => ({ [key]: f[key].filter((x) => x !== v) }) }));
  if (f.q) out.push({ kind: 'Search', label: `“${f.q}”`, clear: () => ({ q: '' }) });
  // A fully selected role group collapses into one chip.
  const roleSet = new Set(f.roles || []);
  for (const g of S.meta.roleGroups) {
    const keys = g.roles.map((r) => r.key);
    if (keys.length > 1 && keys.every((k) => roleSet.has(k))) {
      keys.forEach((k) => roleSet.delete(k));
      out.push({ kind: 'Role', label: `All ${g.label}`, clear: () => ({ roles: f.roles.filter((x) => !keys.includes(x)) }) });
    }
  }
  [...roleSet].forEach((v) => out.push({ kind: 'Role', label: roleLabel(v), clear: () => ({ roles: f.roles.filter((x) => x !== v) }) }));
  listChip('categories', (k) => S.meta.categories[k] || k, 'Role family');
  listChip('industries', (k) => S.meta.industries[k] || k, 'Industry');
  listChip('locations', locLabel, 'Location');
  listChip('difficulty', levelLabel, 'Difficulty');
  listChip('workModes', (k) => ({ remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site', unknown: 'Unstated' }[k] || k), 'Work mode');
  listChip('seasons', (s) => s, 'Season');
  listChip('gradYears', (y) => `Class of ${y}`, 'Graduation');
  listChip('eligibility', (k) => ({ confirmed: 'Confirmed', likely: 'Likely', review: 'Needs review', no: 'Not eligible' }[k]), 'Eligibility');
  listChip('trackerStatus', (s) => s, 'Status');
  if (f.postedWithinDays) out.push({ kind: 'Posted', label: f.postedWithinDays === 1 ? 'Last 24 hours' : `Last ${f.postedWithinDays} days`, clear: () => ({ postedWithinDays: 0 }) });
  if (f.changedWithinDays) out.push({ kind: 'Changed', label: `Last ${f.changedWithinDays} days`, clear: () => ({ changedWithinDays: 0 }) });
  if (f.payMin || f.payMax) out.push({ kind: 'Pay', label: `${f.payMin ? `$${f.payMin}` : 'any'}–${f.payMax ? `$${f.payMax}` : 'any'}/hr`, clear: () => ({ payMin: 0, payMax: 0 }) });
  if (f.majorFit?.length) out.push({ kind: 'Degree', label: 'Open to my major', clear: () => ({ majorFit: [] }) });
  const sel = { citizenship: { hide: 'Hide citizenship-required', only: 'Citizenship-required only' }, clearance: { hide: 'Hide clearance roles', hideActive: 'Hide active-clearance roles', only: 'Clearance roles only' }, sponsorship: { offered: 'Sponsorship offered', hideNone: 'Hide “no sponsorship”' } };
  for (const [k, m] of Object.entries(sel)) if (f[k] && f[k] !== 'any') out.push({ kind: 'Eligibility', label: m[f[k]] || f[k], clear: () => ({ [k]: 'any' }) });
  const toggles = { remoteOnly: 'Remote only', noInternshipRequired: 'No prior internship needed', beginnerOnly: 'Beginner only', hideApplied: 'Hide applied', hideExpired: 'Hide expired', deadlineSoon: 'Deadline soon', needsReview: 'Needs review', includeClosed: 'Including closed', includeOther: 'Including other roles' };
  for (const [k, l] of Object.entries(toggles)) if (f[k] && !b[k]) out.push({ kind: '', label: l, clear: () => ({ [k]: false }) });
  if (!f.hideIneligible && b.hideIneligible) out.push({ kind: '', label: 'Showing not-eligible', clear: () => ({ hideIneligible: true }) });
  if (!f.myCountries && b.myCountries) out.push({ kind: '', label: 'All countries', clear: () => ({ myCountries: true }) });
  if (f.minScore) out.push({ kind: 'Match', label: `≥ ${f.minScore}`, clear: () => ({ minScore: 0 }) });
  return out;
}
function locLabel(k) {
  if (k === 'remote') return 'Remote';
  if (k === 'intl') return 'Outside the U.S.';
  if (k === 'other') return 'Location unclear';
  return S.meta.usStates?.[k] || k;
}

// ---------- page ----------
export async function discoverPage(main, { saved = false, openId = null } = {}) {
  const key = saved ? 'saved' : 'discover';
  if (!saved && !S.filters) S.filters = normalizeFilters(S.meta.savedFilters || {});
  if (saved && !S.savedFilters) S.savedFilters = { ...baseFilters(), savedOnly: true, includeClosed: true, hideIneligible: false, myCountries: false, includeOther: true, sort: 'newest' };
  const F = () => (saved ? S.savedFilters : S.filters);
  const setF = (patch, { redrawRow = false } = {}) => {
    if (saved) Object.assign(S.savedFilters, patch);
    else { Object.assign(S.filters, patch); persist(); }
    if (redrawRow) drawFilterRow();
    drawChips();
    refresh();
  };

  const root = h('div', { class: 'discover' });
  const toolbar = h('header', { class: 'toolbar' });
  const list = h('section', { class: 'list', tabindex: '-1', role: 'listbox', 'aria-label': 'Internships' });
  const detail = h('section', { class: 'detail', 'aria-live': 'polite' });
  root.append(toolbar, h('div', { class: 'split' }, list, detail));
  main.replaceChildren(root);

  // Search + sort
  const searchInput = h('input', { type: 'search', placeholder: saved ? 'Search saved internships' : 'Search roles, companies, skills, locations', value: F().q || '', 'aria-label': 'Search internships', autocomplete: 'off' });
  const runSearch = debounce(() => setF({ q: searchInput.value.trim() }), 180);
  searchInput.addEventListener('input', runSearch);
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (searchInput.value) { searchInput.value = ''; setF({ q: '' }); } else searchInput.blur(); }
    if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); moveSel(0, true); list.focus(); }
  });
  const sortBtn = menuSelect({ label: 'Sort', iconName: 'sort', options: SORTS, value: F().sort === 'posted' ? 'newest' : F().sort, onChange: (v) => setF({ sort: v }), align: 'right' });
  sortBtn.classList.add('sort-btn');
  sortBtn.setAttribute('aria-label', 'Sort results');
  toolbar.append(h('div', { class: 'toolbar-top' },
    h('h1', { class: 'page-title' }, saved ? 'Saved' : 'Discover'),
    h('div', { class: 'search' }, icon('search', 16), searchInput, h('kbd', {}, '/')),
    sortBtn));
  const filterRow = h('div', { class: 'filter-row', role: 'toolbar', 'aria-label': 'Filters' });
  const chipRow = h('div', { class: 'chip-row' });
  if (!saved) toolbar.append(filterRow);
  toolbar.append(chipRow);

  function drawFilterRow() {
    if (saved) return;
    const f = S.filters;
    const facet = (name, k) => S.facets?.[name]?.[k] ?? 0;
    const roleBtn = multiSelect({
      label: 'Role', iconName: 'briefcase', width: 340, selected: f.roles, searchPlaceholder: 'Search roles',
      groups: () => S.meta.roleGroups.map((g) => ({ key: g.key, label: g.label, items: g.roles.map((r) => ({ value: r.key, label: r.label, hint: facet('roles', r.key) })) })),
      onChange: (v) => setF({ roles: v }),
    });
    const indBtn = multiSelect({
      label: 'Industry', width: 280, selected: f.industries, searchPlaceholder: 'Search industries',
      groups: () => [{ key: 'all', label: '', items: Object.entries(S.meta.industries).map(([k, l]) => ({ value: k, label: l, hint: facet('industries', k) })).sort((a, b) => b.hint - a.hint || a.label.localeCompare(b.label)) }],
      onChange: (v) => setF({ industries: v }),
    });
    const locBtn = multiSelect({
      label: 'Location', iconName: 'pin', width: 300, selected: f.locations, searchPlaceholder: 'Search states', groupSelect: false,
      groups: () => {
        const counts = S.facets?.locations || {};
        const states = Object.keys(S.meta.usStates || {}).filter((k) => counts[k] || f.locations.includes(k)).map((k) => ({ value: k, label: S.meta.usStates[k], hint: counts[k] || 0 })).sort((a, b) => b.hint - a.hint || a.label.localeCompare(b.label));
        return [
          { key: 'general', label: '', items: ['remote', 'intl', 'other'].filter((k) => counts[k] || f.locations.includes(k) || k === 'remote').map((k) => ({ value: k, label: locLabel(k), hint: counts[k] || 0 })) },
          { key: 'states', label: 'U.S. states', items: states },
        ];
      },
      onChange: (v) => setF({ locations: v }),
    });
    const diffBtn = multiSelect({
      label: 'Difficulty', width: 260, selected: f.difficulty,
      groups: () => [{ key: 'lv', label: '', items: S.meta.levels.map((l) => ({ value: l.key, label: l.label, tone: LEVEL_TONE[l.key], hint: facet('levels', l.key) })) }],
      onChange: (v) => setF({ difficulty: v }),
    });
    const moreCount = moreFilterCount(f);
    const moreBtn = h('button', { class: `dd-trigger ${moreCount ? 'active' : ''}`, type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
      icon('sliders', 14), h('span', {}, 'More filters'), moreCount ? h('span', { class: 'dd-count' }, moreCount) : null, icon('chevron-down', 14, 'dd-chev'));
    moreBtn.addEventListener('click', () => openMoreFilters(moreBtn, setF, () => drawFilterRow()));
    filterRow.replaceChildren(roleBtn, indBtn, locBtn, diffBtn, moreBtn);
  }

  function drawChips() {
    const chips = activeChips(F()).filter((c) => !(saved && c.kind === 'Search'));
    chipRow.replaceChildren(...[
      ...chips.map((c) => h('span', { class: 'chip' }, c.kind ? h('span', { class: 'k' }, `${c.kind}:`) : null, h('span', {}, c.label),
        h('button', { type: 'button', 'aria-label': `Remove ${c.kind} ${c.label}`, onclick: () => { if (c.kind === 'Search') searchInput.value = ''; setF(c.clear(), { redrawRow: true }); } }, icon('x', 12)))),
      chips.length > 1 ? h('button', { class: 'link small', onclick: clearAll }, 'Clear all') : null,
      h('span', { class: 'result-count', id: 'result-count' }, S.loading ? 'Loading…' : `${S.total.toLocaleString()} internship${S.total === 1 ? '' : 's'}`)].filter(Boolean));
  }
  function clearAll() {
    searchInput.value = '';
    const keep = { sort: F().sort };
    if (saved) S.savedFilters = { ...S.savedFilters, ...baseFilters(), savedOnly: true, includeClosed: true, hideIneligible: false, myCountries: false, includeOther: true, ...keep };
    else { S.filters = { ...baseFilters(), ...keep }; persist(); }
    drawFilterRow();
    drawChips();
    refresh();
  }

  // ---------- results ----------
  let reqId = 0;
  async function refresh({ keepScroll = true } = {}) {
    const id = ++reqId;
    S.loading = true;
    if (!S.jobs.length || S.jobsKey !== key) list.replaceChildren(...skeletonRows());
    try {
      const res = await api('GET', `/api/jobs?limit=2000&filters=${encodeURIComponent(JSON.stringify(F()))}`);
      if (id !== reqId) return;
      S.jobs = res.jobs;
      S.total = res.total;
      S.facets = res.facets;
      S.jobsKey = key;
    } catch (e) {
      if (id !== reqId) return;
      list.replaceChildren(emptyState('alert', 'Could not load internships', e.message));
      return;
    } finally { if (id === reqId) S.loading = false; }
    const top = keepScroll ? list.scrollTop : 0;
    drawList();
    list.scrollTop = top;
    drawChips();
  }

  function skeletonRows() {
    return Array.from({ length: 9 }, () => h('div', { class: 'sk-row' }, h('div', { class: 'skeleton a' }), h('div', {}, h('div', { class: 'skeleton b' }), h('div', { class: 'skeleton c' })), h('div', { class: 'skeleton c' })));
  }

  function drawList() {
    const kids = [];
    if (!saved) { const ob = onboardingCard(); if (ob) kids.push(ob); }
    if (!S.jobs.length) kids.push(emptyResults());
    for (const j of S.jobs) kids.push(jobRow(j));
    list.replaceChildren(...kids);
  }

  function emptyResults() {
    if (saved) return emptyState('bookmark', 'Nothing saved yet', 'Bookmark internships in Discover to keep a shortlist here.', h('button', { class: 'btn', onclick: () => go('discover') }, 'Go to Discover'));
    if (!S.meta.counts.total) return emptyState('inbox', 'No internships yet', 'Fetch postings from the configured job boards. This takes about a minute.', h('button', { class: 'btn primary', onclick: () => window.dispatchEvent(new CustomEvent('finder:scan')) }, icon('refresh', 14), 'Refresh postings'));
    const f = S.filters;
    return emptyState('search', 'No internships match', 'Try removing a filter or widening difficulty.',
      h('div', { class: 'row-flex', style: 'justify-content:center' },
        f.difficulty.length ? h('button', { class: 'btn', onclick: () => setF({ difficulty: [] }, { redrawRow: true }) }, 'All difficulty levels') : null,
        h('button', { class: 'btn', onclick: clearAll }, 'Clear all filters')));
  }

  function jobRow(j) {
    const lvl = j.difficulty.level || 'unknown';
    const sel = S.selected === j.id;
    const elig = j.eligibility.overall;
    const row = h('div', {
      class: `job-row ${sel ? 'selected' : ''} ${j.status === 'closed' ? 'closed' : ''}`, role: 'option', tabindex: sel ? '0' : '-1', 'aria-selected': String(sel), dataset: { id: String(j.id) },
      onclick: (e) => { if (e.target.closest('button,a')) return; select(j.id); },
    },
    logo(j.company),
    h('div', { class: 'job-main' },
      h('div', { class: 'job-title' }, j.title),
      h('div', { class: 'job-sub', title: j.location || '' }, [j.company, shortLoc(j.location), ageLabel(j.score.ageDays)].filter(Boolean).join(' · ')),
      h('div', { class: 'job-badges' },
        badge(j.difficulty.levelLabel || levelLabel(lvl), LEVEL_TONE[lvl]),
        elig === 'no' || elig === 'review' ? badge(j.eligibility.label, ELIG_TONE[elig], { title: j.eligibility.reason }) : null,
        j.remote === 'remote' ? badge('Remote', 'gray') : j.remote === 'hybrid' ? badge('Hybrid', 'gray') : null,
        j.comp ? badge(`$${Math.round(j.comp.hourlyMin)}${j.comp.hourlyMax !== j.comp.hourlyMin ? `–${Math.round(j.comp.hourlyMax)}` : ''}/hr`, 'gray') : null,
        newBadge(j),
        j.tracker?.status && j.tracker.status !== 'Interested' ? badge(j.tracker.status, j.tracker.status === 'Offer' ? 'green' : j.tracker.status === 'Rejected' ? 'red' : 'blue') : null,
        j.status === 'closed' ? badge('Closed', 'gray') : null)),
    h('div', { class: 'job-side' },
      h('span', { class: 'score', title: 'Match score: how well this fits your profile (not a hiring probability)' }, Math.round(j.score.total), h('span', { class: 'score-bar' }, h('span', { style: `width:${Math.max(4, Math.min(100, j.score.total))}%` }))),
      bookmarkBtn(j)));
    return row;
  }
  const newBadge = (j) => {
    const days = (s) => (s ? (Date.now() - new Date(s).getTime()) / 86400000 : Infinity);
    if (j.reopenedCount && j.status === 'open') return badge('Reopened', 'blue');
    if (days(j.dateFound) <= 2) return badge('New', 'blue');
    return null;
  };
  function bookmarkBtn(j, big = false) {
    const on = j.saved;
    const b = h(big ? 'button' : 'button', { class: big ? `btn ${on ? 'on' : ''}` : `icon-btn ${on ? 'on' : ''}`, type: 'button', 'aria-pressed': String(on), 'aria-label': on ? 'Remove from saved' : 'Save', title: on ? 'Saved (s)' : 'Save (s)', onclick: () => toggleSave(j) },
      icon('bookmark', big ? 15 : 16, on ? 'filled' : ''), big ? (on ? 'Saved' : 'Save') : null);
    if (on) b.querySelector('svg').setAttribute('fill', 'currentColor');
    return b;
  }
  async function toggleSave(j) {
    const next = !j.saved;
    try {
      await api('PUT', `/api/tracker/${j.id}`, { saved: next });
      j.saved = next;
      const inList = S.jobs.find((x) => x.id === j.id);
      if (inList) inList.saved = next;
      if (S.detail?.id === j.id) S.detail.saved = next;
      toast(next ? 'Saved' : 'Removed from saved', 'ok', { label: 'Undo', run: () => toggleSave({ ...j, saved: next }) });
      window.dispatchEvent(new CustomEvent('finder:counts'));
      if (saved && !next) refresh(); else { redrawRow(j.id); if (S.detail?.id === j.id) drawDetail(S.detail); }
    } catch (e) { toast(e.message, 'err'); }
  }
  function redrawRow(id) {
    const old = list.querySelector(`.job-row[data-id="${id}"]`);
    const j = S.jobs.find((x) => x.id === id);
    if (old && j) old.replaceWith(jobRow(j));
  }

  // ---------- selection & detail ----------
  let detailReq = 0;
  async function select(id, { focusRow = false, scroll = false } = {}) {
    S.selected = id;
    for (const r of $$('.job-row', list)) { const on = Number(r.dataset.id) === id; r.classList.toggle('selected', on); r.setAttribute('aria-selected', String(on)); r.tabIndex = on ? 0 : -1; }
    const row = list.querySelector(`.job-row[data-id="${id}"]`);
    if (row && scroll) row.scrollIntoView({ block: 'nearest' });
    if (row && focusRow) row.focus({ preventScroll: true });
    root.classList.add('show-detail');
    history.replaceState(null, '', `#${key}/${id}`);
    const rid = ++detailReq;
    if (!S.detail || S.detail.id !== id) detail.replaceChildren(detailSkeleton());
    try {
      const [d, hist, lib] = await Promise.all([api('GET', `/api/jobs/${id}`), api('GET', `/api/jobs/${id}/history`).catch(() => null), S.resumes?.length !== undefined && S.resumesLoaded ? { resumes: S.resumes } : api('GET', '/api/resumes')]);
      if (rid !== detailReq) return;
      d.postingHistory = hist;
      S.detail = d;
      S.resumes = lib.resumes;
      S.resumesLoaded = true;
      drawDetail(d);
      detail.scrollTop = 0;
    } catch (e) {
      if (rid === detailReq) detail.replaceChildren(emptyState('alert', 'Could not load this posting', e.message));
    }
  }
  function moveSel(delta, first = false) {
    if (!S.jobs.length) return;
    let i = S.jobs.findIndex((j) => j.id === S.selected);
    i = i < 0 || first ? (first && i >= 0 ? i : 0) : Math.max(0, Math.min(S.jobs.length - 1, i + delta));
    select(S.jobs[i].id, { focusRow: true, scroll: true });
  }
  function closeDetail() {
    root.classList.remove('show-detail');
    history.replaceState(null, '', `#${key}`);
    const row = list.querySelector('.job-row.selected');
    row?.focus({ preventScroll: true });
  }
  const detailSkeleton = () => h('div', { class: 'd-wrap' }, h('div', { class: 'd-head' }, h('div', { class: 'skeleton', style: 'width:48px;height:48px;border-radius:12px' }), h('div', {}, h('div', { class: 'skeleton', style: 'height:18px;width:70%;margin-bottom:10px' }), h('div', { class: 'skeleton', style: 'height:12px;width:40%' }))), h('div', { class: 'skeleton', style: 'height:120px;margin-top:24px;border-radius:12px' }), h('div', { class: 'skeleton', style: 'height:220px;margin-top:14px;border-radius:12px' }));

  function emptyDetail() {
    return h('div', { class: 'empty-detail' }, emptyState('compass', S.jobs.length ? 'Select an internship' : 'Nothing selected', S.jobs.length ? 'Pick a posting to see why it matches, what it asks for, and which résumé to send. Use j / k to move.' : null));
  }

  const afterChange = async (id) => { await refresh(); if (S.selected === id) select(id); window.dispatchEvent(new CustomEvent('finder:counts')); };

  function drawDetail(d) {
    detail.replaceChildren(renderDetail(d, {
      back: closeDetail, bookmark: () => bookmarkBtn(d, true),
      apply: () => openApplyFlow(d.id, { onDone: () => afterChange(d.id) }),
      markApplied: () => markApplied(d), dismiss: () => setStatus(d, 'Dismissed'),
      tailor: () => openTailoring(d, () => select(d.id)), changed: () => afterChange(d.id),
    }));
  }
  async function markApplied(d) {
    const prev = d.tracker?.status || null;
    try {
      await api('PUT', `/api/tracker/${d.id}`, { status: 'Applied', appliedDate: new Date().toLocaleDateString('en-CA') });
      toast('Marked as applied', 'ok', { label: 'Undo', run: async () => { await api('PUT', `/api/tracker/${d.id}`, { status: prev, appliedDate: null }); afterChange(d.id); } });
      afterChange(d.id);
    } catch (e) { toast(e.message, 'err'); }
  }
  async function setStatus(d, status) {
    const prev = d.tracker?.status || null;
    try {
      await api('PUT', `/api/tracker/${d.id}`, { status });
      toast(status === 'Dismissed' ? 'Hidden from Discover' : `Marked ${status}`, 'ok', { label: 'Undo', run: async () => { await api('PUT', `/api/tracker/${d.id}`, { status: prev }); afterChange(d.id); } });
      if (status === 'Dismissed') { const i = S.jobs.findIndex((j) => j.id === d.id); const next = S.jobs[i + 1] || S.jobs[i - 1]; await refresh(); if (next) select(next.id); else detail.replaceChildren(emptyDetail()); }
      else afterChange(d.id);
    } catch (e) { toast(e.message, 'err'); }
  }

  // ---------- keyboard ----------
  const onKey = (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || $('#modal-root').children.length || $('.popover')) return;
    if (e.key === '/' && !isTyping(e)) { e.preventDefault(); searchInput.focus(); searchInput.select(); return; }
    if (isTyping(e)) return;
    const d = S.detail && S.detail.id === S.selected ? S.detail : null;
    if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); moveSel(1); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); moveSel(-1); }
    else if (e.key === 'Escape' && root.classList.contains('show-detail')) closeDetail();
    else if (e.key === 's' && d) toggleSave(d);
    else if (e.key === 'a' && d && d.status === 'open') openApplyFlow(d.id, { onDone: () => afterChange(d.id) });
    else if (e.key === 'o' && d) window.open(d.postingUrl, '_blank', 'noopener,noreferrer');
    else if (e.key === '?') showShortcuts();
  };
  document.addEventListener('keydown', onKey);

  // ---------- boot ----------
  drawFilterRow();
  drawChips();
  if (S.jobsKey === key && S.jobs.length) { drawList(); list.scrollTop = S.scroll[key] || 0; }
  const want = openId || (S.jobsKey === key ? S.selected : null);
  detail.replaceChildren(emptyDetail());
  await refresh();
  if (S.scroll[key]) list.scrollTop = S.scroll[key];
  if (want) select(want, { scroll: !S.scroll[key] });
  else if (S.jobs.length && window.innerWidth > 860) select(S.jobs[0].id);
  else S.selected = null;

  return () => { S.scroll[key] = list.scrollTop; document.removeEventListener('keydown', onKey); closePopover(); };
}

function moreFilterCount(f) {
  const b = baseFilters();
  let n = 0;
  for (const k of ['workModes', 'seasons', 'gradYears', 'majorFit', 'eligibility', 'trackerStatus', 'categories']) if (f[k]?.length) n++;
  for (const k of ['postedWithinDays', 'changedWithinDays', 'minScore']) if (f[k]) n++;
  if (f.payMin || f.payMax) n++;
  for (const k of ['citizenship', 'clearance', 'sponsorship']) if (f[k] && f[k] !== 'any') n++;
  for (const k of ['remoteOnly', 'noInternshipRequired', 'beginnerOnly', 'hideApplied', 'hideExpired', 'deadlineSoon', 'needsReview', 'includeClosed', 'includeOther', 'hideIneligible', 'myCountries']) if (Boolean(f[k]) !== Boolean(b[k])) n++;
  return n;
}

function openMoreFilters(anchor, setF, redraw) {
  const f = S.filters;
  const body = h('div', { class: 'pop-panel' });
  const set = (patch) => { setF(patch); draw(); updateTrigger(); };
  const updateTrigger = () => { const n = moreFilterCount(S.filters); anchor.classList.toggle('active', n > 0); const c = anchor.querySelector('.dd-count'); if (n && c) c.textContent = n; else if (n) anchor.insertBefore(h('span', { class: 'dd-count' }, n), anchor.querySelector('.dd-chev')); else c?.remove(); };
  const seg = (key, opts) => h('div', { class: 'seg', role: 'radiogroup' }, opts.map(([v, l]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(f[key] === v), class: f[key] === v ? 'on' : '', onclick: () => set({ [key]: v }) }, l)));
  const pills = (key, opts) => h('div', { class: 'pill-checks' }, opts.map(([v, l]) => {
    const on = (f[key] || []).map(String).includes(String(v));
    return h('button', { type: 'button', class: `pill-check ${on ? 'on' : ''}`, 'aria-pressed': String(on), onclick: () => set({ [key]: on ? f[key].filter((x) => String(x) !== String(v)) : [...(f[key] || []), v] }) }, on ? icon('check', 12) : null, l);
  }));
  const tog = (key, label, help) => h('label', { class: 'check', title: help || '' }, h('input', { type: 'checkbox', checked: Boolean(f[key]), onchange: (e) => set({ [key]: e.target.checked }) }), h('span', {}, label));
  const sel = (key, opts) => selectEl(opts, f[key] || 'any', (v) => set({ [key]: v }));
  const year = new Date().getFullYear();
  function draw() {
    const seasons = Object.entries(S.facets?.seasons || {}).sort((a, b) => (a[0].split(' ')[1] || '').localeCompare(b[0].split(' ')[1] || '') || a[0].localeCompare(b[0]));
    let pmin, pmax;
    body.replaceChildren(
      h('div', {}, h('h4', {}, 'Date posted'), seg('postedWithinDays', [[0, 'Any time'], [1, '24 hours'], [3, '3 days'], [7, '7 days'], [30, '30 days']])),
      h('div', {}, h('h4', {}, 'Pay (hourly)'),
        h('div', { class: 'row-flex' },
          (pmin = h('input', { class: 'input', type: 'number', min: 0, step: 5, placeholder: 'Min $', value: f.payMin || '', style: 'width:96px', 'aria-label': 'Minimum hourly pay' })),
          h('span', { class: 'faint' }, 'to'),
          (pmax = h('input', { class: 'input', type: 'number', min: 0, step: 5, placeholder: 'Max $', value: f.payMax || '', style: 'width:96px', 'aria-label': 'Maximum hourly pay' })),
          h('button', { class: 'btn sm', onclick: () => set({ payMin: Number(pmin.value) || 0, payMax: Number(pmax.value) || 0 }) }, 'Apply')),
        h('div', { style: 'margin-top:6px' }, tog('includeUnknownPay', 'Include postings without listed pay'))),
      h('div', {}, h('h4', {}, 'Work mode'), pills('workModes', [['remote', 'Remote'], ['hybrid', 'Hybrid'], ['onsite', 'On-site']])),
      seasons.length ? h('div', {}, h('h4', {}, 'Season'), pills('seasons', seasons.map(([s, n]) => [s, `${s} · ${n}`]))) : null,
      h('div', {}, h('h4', {}, 'Graduation year accepted'), pills('gradYears', [0, 1, 2, 3, 4].map((i) => [String(year + i), String(year + i)]))),
      h('div', {}, h('h4', {}, 'Eligibility'),
        h('div', { style: 'display:flex;flex-direction:column;gap:8px' },
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Citizenship'), sel('citizenship', [['any', 'Show all'], ['hide', 'Hide U.S.-citizen / U.S.-person required'], ['only', 'Only citizenship-required']])),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Security clearance'), sel('clearance', [['any', 'Show all'], ['hideActive', 'Hide roles needing an active clearance'], ['hide', 'Hide all clearance roles'], ['only', 'Only clearance roles']])),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Visa sponsorship'), sel('sponsorship', [['any', 'Show all'], ['offered', 'Sponsorship offered'], ['hideNone', 'Hide “no sponsorship”']])),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.majorFit?.length > 0, onchange: (e) => set({ majorFit: e.target.checked ? ['pass', 'likely', 'review', 'na'] : [] }) }), h('span', {}, 'Hide postings that exclude my major')),
          tog('hideIneligible', 'Hide postings I’m not eligible for'),
          tog('myCountries', `Only my countries (${(S.meta.profile.countries || []).join(', ') || 'any'})`))),
      h('div', {}, h('h4', {}, 'Experience'),
        h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
          tog('noInternshipRequired', 'No previous internship required'),
          tog('beginnerOnly', 'Beginner-friendly only'))),
      h('div', {}, h('h4', {}, 'Status'),
        h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
          tog('hideApplied', 'Hide internships I applied to'),
          tog('hideExpired', 'Hide expired postings'),
          tog('includeClosed', 'Include closed postings'),
          tog('includeOther', 'Include roles outside my targets'),
          tog('deadlineSoon', 'Deadline within 14 days'))),
      h('div', {}, h('h4', {}, `Minimum match score: ${f.minScore || 0}`),
        h('input', { type: 'range', min: 0, max: 90, step: 5, value: f.minScore || 0, 'aria-label': 'Minimum match score', onchange: (e) => set({ minScore: Number(e.target.value) }), oninput: (e) => { e.target.previousSibling.textContent = `Minimum match score: ${e.target.value}`; } })),
      h('div', { class: 'spread' },
        h('button', { class: 'link', onclick: () => { const b = baseFilters(); const keys = ['workModes', 'seasons', 'gradYears', 'majorFit', 'postedWithinDays', 'changedWithinDays', 'minScore', 'payMin', 'payMax', 'includeUnknownPay', 'citizenship', 'clearance', 'sponsorship', 'remoteOnly', 'noInternshipRequired', 'beginnerOnly', 'hideApplied', 'hideExpired', 'deadlineSoon', 'needsReview', 'includeClosed', 'includeOther', 'hideIneligible', 'myCountries', 'eligibility', 'trackerStatus', 'categories']; set(Object.fromEntries(keys.map((k) => [k, structuredClone(b[k])]))); } }, 'Reset these'),
        h('button', { class: 'btn sm', onclick: () => { closePopover(); anchor.focus(); } }, 'Done')));
  }
  draw();
  openPopover(anchor, body, { width: 380, align: 'right', onClose: () => redraw() });
}

// ---------- onboarding ----------
function onboardingCard() {
  const pid = S.meta.activeProfileId;
  if (store.get(`finder.onboarded.${pid}`)) return null;
  const p = S.meta.profile;
  const hasRoles = (S.filters?.roles?.length || 0) > 0 || Object.values(p.preferences?.roles || {}).some((v) => v > 0);
  const hasResume = (S.meta.profiles.find((x) => x.id === pid)?.resumes || 0) > 0;
  const hasBasics = Boolean(p.major && p.expectedGraduation);
  if (hasResume && hasBasics) return null;
  const step = (n, done, title, sub, onclick) => h('button', { class: `step ${done ? 'done' : ''}`, onclick }, h('span', { class: 'num' }, done ? icon('check', 12) : n), h('span', {}, h('div', {}, title), h('div', { class: 'sub' }, sub)), icon('chevron-right', 14));
  const card = h('div', { class: 'onboard' },
    h('div', { class: 'spread' }, h('h3', {}, 'Get started'), h('button', { class: 'icon-btn', 'aria-label': 'Dismiss', onclick: () => { store.set(`finder.onboarded.${pid}`, true); card.remove(); } }, icon('x', 14))),
    h('p', { class: 'muted small' }, 'Three quick steps make the match scores personal.'),
    h('div', { class: 'steps' },
      step(1, hasBasics, 'Add your major and graduation date', 'Used for eligibility and difficulty', () => go('settings/profile')),
      step(2, hasRoles, 'Choose the roles you want', 'Use the Role filter above, or set preferences', () => { const b = $('.filter-row .dd-trigger'); b?.click(); }),
      step(3, hasResume, 'Upload your résumé', 'Skills are read locally to match postings', () => go('resumes'))));
  return card;
}

function showShortcuts() {
  const rows = [['/', 'Search'], ['j / ↓', 'Next internship'], ['k / ↑', 'Previous internship'], ['s', 'Save / unsave'], ['a', 'Apply'], ['o', 'Open original posting'], ['Esc', 'Close detail (mobile) / clear search'], ['?', 'This list']];
  modal('Keyboard shortcuts', h('div', { class: 'shortcuts' }, rows.flatMap(([k, l]) => [h('kbd', {}, k), h('span', {}, l)])));
}

// ---------- detail rendering ----------
function scoreHeadline(t) { return t >= 75 ? 'Strong match' : t >= 60 ? 'Good match' : t >= 45 ? 'Partial match' : 'Weak match'; }

export function renderDetail(d, act) {
  const lvl = d.difficulty.level || 'unknown';
  const checks = Object.fromEntries((d.eligibilityChecks || []).map((c) => [c.key, c]));
  const dd = d.difficultyDetail || {};
  const req = (dd.required || []).filter((s) => s.status !== 'unrelated');
  const pref = (dd.preferred || []).filter((s) => s.status !== 'unrelated');
  const all = [...req, ...pref];
  const have = all.filter((s) => s.status === 'have');
  const missing = req.filter((s) => s.status === 'missing');
  const close = all.filter((s) => s.status === 'adjacent' || s.status === 'learnable');
  const t = Math.round(d.score.total);
  const remote = d.remote && !['onsite', 'unknown'].includes(d.remote) ? d.remote[0].toUpperCase() + d.remote.slice(1) : null;
  const pay = d.comp ? `$${d.comp.hourlyMin}${d.comp.hourlyMax !== d.comp.hourlyMin ? `–${d.comp.hourlyMax}` : ''}/hr` : d.pay || null;

  const skillChip = (s) => h('span', { class: `skill ${s.status}`, title: `${SKILL_LABEL[s.status] || s.status}${s.via ? ` — ${s.via}` : ''}${s.quote ? `\n“${s.quote}”` : ''}` }, s.status === 'have' ? icon('check', 11) : null, s.skill);
  const checkItem = (title, c, fallback) => {
    const st = c && c.status !== 'na' ? c.status : null;
    return h('div', { class: 'explain-item' },
      h('div', { class: 't' }, h('span', { class: `dot ${st ? STATUS_TONE[st] : 'gray'}` }), title),
      h('div', { class: 'r' }, st ? c.reason : fallback),
      st && c.evidence ? h('blockquote', {}, c.evidence) : null);
  };
  const exp = (() => {
    if (dd.yearsRequired >= 1) return { tone: 'amber', text: `Asks for ${dd.yearsRequired}+ year${dd.yearsRequired === 1 ? '' : 's'} of experience.` };
    if (dd.internshipRequired) return { tone: (S.meta.profile.experience?.priorInternships || 0) > 0 ? 'green' : 'amber', text: 'Asks for a previous internship.' };
    return { tone: 'green', text: 'No prior experience requirement stated.' };
  })();

  const explain = h('div', { class: 'explain-grid' },
    h('div', { class: 'explain-item' }, h('div', { class: 't' }, h('span', { class: `dot ${missing.length ? (have.length ? 'amber' : 'red') : all.length ? 'green' : 'gray'}` }), 'Skills'),
      all.length ? [
        have.length ? h('div', { class: 'r' }, `You match ${have.length}:`, h('div', { class: 'skill-chips' }, have.map(skillChip))) : null,
        missing.length ? h('div', { class: 'r', style: 'margin-top:6px' }, `Missing ${missing.length} required:`, h('div', { class: 'skill-chips' }, missing.map(skillChip))) : null,
        close.length ? h('div', { class: 'r', style: 'margin-top:6px' }, 'Close (related or quick to learn):', h('div', { class: 'skill-chips' }, close.map(skillChip))) : null,
      ] : h('div', { class: 'r' }, 'The posting does not list specific skills we recognize.')),
    checkItem('Degree / major', checks.major, 'No degree field requirement found.'),
    checkItem('Graduation', checks.graduation || checks.classYear, 'No graduation window stated.'),
    h('div', { class: 'explain-item' }, h('div', { class: 't' }, h('span', { class: `dot ${exp.tone}` }), 'Experience'), h('div', { class: 'r' }, exp.text)),
    checkItem('Location', checks.location, d.location ? `${d.location}${remote ? ` · ${remote}` : ''}` : 'Location not listed.'),
    ...['workAuth', 'citizenship', 'clearance', 'student', 'gpa'].filter((k) => checks[k] && checks[k].status !== 'na' && checks[k].status !== 'pass').map((k) => checkItem(checks[k].label, checks[k])));

  const compRows = Object.entries(d.score.components).map(([k, c]) => h('tr', {},
    h('td', {}, { role: 'Role fit', eligibility: 'Eligibility', student: 'Student level', skills: 'Skills', preference: 'Your priorities', freshness: 'Freshness' }[k] || k),
    h('td', { class: 'num' }, `${c.points} / ${c.weight}`), h('td', {}, c.why)));
  const breakdown = h('table', { class: 'comp-table', hidden: true }, h('tbody', {}, compRows));
  const breakdownBtn = h('button', { class: 'link small toggle-more', onclick: () => { breakdown.hidden = !breakdown.hidden; breakdownBtn.lastChild.textContent = breakdown.hidden ? 'Show score breakdown' : 'Hide score breakdown'; } }, icon('chevron-down', 13), h('span', {}, 'Show score breakdown'));

  const desc = h('pre', { class: `prose ${String(d.description || '').length > 1800 ? 'clamp' : ''}` }, d.description || 'No description was provided.');
  const descMore = String(d.description || '').length > 1800 ? h('button', { class: 'link small toggle-more', onclick: (e) => { desc.classList.toggle('clamp'); e.currentTarget.lastChild.textContent = desc.classList.contains('clamp') ? 'Show full description' : 'Show less'; } }, icon('chevron-down', 13), h('span', {}, 'Show full description')) : null;

  const reqText = typeof dd.requiredText === 'string' ? dd.requiredText.trim() : '';
  const prefText = typeof dd.preferredText === 'string' ? dd.preferredText.trim() : '';
  const resumeSel = S.resumes.length ? selectEl([['', d.resume.source === 'override' ? 'Use recommendation' : `Recommended: ${d.resume.name || 'none'}`], ...S.resumes.map((r) => [r.id, r.name])],
    d.tracker?.resumeId || '', async (v) => { try { await api('PUT', `/api/tracker/${d.id}`, { resumeId: v ? Number(v) : null }); toast('Résumé for this posting updated'); act.changed(); } catch (e) { toast(e.message, 'err'); } }, { 'aria-label': 'Résumé override for this posting' }) : null;

  const ph = d.postingHistory;
  const histLabel = { first_seen: 'First seen', changed: 'Changed', closed: 'Closed (no longer listed)', reopened: 'Reopened' };

  return h('article', { class: 'd-wrap' },
    h('button', { class: 'btn ghost sm d-back', onclick: act.back }, icon('arrow-left', 14), 'Back to results'),
    h('div', { class: 'd-head' }, logo(d.company, 'lg'),
      h('div', {},
        h('h2', { class: 'd-title' }, d.title),
        h('div', { class: 'd-company' }, d.company),
        h('div', { class: 'd-meta' },
          h('span', { title: d.location || '' }, icon('pin', 13), shortLoc(d.location), remote ? ` · ${remote}` : ''),
          pay ? h('span', {}, icon('dollar', 13), pay) : null,
          h('span', {}, icon('clock', 13), d.postedAt ? `Posted ${fmtDate(d.postedAt)}` : `Found ${fmtDate(d.dateFound)}`),
          d.closeDate ? h('span', { class: d.score.deadlineSoon ? 'warn-text' : '' }, `Closes ${fmtDate(d.closeDate)}`) : null,
          d.seasons?.length ? h('span', {}, d.seasons.join(', ')) : null))),
    h('div', { class: 'd-badges' },
      badge(d.difficulty.levelLabel || levelLabel(lvl), LEVEL_TONE[lvl], { title: 'Difficulty for you, separate from the match score' }),
      badge(d.eligibility.label, ELIG_TONE[d.eligibility.overall], { title: d.eligibility.reason }),
      (d.roleMatches || []).slice(0, 4).map((r) => badge(r.label, 'outline', { title: r.matchedOn ? `Matched “${r.matchedOn}”` : '' })),
      d.status === 'closed' ? badge(`Closed ${fmtDate(d.closedAt)}`, 'gray') : null,
      d.tracker?.status ? badge(d.tracker.status, d.tracker.status === 'Offer' ? 'green' : d.tracker.status === 'Rejected' ? 'red' : 'blue') : null),
    h('div', { class: 'd-actions' },
      d.status === 'open' ? h('button', { class: 'btn primary', onclick: act.apply, title: 'Review and apply (a)' }, icon('send', 14), 'Apply') : null,
      act.bookmark(),
      ['Applied', 'Interviewing', 'Offer', 'Rejected'].includes(d.tracker?.status) ? null : h('button', { class: 'btn', onclick: act.markApplied }, icon('check', 14), 'Mark as applied'),
      ext(d.postingUrl, [icon('external', 14), 'Original posting'], 'btn ghost'),
      h('button', { class: 'icon-btn', 'aria-label': 'More actions', title: 'More', onclick: (e) => openPopover(e.currentTarget, h('div', { class: 'menu' },
        h('button', { class: 'menu-item', onclick: () => { closePopover(); act.tailor(); }, disabled: !d.resume.id }, icon('pencil', 14), 'Suggest a tailored résumé'),
        h('button', { class: 'menu-item', onclick: () => { closePopover(); navigator.clipboard?.writeText(d.postingUrl).then(() => toast('Link copied')); } }, icon('external', 14), 'Copy posting link'),
        h('div', { class: 'menu-sep' }),
        h('button', { class: 'menu-item danger', onclick: () => { closePopover(); act.dismiss(); } }, icon('x', 14), 'Not interested (hide)')), { width: 240, align: 'right' }) }, icon('more', 16))),

    h('div', { class: 'card' },
      h('div', { class: 'match' },
        h('div', { class: 'ring', style: `--p:${Math.max(0, Math.min(100, t))}`, role: 'img', 'aria-label': `Match score ${t} out of 100` }, h('div', {}, t)),
        h('div', { class: 'match-summary' }, h('b', {}, scoreHeadline(t)),
          h('p', { class: 'reason', title: d.eligibility.reason }, d.eligibility.reason),
          h('p', {}, h('span', { class: `dot ${LEVEL_TONE[lvl]}`, style: 'margin-right:6px' }), `${d.difficulty.levelLabel || levelLabel(lvl)}: ${d.difficulty.explanation}`))),
      explain,
      d.eligibility.missingProfile?.length ? h('div', { class: 'notice warn', style: 'margin-top:12px' }, icon('info', 15), h('span', {}, 'Add to your profile to resolve “check eligibility”: ', d.eligibility.missingProfile.map((k) => PROFILE_LABELS[k] || k).join(', '), '. ', h('button', { class: 'link', onclick: () => go('settings/profile') }, 'Open profile'))) : null,
      breakdownBtn, breakdown,
      h('p', { class: 'd-note', style: 'margin:8px 0 0' }, 'The match score ranks postings for you; it is not a probability of being hired.')),

    reqText || prefText || req.length ? h('div', { class: 'card' }, h('h3', {}, 'Qualifications'),
      reqText ? [h('div', { class: 'field-label', style: 'margin-bottom:4px' }, 'Required'), h('pre', { class: 'prose' }, reqText)] : req.length ? [h('div', { class: 'field-label' }, 'Required skills'), h('div', { class: 'skill-chips' }, req.map(skillChip))] : null,
      prefText ? [h('div', { class: 'field-label', style: 'margin:12px 0 4px' }, 'Preferred'), h('pre', { class: 'prose' }, prefText)] : pref.length ? [h('div', { class: 'field-label', style: 'margin-top:12px' }, 'Preferred skills'), h('div', { class: 'skill-chips' }, pref.map(skillChip))] : null,
      dd.evidence?.length ? h('div', { style: 'margin-top:10px' }, dd.evidence.slice(0, 3).map((e) => h('blockquote', { class: 'faint small', style: 'margin:4px 0;padding-left:8px;border-left:2px solid var(--border)' }, e.text))) : null) : null,

    h('div', { class: 'card' }, h('h3', {}, icon('file-text', 15), 'Recommended résumé'),
      d.resume.id ? [h('p', {}, h('b', {}, d.resume.name), h('span', { class: 'muted' }, ` — ${d.resume.reason}`)),
        h('div', { class: 'row-flex' },
          ext(withProfileParam(`/api/resumes/${d.resume.id}/file`), 'Preview', 'btn sm'),
          h('a', { class: 'btn sm ghost', href: withProfileParam(`/api/resumes/${d.resume.id}/file?download=1`) }, icon('download', 13), 'Download'),
          h('button', { class: 'btn sm ghost', onclick: act.tailor }, icon('pencil', 13), 'Tailor a copy')),
        resumeSel ? h('label', { class: 'field', style: 'margin-top:10px;max-width:360px' }, h('span', { class: 'field-label' }, 'Use a different résumé for this posting'), resumeSel) : null]
        : h('p', { class: 'muted' }, 'No résumé uploaded for this profile yet. ', h('button', { class: 'link', onclick: () => go('resumes') }, 'Upload one'))),

    h('div', { class: 'card' }, h('h3', {}, 'Description'), desc, descMore),

    section('About this posting', h('dl', { class: 'kv' },
      h('dt', {}, 'Company'), h('dd', {}, d.company, d.industries?.length ? ` · ${d.industries.map((i) => S.meta.industries[i] || i).join(', ')}` : ''),
      d.department ? [h('dt', {}, 'Team'), h('dd', {}, d.department)] : null,
      h('dt', {}, 'Locations'), h('dd', {}, d.location || 'Not listed'),
      h('dt', {}, 'Type'), h('dd', {}, d.employmentType || 'Not stated'),
      h('dt', {}, 'Source'), h('dd', {}, `${d.sourceType} (${d.sourceId}), fetched ${fmtTime(d.fetchedAt)}`, d.altSources?.length ? ` · also on ${d.altSources.map((a) => a.sourceId).join(', ')}` : ''),
      d.requisitionId ? [h('dt', {}, 'Requisition'), h('dd', {}, d.requisitionId)] : null,
      h('dt', {}, 'Link'), h('dd', {}, ext(d.postingUrl, d.postingUrl))), { open: false }),

    section('Track this application', trackerEditor(d, act), { open: Boolean(d.tracker?.status && d.tracker.status !== 'Dismissed') }),

    ph ? section('Posting history', h('div', {},
      h('p', { class: 'muted small' }, `First seen ${fmtTime(d.dateFound)} · last seen ${fmtTime(d.lastSeen)}${d.reopenedCount ? ` · reopened ${d.reopenedCount}×` : ''}`),
      h('ul', { class: 'events' }, ph.events.map((e) => h('li', {}, h('b', {}, `${fmtTime(e.at)} — ${histLabel[e.kind] || e.kind}`),
        e.kind === 'changed' ? h('div', {}, e.detail.summary || '', (e.detail.requirementsAdded || []).map((l) => h('div', { class: 'diff add' }, '+ ', l)), (e.detail.requirementsRemoved || []).map((l) => h('div', { class: 'diff del' }, '− ', l))) : null)))),
    { open: false, count: ph.versions.length }) : null,

    d.events?.length ? section('Your activity', h('ul', { class: 'events' }, d.events.map((e) => h('li', {}, `${fmtTime(e.at)} — ${e.kind === 'status' ? `status ${e.detail.from || 'none'} → ${e.detail.to || 'none'}` : e.kind === 'applied' ? `applied with ${e.detail.resume ? e.detail.resume.name : 'no résumé recorded'}` : e.kind}`))), { open: false, count: d.events.length }) : null);
}

function trackerEditor(d, act) {
  const tr = d.tracker || {};
  let notes, date, status;
  return h('div', { class: 'form-grid' },
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Status'), (status = selectEl([['', 'Not tracked'], ...S.meta.trackerStatuses.map((s) => [s, s])], tr.status || '', () => {}))),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Applied on'), (date = h('input', { class: 'input', type: 'date', value: tr.appliedDate || '' }))),
    h('label', { class: 'field wide' }, h('span', { class: 'field-label' }, 'Notes'), (notes = h('textarea', { class: 'input', rows: 3 }, tr.notes || ''))),
    h('div', { class: 'wide' }, h('button', { class: 'btn', onclick: async () => {
      try { await api('PUT', `/api/tracker/${d.id}`, { status: status.value || null, appliedDate: date.value || null, notes: notes.value }); toast('Saved'); act.changed(); } catch (e) { toast(e.message, 'err'); }
    } }, 'Save')));
}
