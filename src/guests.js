// Remote guests: a friend opens this finder from their own computer over a private network such
// as Tailscale, while the data stays on the owner's computer.
//
// Off by default. The server only listens beyond 127.0.0.1 when REMOTE_HOST is set, and every
// request that does not come from this computer needs a guest key. Each key is bound to one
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
export const joinBase = () => (REMOTE_HOST ? `http://${hostWithPort(REMOTE_HOSTNAMES[0] || REMOTE_HOST)}` : null);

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
export const guestCookie = (key) => `${GUEST_COOKIE}=${key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${60 * 60 * 24 * 365}`;
