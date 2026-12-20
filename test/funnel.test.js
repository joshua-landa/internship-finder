// The guest-only port for a public HTTPS proxy (Tailscale Funnel and the like). The proxy
// connects from 127.0.0.1, so this checks that nothing arriving on that port is treated as the
// owner, while the owner's port behaves exactly as before.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = 'finder-host.example-tailnet.ts.net';
let proc, dir, port, guestPort;
const env = () => ({ ...process.env, DATA_DIR: dir, DEMO_MODE: '', REMOTE_HOST: '', GUEST_PORT: String(guestPort), GUEST_URL: `https://${PUBLIC}` });

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-funnel-'));
  port = 6000 + Math.floor(Math.random() * 400);
  guestPort = port + 500;
  proc = spawn(process.execPath, ['server.js', `--port=${port}`], { cwd: ROOT, env: env() });
  let out = '';
  await new Promise((resolve, reject) => {
    proc.stdout.on('data', (d) => { out += d; if (out.includes('running at') && out.includes('Guest-only port')) resolve(); });
    proc.on('exit', (c) => reject(new Error('server exited ' + c)));
  });
});
after(() => proc?.kill());

function req(toPort, host, method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port: toPort, method, path: p, agent: false, headers: { Host: host, 'X-Finder': '1', ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* html */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    r.on('error', reject);
    r.end(data);
  });
}
const owner = (m, p, o) => req(port, `127.0.0.1:${port}`, m, p, o);
const viaProxy = (m, p, o) => req(guestPort, PUBLIC, m, p, o); // what the proxy sends: loopback peer, public Host

let friendId, cookie;

test('the guest port treats loopback requests as guests: no key, no access', async () => {
  for (const host of [PUBLIC, `127.0.0.1:${guestPort}`, `localhost:${guestPort}`]) {
    assert.equal((await req(guestPort, host, 'GET', '/api/state')).status, 401, host);
    assert.equal((await req(guestPort, host, 'GET', '/')).status, 401, host);
  }
  assert.equal((await req(guestPort, 'attacker.example', 'GET', '/api/state')).status, 403);
  assert.equal((await req(guestPort, `127.0.0.1:${port}`, 'GET', '/api/state')).status, 403, "the owner's Host is not accepted on the guest port");
});

test("the owner's port is unchanged and does not answer to the public name", async () => {
  assert.equal((await owner('GET', '/api/state')).json.guest, null);
  assert.equal((await req(port, PUBLIC, 'GET', '/api/state')).status, 403);
});

test('an invitation through the public https address sets a Secure cookie and pins the profile', async () => {
  friendId = (await owner('POST', '/api/profiles', { body: { name: 'Friend', template: 'ee' } })).json.id;
  const add = spawnSync(process.execPath, ['scripts/guest.js', 'add', 'Sam', `--profile=${friendId}`], { cwd: ROOT, env: env(), encoding: 'utf8' });
  assert.equal(add.status, 0, add.stderr);
  const key = add.stdout.match(new RegExp(`https://${PUBLIC.replaceAll('.', '\\.')}/join\\?key=([A-Za-z0-9_-]+)`))?.[1];
  assert.ok(key, add.stdout);

  const j = await viaProxy('GET', `/join?key=${key}`);
  assert.equal(j.status, 303);
  const set = j.headers['set-cookie'][0];
  for (const flag of [/HttpOnly/, /SameSite=Strict/, /Secure/]) assert.match(set, flag);
  cookie = set.split(';')[0];

  const st = await viaProxy('GET', '/api/state', { headers: { Cookie: cookie, 'X-Profile': '1' } });
  assert.equal(st.status, 200);
  assert.equal(st.json.activeProfileId, friendId);
  assert.deepEqual(st.json.profiles.map((p) => p.id), [friendId]);
  for (const [m, p] of [['GET', '/api/export/backup.zip'], ['POST', '/api/scan'], ['GET', '/api/eval']]) assert.equal((await viaProxy(m, p, { headers: { Cookie: cookie } })).status, 403, p);
});
