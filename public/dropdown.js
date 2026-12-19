// Compact dropdowns: searchable multi-select with collapsible groups, single-select menus and a
// generic popover. Popovers are fixed-positioned under their trigger (so a horizontally scrolling
// filter bar never clips them), close on outside click / Escape, and support keyboard navigation.
import { h, icon } from './core.js';

let current = null; // the one open popover

export function closePopover() {
  if (!current) return;
  const c = current;
  current = null;
  c.el.remove();
  c.anchor.setAttribute('aria-expanded', 'false');
  c.anchor.classList.remove('open');
  document.removeEventListener('mousedown', c.onDown, true);
  document.removeEventListener('keydown', c.onKey, true);
  window.removeEventListener('resize', c.place);
  window.removeEventListener('scroll', c.onScroll, true);
  c.onClose?.();
}

export function openPopover(anchor, content, { width = 300, align = 'left', onClose, focus = true } = {}) {
  if (current?.anchor === anchor) { closePopover(); return null; }
  closePopover();
  const el = h('div', { class: 'popover', role: 'dialog', style: `width:${width}px` }, content);
  document.body.append(el);
  const place = () => {
    const r = anchor.getBoundingClientRect();
    const w = Math.min(width, window.innerWidth - 16);
    el.style.width = `${w}px`;
    let left = align === 'right' ? r.right - w : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    const below = window.innerHeight - r.bottom - 12;
    el.style.left = `${left}px`;
    el.style.top = `${r.bottom + 6}px`;
    el.style.maxHeight = `${Math.max(220, below)}px`;
  };
  const onDown = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) closePopover(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); closePopover(); anchor.focus(); } };
  const onScroll = (e) => { if (!el.contains(e.target)) place(); };
  current = { el, anchor, onDown, onKey, place, onScroll, onClose };
  anchor.setAttribute('aria-expanded', 'true');
  anchor.classList.add('open');
  place();
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', place);
  window.addEventListener('scroll', onScroll, true);
  if (focus) setTimeout(() => (el.querySelector('input[type=search]') || el.querySelector('[role=option],button,input,select'))?.focus(), 0);
  return el;
}

// Arrow-key movement between focusable rows inside a popover.
function listKeys(root) {
  root.addEventListener('keydown', (e) => {
    const rows = [...root.querySelectorAll('[data-nav]')].filter((x) => x.offsetParent !== null);
    const i = rows.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); rows[Math.min(rows.length - 1, i + 1)]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (i <= 0) root.querySelector('input[type=search]')?.focus(); else rows[i - 1]?.focus(); }
    else if (e.key === 'Home' && i >= 0) { e.preventDefault(); rows[0]?.focus(); }
    else if (e.key === 'End' && i >= 0) { e.preventDefault(); rows[rows.length - 1]?.focus(); }
    else if ((e.key === ' ' || e.key === 'Enter') && i >= 0 && document.activeElement.tagName !== 'BUTTON') { e.preventDefault(); document.activeElement.click(); }
  });
}

const triggerLabel = (label, n, iconName) => [iconName ? icon(iconName, 14) : null, h('span', {}, label), n ? h('span', { class: 'dd-count' }, n) : null, icon('chevron-down', 14, 'dd-chev')].filter(Boolean);

/**
 * Multi-select dropdown.
 * groups: [{ key, label, items: [{ value, label, hint?, tone? }] }]  (a single unnamed group = flat list)
 */
export function multiSelect({ label, iconName = null, groups: groupsIn, selected = [], onChange, searchPlaceholder = 'Search…', groupSelect = true, width = 320, collapsed = [] }) {
  let sel = new Set(selected);
  const btn = h('button', { class: `dd-trigger ${sel.size ? 'active' : ''}`, type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' }, triggerLabel(label, sel.size, iconName));
  const closedGroups = new Set(collapsed);
  const update = () => {
    btn.replaceChildren(...triggerLabel(label, sel.size, iconName));
    btn.classList.toggle('active', sel.size > 0);
    onChange([...sel]);
  };
  btn.addEventListener('click', () => {
    const groups = typeof groupsIn === 'function' ? groupsIn() : groupsIn;
    let q = '';
    const search = h('input', { type: 'search', class: 'dd-search', placeholder: searchPlaceholder, 'aria-label': `Search ${label}` });
    const list = h('div', { class: 'dd-list', role: 'listbox', 'aria-multiselectable': 'true' });
    const allItems = groups.flatMap((g) => g.items);
    const draw = () => {
      const needle = q.toLowerCase();
      list.replaceChildren();
      let shown = 0;
      for (const g of groups) {
        const items = g.items.filter((it) => !needle || it.label.toLowerCase().includes(needle) || (g.label || '').toLowerCase().includes(needle));
        if (!items.length) continue;
        shown += items.length;
        const open = needle || !closedGroups.has(g.key);
        if (g.label) {
          const n = g.items.filter((it) => sel.has(it.value)).length;
          const all = n === g.items.length;
          const box = h('span', { class: `cb ${all ? 'on' : n ? 'mixed' : ''}` }, all ? icon('check', 12) : n ? h('span', { class: 'dash' }) : null);
          list.append(h('div', { class: 'dd-group' },
            h('button', { type: 'button', class: 'dd-group-toggle', 'aria-expanded': String(Boolean(open)), title: open ? 'Collapse' : 'Expand', onclick: () => { closedGroups.has(g.key) ? closedGroups.delete(g.key) : closedGroups.add(g.key); draw(); } }, icon(open ? 'chevron-down' : 'chevron-right', 14)),
            groupSelect ? h('div', { class: 'dd-group-label', role: 'option', tabindex: '-1', 'data-nav': '1', 'aria-selected': String(all), title: all ? `Clear all of ${g.label}` : `Select all of ${g.label}`,
              onclick: () => { for (const it of g.items) all ? sel.delete(it.value) : sel.add(it.value); update(); draw(); } }, box, h('span', {}, g.label), h('span', { class: 'dd-meta' }, `${n}/${g.items.length}`))
              : h('div', { class: 'dd-group-label static' }, h('span', {}, g.label))));
        }
        if (!open) continue;
        for (const it of items) {
          const on = sel.has(it.value);
          list.append(h('div', { class: `dd-option ${g.label ? 'indent' : ''}`, role: 'option', tabindex: '-1', 'data-nav': '1', 'aria-selected': String(on),
            onclick: () => { on ? sel.delete(it.value) : sel.add(it.value); update(); draw(); const again = [...list.querySelectorAll('[role=option]')].find((x) => x.dataset.v === String(it.value)); again?.focus(); },
            dataset: { v: String(it.value) } },
          h('span', { class: `cb ${on ? 'on' : ''}` }, on ? icon('check', 12) : null),
          it.tone ? h('span', { class: `dot ${it.tone}` }) : null,
          h('span', { class: 'dd-text' }, it.label),
          it.hint !== undefined ? h('span', { class: 'dd-meta' }, it.hint) : null));
        }
      }
      if (!shown) list.append(h('div', { class: 'dd-empty' }, 'No matches'));
    };
    search.addEventListener('input', () => { q = search.value; draw(); });
    search.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('[data-nav]')?.focus(); } });
    const foot = h('div', { class: 'dd-foot' },
      h('button', { type: 'button', class: 'link', onclick: () => { for (const it of allItems) if (!q || it.label.toLowerCase().includes(q.toLowerCase())) sel.add(it.value); update(); draw(); } }, q ? 'Select matches' : 'Select all'),
      h('button', { type: 'button', class: 'link', onclick: () => { sel = new Set(); update(); draw(); } }, 'Clear'));
    const body = h('div', { class: 'dd' }, allItems.length > 7 ? search : null, list, foot);
    listKeys(body);
    draw();
    openPopover(btn, body, { width });
  });
  btn.setSelected = (arr) => { sel = new Set(arr); btn.replaceChildren(...triggerLabel(label, sel.size, iconName)); btn.classList.toggle('active', sel.size > 0); };
  return btn;
}

/** Single-select menu (sorting, etc.). options: [{ value, label }] */
export function menuSelect({ label, iconName = null, options, value, onChange, width = 220, align = 'left', showValue = true }) {
  const cur = () => options.find((o) => String(o.value) === String(value));
  const btn = h('button', { class: 'dd-trigger', type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' });
  const paint = () => btn.replaceChildren(...triggerLabel(showValue && cur() ? `${label}: ${cur().label}` : label, 0, iconName));
  paint();
  btn.addEventListener('click', () => {
    const list = h('div', { class: 'dd-list', role: 'listbox' }, options.map((o) => h('div', {
      class: 'dd-option', role: 'option', tabindex: '-1', 'data-nav': '1', 'aria-selected': String(String(o.value) === String(value)),
      onclick: () => { value = o.value; paint(); closePopover(); btn.focus(); onChange(o.value); },
    }, h('span', { class: 'tick' }, String(o.value) === String(value) ? icon('check', 14) : null), h('span', { class: 'dd-text' }, o.label))));
    const body = h('div', { class: 'dd' }, list);
    listKeys(body);
    openPopover(btn, body, { width, align });
    setTimeout(() => (list.querySelector('[aria-selected=true]') || list.querySelector('[role=option]'))?.focus(), 0);
  });
  return btn;
}
