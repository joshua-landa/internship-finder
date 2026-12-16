// Security and privacy guards: user-supplied URL fetching (SSRF), request limits, demo mode
// read-only, and the Host check. Network access is stubbed or loopback-only.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { isPrivateAddress, assertPublicUrl } = await import('../src/netguard.js');
const { httpGet, httpPolicy } = await import('../src/util.js');
httpPolicy.minIntervalMs = 0;
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test('private, loopback, link-local and metadata addresses are recognized', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', 'not-an-ip']) assert.ok(isPrivateAddress(ip), ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '172.15.255.255', '104.18.1.1', '2606:4700::1111', '::ffff:8.8.8.8']) assert.ok(!isPrivateAddress(ip), ip);
});

test('URL checks: scheme, credentials, ports, local names, and every resolved address', async () => {
  const publicDns = async () => [{ address: '93.184.215.14' }];
  const mixedDns = async () => [{ address: '93.184.215.14' }, { address: '10.0.0.5' }];
  await assertPublicUrl('https://jobs.example.com/x', publicDns);
  for (const [u, dns, msg] of [
    ['file:///etc/passwd', publicDns, /http and https/], ['ftp://example.com/', publicDns, /http and https/], ['javascript:alert(1)', publicDns, /http and https/],
    ['https://user:pw@example.com/', publicDns, /credentials/], ['http://example.com:6379/', publicDns, /Port/],
    ['http://localhost/', publicDns, /Local/], ['http://printer.local/', publicDns, /Local/], ['http://metadata.google.internal/', publicDns, /Local/],
    ['http://127.0.0.1/', publicDns, /Private/], ['http://[::1]/', publicDns, /Private/], ['http://169.254.169.254/latest/meta-data/', publicDns, /Private/],
    ['http://2130706433/', publicDns, /Private/], ['http://0x7f.1/', publicDns, /Private/],
    ['https://rebind.example/', mixedDns, /Private/], ['not a url', publicDns, /valid URL/],
  ]) await assert.rejects(assertPublicUrl(u, dns), msg, u);
});

test('guarded fetch re-checks redirects and never follows one into the local network', async () => {
  const seen = [];
  globalThis.fetch = async (url, opts) => {
    seen.push({ url: String(url), redirect: opts.redirect });
    if (String(url).startsWith('http://93.184.215.14/start')) return new Response('', { status: 302, headers: { location: 'http://127.0.0.1/api/state' } });
    if (String(url).startsWith('http://93.184.215.14/ok')) return new Response('', { status: 301, headers: { location: '/final' } });
    if (String(url).startsWith('http://93.184.215.14/final')) return new Response('<html>fine</html>', { status: 200 });
    if (String(url).startsWith('http://93.184.215.14/loop')) return new Response('', { status: 302, headers: { location: '/loop' } });
    if (String(url).startsWith('http://93.184.215.14/huge')) return new Response('x'.repeat(2000), { status: 200 });
    throw new Error('unexpected request to ' + url);
  };
  await assert.rejects(httpGet('http://93.184.215.14/start', { as: 'text', guard: true }), /Private/);
  assert.ok(!seen.some((s) => s.url.includes('127.0.0.1')), 'the private target was never requested');
  assert.ok(seen.every((s) => s.redirect === 'manual'));
  assert.equal(await httpGet('http://93.184.215.14/ok', { as: 'text', guard: true }), '<html>fine</html>');
  await assert.rejects(httpGet('http://93.184.215.14/loop', { as: 'text', guard: true }), /Too many redirects/);
  await assert.rejects(httpGet('http://93.184.215.14/huge', { as: 'text', guard: true, maxBytes: 1000 }), /too large/);
  await assert.rejects(httpGet('http://10.0.0.1/', { as: 'text', guard: true }), /Private/);
});

// ---- Server-level checks ---------------------------------------------------------------------
const servers = [];
async function startServer(extraEnv, args = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-sec-'));
  const port = 4800 + Math.floor(Math.random() * 600);
  const proc = spawn(process.execPath, ['server.js', ...args, `--port=${port}`], { cwd: ROOT, env: { ...process.env, DATA_DIR: dir, DEMO_MODE: '', ...extraEnv } });
  servers.push(proc);
  await new Promise((resolve, reject) => {
    proc.stdout.on('data', (d) => { if (String(d).includes('running at')) resolve(); });
    proc.on('exit', (c) => reject(new Error('server exited ' + c)));
  });
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, p, body, headers = {}) => {
    const res = await fetch(base + p, { method, headers: { 'X-Finder': '1', 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
  };
  return { port, dir, call };
}
let app, demo;
before(async () => { [app, demo] = await Promise.all([startServer({}), startServer({ DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'finder-demo-')) }, ['--demo'])]); });
after(() => servers.forEach((p) => p.kill()));

test('manual "add by URL" refuses local-network targets', async () => {
  for (const url of ['http://127.0.0.1:4317/api/state', 'http://169.254.169.254/latest/meta-data/', 'file:///C:/Windows/win.ini', 'http://localhost/']) {
    const r = await app.call('POST', '/api/jobs/manual', { url });
    assert.equal(r.status, 422, url);
    assert.match(r.data.error, /not fetched|http and https/, url);
  }
});

test('JSON bodies are capped at 1 MB; the résumé upload keeps its own limit', async () => {
  const big = JSON.stringify({ notes: 'x'.repeat(1_100_000) });
  const r = await app.call('PUT', '/api/profile', big);
  assert.equal(r.status, 413);
  const ok = await app.call('GET', '/api/state');
  assert.equal(ok.status, 200);
});

test('the Host check has no environment override', async () => {
  const { request } = await import('node:http');
  const status = await new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port: app.port, path: '/api/state', headers: { Host: 'attacker.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
  });
  assert.equal(status, 403);
  assert.ok(!fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').includes('ALLOW_ANY_HOST'));
});

test('demo mode is fully read-only', async () => {
  const state = await demo.call('GET', '/api/state');
  assert.equal(state.status, 200);
  assert.equal(state.data.demo, true);
  const jobs = await demo.call('GET', '/api/jobs?includeOther=1&difficulty=');
  const id = jobs.data.jobs?.[0]?.id || 1;
  const writes = [
    ['PUT', '/api/profile', { major: 'Changed' }], ['POST', '/api/scan', {}], ['PUT', '/api/sources', { sources: [] }], ['PUT', '/api/sources/settings', { concurrency: 8 }],
    ['PUT', '/api/taxonomy', {}], ['POST', '/api/jobs/manual', { title: 'X', company: 'Y' }], ['PUT', `/api/tracker/${id}`, { status: 'Applied' }],
    ['POST', '/api/eval/sets', { set: 'eval', size: 5 }], ['DELETE', '/api/resumes/1', undefined], ['POST', '/api/views', { name: 'v', filters: {} }],
  ];
  for (const [m, p, b] of writes) {
    const r = await demo.call(m, p, b);
    assert.equal(r.status, 403, `${m} ${p}`);
    assert.match(r.data.error, /read-only/);
  }
  const after = await demo.call('GET', '/api/state');
  assert.deepEqual(after.data.profile, state.data.profile, 'profile unchanged');
});
