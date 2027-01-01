'use strict';
// Maintenance mode (2026-11-07, Sensei): before a production deploy
// ("gas") the main server must stop accepting players while
// staging/testing runs on it.
// - modul: sanitize rusak -> default; isActive (enabled / jadwal
//   lewat / jadwal masa depan / mati); publicMaintenance TIDAK
//   pernah membawa whitelist; validateAdminMaintenance (partial OK,
//   jadwal lampau ditolak, announcement kosong -> default, whitelist
//   invalid ditolak)
// - HTTP live: GET /maintenance publik (CORS, tanpa whitelist);
//   GET/POST /admin/maintenance (tanpa token -> 403, token salah ->
//   403, token benar -> 200, payload invalid -> 400, state tersimpan);
//   POST /admin/session (salah -> 403, 5x gagal -> 429 lockout,
//   benar -> 200 + cookie sesi); path tersembunyi (cookie -> cPanel,
//   tanpa cookie -> form login); GET /admin.html langsung -> 404
// - WS live: hello saat maintenance aktif (non-whitelist -> pesan
//   maintenance + socket tertutup; whitelist -> welcome; tamu ->
//   ditolak; AI -> welcome); jadwal: scheduledAt ~300ms ke depan ->
//   dalam ~1,5 dtk pemain menerima maintenance + terputus dan state
//   menjadi enabled; rejoin saat maintenance aktif -> ditolak
//   (rejoin dikirim tanpa hello baru — gate rejoin diuji langsung).
//
// Ports: 3263 (HTTP), 3264 (tanpa ADMIN_TOKEN), 3265 (WS).
// Verified logins use the same test-only seam as
// single_session.test.js: FIREBASE_PROJECT_ID + TEST_AUTH_PUBKEY
// (server.js) + RS256 tokens minted here with the matching keypair.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const maintenance = require('../game/maintenance.js');
const { createRtdb } = require('../game/rtdb.js');

const NOW = new Date('2026-11-07T18:00:00+07:00').getTime();
const FUTURE = NOW + 3600 * 1000;
const PAST = NOW - 1000;
const UID_WL = 'uid-whitelist-1';
const UID_OTHER = 'uid-other-1';
const ADMIN_TOKEN = 'test-admin-token-maintenance';
const AI_TOKEN = 'test-ai-token-maintenance';
const PROJECT = 'arena-test-project';
const HIDDEN_PATH = '/panel-IcpKhY-97310iF98Q9BHqdVG';
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeToken(sub) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: 'testkid', typ: 'JWT' };
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT, sub, iat: now, exp: now + 3600,
  };
  const body = `${b64(header)}.${b64(payload)}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  return `${body}.${sig}`;
}

// ---------- modul ----------

test('sanitizeMaintenance: valid lolos; rusak -> default; whitelist dibersihkan', () => {
  const valid = {
    enabled: true, scheduledAt: FUTURE, estimatedReturnAt: FUTURE + 1000,
    announcement: 'Istirahat dulu ya', whitelist: [UID_WL, UID_OTHER],
  };
  assert.deepEqual(maintenance.sanitizeMaintenance(valid), valid);
  assert.deepEqual(maintenance.sanitizeMaintenance(null), maintenance.defaultMaintenance());
  assert.deepEqual(maintenance.sanitizeMaintenance('rusak'), maintenance.defaultMaintenance());
  assert.deepEqual(maintenance.sanitizeMaintenance({}), maintenance.defaultMaintenance());
  const dirty = maintenance.sanitizeMaintenance({
    enabled: 'ya', scheduledAt: 'besok', estimatedReturnAt: -5,
    announcement: '   ', whitelist: [UID_WL, UID_WL, 'uid/tidak-valid', '', 42, UID_OTHER],
  });
  assert.equal(dirty.enabled, false, 'enabled non-boolean -> false');
  assert.equal(dirty.scheduledAt, null);
  assert.equal(dirty.estimatedReturnAt, null);
  assert.equal(dirty.announcement, maintenance.DEFAULT_ANNOUNCEMENT, 'announcement kosong -> default');
  assert.deepEqual(dirty.whitelist, [UID_WL, UID_OTHER], 'uid invalid dibuang, duplikat dihapus');
  const long = maintenance.sanitizeMaintenance({ announcement: 'x'.repeat(500) });
  assert.equal(long.announcement.length, 200, 'announcement dipotong 200 karakter');
  const fiftyOne = maintenance.sanitizeMaintenance({
    whitelist: Array.from({ length: 51 }, (_, i) => `uid-${i}`),
  });
  assert.equal(fiftyOne.whitelist.length, 50, 'whitelist dicap 50');
});

test('isActive: enabled; jadwal lewat; jadwal masa depan; mati', () => {
  const base = maintenance.defaultMaintenance();
  assert.equal(maintenance.isActive({ ...base, enabled: true }, NOW), true);
  assert.equal(maintenance.isActive({ ...base, scheduledAt: PAST }, NOW), true, 'jadwal lewat -> aktif');
  assert.equal(maintenance.isActive({ ...base, scheduledAt: FUTURE }, NOW), false, 'jadwal masa depan -> belum aktif');
  assert.equal(maintenance.isActive(base, NOW), false);
  assert.equal(maintenance.isActive(null, NOW), false);
});

test('isWhitelisted + publicMaintenance: whitelist tidak pernah bocor', () => {
  const state = { ...maintenance.defaultMaintenance(), enabled: true, whitelist: [UID_WL] };
  assert.equal(maintenance.isWhitelisted(state, UID_WL), true);
  assert.equal(maintenance.isWhitelisted(state, UID_OTHER), false);
  assert.equal(maintenance.isWhitelisted(state, null), false, 'tamu tidak pernah whitelist');
  const pub = maintenance.publicMaintenance(state, NOW);
  assert.equal(pub.enabled, true);
  assert.equal(pub.whitelist, undefined, 'whitelist TIDAK ada di tampilan publik');
  assert.deepEqual(Object.keys(pub).sort(), ['announcement', 'enabled', 'estimatedReturnAt', 'scheduledAt']);
});

test('validateAdminMaintenance: partial OK; jadwal lampau ditolak; announcement kosong -> default', () => {
  const ok = maintenance.validateAdminMaintenance({ enabled: true }, NOW);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.data, { enabled: true }, 'hanya field yang dikirim yang kembali');
  const sched = maintenance.validateAdminMaintenance(
    { scheduledAt: new Date(FUTURE).toISOString(), estimatedReturnAt: FUTURE + 60000 }, NOW);
  assert.equal(sched.ok, true);
  assert.equal(sched.data.scheduledAt, FUTURE);
  assert.equal(sched.data.estimatedReturnAt, FUTURE + 60000);
  assert.equal(maintenance.validateAdminMaintenance({ scheduledAt: PAST }, NOW).ok, false, 'jadwal lampau ditolak');
  assert.equal(maintenance.validateAdminMaintenance({ scheduledAt: new Date(PAST).toISOString() }, NOW).ok, false);
  assert.equal(maintenance.validateAdminMaintenance({ scheduledAt: 'bukan-tanggal' }, NOW).ok, false);
  assert.equal(maintenance.validateAdminMaintenance({ enabled: 'ya' }, NOW).ok, false);
  const reset = maintenance.validateAdminMaintenance({ announcement: null }, NOW);
  assert.equal(reset.ok, true);
  assert.equal(reset.data.announcement, maintenance.DEFAULT_ANNOUNCEMENT);
  const empty = maintenance.validateAdminMaintenance({ announcement: '   ' }, NOW);
  assert.equal(empty.ok, true);
  assert.equal(empty.data.announcement, maintenance.DEFAULT_ANNOUNCEMENT, 'announcement kosong -> reset default');
  assert.equal(maintenance.validateAdminMaintenance({ announcement: 'x'.repeat(201) }, NOW).ok, false, '>200 ditolak');
  const xss = maintenance.validateAdminMaintenance({ announcement: '<b>Hai</b>' }, NOW);
  assert.equal(xss.ok, true);
  assert.equal(xss.data.announcement.includes('<b>'), false, 'announcement di-escape sebelum disimpan');
  assert.equal(maintenance.validateAdminMaintenance(null, NOW).ok, false);
});

test('validateAdminMaintenance: whitelist invalid ditolak; duplikat dibersihkan', () => {
  const ok = maintenance.validateAdminMaintenance({ whitelist: [UID_WL, UID_WL, UID_OTHER] }, NOW);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.data.whitelist, [UID_WL, UID_OTHER]);
  assert.equal(maintenance.validateAdminMaintenance({ whitelist: ['uid/tidak-valid'] }, NOW).ok, false);
  assert.equal(maintenance.validateAdminMaintenance({ whitelist: 'bukan-array' }, NOW).ok, false);
  assert.equal(maintenance.validateAdminMaintenance(
    { whitelist: Array.from({ length: 51 }, (_, i) => `uid-${i}`) }, NOW).ok, false, '>50 ditolak');
});

test('loadMaintenance + saveMaintenance: round-trip stub; rusak -> default', async () => {
  const rtdb = createRtdb({});
  assert.deepEqual(await maintenance.loadMaintenance(rtdb), maintenance.defaultMaintenance());
  const saved = await maintenance.saveMaintenance(rtdb, {
    enabled: true, scheduledAt: null, estimatedReturnAt: FUTURE,
    announcement: 'Tes', whitelist: [UID_WL],
  });
  assert.equal(saved.enabled, true);
  assert.deepEqual(await maintenance.loadMaintenance(rtdb), saved);
  await rtdb.write(maintenance.MAINTENANCE_PATH, { enabled: 'rusak', whitelist: 'bukan-array' });
  const clean = await maintenance.loadMaintenance(rtdb);
  assert.equal(clean.enabled, false);
  assert.deepEqual(clean.whitelist, []);
});

// ---------- HTTP live ----------

const PORT = 3263;
let server;
function startServer(port, extraEnv) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID,
      COUNTDOWN_MS: '300', MAINTENANCE_TICK_MS: '100', ...(extraEnv || {}),
    },
    stdio: 'ignore',
  });
}
async function waitHealthy(port) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (res.ok && (await res.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server tidak sehat di port ${port} (mungkin dipakai server lain)`);
}
const authHeaders = { 'x-admin-token': ADMIN_TOKEN };

test('live HTTP: GET /maintenance publik (CORS, tanpa whitelist); admin butuh token', async () => {
  server = startServer(PORT, { ADMIN_TOKEN });
  await waitHealthy(PORT);
  try {
    const pub = await fetch(`http://127.0.0.1:${PORT}/maintenance`);
    assert.equal(pub.status, 200);
    assert.equal(pub.headers.get('access-control-allow-origin'), '*', 'poll klien beda origin butuh CORS');
    const body = await pub.json();
    assert.equal(body.maintenance.enabled, false);
    assert.equal(body.maintenance.whitelist, undefined, 'whitelist tidak bocor ke publik');
    assert.equal((await fetch(`http://127.0.0.1:${PORT}/admin/maintenance`)).status, 403, 'tanpa token -> 403');
    assert.equal((await fetch(`http://127.0.0.1:${PORT}/admin/maintenance`, {
      headers: { 'x-admin-token': 'salah' },
    })).status, 403, 'token salah -> 403');
    const ok = await fetch(`http://127.0.0.1:${PORT}/admin/maintenance`, { headers: authHeaders });
    assert.equal(ok.status, 200);
    const full = await ok.json();
    assert.equal(full.maintenance.enabled, false);
    assert.deepEqual(full.maintenance.whitelist, [], 'admin BOLEH melihat whitelist');
  } finally {
    server.kill();
  }
});

test('live HTTP: POST /admin/maintenance menyimpan; payload invalid -> 400', async () => {
  server = startServer(PORT, { ADMIN_TOKEN });
  await waitHealthy(PORT);
  try {
    const bad = await fetch(`http://127.0.0.1:${PORT}/admin/maintenance`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ scheduledAt: new Date(Date.now() - 1000).toISOString() }),
    });
    assert.equal(bad.status, 400, 'jadwal lampau ditolak');
    const badWl = await fetch(`http://127.0.0.1:${PORT}/admin/maintenance`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ whitelist: ['uid/tidak-valid'] }),
    });
    assert.equal(badWl.status, 400, 'whitelist invalid ditolak');
    const res = await fetch(`http://127.0.0.1:${PORT}/admin/maintenance`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scheduledAt: new Date(Date.now() + 3600 * 1000).toISOString(),
        estimatedReturnAt: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
        announcement: 'Server istirahat sebentar',
        whitelist: [UID_WL],
      }),
    });
    assert.equal(res.status, 200);
    const saved = await res.json();
    assert.equal(saved.ok, true);
    assert.equal(saved.maintenance.announcement, 'Server istirahat sebentar');
    assert.deepEqual(saved.maintenance.whitelist, [UID_WL]);
    // GET ulang membuktikan state tersimpan (dan bertahan di RTDB stub).
    const again = await (await fetch(`http://127.0.0.1:${PORT}/admin/maintenance`, { headers: authHeaders })).json();
    assert.equal(again.maintenance.announcement, 'Server istirahat sebentar');
    assert.deepEqual(again.maintenance.whitelist, [UID_WL]);
    // Publik melihat jadwal + pengumuman, tetap tanpa whitelist.
    const pub = await (await fetch(`http://127.0.0.1:${PORT}/maintenance`)).json();
    assert.equal(pub.maintenance.enabled, false, 'jadwal masa depan belum aktif');
    assert.equal(typeof pub.maintenance.scheduledAt, 'number');
    assert.equal(pub.maintenance.whitelist, undefined);
  } finally {
    server.kill();
  }
});

test('live HTTP: sesi admin (login cookie) + path tersembunyi + /admin.html 404', async () => {
  server = startServer(PORT, { ADMIN_TOKEN });
  await waitHealthy(PORT);
  try {
    const base = `http://127.0.0.1:${PORT}`;
    // Tanpa cookie -> form login (bukan cPanel).
    const noCookie = await fetch(base + HIDDEN_PATH);
    assert.equal(noCookie.status, 200);
    const form = await noCookie.text();
    assert.match(form, /MABAR\.io Admin/, 'form login tampil');
    assert.match(form, /Token salah/, 'form menangani token salah');
    assert.doesNotMatch(form, /cPanel|admin\.html/, 'form tidak menautkan cPanel');
    // Login salah -> 403; login benar -> 200 + cookie sesi.
    const wrong = await fetch(`${base}/admin/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'salah' }),
    });
    assert.equal(wrong.status, 403);
    const login = await fetch(`${base}/admin/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: ADMIN_TOKEN }),
    });
    assert.equal(login.status, 200);
    assert.equal((await login.json()).ok, true);
    const setCookie = login.headers.get('set-cookie') || '';
    assert.match(setCookie, /mabar_admin_session=[0-9a-f]{64}/, 'session id 32 byte hex');
    assert.match(setCookie, /HttpOnly/, 'cookie HttpOnly');
    assert.match(setCookie, /SameSite=Strict/, 'cookie SameSite=Strict');
    assert.match(setCookie, /Max-Age=7200/, 'TTL 2 jam');
    assert.doesNotMatch(setCookie, /Secure/, 'localhost http: tanpa Secure');
    const cookie = setCookie.split(';')[0];
    // Dengan cookie -> cPanel (bila public/admin.html sudah dibuat
    // tim klien) atau 404 'belum tersedia' (file belum ada) — yang
    // penting BUKAN form login: sesi diterima server.
    const panel = await fetch(base + HIDDEN_PATH, { headers: { Cookie: cookie } });
    const panelBody = await panel.text();
    if (fs.existsSync(path.join(__dirname, '..', 'public', 'admin.html'))) {
      assert.equal(panel.status, 200, 'cPanel dilayani dengan sesi');
      assert.doesNotMatch(panelBody, /Token salah/, 'yang tampil cPanel, bukan form login');
    } else {
      assert.equal(panel.status, 404, 'cPanel belum dibuat tim klien — sesi tetap diterima');
      assert.match(panelBody, /belum tersedia/);
    }
    // Sesi cookie juga mengesahkan endpoint admin (tanpa header token).
    const viaSession = await fetch(`${base}/admin/maintenance`, { headers: { Cookie: cookie } });
    assert.equal(viaSession.status, 200, 'cookie sesi = token untuk endpoint admin');
    // Logout menghapus sesi: sesudahnya path tersembunyi kembali ke form.
    const logout = await fetch(`${base}/admin/session/logout`, {
      method: 'POST', headers: { Cookie: cookie },
    });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie') || '', /Max-Age=0/, 'cookie dibersihkan');
    const afterLogout = await fetch(base + HIDDEN_PATH, { headers: { Cookie: cookie } });
    assert.match(await afterLogout.text(), /MABAR\.io Admin/, 'sesudah logout kembali ke form login');
    // Static langsung selalu 404 — cPanel hanya lewat path tersembunyi.
    assert.equal((await fetch(`${base}/admin.html`)).status, 404);
    // GET /admin/accounts: tanpa token -> 403; dengan token -> 200.
    assert.equal((await fetch(`${base}/admin/accounts`)).status, 403);
    const acc = await fetch(`${base}/admin/accounts`, { headers: authHeaders });
    assert.equal(acc.status, 200);
    const accBody = await acc.json();
    assert.ok(Array.isArray(accBody.accounts), 'daftar akun berupa array');
    // (Stub RTDB menyimpan akun per path users/{uid}, jadi read('users')
    // kosong di tes — di RTDB live node users mengembalikan subtree.)
    assert.deepEqual(accBody.accounts, []);
  } finally {
    server.kill();
  }
});

test('live HTTP: lockout login — 5x gagal -> 429; sukses menghapus hitungan', async () => {
  server = startServer(PORT, { ADMIN_TOKEN });
  await waitHealthy(PORT);
  try {
    const base = `http://127.0.0.1:${PORT}/admin/session`;
    const fail = () => fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'salah' }),
    });
    assert.equal((await fail()).status, 403, 'gagal 1 -> 403');
    // Satu login benar menghapus hitungan kegagalan IP itu.
    const okLogin = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: ADMIN_TOKEN }),
    });
    assert.equal(okLogin.status, 200);
    // Lima kegagalan beruntun: 4x 403, yang ke-5 langsung 429.
    for (let i = 1; i <= 4; i++) {
      assert.equal((await fail()).status, 403, `gagal ${i} -> 403`);
    }
    const fifth = await fail();
    assert.equal(fifth.status, 429, 'gagal ke-5 -> 429 (lockout)');
    assert.match(await fifth.text(), /terlalu banyak percobaan/);
    // Selama terkunci, token benar pun ditolak 429.
    const locked = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: ADMIN_TOKEN }),
    });
    assert.equal(locked.status, 429, 'terkunci: token benar pun 429');
  } finally {
    server.kill();
  }
});

test('live HTTP: endpoint admin MATI bila ADMIN_TOKEN tidak diset', async () => {
  const s2 = startServer(PORT + 1, {});
  await waitHealthy(PORT + 1);
  try {
    const res = await fetch(`http://127.0.0.1:${PORT + 1}/admin/maintenance`, {
      headers: { 'x-admin-token': ADMIN_TOKEN },
    });
    assert.equal(res.status, 403);
    assert.equal(await res.text(), 'admin tidak aktif');
    // GET /maintenance publik tetap jalan tanpa ADMIN_TOKEN.
    assert.equal((await fetch(`http://127.0.0.1:${PORT + 1}/maintenance`)).status, 200);
  } finally {
    s2.kill();
  }
});

// ---------- WS live ----------

const WS_PORT = 3265;
let wsServer;
function startWsServer() {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(WS_PORT), TEST_RUN_ID: RUN_ID,
      COUNTDOWN_MS: '300', MAINTENANCE_TICK_MS: '100',
      ADMIN_TOKEN, AI_TOKEN, FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem,
      RECONNECT_GRACE_MS: '10000',
    },
    stdio: 'ignore',
  });
}
async function waitHealthyWs() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${WS_PORT}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (res.ok && (await res.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server tidak sehat di port ${WS_PORT}`);
}
async function adminPost(body) {
  const res = await fetch(`http://127.0.0.1:${WS_PORT}/admin/maintenance`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200, `admin POST gagal: ${res.status}`);
  return res.json();
}
async function adminGet() {
  const res = await fetch(`http://127.0.0.1:${WS_PORT}/admin/maintenance`, { headers: authHeaders });
  assert.equal(res.status, 200);
  return res.json();
}
function connectWs() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${WS_PORT}`);
    const inbox = [];
    const waiters = [];
    let closed = false;
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      inbox.push(m);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(m)) { waiters[i].resolve(m); waiters.splice(i, 1); }
      }
    });
    ws.on('close', () => { closed = true; });
    ws.on('open', () => resolve({
      ws,
      send: (type, data) => ws.send(JSON.stringify({ type, data: data || {} })),
      waitFor: (pred, timeoutMs) => {
        const hit = inbox.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((resolve2, reject2) => {
          const t = setTimeout(() => reject2(new Error('timeout menunggu pesan')), timeoutMs || 5000);
          waiters.push({
            pred, resolve: (m) => { clearTimeout(t); resolve2(m); },
          });
        });
      },
      waitClosed: async (timeoutMs) => {
        const start = Date.now();
        while (Date.now() - start < (timeoutMs || 5000)) {
          if (closed) return true;
          await sleep(50);
        }
        return false;
      },
      isClosed: () => closed,
      close: () => { try { ws.close(); } catch { /* already gone */ } },
    }));
    ws.on('error', reject);
  });
}

test('live WS: hello saat maintenance aktif — tanpa token ditolak gate login, non-whitelist ditolak maintenance, whitelist + AI lolos', async () => {
  wsServer = startWsServer();
  await waitHealthyWs();
  try {
    await adminPost({ enabled: true, announcement: 'Maintenance tes', whitelist: [UID_WL] });
    // Tanpa token (login wajib Opsi A): gate login menolak DULUAN —
    // error gate, socket TETAP TERBUKA (klien bisa re-hello setelah
    // login). Pesan maintenance tidak sampai sini: whitelist hanya
    // bisa dicek sesudah uid terbukti.
    const guest = await connectWs();
    guest.send('hello', { nickname: 'TamuMnt' });
    const gateErr = await guest.waitFor((m) => m.type === 'error');
    assert.equal(gateErr.message, 'Masuk dengan Google dulu untuk main');
    assert.equal(guest.isClosed(), false, 'socket gate-error tetap terbuka');
    guest.close();
    // Uid non-whitelist -> pesan maintenance + socket tertutup.
    const other = await connectWs();
    other.send('hello', { nickname: 'Lain', idToken: makeToken(UID_OTHER) });
    const otherMaint = await other.waitFor((m) => m.type === 'maintenance');
    assert.equal(otherMaint.maintenance.enabled, true);
    assert.equal(otherMaint.maintenance.whitelist, undefined, 'whitelist tidak bocor lewat WS');
    assert.equal(await other.waitClosed(), true, 'socket non-whitelist ditutup');
    // Uid whitelist -> welcome, dan welcome membawa tampilan publik.
    const wl = await connectWs();
    wl.send('hello', { nickname: 'Penguji', idToken: makeToken(UID_WL) });
    const welcome = await wl.waitFor((m) => m.type === 'welcome');
    assert.equal(welcome.loggedIn, true);
    assert.equal(welcome.maintenance.enabled, true);
    assert.equal(welcome.maintenance.whitelist, undefined);
    assert.equal(wl.isClosed(), false, 'socket whitelist tetap terbuka');
    wl.close();
    // Arona AI (aiToken) dikecualikan -> welcome.
    const ai = await connectWs();
    ai.send('hello', { nickname: 'Arona', aiToken: AI_TOKEN });
    const aiWelcome = await ai.waitFor((m) => m.type === 'welcome');
    assert.equal(aiWelcome.isAI, true);
    assert.equal(ai.isClosed(), false, 'socket AI tetap terbuka saat maintenance');
    ai.close();
  } finally {
    wsServer.kill();
  }
});

test('live WS: jadwal menyala — pemain terputus + state menjadi enabled', async () => {
  wsServer = startWsServer();
  await waitHealthyWs();
  try {
    // Pastikan state bersih dulu (server baru, stub kosong — tapi
    // pastikan eksplisit agar tes ini independen dari urutan).
    await adminPost({ enabled: false, scheduledAt: null, estimatedReturnAt: null, whitelist: [] });
    const guest = await connectWs();
    guest.send('hello', { nickname: 'Jadwal', idToken: makeToken('uid-jadwal') });
    const welcome = await guest.waitFor((m) => m.type === 'welcome');
    assert.equal(welcome.maintenance.enabled, false, 'belum maintenance saat masuk');
    assert.equal(guest.isClosed(), false);
    // Jadwal 300ms ke depan + estimasi kembali 1 jam.
    await adminPost({
      scheduledAt: new Date(Date.now() + 300).toISOString(),
      estimatedReturnAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      announcement: 'Server akan mati sebentar lagi',
    });
    const maint = await guest.waitFor((m) => m.type === 'maintenance', 5000);
    assert.equal(maint.maintenance.enabled, true, 'pesan maintenance saat jadwal menyala');
    assert.equal(maint.maintenance.announcement, 'Server akan mati sebentar lagi');
    assert.equal(await guest.waitClosed(), true, 'pemain terputus saat jadwal menyala');
    // State bertahan sebagai enabled + jadwal dibersihkan (sekali nyala).
    const state = await adminGet();
    assert.equal(state.maintenance.enabled, true);
    assert.equal(state.maintenance.scheduledAt, null);
  } finally {
    wsServer.kill();
  }
});

test('live WS: rejoin saat maintenance aktif ditolak (tanpa hello baru)', async () => {
  wsServer = startWsServer();
  await waitHealthyWs();
  try {
    await adminPost({ enabled: false, scheduledAt: null, whitelist: [] });
    // Pemain login masuk + join pool room Truth (paling ringan), lalu putus.
    const guest = await connectWs();
    guest.send('hello', { nickname: 'Rejoiner', idToken: makeToken('uid-rejoiner') });
    const welcome = await guest.waitFor((m) => m.type === 'welcome');
    guest.send('list_rooms');
    const list = await guest.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.game === 'truth' && r.status === 'lobby' && r.players.length === 0);
    assert.ok(room, 'tidak ada pool room truth yang kosong');
    guest.send('join_room', { code: room.code });
    await guest.waitFor((m) => m.type === 'lobby_update');
    guest.close();
    await sleep(300); // beri waktu server memproses disconnect
    // Admin mengaktifkan maintenance selagi kursi dalam masa tenggang.
    await adminPost({ enabled: true, whitelist: [] });
    // Socket baru langsung rejoin (tanpa hello baru, DENGAN token
    // uid yang sama): lolos cek token, lalu gate maintenance menolak.
    const retry = await connectWs();
    retry.send('rejoin', { playerId: welcome.playerId, code: room.code, idToken: makeToken('uid-rejoiner') });
    const maint = await retry.waitFor((m) => m.type === 'maintenance');
    assert.equal(maint.maintenance.enabled, true);
    assert.equal(await retry.waitClosed(), true, 'socket rejoin ditutup');
  } finally {
    wsServer.kill();
  }
});
