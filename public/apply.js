// Guided application (review → open the official page → explicit "I submitted" confirmation) and
// résumé tailoring suggestions. The app never submits anything on the user's behalf.
import { h, icon, S, api, toast, modal, badge, ext, fmtDate, safeUrl, selectEl, withProfileParam, ELIG_TONE } from './core.js';

const hostOf = (u) => { try { return new URL(u).host; } catch { return 'the employer site'; } };

export async function openApplyFlow(jobId, { resumeId = null, onDone } = {}) {
  let p;
  try { p = await api('GET', `/api/apply/${jobId}/prepare${resumeId ? `?resumeId=${resumeId}` : ''}`); } catch (e) { toast(e.message, 'err'); return; }
  if (!S.resumesLoaded) { try { S.resumes = (await api('GET', '/api/resumes')).resumes; S.resumesLoaded = true; } catch { /* optional */ } }
  let reviewed, submitted, confirmBtn, openBtn;
  const answerInputs = [];
  const copyBtn = (text) => h('button', { class: 'btn sm ghost', onclick: () => navigator.clipboard.writeText(text).then(() => toast('Copied')) }, 'Copy');
  const update = () => {
    openBtn.disabled = !reviewed.checked || !p.resume || p.job.status !== 'open';
    confirmBtn.disabled = !(reviewed.checked && submitted.checked);
  };
  const body = h('div', { style: 'display:flex;flex-direction:column;gap:14px' },
    h('div', { class: 'notice' }, icon('info', 15), h('span', {}, p.note)),
    h('div', { class: 'apply-grid' },
      h('div', {}, h('div', { class: 'label' }, 'Employer'), h('div', { class: 'big' }, p.job.company)),
      h('div', {}, h('div', { class: 'label' }, 'Role'), h('div', { class: 'big' }, p.job.title), h('div', { class: 'muted small' }, p.job.location)),
      h('div', {}, h('div', { class: 'label' }, 'Résumé to attach'),
        p.resume ? [h('div', { class: 'big' }, p.resume.name), h('div', { class: 'muted small' }, `${p.resume.filename} · uploaded ${fmtDate(p.resume.uploadedAt)}`), h('div', { class: 'faint small' }, p.resumeReason),
          h('div', { class: 'row-flex', style: 'margin-top:8px' }, ext(withProfileParam(`/api/resumes/${p.resume.id}/file`), 'Preview', 'btn sm'), h('a', { class: 'btn sm ghost', href: withProfileParam(`/api/resumes/${p.resume.id}/file?download=1`) }, 'Download to attach'))]
          : h('div', { class: 'err-text' }, 'No résumé selected. Upload one under Résumés first.'),
        S.resumes.length > 1 ? h('label', { class: 'field', style: 'margin-top:8px' }, h('span', { class: 'field-label' }, 'Change'), selectEl(S.resumes.map((r) => [r.id, r.name]), p.resume?.id || '', (v) => { close(); openApplyFlow(jobId, { resumeId: Number(v), onDone }); })) : null),
      h('div', {}, h('div', { class: 'label' }, 'Eligibility'), badge(p.eligibility.label, ELIG_TONE[p.eligibility.overall]), h('div', { class: 'muted small', style: 'margin-top:6px' }, p.eligibility.reason))),
    h('div', {}, h('h4', { style: 'margin-bottom:6px' }, 'Prepared fields (from your profile)'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'grid' }, h('tbody', {}, p.fields.map((f) => h('tr', {}, h('td', { class: 'muted' }, f.label), h('td', {}, f.missing ? h('span', { class: 'faint' }, 'not set') : f.value), h('td', { class: 'num' }, f.missing ? null : copyBtn(f.value)))))))),
    p.answers.length ? h('div', {}, h('h4', { style: 'margin-bottom:6px' }, 'Your saved answers (edit before copying)'),
      p.answers.map((a) => { const ta = h('textarea', { class: 'input', rows: 3 }, a.answer); answerInputs.push({ question: a.question, el: ta }); return h('div', { class: 'field', style: 'margin-bottom:10px' }, h('span', { class: 'field-label' }, a.question), ta, h('div', {}, copyBtn(a.answer))); })) : null,
    h('p', { class: 'faint small' }, p.storeSensitiveAnswers ? 'Answers will be saved with this application record (enabled in Settings → Profile).' : 'Answers are not stored after you close this screen.'),
    h('div', { class: 'apply-steps' },
      h('label', { class: 'check' }, (reviewed = h('input', { type: 'checkbox', onchange: () => update() })), h('span', {}, 'I reviewed the employer, role, résumé and answers above.')),
      (openBtn = h('button', { class: 'btn primary', disabled: true, onclick: async () => {
        window.open(safeUrl(p.job.applyUrl || p.job.postingUrl), '_blank', 'noopener,noreferrer');
        if (!S.meta.demo) await api('POST', `/api/apply/${jobId}/opened`, { resumeId: p.resume?.id || null }).catch(() => {});
        toast('Opened the official application page. Attach the résumé and submit there.');
      } }, icon('external', 14), `Open application at ${hostOf(p.job.applyUrl || p.job.postingUrl)}`)),
      h('div', { class: 'menu-sep' }),
      h('label', { class: 'check' }, (submitted = h('input', { type: 'checkbox', onchange: () => update() })), h('span', {}, `I submitted this application to ${p.job.company} myself.`)),
      (confirmBtn = h('button', { class: 'btn', disabled: true, onclick: async () => {
        try {
          await api('POST', `/api/apply/${jobId}/confirm`, { confirmed: true, reviewed: true, resumeId: p.resume?.id || null, answers: answerInputs.map((a) => ({ question: a.question, answer: a.el.value })) });
          close();
          toast('Recorded as applied');
          onDone?.();
        } catch (e) { toast(e.message, 'err'); }
      } }, icon('check', 14), 'Confirm: mark as applied'))));
  const close = modal('Review before applying', body, { wide: true });
}

export async function openTailoring(d, onDone) {
  if (!d.resume?.id) { toast('Upload a résumé first', 'err'); return; }
  let t;
  try { t = await api('GET', `/api/jobs/${d.id}/tailoring?resumeId=${d.resume.id}`); } catch (e) { toast(e.message, 'err'); return; }
  const checks = t.suggestions.map((s) => ({ s, box: h('input', { type: 'checkbox', checked: s.kind !== 'preferred' }) }));
  let name;
  const body = h('div', { style: 'display:flex;flex-direction:column;gap:12px' },
    h('p', { class: 'muted' }, `Suggested changes for a copy of “${t.resume.name}”. Your original file is never edited. The copy is saved as a new version with the checklist you accept; edit it in your own editor and re-upload if you change the file.`),
    checks.length ? h('div', { style: 'display:flex;flex-direction:column;gap:8px' }, checks.map(({ s, box }) => h('label', { class: 'check', style: 'align-items:flex-start' }, box, h('span', {}, badge(s.kind, 'outline'), ' ', s.text, s.quote ? h('div', { class: 'faint small' }, `“${s.quote}”`) : null))))
      : h('p', { class: 'muted' }, 'No gaps found between this posting and the résumé.'),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Name for the tailored copy'), (name = h('input', { class: 'input', value: `${t.resume.name} — ${d.company}` }))),
    h('div', { class: 'modal-actions' },
      h('button', { class: 'btn ghost', onclick: () => close() }, 'Cancel'),
      h('button', { class: 'btn primary', disabled: S.meta.demo, onclick: async () => {
        try {
          const r = await api('POST', `/api/resumes/${t.resume.id}/tailor`, { name: name.value, checklist: checks.filter((c) => c.box.checked).map((c) => c.s.text) });
          await api('PUT', `/api/tracker/${d.id}`, { resumeId: r.id });
          S.resumesLoaded = false;
          close();
          toast('Tailored copy created and selected for this posting');
          onDone?.();
        } catch (e) { toast(e.message, 'err'); }
      } }, 'Create tailored copy')));
  const close = modal('Tailor a résumé copy', body);
}
