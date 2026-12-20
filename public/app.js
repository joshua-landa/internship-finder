// Internship Finder — app shell: sidebar, profile switcher, router, refresh status.
import { $, h, icon, S, api, toast, go, store, activeProfile, setActiveProfile, relTime, fmtTime, emptyState, flatProfiles } from './core.js';
import { openPopover, closePopover } from './dropdown.js';
import { discoverPage } from './discover.js';
import { applicationsPage, resumesPage } from './pages.js';
import { settingsPage, initials } from './settings.js';

document.documentElement.dataset.theme = store.get('finder.theme', 'dark');
// ?profile=2 opens the app as that profile (handy for bookmarks); the choice is remembered.
const askedProfile = Number(new URLSearchParams(location.search).get('profile'));
if (askedProfile) setActiveProfile(askedProfile);

const NAV = [
  ['discover', 'Discover', 'compass'],
  ['saved', 'Saved', 'bookmark'],
  ['applications', 'Applications', 'briefcase'],
  ['resumes', 'Résumés', 'file-text'],
  ['settings', 'Settings', 'settings'],
];
let cleanup = null;
let current = null;

async function loadMeta() {
  S.meta = await api('GET', '/api/state');
  S.meta.profiles = flatProfiles(S.meta.profiles);
  // A stale stored profile (deleted elsewhere) falls back to the default one.
  if (activeProfile() && S.meta.activeProfileId !== Number(activeProfile())) setActiveProfile(S.meta.activeProfileId);
  if (!activeProfile()) setActiveProfile(S.meta.activeProfileId);
  S.roleIndex = Object.fromEntries(S.meta.roleGroups.flatMap((g) => g.roles.map((r) => [r.key, r.label])));
}
const me = () => S.meta.profiles.find((p) => p.id === S.meta.activeProfileId) || S.meta.profiles[0];

// ---------- sidebar ----------
function drawSidebar() {
  const shell = $('#shell');
  shell.classList.toggle('collapsed', Boolean(store.get('finder.sidebarCollapsed', false)));
  const p = me();
  const counts = { saved: p?.saved || 0, applications: p?.applied || 0, resumes: p?.resumes || 0 };
  $('#sidebar').replaceChildren(
    h('div', { class: 'brand' },
      h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, icon('search', 15)),
      h('span', { class: 'hide-collapsed' }, 'Internship Finder'),
      h('button', { class: 'icon-btn', 'aria-label': shell.classList.contains('collapsed') ? 'Expand sidebar' : 'Collapse sidebar', title: 'Toggle sidebar ( [ )', onclick: toggleSidebar }, icon('panel', 16))),
    h('nav', { class: 'nav' }, NAV.map(([k, label, ic]) => h('a', {
      class: `nav-item ${current === k ? 'active' : ''}`, href: `#${k}`, 'aria-current': current === k ? 'page' : null, title: label,
    }, icon(ic, 17), h('span', { class: 'hide-collapsed' }, label), counts[k] ? h('span', { class: 'count hide-collapsed' }, counts[k]) : null))),
    h('div', { class: 'sidebar-spacer' }),
    h('div', { class: 'sidebar-foot' }, refreshButton(), profileButton()));
  $('#tabbar').replaceChildren(...NAV.map(([k, label, ic]) => h('button', { class: current === k ? 'active' : '', onclick: () => go(k), 'aria-label': label }, icon(ic, 19), label)));
}
function toggleSidebar() { store.set('finder.sidebarCollapsed', !store.get('finder.sidebarCollapsed', false)); drawSidebar(); }

function refreshButton() {
  const sc = S.meta.scan || {};
  const errs = (S.meta.sources || []).filter((s) => s.enabled && s.status?.last_error).length;
  const lastOk = (S.meta.sources || []).map((s) => s.status?.last_success_at).filter(Boolean).sort().pop();
  const running = sc.running;
  const p = sc.progress || {};
  const label = running ? `Refreshing ${p.done || 0}/${p.total || '…'}` : `Updated ${relTime(lastOk)}`;
  const wrap = h('div', {},
    h('button', { class: `refresh ${running ? 'running' : ''}`, disabled: running || S.meta.demo || Boolean(S.meta.guest), onclick: () => startScan(),
      title: S.meta.guest ? `Last refresh ${fmtTime(lastOk)}. Postings refresh automatically on the host computer.` : running ? `Refreshing ${p.current || ''}` : `Last refresh ${fmtTime(lastOk)}${errs ? ` · ${errs} source error${errs > 1 ? 's' : ''}` : ''}${sc.nextScheduledAt ? ` · next ${fmtTime(sc.nextScheduledAt)}` : ''}. Click to refresh now.` },
    icon('refresh', 15), h('span', { class: 'label hide-collapsed' }, label), errs && !running ? h('span', { class: 'dot amber hide-collapsed', style: 'margin-left:auto', title: `${errs} source errors` }) : null),
    running ? h('div', { class: 'progress hide-collapsed' }, h('span', { style: `width:${p.total ? Math.round((p.done / p.total) * 100) : 5}%` })) : null);
  wrap.id = 'refresh-box';
  return wrap;
}
function redrawRefresh() { const old = $('#refresh-box'); if (old) old.replaceWith(refreshButton()); }

function profileButton() {
  const p = me();
  const btn = h('button', { class: 'profile-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: `Profile: ${p?.name}` },
    h('span', { class: 'avatar', style: `--hue:${((p?.id || 1) * 137) % 360}` }, initials(p?.name)),
    h('span', { class: 'who hide-collapsed' }, h('b', {}, p?.name || 'Profile'), h('span', {}, p?.major || 'Set your major')),
    icon('chevrons-up-down', 14, 'hide-collapsed'));
  btn.addEventListener('click', () => openProfileMenu(btn));
  return btn;
}
function openProfileMenu(anchor) {
  const menu = h('div', { class: 'menu', role: 'menu' },
    h('div', { class: 'menu-head' }, 'Profiles'),
    S.meta.profiles.map((pr) => h('button', { class: 'menu-item', role: 'menuitemradio', 'aria-checked': String(pr.id === S.meta.activeProfileId), onclick: () => { closePopover(); switchProfile(pr.id); } },
      h('span', { class: 'avatar', style: `--hue:${(pr.id * 137) % 360};width:22px;height:22px;font-size:10px` }, initials(pr.name)),
      h('span', {}, pr.name), pr.id === S.meta.activeProfileId ? h('span', { class: 'meta' }, icon('check', 14)) : h('span', { class: 'meta' }, pr.major || ''))),
    h('div', { class: 'menu-sep' }),
    S.meta.guest ? null : h('button', { class: 'menu-item', role: 'menuitem', onclick: () => { closePopover(); go('settings/profiles'); } }, icon('plus', 14), 'Add or manage profiles'),
    h('button', { class: 'menu-item', role: 'menuitem', onclick: () => { closePopover(); go('settings/profile'); } }, icon('user', 14), 'Edit this profile'));
  openPopover(anchor, menu, { width: 250 });
  // Open upward from the sidebar foot.
  const pop = $('.popover');
  if (pop) { const r = anchor.getBoundingClientRect(); pop.style.top = `${Math.max(8, r.top - pop.offsetHeight - 6)}px`; }
}

async function switchProfile(id, to = null) {
  setActiveProfile(id);
  if (id === null) { try { localStorage.removeItem('finder.profile'); } catch { /* ignore */ } }
  Object.assign(S, { filters: null, savedFilters: null, jobs: [], jobsKey: null, selected: null, detail: null, resumes: [], resumesLoaded: false, scroll: {} });
  await loadMeta();
  toast(`Switched to ${me().name}`);
  if (to && location.hash.slice(1) !== to) location.hash = to; else route();
}

// ---------- refresh (scan) ----------
async function startScan(sourceIds) {
  try {
    await api('POST', '/api/scan', sourceIds ? { sourceIds } : {});
    toast(sourceIds ? 'Refreshing selected source…' : 'Refreshing postings…');
    pollScan();
  } catch (e) { toast(e.message, 'err'); }
}
let polling = false;
async function pollScan() {
  if (polling) return;
  polling = true;
  try {
    for (;;) {
      const st = await api('GET', '/api/scan');
      S.meta.scan = { running: st.running, progress: st.progress, nextScheduledAt: st.nextScheduledAt };
      S.meta.sources = st.sources;
      redrawRefresh();
      if (!st.running) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
    const before = S.meta.counts?.open || 0;
    await loadMeta();
    const added = (S.meta.counts?.open || 0) - before;
    toast(added > 0 ? `Refresh finished — ${added} new posting${added === 1 ? '' : 's'}` : 'Refresh finished');
    S.jobsKey = null;
    drawSidebar();
    if (current === 'discover' || current === 'saved') route();
  } catch (e) { toast(e.message, 'err'); }
  finally { polling = false; }
}

// ---------- router ----------
async function route() {
  const [page, arg] = location.hash.slice(1).split('/');
  const map = { jobs: 'discover', tracker: 'applications', profile: 'settings', sources: 'settings', evaluate: 'settings' };
  const target = NAV.some(([k]) => k === page) ? page : map[page] || 'discover';
  const sub = page === 'sources' ? 'sources' : page === 'evaluate' ? 'evaluation' : page === 'profile' ? 'profile' : arg;
  cleanup?.();
  cleanup = null;
  closePopover();
  current = target;
  drawSidebar();
  const main = $('#main');
  try {
    if (target === 'discover' || target === 'saved') cleanup = await discoverPage(main, { saved: target === 'saved', openId: Number(arg) || null });
    else if (target === 'applications') await applicationsPage(main);
    else if (target === 'resumes') await resumesPage(main);
    else await settingsPage(main, sub || 'profile');
  } catch (e) {
    main.replaceChildren(h('div', { class: 'page' }, emptyState('alert', 'Something went wrong', e.message)));
  }
  if (target !== 'discover' && target !== 'saved') main.scrollTop = 0;
}

window.addEventListener('hashchange', route);
window.addEventListener('finder:scan', (e) => startScan(e.detail?.sourceIds));
window.addEventListener('finder:switch-profile', (e) => switchProfile(e.detail.id, e.detail.to));
window.addEventListener('finder:meta', async () => { await loadMeta(); drawSidebar(); });
window.addEventListener('finder:counts', async () => { try { S.meta.profiles = flatProfiles(await api('GET', '/api/profiles')); drawSidebar(); } catch { /* ignore */ } });
document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '[') toggleSidebar();
  else if (e.key === 'g') {
    const once = (ev) => { document.removeEventListener('keydown', once, true); const k = { d: 'discover', s: 'saved', a: 'applications', r: 'resumes', ',': 'settings' }[ev.key]; if (k) { ev.preventDefault(); go(k); } };
    document.addEventListener('keydown', once, true);
  }
});
// Keep the "Updated 2h ago" label current.
setInterval(() => { if (!S.meta?.scan?.running) redrawRefresh(); }, 60000);

(async () => {
  try {
    await loadMeta();
    if (S.meta.scan.running) pollScan();
    await route();
  } catch (e) {
    $('#main').replaceChildren(h('div', { class: 'page' }, emptyState('alert', 'Could not reach the local server', e.message)));
  }
})();
