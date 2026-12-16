// What changed between two versions of a posting, in terms a job seeker cares about:
// title/location/deadline/pay, and requirement lines added or removed.
import { splitRequirements } from './match/difficulty.js';

const reqLines = (description) => {
  const p = splitRequirements(description || '');
  return new Set(`${p.required}\n${p.preferred}`.split('\n').map((l) => l.replace(/^[•*\-\s]+/, '').replace(/\s+/g, ' ').trim()).filter((l) => l.length > 3));
};

export function diffPosting(prev, next) {
  const fields = [];
  for (const [k, label] of [['title', 'title'], ['location', 'location'], ['close_date', 'deadline'], ['pay', 'pay']]) {
    const a = prev[k] ?? '', b = next[k] ?? '';
    if (String(a) !== String(b)) fields.push({ field: label, from: a || null, to: b || null });
  }
  const before = reqLines(prev.description), after = reqLines(next.description);
  const added = [...after].filter((l) => !before.has(l));
  const removed = [...before].filter((l) => !after.has(l));
  const descriptionChanged = (prev.description || '') !== (next.description || '');
  return { fields, requirementsAdded: added.slice(0, 20), requirementsRemoved: removed.slice(0, 20), descriptionChanged };
}

export function describeChange(d) {
  const parts = d.fields.map((f) => `${f.field} ${f.from ? `“${f.from}” → ` : ''}“${f.to ?? '(none)'}”`);
  if (d.requirementsAdded.length || d.requirementsRemoved.length) parts.push(`requirements +${d.requirementsAdded.length} / −${d.requirementsRemoved.length} lines`);
  if (!parts.length && d.descriptionChanged) parts.push('description text edited');
  return parts.join('; ') || 'minor change';
}
