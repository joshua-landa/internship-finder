// Remote guests: requests from another computer need an invitation key, run only as the key's
// profile and cannot reach owner-only routes. Requests from this computer are unchanged.
// The "remote" side connects to this machine's own LAN address, so the server sees a
// non-loopback peer without any test-only switch in the server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lanIp = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
const skip = lanIp ? false : 'no non-loopback IPv4 address on this machine';

let proc, dir, port;
const env = () => ({ ...process.env, DATA_DIR: dir, DEMO_MODE: '', REMOTE_HOST: lanIp, REMOTE_HOSTNAMES: 'finder-host.example-tailnet.ts.net', PORT: String(port) });

before(async () => {
  if (skip) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-remote-'));
  port = 5400 + Math.floor(Math.random() * 500);
  proc = spawn(process.execPath, ['server.js', `--port=${port}`], { cwd: ROOT, env: env() });
  let out = '';
  await new Promise((resolve, reject) => {
    proc.stdout.on('data', (d) => { out += d; if (out.includes('running at') && out.includes('Remote guests can connect')) resolve(); });
    proc.on('exit', (c) => reject(new Error('server exited ' + c)));
  });
});
after(() => proc?.kill());

// Raw requests so the Host header and cookies are exactly what the test says.
function req(host, method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    // agent: false gives each request its own connection, so one refused request's unread body
    // cannot affect the next.
    const r = http.request({ host, port, method, path: p, agent: false, headers: { Host: `${host}:${port}`, 'X-Finder': '1', ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* html */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    r.on('error', reject);
    r.end(data);
  });
}
const owner = (m, p, o) => req('127.0.0.1', m, p, o);
const remote = (m, p, o) => req(lanIp, m, p, o);
const guestCli = (...args) => spawnSync(process.execPath, ['scripts/guest.js', ...args], { cwd: ROOT, env: env(), encoding: 'utf8' });

let friendId, cookie, guestId;

test('without a key, remote requests are refused; the owner is unaffected', { skip }, async () => {
  assert.equal((await remote('GET', '/')).status, 401);
  assert.match((await remote('GET', '/')).text, /invitation link/);
  assert.equal((await remote('GET', '/api/state')).status, 401);
  assert.equal((await remote('GET', '/api/state', { headers: { Cookie: 'finder_guest=not-a-real-key-at-all' } })).status, 401);
  assert.equal((await remote('GET', '/join?key=wrongwrongwrongwrongwrong')).status, 401);
  const st = await owner('GET', '/api/state');
  assert.equal(st.status, 200);
  assert.equal(st.json.guest, null);
});

test('an invitation key becomes an HttpOnly, SameSite=Strict cookie bound to one profile', { skip }, async () => {
  const made = await owner('POST', '/api/profiles', { body: { name: 'Friend', template: 'ee' } });
  friendId = made.json?.id;
  assert.ok(friendId > 1, made.text);
  assert.ok(friendId > 1);
  const bad = guestCli('add', 'Sam', '--profile=999');
  assert.notEqual(bad.status, 0);
  const add = guestCli('add', 'Sam', `--profile=${friendId}`);
  assert.equal(add.status, 0, add.stderr);
  assert.ok(add.stdout.includes(`http://finder-host.example-tailnet.ts.net:${port}/join?key=`), add.stdout);
  const key = add.stdout.match(/join\?key=([A-Za-z0-9_-]+)/)[1];
  assert.ok(!fs.readFileSync(path.join(dir, 'guests.json'), 'utf8').includes(key), 'only a hash of the key is stored');
  guestId = JSON.parse(fs.readFileSync(path.join(dir, 'guests.json'), 'utf8')).guests[0].id;

  const j = await remote('GET', `/join?key=${key}`);
  assert.equal(j.status, 303);
  assert.equal(j.headers.location, '/');
  const set = j.headers['set-cookie'][0];
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Strict/);
  cookie = set.split(';')[0];
  assert.equal((await remote('GET', '/', { headers: { Cookie: cookie } })).status, 200);
});

test('a guest sees and changes only their own profile, whatever X-Profile says', { skip }, async () => {
  const H = { Cookie: cookie, 'X-Profile': '1' };
  const st = await remote('GET', '/api/state', { headers: H });
  assert.equal(st.status, 200);
  assert.deepEqual(st.json.guest, { name: 'Sam' });
  assert.equal(st.json.activeProfileId, friendId);
  assert.deepEqual(st.json.profiles.map((p) => p.id), [friendId]);
  assert.equal(st.json.dataDir, null, 'the data folder path is not shown to guests');
  assert.deepEqual((await remote('GET', '/api/profiles', { headers: H })).json.map((p) => p.id), [friendId]);

  const before = (await owner('GET', '/api/state', { headers: { 'X-Profile': '1' } })).json.profile;
  const put = await remote('PUT', '/api/profile', { headers: H, body: { ...st.json.profile, school: 'Guest University' } });
  assert.equal(put.status, 200);
  assert.equal((await owner('GET', '/api/state', { headers: { 'X-Profile': String(friendId) } })).json.profile.school, 'Guest University');
  assert.deepEqual((await owner('GET', '/api/state', { headers: { 'X-Profile': '1' } })).json.profile, before, "the owner's profile is untouched");
  assert.equal((await remote('GET', '/api/export/tracker.csv?profile=1', { headers: { Cookie: cookie } })).status, 200);
});

test('owner-only routes are refused for guests', { skip }, async () => {
  const H = { Cookie: cookie };
  for (const [m, p, body] of [
    ['GET', '/api/export/backup.zip'], ['POST', '/api/profiles', { name: 'X' }], ['PATCH', '/api/profiles/1', { name: 'X' }], ['DELETE', '/api/profiles/1', { confirm: true }],
    ['PUT', '/api/sources', { sources: [] }], ['PUT', '/api/sources/settings', { concurrency: 8 }], ['GET', '/api/sources/config'], ['PUT', '/api/taxonomy', {}], ['GET', '/api/taxonomy'],
    ['POST', '/api/scan', {}], ['GET', '/api/scans'], ['POST', '/api/jobs/manual', { title: 'X', company: 'Y' }], ['GET', '/api/eval'], ['POST', '/api/eval/sets', { set: 'eval', size: 5 }],
  ]) {
    const r = await remote(m, p, { headers: H, body });
    assert.equal(r.status, 403, `${m} ${p}`);
    assert.match(r.json.error, /owner/);
  }
  assert.equal((await owner('GET', '/api/profiles')).json.length, 2, 'nothing was created or deleted');
});

test('the DNS-rebinding and CSRF guards still apply to guests', { skip }, async () => {
  assert.equal((await remote('GET', '/api/state', { headers: { Cookie: cookie, Host: 'attacker.example' } })).status, 403);
  assert.equal((await remote('PUT', '/api/profile', { headers: { Cookie: cookie, 'X-Finder': '' }, body: { school: 'x' } })).status, 403);
});

test('removing a guest revokes their link at once', { skip }, async () => {
  assert.match(guestCli('list').stdout, new RegExp(`${guestId}\\s+Sam`));
  assert.equal(guestCli('remove', guestId).status, 0);
  assert.equal((await remote('GET', '/api/state', { headers: { Cookie: cookie } })).status, 401);
  assert.equal((await owner('GET', '/api/state')).status, 200);
});
