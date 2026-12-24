'use strict';
/**
 * Canonical-domain redirect regression (Sensei, 2026-11-08).
 * Browser visits to the Fly host (ayo-nge.fly.dev) must redirect (301,
 * permanent) to the canonical domain https://noirarchive.cyou — while
 * the game itself keeps working on the Fly host:
 *  - WebSocket upgrades are never redirected (the `ws` server owns the
 *    upgrade event; the HTTP handler never sees them).
 *  - Server endpoints (/healthz, /maintenance, /admin/*, /debug/logs,
 *    the hidden cPanel path) and static subresources (/assets/*) are
 *    never redirected — the cPanel fetches the avatar/frame manifests
 *    same-origin from the Fly host, and a 301 to the canonical domain
 *    would be blocked by the browser (CORS).
 *  - Other hosts (staging, localhost) are untouched.
 *  - Only GET/HEAD are redirected (POST etc. are not).
 *  - The redirect preserves path + query string.
 *
 * Fly terminates TLS and forwards the original host, so the host is
 * read from X-Forwarded-Host when the proxy sets it, else Host.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3283;
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const FLY_HOST = 'ayo-nge.fly.dev';
const CANONICAL = 'https://noirarchive.cyou';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;

function startServer(port, extraEnv) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID, ...extraEnv },
    stdio: 'ignore',
  });
}

async function waitHealthy(port) {
  const start = Date.now();
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error('server tidak mau naik di port ' + port);
    await sleep(100);
  }
}

before(async () => {
  server = startServer(PORT);
  await waitHealthy(PORT);
});

after(() => {
  if (server) server.kill('SIGKILL');
});

function httpReq(method, pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: pathname, method, headers,
    }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('Redirect: GET / dengan Host ayo-nge.fly.dev -> 301 ke https://noirarchive.cyou/', async () => {
  const r = await httpReq('GET', '/', { Host: FLY_HOST });
  assert.equal(r.status, 301, 'harus 301 (permanent)');
  assert.equal(r.headers.location, CANONICAL + '/', 'Location harus domain kanonis');
});

test('Redirect: path + query dipertahankan (GET /lobby?room=ABC123 -> noirarchive.cyou/lobby?room=ABC123)', async () => {
  const r = await httpReq('GET', '/lobby?room=ABC123', { Host: FLY_HOST });
  assert.equal(r.status, 301);
  assert.equal(r.headers.location, CANONICAL + '/lobby?room=ABC123');
});

test('Redirect: HEAD dengan Host ayo-nge.fly.dev ikut redirect (301)', async () => {
  const r = await httpReq('HEAD', '/', { Host: FLY_HOST });
  assert.equal(r.status, 301);
  assert.equal(r.headers.location, CANONICAL + '/');
});

test('Redirect: X-Forwarded-Host ayo-nge.fly.dev (jalur proksi Fly) ikut redirect', async () => {
  const r = await httpReq('GET', '/', { 'X-Forwarded-Host': FLY_HOST });
  assert.equal(r.status, 301);
  assert.equal(r.headers.location, CANONICAL + '/');
});

test('Redirect: /healthz TIDAK redirect (200, body ok) walau Host ayo-nge.fly.dev', async () => {
  const r = await httpReq('GET', '/healthz', { Host: FLY_HOST });
  assert.equal(r.status, 200);
  assert.equal(r.body.trim(), `ok ${RUN_ID}`);
  assert.equal(r.headers.location, undefined, 'healthz tidak boleh punya Location');
});

test('Redirect: /assets/avatars/avatars.json TIDAK redirect (200, JSON avatars tidak kosong) walau Host ayo-nge.fly.dev', async () => {
  const r = await httpReq('GET', '/assets/avatars/avatars.json', { Host: FLY_HOST });
  assert.equal(r.status, 200, 'manifest avatar harus tetap 200 (cPanel fetch same-origin)');
  assert.equal(r.headers.location, undefined, 'manifest avatar tidak boleh redirect');
  const body = JSON.parse(r.body);
  assert.ok(Array.isArray(body.avatars), 'avatars.json harus punya array avatars');
  assert.ok(body.avatars.length > 0, 'daftar avatar tidak boleh kosong');
});

test('Redirect: /assets/frames/frames.json TIDAK redirect (200, JSON frames tidak kosong) walau Host ayo-nge.fly.dev', async () => {
  const r = await httpReq('GET', '/assets/frames/frames.json', { Host: FLY_HOST });
  assert.equal(r.status, 200, 'manifest bingkai harus tetap 200 (cPanel fetch same-origin)');
  assert.equal(r.headers.location, undefined, 'manifest bingkai tidak boleh redirect');
  const body = JSON.parse(r.body);
  assert.ok(Array.isArray(body.frames), 'frames.json harus punya array frames');
  assert.ok(body.frames.length > 0, 'daftar bingkai tidak boleh kosong');
});

test('Redirect: /maintenance dan /admin/* TIDAK redirect walau Host ayo-nge.fly.dev', async () => {
  const m = await httpReq('GET', '/maintenance', { Host: FLY_HOST });
  assert.equal(m.status, 200, '/maintenance harus tetap 200');
  assert.equal(m.headers.location, undefined);
  const a = await httpReq('GET', '/admin/maintenance', { Host: FLY_HOST });
  assert.equal(a.status, 403, '/admin/maintenance tanpa token tetap 403');
  assert.equal(a.headers.location, undefined, 'endpoint admin tidak boleh redirect');
});

test('Redirect: host lain (localhost) TIDAK redirect — index.html tetap disajikan', async () => {
  const r = await httpReq('GET', '/');
  assert.equal(r.status, 200, 'host localhost harus tetap 200');
  assert.equal(r.headers.location, undefined, 'host lain tidak boleh redirect');
  assert.match(r.body, /MABAR/i, 'index.html game tetap disajikan');
});

test('Redirect: POST dengan Host ayo-nge.fly.dev TIDAK redirect', async () => {
  const r = await httpReq('POST', '/', { Host: FLY_HOST });
  assert.notEqual(r.status, 301, 'POST tidak boleh 301');
  assert.notEqual(r.headers.location, CANONICAL + '/', 'POST tidak boleh ke domain kanonis');
});

test('Redirect: WebSocket upgrade dengan Host ayo-nge.fly.dev TIDAK redirect — game tetap connect', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Host: FLY_HOST } });
  const inbox = [];
  ws.on('message', (raw) => { inbox.push(JSON.parse(raw.toString())); });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  ws.send(JSON.stringify({ type: 'hello', data: { nickname: 'RedirWS' } }));
  const welcome = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout menunggu welcome')), 5000);
    const iv = setInterval(() => {
      const hit = inbox.find((m) => m.type === 'welcome');
      if (hit) { clearTimeout(timer); clearInterval(iv); resolve(hit); }
    }, 50);
  });
  assert.equal(welcome.type, 'welcome');
  assert.equal(welcome.nickname, 'RedirWS');
  ws.close();
});
