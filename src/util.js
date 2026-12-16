// Small shared helpers: HTML to text, normalization, polite HTTP.
import { AsyncLocalStorage } from 'node:async_hooks';
import { assertPublicUrl, BlockedUrlError } from './netguard.js';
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

// ---- Polite HTTP: per-host pacing, bounded retries, per-source measurements -------------
// Every request to the same host waits for the previous one to finish and for minIntervalMs to
// pass since it started, so running several sources at once never sends parallel requests to one
// provider. Retries only on network errors, timeouts, 429 and 5xx, with exponential backoff and
// jitter, honoring Retry-After (capped). 4xx answers are final (a wrong board name stays wrong).
export const requestContext = new AsyncLocalStorage();
export const httpPolicy = { minIntervalMs: 1000, maxAttempts: 3, baseBackoffMs: 1000, maxRetryAfterMs: 60000 };
const hostQueues = new Map(); // host -> { tail: Promise, lastStart: number }

async function hostGate(host, fn) {
  const q = hostQueues.get(host) || { tail: Promise.resolve(), lastStart: 0 };
  hostQueues.set(host, q);
  const run = q.tail.then(async () => {
    const wait = q.lastStart + httpPolicy.minIntervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    q.lastStart = Date.now();
    return fn();
  });
  q.tail = run.catch(() => {});
  return run;
}

const retryable = (e) => !e.status || e.status === 429 || e.status >= 500;

// guard: true for URLs that come from the user or from a fetched page (see netguard.js): only public
// http(s) targets, redirects followed by hand (at most 5) and re-checked at each hop, body capped.
export async function httpGet(url, { headers = {}, timeoutMs = 30000, as = 'json', maxAttempts = httpPolicy.maxAttempts, guard = false, maxBytes = guard ? 5_000_000 : Infinity } = {}) {
  if (guard) await assertPublicUrl(url);
  const host = new URL(url).host;
  const stats = requestContext.getStore();
  for (let attempt = 1; ; attempt++) {
    const t0 = performance.now();
    try {
      const out = await hostGate(host, async () => {
        let res;
        let target = url;
        for (let hop = 0; ; hop++) {
          res = await fetch(target, {
            headers: { 'User-Agent': USER_AGENT, Accept: as === 'json' ? 'application/json' : 'text/html,*/*', ...headers },
            signal: AbortSignal.timeout(timeoutMs),
            redirect: guard ? 'manual' : 'follow',
          });
          if (!guard || res.status < 300 || res.status > 399 || !res.headers.get('location')) break;
          if (hop >= 5) throw new BlockedUrlError('Too many redirects');
          target = new URL(res.headers.get('location'), target).href;
          await assertPublicUrl(target);
        }
        if (!res.ok) {
          const err = new Error(`HTTP ${res.status} from ${host}`);
          err.status = res.status;
          err.retryAfter = res.headers.get('retry-after');
          throw err;
        }
        const len = Number(res.headers.get('content-length'));
        if (len > maxBytes) throw new BlockedUrlError('Response too large');
        const body = await res.text();
        if (body.length > maxBytes) throw new BlockedUrlError('Response too large');
        if (stats) { stats.bytes += body.length; stats.status = res.status; }
        return as === 'json' ? JSON.parse(body) : body;
      });
      if (stats) { stats.requests++; stats.attempts++; stats.httpMs += performance.now() - t0; }
      return out;
    } catch (e) {
      if (stats) { stats.attempts++; stats.httpMs += performance.now() - t0; stats.status = e.status || null; }
      if (attempt >= maxAttempts || !retryable(e)) { if (stats) stats.failures++; throw e; }
      const ra = Number(e.retryAfter) * 1000;
      const backoff = Number.isFinite(ra) && ra > 0 ? Math.min(ra, httpPolicy.maxRetryAfterMs) : httpPolicy.baseBackoffMs * 3 ** (attempt - 1) * (0.75 + Math.random() * 0.5);
      if (stats) stats.retries.push({ attempt, error: e.message, waitMs: Math.round(backoff) });
      await sleep(backoff);
    }
  }
}

export const newRequestStats = () => ({ requests: 0, attempts: 0, failures: 0, httpMs: 0, bytes: 0, status: null, retries: [] });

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
