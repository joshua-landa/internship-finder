// Shared UI helpers: DOM builder, icons, API client, state, toasts, modals, formatting.
// All posting text is inserted as text nodes (never as HTML).

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(tag, attrs = {}, ...kids) {
  const el = tag === 'svg' || tag === 'path' ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.setAttribute('class', v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = Boolean(v);
    else if (k === 'href') el.setAttribute('href', safeUrl(v));
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
export const safeUrl = (u) => { try { const x = new URL(u, location.origin); return ['http:', 'https:'].includes(x.protocol) ? x.href : '#'; } catch { return '#'; } };
export const ext = (href, text, cls = '') => h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: cls }, text);

// ---- Icons (Lucide, ISC license: https://lucide.dev) ------------------------------------
const ICONS = {
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  'chevrons-up-down': '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
  compass: '<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>',
  briefcase: '<rect width="20" height="14" x="2" y="7" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  'file-text': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  settings: '<path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  sliders: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
  sort: '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  'arrow-left': '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  'check-circle': '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  keyboard: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01"/><path d="M10 8h.01"/><path d="M14 8h.01"/><path d="M18 8h.01"/><path d="M8 12h.01"/><path d="M12 12h.01"/><path d="M16 12h.01"/><path d="M7 16h10"/>',
  dollar: '<line x1="12" x2="12" y1="2" y2="22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  cap: '<path d="M22 10v6M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/>',
  zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
};
export function icon(name, size = 16, cls = '') {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', size);
  s.setAttribute('height', size);
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '2');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', `icon ${cls}`);
  s.innerHTML = ICONS[name] || ''; // static, trusted markup from the table above
  return s;
}

// ---- State -----------------------------------------------------------------------------------
export const S = {
  meta: null,
  page: 'discover',
  filters: null,
  jobs: [],
  total: 0,
  facets: { seasons: {} },
  selected: null,
  detail: null,
  resumes: [],
  scroll: {},
  loading: false,
};

const PROFILE_KEY = 'finder.profile';
export const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
export const activeProfile = () => store.get(PROFILE_KEY, null);
export const setActiveProfile = (id) => store.set(PROFILE_KEY, id);
// Plain links (downloads, previews) cannot send headers, so they carry ?profile=.
export const withProfileParam = (u) => { const id = S.meta?.activeProfileId || activeProfile(); return id ? `${u}${u.includes('?') ? '&' : '?'}profile=${id}` : u; };

export async function api(method, path, body, opts = {}) {
  const pid = activeProfile();
  const res = await fetch(path, {
    method,
    headers: { 'X-Finder': '1', ...(pid ? { 'X-Profile': String(pid) } : {}), ...(body !== undefined && !opts.raw ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
    body: body === undefined ? undefined : opts.raw ? body : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export const go = (page) => { if (location.hash.slice(1).split('/')[0] === page) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = page; };

// ---- Toasts --------------------------------------------------------------------------------------
export function toast(msg, kind = 'ok', action = null) {
  const root = $('#toasts');
  const t = h('div', { class: `toast ${kind}`, role: kind === 'err' ? 'alert' : 'status' },
    icon(kind === 'err' ? 'alert' : 'check-circle', 16),
    h('span', {}, msg),
    action ? h('button', { class: 'toast-action', onclick: () => { action.run(); t.remove(); } }, action.label) : null);
  root.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 250); }, action ? 6000 : 3200);
}

// ---- Modals ----------------------------------------------------------------------------------
export function modal(title, body, { wide = false, onclose } = {}) {
  const root = $('#modal-root');
  const prev = document.activeElement;
  const close = () => { root.replaceChildren(); document.removeEventListener('keydown', onKey, true); onclose?.(); prev?.focus?.(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  const box = h('div', { class: `modal ${wide ? 'wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'modal-head' }, h('h3', {}, title), h('button', { class: 'icon-btn', onclick: close, 'aria-label': 'Close' }, icon('x'))),
    h('div', { class: 'modal-body' }, body));
  const m = h('div', { class: 'backdrop', onmousedown: (e) => { if (e.target === m) close(); } }, box);
  root.replaceChildren(m);
  setTimeout(() => (box.querySelector('input,select,textarea,button.primary') || box.querySelector('button'))?.focus(), 30);
  return close;
}

export function confirmDialog({ title, text, confirm = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; close(); resolve(v); } };
    const body = h('div', {},
      h('p', { class: 'muted' }, text),
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: () => finish(false) }, 'Cancel'),
        h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => finish(true) }, confirm)));
    const close = modal(title, body, { onclose: () => { if (!done) { done = true; resolve(false); } } });
  });
}

export function promptDialog({ title, label, value = '', confirm = 'Save' }) {
  return new Promise((resolve) => {
    let done = false;
    const input = h('input', { class: 'input', value });
    const finish = (v) => { if (!done) { done = true; close(); resolve(v); } };
    const body = h('form', { onsubmit: (e) => { e.preventDefault(); finish(input.value.trim() || null); } },
      h('label', { class: 'field' }, h('span', {}, label), input),
      h('div', { class: 'modal-actions' },
        h('button', { type: 'button', class: 'btn', onclick: () => finish(null) }, 'Cancel'),
        h('button', { type: 'submit', class: 'btn primary' }, confirm)));
    const close = modal(title, body, { onclose: () => { if (!done) { done = true; resolve(null); } } });
  });
}

// ---- Formatting -------------------------------------------------------------------------------
export const fmtDate = (s) => (s ? new Date(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
export const fmtTime = (s) => (s ? new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never');
export function relTime(s) {
  if (!s) return 'never';
  const m = Math.round((Date.now() - new Date(s).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const hr = Math.round(m / 60);
  if (hr < 24) return `${hr}h ago`;
  const d = Math.round(hr / 24);
  return d < 30 ? `${d}d ago` : fmtDate(s);
}
export const ageLabel = (d) => (d === null || d === undefined ? '—' : d === 0 ? 'Today' : d < 7 ? `${d}d` : d < 60 ? `${Math.floor(d / 7)}w` : `${Math.floor(d / 30)}mo`);
export const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

export const LEVEL_TONE = { beginner: 'green', intermediate: 'blue', advanced: 'amber', competitive: 'red', unknown: 'gray' };
export const ELIG_TONE = { confirmed: 'green', likely: 'blue', review: 'amber', no: 'red' };
export const STATUS_TONE = { pass: 'green', likely: 'blue', review: 'amber', fail: 'red', na: 'gray' };
export const TRACK_TONE = { Interested: 'blue', Applied: 'blue', Interviewing: 'amber', Offer: 'green', Rejected: 'red', Dismissed: 'gray' };

export const badge = (text, tone = 'gray', attrs = {}) => h('span', { class: `badge ${tone}`, ...attrs }, text);

// Company "logo": initials on a stable color derived from the name (no remote images).
export function logo(company, size = 'md') {
  const words = String(company || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
  const ini = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)).toUpperCase();
  let hash = 0;
  for (const c of String(company)) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return h('span', { class: `logo ${size}`, style: `--hue:${hash % 360}`, 'aria-hidden': 'true' }, ini);
}

export const PROFILE_LABELS = {
  major: 'Major', currentlyEnrolled: 'Enrollment status', expectedGraduation: 'Expected graduation', currentYear: 'Current class year',
  usCitizen: 'U.S. citizenship', usPerson: 'U.S. person status', hasClearance: 'Active clearance', clearanceEligible: 'Clearance eligibility',
  needsSponsorship: 'Needs visa sponsorship', workAuthorizedUS: 'U.S. work authorization', willingToRelocate: 'Relocation preference',
  preferredLocations: 'Preferred locations', gpa: 'GPA',
};

export function emptyState(iconName, title, text, action = null) {
  return h('div', { class: 'empty-state' }, h('div', { class: 'empty-icon' }, icon(iconName, 22)), h('h3', {}, title), text ? h('p', {}, text) : null, action);
}

export function selectEl(options, value, onchange, attrs = {}) {
  return h('select', { class: 'select', ...attrs, onchange: (e) => onchange(e.target.value) },
    options.map(([v, l]) => h('option', { value: v, ...(String(v) === String(value ?? '') ? { selected: true } : {}) }, l)));
}
export const field = (label, control, help) => h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), control, help ? h('span', { class: 'help' }, help) : null);
export const section = (title, body, { open = true, tone = '', count = null } = {}) =>
  h('details', { class: `section ${tone}`, ...(open ? { open: true } : {}) }, h('summary', {}, icon('chevron-right', 14, 'chev'), h('span', {}, title), count !== null ? h('span', { class: 'count' }, count) : null), h('div', { class: 'section-body' }, body));
// /api/profiles nests counts; the UI reads them flat (p.saved, p.applied, p.resumes).
export const flatProfiles = (ps = []) => ps.map((p) => ({ ...p, ...(p.counts || {}) }));
