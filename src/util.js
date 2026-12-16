// Small shared helpers: HTML to text, normalization, polite HTTP.
import { USER_AGENT } from './config.js';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', bull: '•', middot: '·' };

export function decodeEntities(s = '') {
  return String(s).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

// Convert posting HTML into plain text that keeps headings and list items on their own lines,
// so requirement sections can be found later.
export function htmlToText(html = '') {
  let s = String(html);
  if (/&lt;\/?[a-z]/i.test(s)) s = decodeEntities(s); // Greenhouse double-encodes
  s = s
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(p|div|li|ul|ol|h[1-6]|tr|section)>/gi, '\n')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<h[1-6][^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  return s
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .filter((l, i, arr) => l || (arr[i - 1] && arr[i - 1].trim()))
    .join('\n')
    .trim();
}

export function norm(s = '') {
  return String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9+#&]+/g, ' ')
    .trim();
}

export function normTitle(s = '') {
  return norm(s)
    .replace(/\b(20\d\d|summer|fall|spring|winter|intern(ship)?s?|co ?op)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Phrase matcher with alphanumeric boundaries (works for "c++", "c#", ".net").
const rxCache = new Map();
export function phraseRegex(phrase, flags = 'i') {
  const key = phrase + '|' + flags;
  if (!rxCache.has(key)) {
    const p = escapeRegex(phrase.trim()).replace(/\s+/g, '[\\s-]+');
    rxCache.set(key, new RegExp(`(?<![a-z0-9])${p}(?![a-z0-9])`, flags));
  }
  return rxCache.get(key);
}
export const hasPhrase = (text, phrase) => phraseRegex(phrase).test(text);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function httpGet(url, { headers = {}, timeoutMs = 30000, as = 'json' } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: as === 'json' ? 'application/json' : 'text/html,*/*', ...headers },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'follow',
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    err.status = res.status;
    throw err;
  }
  return as === 'json' ? res.json() : res.text();
}

export function isoOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function sentenceAround(text, index, max = 240) {
  // Return the line/sentence containing index, trimmed for display as evidence.
  const start = Math.max(text.lastIndexOf('\n', index - 1) + 1, 0);
  let end = text.indexOf('\n', index);
  if (end === -1) end = text.length;
  let s = text.slice(start, end).replace(/^•\s*/, '').trim();
  if (s.length > max) {
    const rel = index - start;
    const from = Math.max(0, rel - Math.floor(max / 2));
    s = (from > 0 ? '…' : '') + s.slice(from, from + max).trim() + (from + max < s.length ? '…' : '');
  }
  return s;
}
