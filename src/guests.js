// Remote guests: a friend opens this finder from their own computer, while the data stays on the
// owner's computer. Two ways in, both off by default:
//   - REMOTE_HOST: also listen on a private-network address such as a Tailscale IP. Requests that
//     do not come from this computer need a guest key.
//   - GUEST_PORT + GUEST_URL: a second listener on 127.0.0.1 for a public HTTPS proxy such as
//     Tailscale Funnel. Proxied requests arrive from 127.0.0.1, so on this port every request is
//     treated as a guest, wherever it appears to come from. The owner's port is never proxied.
// Every guest needs a key. Each key is bound to one
// profile: the guest cannot switch profiles, manage them, change shared settings, start scans or
// download the all-profiles backup. Only a SHA-256 hash of each key is stored, in
// DATA_DIR/guests.json, so the file alone does not let anyone in. Removing a guest takes effect
// on their next request.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, PORT } from './config.js';

export const GUESTS_PATH = path.join(DATA_DIR, 'guests.json');
export const GUEST_COOKIE = 'finder_guest';

// REMOTE_HOST: the address to listen on in addition to 127.0.0.1, normally this computer's
// Tailscale IP (100.x.y.z). REMOTE_HOSTNAMES: extra names guests may use, such as the
// MagicDNS name. Both also become allowed Host headers for the DNS-rebinding check.
export const REMOTE_HOST = (process.env.REMOTE_HOST || '').trim();
export const REMOTE_HOSTNAMES = (process.env.REMOTE_HOSTNAMES || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const hostWithPort = (h) => `${h.includes(':') && !h.startsWith('[') ? `[${h}]` : h}:${PORT}`;
export const remoteHosts = () => (REMOTE_HOST ? [REMOTE_HOST, ...REMOTE_HOSTNAMES] : []).map((h) => hostWithPort(h.toLowerCase()));

// GUEST_PORT: the guest-only listener (127.0.0.1 only). GUEST_URL: the public address that
// proxies to it, for example https://pc.tailnet.ts.net. With https the cookie is Secure.
export const GUEST_PORT = Number(process.env.GUEST_PORT) || 0;
export const GUEST_URL = parsePublicUrl(process.env.GUEST_URL);
function parsePublicUrl(v) {
  if (!v) return null;
  let u;
  try { u = new URL(v); } catch { throw new Error(`GUEST_URL is not a valid URL: ${v}`); }
  if (!['http:', 'https:'].includes(u.protocol) || u.pathname !== '/' || u.search || u.username) throw new Error('GUEST_URL must look like https://name.example');
  return u;
}
/** Host headers accepted on the guest-only port: the public name, and the port itself for a proxy that rewrites Host. */
export const guestPortHosts = () => (GUEST_PORT ? [`127.0.0.1:${GUEST_PORT}`, `localhost:${GUEST_PORT}`, ...(GUEST_URL ? [GUEST_URL.host.toLowerCase()] : [])] : []);
export const joinBase = () => (GUEST_URL && GUEST_PORT ? GUEST_URL.origin : REMOTE_HOST ? `http://${hostWithPort(REMOTE_HOSTNAMES[0] || REMOTE_HOST)}` : null);

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/** True for requests made on this computer (the owner). Everything else is a remote guest. */
export const isLoopback = (addr) => LOOPBACK.has(String(addr || ''));

const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');

export function loadGuests() {
  try { return JSON.parse(fs.readFileSync(GUESTS_PATH, 'utf8')).guests || []; } catch { return []; }
}
function saveGuests(guests) {
  const tmp = GUESTS_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ _note: 'Remote guest keys (hashed). Managed by `npm run guest`. Removing an entry revokes that key.', guests }, null, 2) + '\n');
  fs.renameSync(tmp, GUESTS_PATH);
}

/** Creates a guest bound to profileId. The key is returned once and never stored in plain text. */
export function addGuest({ name, profileId }) {
  const clean = String(name || '').trim().slice(0, 60);
  if (!clean) throw new Error('A guest needs a name');
  if (!Number.isInteger(profileId) || profileId < 1) throw new Error('A guest needs a profile id');
  const guests = loadGuests();
  const key = crypto.randomBytes(24).toString('base64url');
  let id;
  do id = crypto.randomBytes(3).toString('hex'); while (guests.some((g) => g.id === id));
  const guest = { id, name: clean, profileId, keyHash: hashKey(key), createdAt: new Date().toISOString() };
  saveGuests([...guests, guest]);
  return { guest, key };
}

export function removeGuest(id) {
  const guests = loadGuests();
  const left = guests.filter((g) => g.id !== id);
  if (left.length === guests.length) throw new Error(`No guest with id ${id}`);
  saveGuests(left);
}

export function guestForKey(key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(key)) return null;
  const want = Buffer.from(hashKey(key), 'hex');
  return loadGuests().find((g) => typeof g.keyHash === 'string' && g.keyHash.length === 64 && crypto.timingSafeEqual(Buffer.from(g.keyHash, 'hex'), want)) || null;
}

export function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// HttpOnly: page scripts cannot read the key. SameSite=Strict: other sites cannot send it.
// Secure (https only) when the guest came through an https GUEST_URL.
export const guestCookie = (key, secure = false) => `${GUEST_COOKIE}=${key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${60 * 60 * 24 * 365}${secure ? '; Secure' : ''}`;
