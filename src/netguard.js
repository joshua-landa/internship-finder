// Guard for fetching URLs the user (or a posting page) supplies: the manual "add by URL" flow,
// career pages, and their robots.txt. Only http/https to public addresses, every redirect hop is
// re-checked, and URLs carrying credentials are refused. This keeps a pasted link from making the
// app read from your router, a local service, or a cloud metadata endpoint.
// Known gap: the hostname is resolved here and again by fetch, so a DNS server that answers
// differently between the two lookups could still steer the request (DNS rebinding). The app
// only binds to 127.0.0.1, so the exposure is limited to URLs you paste yourself.
import dns from 'node:dns/promises';
import net from 'node:net';

const V4_BLOCKED = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const v4num = (ip) => ip.split('.').reduce((a, o) => a * 256 + Number(o), 0);

export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const n = v4num(ip);
    return V4_BLOCKED.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(v4num(base) / 2 ** (32 - bits)));
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase().replace(/^\[|\]$/g, '');
    if (x === '::' || x === '::1') return true;
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(x)) {
      const [hi, lo] = x.split(':').slice(-2).map((p) => parseInt(p, 16));
      return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return /^(fc|fd)/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x) || x.startsWith('64:ff9b:') || x.startsWith('2001:db8:') || x.startsWith('100::');
  }
  return true; // not an IP at all: refuse
}

export class BlockedUrlError extends Error {
  constructor(msg) { super(msg); this.status = 400; this.blocked = true; }
}

/** Throws unless the URL is http(s), has no credentials, and every address it resolves to is public. */
export async function assertPublicUrl(urlStr, lookup = dns.lookup) {
  let u;
  try { u = new URL(urlStr); } catch { throw new BlockedUrlError('Not a valid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new BlockedUrlError('Only http and https links can be fetched');
  if (u.username || u.password) throw new BlockedUrlError('Links with embedded credentials are not fetched');
  if (u.port && !['80', '443', '8080', '8443'].includes(u.port)) throw new BlockedUrlError(`Port ${u.port} is not fetched`);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.home\.arpa)$/i.test(host)) throw new BlockedUrlError('Local network addresses are not fetched');
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true }).catch(() => { throw new BlockedUrlError(`Could not resolve ${host}`); });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new BlockedUrlError('Private, loopback and link-local addresses are not fetched');
  return u;
}
