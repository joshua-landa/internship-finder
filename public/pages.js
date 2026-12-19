// Applications (tracker) and Résumés pages.
import { h, icon, S, api, toast, modal, confirmDialog, badge, ext, fmtDate, selectEl, emptyState, go, logo, withProfileParam, TRACK_TONE } from './core.js';
import { shortLoc } from './discover.js';

// ---------- Applications ----------
export async function applicationsPage(main) {
  const rows = await api('GET', '/api/tracker');
  const statuses = S.meta.trackerStatuses;
  S.appFilter = S.appFilter ?? 'active';
  const ACTIVE = new Set(['Interested', 'Applied', 'Interviewing', 'Offer']);
  const groups = [['active', 'Active', (r) => ACTIVE.has(r.status)], ['all', 'All', () => true], ...statuses.map((s) => [s, s, (r) => r.status === s])];
  const page = h('div', { class: 'page' });
  const tableHost = h('div');
  const pills = h('div', { class: 'status-tabs', role: 'tablist' });
  const tracked = rows.filter((r) => r.status);
  const savedOnly = rows.filter((r) => !r.status && r.saved).length;

  function draw() {
    pills.replaceChildren(...groups.map(([k, l, fn]) => {
      const n = tracked.filter(fn).length;
      if (!n && !['active', 'all'].includes(k)) return null;
      return h('button', { class: `stat-pill ${S.appFilter === k ? 'on' : ''}`, role: 'tab', 'aria-selected': String(S.appFilter === k), onclick: () => { S.appFilter = k; draw(); } }, l, h('b', {}, n));
    }).filter(Boolean));
    const fn = groups.find((g) => g[0] === S.appFilter)?.[2] || (() => true);
    const list = tracked.filter(fn);
    if (!tracked.length) {
      tableHost.replaceChildren(emptyState('briefcase', 'No applications yet', 'Use “Mark as applied” or the guided Apply flow on any internship, and it shows up here.', h('button', { class: 'btn', onclick: () => go('discover') }, 'Find internships')));
      return;
    }
    if (!list.length) { tableHost.replaceChildren(emptyState('inbox', 'Nothing here', 'No applications with this status.')); return; }
    tableHost.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
      h('thead', {}, h('tr', {}, ['Internship', 'Status', 'Applied on', 'Résumé', 'Notes', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, list.map((r) => {
        let notes, date, st;
        const save = async () => {
          try { await api('PUT', `/api/tracker/${r.job_id}`, { status: st.value, appliedDate: date.value || null, notes: notes.value }); r.status = st.value; toast('Saved'); draw(); window.dispatchEvent(new CustomEvent('finder:counts')); } catch (e) { toast(e.message, 'err'); }
        };
        return h('tr', {},
          h('td', {}, h('div', { class: 'row-flex', style: 'flex-wrap:nowrap;align-items:flex-start' }, logo(r.company, 'sm'),
            h('div', {}, h('button', { class: 'link', style: 'color:var(--text);font-weight:550;text-align:left', onclick: () => go(`discover/${r.job_id}`) }, r.title),
              h('div', { class: 'muted small', title: r.location || '' }, `${r.company} · ${shortLoc(r.location)}`),
              r.job_status === 'closed' ? badge('Posting closed', 'gray') : null))),
          h('td', {}, (st = selectEl(statuses.map((s) => [s, s]), r.status, save, { 'aria-label': 'Status' }))),
          h('td', {}, (date = h('input', { class: 'input', type: 'date', value: r.applied_date || '', onchange: save, 'aria-label': 'Applied on' }))),
          h('td', { class: 'small' }, r.resume_name || h('span', { class: 'faint' }, '—')),
          h('td', {}, (notes = h('textarea', { class: 'input', rows: 1, 'aria-label': 'Notes', onchange: save }, r.notes || ''))),
          h('td', { class: 'num' }, ext(r.posting_url, icon('external', 15), 'icon-btn')));
      })))));
  }
  page.append(
    h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, 'Applications'), h('p', {}, 'Every internship you are tracking for this profile. Changes save automatically.', savedOnly ? ` ${savedOnly} more saved under Saved.` : '')),
      h('a', { class: 'btn', href: withProfileParam('/api/export/tracker.csv') }, icon('download', 14), 'Export CSV')),
    pills, tableHost);
  draw();
  main.replaceChildren(page);
}

// ---------- Résumés ----------
export async function resumesPage(main) {
  const lib = await api('GET', '/api/resumes');
  S.resumes = lib.resumes;
  S.resumesLoaded = true;
  const rerender = () => resumesPage(main);
  const tags = S.meta.resumeTags;
  let nameEl;
  const tagBoxes = tags.map((t) => ({ t, box: h('input', { type: 'checkbox' }) }));
  const fileEl = h('input', { type: 'file', accept: '.pdf,.docx,.txt,.md', hidden: true, onchange: () => { if (fileEl.files[0]) upload(fileEl.files[0]); } });
  async function upload(f) {
    if (S.meta.demo) return toast('Uploads are disabled in demo mode', 'err');
    try {
      const r = await api('POST', '/api/resumes', await f.arrayBuffer(), { raw: true, headers: { 'X-Filename': encodeURIComponent(f.name), 'X-Name': encodeURIComponent(nameEl.value || ''), 'X-Tags': encodeURIComponent(tagBoxes.filter((x) => x.box.checked).map((x) => x.t).join(',')), 'Content-Type': 'application/octet-stream' } });
      toast(`Uploaded “${r.name}” — ${r.extractedSkills.length} skills found. Check what was read.`);
      window.dispatchEvent(new CustomEvent('finder:counts'));
      await rerender();
      openResumeReview(r.id, rerender);
    } catch (e) { toast(e.message, 'err'); }
  }
  const drop = h('div', { class: 'dropzone', role: 'button', tabindex: '0', 'aria-label': 'Upload a résumé',
    onclick: () => fileEl.click(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileEl.click(); } },
    ondragover: (e) => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'),
    ondrop: (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) upload(f); } },
  icon('upload', 22), h('b', {}, 'Drop a résumé here or click to choose'), h('span', { class: 'small' }, 'PDF, DOCX, TXT or MD · up to 10 MB · read only on this computer'));
  const uploadPanel = h('div', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('div', {}, h('h2', {}, 'Upload a résumé'), h('p', {}, 'Skills are extracted locally to match postings. Nothing is sent to any outside service.'))),
    h('div', { class: 'form-grid', style: 'margin-bottom:12px' },
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Version name (optional)'), (nameEl = h('input', { class: 'input', placeholder: 'e.g. Power systems — Dec 2026' }))),
      h('div', { class: 'field wide' }, h('span', { class: 'field-label' }, 'Best for (optional)'), h('div', { class: 'tag-checks' }, tagBoxes.map(({ t, box }) => h('label', { class: 'pill-check' }, box, t))))),
    drop, fileEl);

  const cards = S.resumes.length ? h('div', { class: 'resume-grid' }, S.resumes.map((r) => resumeCard(r, rerender))) : null;

  const cats = Object.entries(S.meta.categories);
  const inds = Object.entries(S.meta.industries);
  const current = (c, i) => lib.defaults.find((d) => d.role_category === c && d.industry === i)?.resume_id || '';
  const opts = [['', '—'], ...S.resumes.map((r) => [r.id, r.name])];
  const matrix = S.resumes.length > 1 ? h('details', { class: 'section' }, h('summary', {}, icon('chevron-right', 14, 'chev'), 'Default résumé by role and industry', h('span', { class: 'count' }, 'Advanced')),
    h('div', { class: 'section-body' },
      h('p', { class: 'muted small' }, 'Most specific wins: role + industry, then role + any, then any + industry, then the overall default. Without defaults, the best tag and skill match is recommended.'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'grid matrix' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Role \\ Industry'), h('th', {}, 'Any'), inds.map(([, l]) => h('th', {}, l)))),
        h('tbody', {}, [['*', 'Any role'], ...cats].map(([c, cl]) => h('tr', {}, h('th', {}, cl),
          ['*', ...inds.map(([i]) => i)].map((i) => h('td', {}, selectEl(opts, current(c, i), async (v) => {
            try { await api('PUT', '/api/resume-defaults', { roleCategory: c, industry: i, resumeId: v ? Number(v) : null }); toast('Default saved'); } catch (e) { toast(e.message, 'err'); }
          }))))))))))
    : null;

  main.replaceChildren(h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Résumés'), h('p', {}, `Résumés for ${S.meta.profiles.find((p) => p.id === S.meta.activeProfileId)?.name || 'this profile'}. Each profile keeps its own.`))),
    uploadPanel,
    cards || h('div', { class: 'panel' }, emptyState('file-text', 'No résumés yet', 'Upload one above. The best version for each posting is recommended automatically.')),
    matrix));
}

function resumeCard(r, rerender) {
  let name, extra;
  const tagBoxes = S.meta.resumeTags.map((t) => ({ t, box: h('input', { type: 'checkbox', checked: r.tags.includes(t) }) }));
  const edit = h('div', { hidden: true, style: 'display:flex;flex-direction:column;gap:10px' },
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Version name'), (name = h('input', { class: 'input', value: r.name }))),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Best for'), h('div', { class: 'tag-checks' }, tagBoxes.map(({ t, box }) => h('label', { class: 'pill-check' }, box, t)))),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Extra skills the parser missed (comma-separated)'), (extra = h('input', { class: 'input', value: r.extraSkills.join(', ') }))),
    h('div', { class: 'row-flex' }, h('button', { class: 'btn sm primary', onclick: async () => {
      try { await api('PATCH', `/api/resumes/${r.id}`, { name: name.value, tags: tagBoxes.filter((x) => x.box.checked).map((x) => x.t), extraSkills: extra.value.split(',').map((s) => s.trim()).filter(Boolean) }); toast('Saved'); rerender(); } catch (e) { toast(e.message, 'err'); }
    } }, 'Save'), h('button', { class: 'btn sm ghost', onclick: () => { edit.hidden = true; } }, 'Cancel')));
  return h('div', { class: 'resume-card' },
    h('div', { class: 'top' }, h('div', { class: 'file-icon' }, icon('file-text', 18)),
      h('div', { style: 'flex:1;min-width:0' }, h('h3', {}, r.name), h('div', { class: 'sub' }, `${r.filename} · ${(r.size / 1024).toFixed(0)} KB · ${fmtDate(r.uploadedAt)}${r.parentId ? ' · tailored copy' : ''}`)),
      r.reviewedAt ? badge('Reviewed', 'green') : badge('Check extraction', 'amber')),
    r.tags.length ? h('div', { class: 'skill-chips' }, r.tags.map((t) => badge(t, 'outline'))) : null,
    h('div', {}, h('div', { class: 'field-label', style: 'margin-bottom:4px' }, `Skills used for matching (${r.skills.length})`),
      r.skills.length ? h('div', { class: 'skill-chips' }, r.skills.slice(0, 18).map((s) => h('span', { class: 'skill have' }, s)), r.skills.length > 18 ? h('span', { class: 'skill' }, `+${r.skills.length - 18}`) : null) : h('span', { class: 'faint small' }, 'None detected')),
    r.parseNote ? h('div', { class: 'notice warn' }, icon('alert', 15), h('span', {}, r.parseNote)) : null,
    edit,
    h('div', { class: 'row-flex' },
      h('button', { class: 'btn sm', onclick: () => openResumeReview(r.id, rerender) }, 'Review extraction'),
      h('button', { class: 'btn sm ghost', onclick: () => { edit.hidden = !edit.hidden; } }, icon('pencil', 13), 'Edit'),
      ext(withProfileParam(`/api/resumes/${r.id}/file`), 'Preview', 'btn sm ghost'),
      h('a', { class: 'btn sm ghost', href: withProfileParam(`/api/resumes/${r.id}/file?download=1`), 'aria-label': 'Download' }, icon('download', 13)),
      h('button', { class: 'btn sm ghost', style: 'margin-left:auto;color:var(--error)', 'aria-label': `Delete ${r.name}`, onclick: async () => {
        if (!(await confirmDialog({ title: 'Delete résumé?', text: `“${r.name}” (${r.filename}) will be permanently removed from this computer. This cannot be undone.`, confirm: 'Delete', danger: true }))) return;
        try { await api('DELETE', `/api/resumes/${r.id}`); toast('Deleted'); window.dispatchEvent(new CustomEvent('finder:counts')); rerender(); } catch (e) { toast(e.message, 'err'); }
      } }, icon('trash', 14))));
}

// Review what the parser read from a résumé: keep or reject each detected skill, add missed ones,
// and opt in to copying any proposed education facts into the profile.
export async function openResumeReview(id, after) {
  let rv;
  try { rv = await api('GET', `/api/resumes/${id}/review`); } catch (e) { toast(e.message, 'err'); return; }
  const r = rv.resume;
  const keep = new Map(rv.detected.map((d) => [d.skill, h('input', { type: 'checkbox', checked: d.kept })]));
  let extraEl;
  const LABELS = { school: 'School', degreeLevel: 'Degree level', major: 'Major', minors: 'Minors', expectedGraduation: 'Expected graduation (YYYY-MM)', gpa: 'GPA' };
  const eduRows = Object.entries(rv.education).map(([k, e]) => ({ k, e, input: h('input', { class: 'input', value: Array.isArray(e.value) ? e.value.join(', ') : e.value }), apply: h('input', { type: 'checkbox', disabled: e.same }) }));
  const body = h('div', { style: 'display:flex;flex-direction:column;gap:12px' },
    r.parseNote ? h('div', { class: 'notice warn' }, icon('alert', 15), h('span', {}, r.parseNote)) : null,
    h('p', { class: 'muted small' }, 'Everything below was read from your file on this computer. Uncheck anything wrong and add what was missed. Education facts are copied to your profile only if you tick them.'),
    h('div', { class: 'two-col' },
      h('div', { style: 'display:flex;flex-direction:column;gap:10px;min-width:0' },
        h('h4', {}, `Detected skills (${rv.detected.length})`),
        rv.detected.length ? h('div', { style: 'display:flex;flex-direction:column;gap:2px;max-height:300px;overflow:auto' }, rv.detected.map((d) => h('label', { class: 'check', title: d.quote }, keep.get(d.skill), h('b', { style: 'font-weight:550' }, d.skill), h('span', { class: 'faint small', style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, `“${d.quote}”`)))) : h('p', { class: 'muted' }, 'No skills from the matching rules were found in the text.'),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Skills the parser missed (comma-separated)'), (extraEl = h('input', { class: 'input', value: r.extraSkills.join(', '), list: 'skill-names' }))),
        h('datalist', { id: 'skill-names' }, rv.taxonomySkills.map((x) => h('option', { value: x }))),
        h('h4', {}, 'Proposed education facts'),
        eduRows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
          h('thead', {}, h('tr', {}, ['Copy', 'Field', 'Value', 'In profile'].map((x) => h('th', {}, x)))),
          h('tbody', {}, eduRows.map(({ k, e, input, apply }) => h('tr', { title: `Found in: “${e.quote}”` },
            h('td', {}, apply), h('td', {}, LABELS[k] || k),
            h('td', {}, input, e.note ? h('div', { class: 'warn-text small' }, e.note) : null),
            h('td', { class: 'small' }, e.current === null || e.current === '' ? h('span', { class: 'faint' }, 'not set') : String(e.current)))))))
          : h('p', { class: 'muted small' }, 'No education facts were clearly stated, so none are proposed.')),
      h('div', { style: 'min-width:0' }, h('h4', { style: 'margin-bottom:8px' }, `Extracted text (${rv.text.length.toLocaleString()} characters)`), h('pre', { class: 'extracted' }, rv.text || '(no text could be read)'))),
    h('div', { class: 'modal-actions' },
      h('button', { class: 'btn ghost', onclick: () => close() }, 'Cancel'),
      h('button', { class: 'btn primary', onclick: async () => {
        try {
          await api('PATCH', `/api/resumes/${id}`, { rejectedSkills: [...keep].filter(([, box]) => !box.checked).map(([s]) => s), extraSkills: extraEl.value.split(',').map((x) => x.trim()).filter(Boolean), reviewed: true });
          const chosen = eduRows.filter((x) => x.apply.checked);
          if (chosen.length) {
            const p = structuredClone(S.meta.profile);
            for (const { k, input } of chosen) {
              const v = input.value.trim();
              p[k] = k === 'gpa' ? (v === '' ? null : Number(v)) : k === 'minors' ? v.split(',').map((x) => x.trim()).filter(Boolean) : v || null;
            }
            S.meta.profile = await api('PUT', '/api/profile', p);
          }
          close();
          toast(chosen.length ? `Review saved; ${chosen.length} profile field(s) updated` : 'Review saved');
          after?.();
        } catch (e) { toast(e.message, 'err'); }
      } }, 'Save review')));
  const close = modal(`Review extraction — ${r.name}`, body, { wide: true });
}
