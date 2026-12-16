// Minimal robots.txt check used before fetching any non-API page (career pages, manual URLs).
import { httpGet } from '../util.js';

const cache = new Map();

export async function isAllowed(urlStr, agent = 'internship-finder') {
  const url = new URL(urlStr);
  const key = url.origin;
  if (!cache.has(key)) {
    let txt = '';
    try {
      txt = await httpGet(`${url.origin}/robots.txt`, { as: 'text', timeoutMs: 10000, guard: true, maxBytes: 500_000 });
    } catch (e) {
      if (e.blocked) throw e; // private or invalid address: never fetched at all
      // 4xx: no robots file, allowed. 5xx/network: be conservative.
      txt = e.status && e.status >= 400 && e.status < 500 ? '' : 'User-agent: *\nDisallow: /';
    }
    cache.set(key, parseRobots(txt));
  }
  return checkRules(cache.get(key), agent, url.pathname + url.search);
}

export function parseRobots(txt) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!lastWasAgent) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (cur && (field === 'allow' || field === 'disallow')) cur.rules.push({ allow: field === 'allow', path: value });
    }
  }
  return groups;
}

export function checkRules(groups, agent, path) {
  const a = agent.toLowerCase();
  const group = groups.find((g) => g.agents.some((x) => x !== '*' && a.includes(x))) || groups.find((g) => g.agents.includes('*'));
  if (!group) return true;
  let best = null;
  for (const r of group.rules) {
    if (!r.path) continue;
    const rx = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (rx.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return best ? best.allow : true;
}
