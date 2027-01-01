'use strict';
// Login wajib (Opsi A, Sensei 2026-11-19): hard gate di hello —
// hello manusia tanpa idToken DITOLAK ("Masuk dengan Google dulu
// untuk main"), socket TIDAK ditutup agar klien bisa re-hello
// setelah login. Jalur Arona AI (aiToken) dikecualikan. Gate hanya
// aktif bila FIREBASE_PROJECT_ID terisi (staging + produksi selalu;
// tanpa env server mode dev/tes — tamu tetap diterima).
//
// Verified logins use the same test-only seam as guest_login.test.js:
// FIREBASE_PROJECT_ID + TEST_AUTH_PUBKEY (server.js) + RS256 tokens
// minted here with the matching test keypair. Port: 3293.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { spawn } = require('child_process');
const fs = require('node:fs');
const path = require('path');
const WebSocket = require('ws');
const { starterAnimalAvatar } = require('../game/cosmetics.js');

const PORT = 3293;
const PROJECT = 'arena-test-project';
const AI_TOKEN = 'test-ai-token';
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeToken(sub, key, name) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: 'testkid', typ: 'JWT' };
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT, sub, iat: now, exp: now + 3600,
  };
  if (name) payload.name = name;
  const body = `${b64(header)}.${b64(payload)}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(body), key || privateKey).toString('base64url');
  return `${body}.${sig}`;
}

let server = null;
function startServer() {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), TEST_RUN_ID: RUN_ID, COUNTDOWN_MS: '300',
      FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem, AI_TOKEN,
      RECONNECT_GRACE_MS: '300',
    },
    stdio: 'ignore',
  });
}
async function waitHealthy(port = PORT, runId = RUN_ID) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (res.ok && (await res.text()).trim() === `ok ${runId}`) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server tidak sehat di port ${port} (mungkin dipakai server lain)`);
}

let seq = 0;
class TClient {
  constructor(nickname) {
    this.nickname = (nickname || 'Pemain') + (++seq);
    this.inbox = [];
    this.waiters = [];
    this.closed = false;
    this.playerId = null;
    this.code = null;
  }
  async connect(port = PORT) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}`);
    this.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'welcome') this.playerId = m.playerId;
      if (m.type === 'lobby_update') this.code = m.code;
      this.inbox.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
    this.ws.on('close', () => { this.closed = true; });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    return this;
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  waitFor(fn, timeout = 8000) {
    const hit = this.inbox.find(fn);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout menunggu pesan')), timeout);
      this.waiters.push((m) => {
        if (fn(m)) { clearTimeout(timer); resolve(m); return true; }
        return false;
      });
    });
  }
  async hello({ uid: sub, sessionId, aiToken, tokenName } = {}) {
    const data = { nickname: this.nickname };
    if (sub) data.idToken = makeToken(sub, undefined, tokenName);
    if (sessionId) data.sessionId = sessionId;
    if (aiToken) data.aiToken = aiToken;
    this.send('hello', data);
    return this.waitFor((m) => m.type === 'welcome');
  }
  async joinEmptyPoolRoom(game) {
    this.send('list_rooms');
    const list = await this.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.game === game
      && r.status === 'lobby' && r.players.length === 0);
    assert.ok(room, `tidak ada pool room ${game} yang kosong`);
    this.send('join_room', { code: room.code });
    await this.waitFor((m) => m.type === 'lobby_update');
    return room.code;
  }
  async listRooms() {
    this.inbox = [];
    this.send('list_rooms');
    return this.waitFor((m) => m.type === 'room_list');
  }
  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

test.before(async () => {
  server = startServer();
  await waitHealthy();
});
test.after(() => { if (server) server.kill('SIGKILL'); });

// ---------- (1) hello tanpa token ditolak, socket hidup, re-hello bertoken masuk ----------

test('login_gate (1): hello tanpa token -> error gate, socket TETAP HIDUP, hello bertoken di socket sama -> welcome akun bersih', { timeout: 30000 }, async () => {
  const g = await new TClient('GSatu').connect();
  try {
    g.send('hello', { nickname: g.nickname });
    const err = await g.waitFor((m) => m.type === 'error');
    assert.equal(err.message, 'Masuk dengan Google dulu untuk main');
    assert.equal(g.closed, false, 'socket TIDAK ditutup — klien bisa re-hello setelah login');
    assert.equal(g.inbox.some((m) => m.type === 'welcome'), false, 'tidak ada welcome tanpa token');
    // Re-hello on the SAME socket with a verified uid. The token
    // carries the Google display name 'Noir Aldika' — the new
    // account's nickname is its first word (Sensei 2026-11-08).
    g.inbox = [];
    const w = await g.hello({ uid: 'uid-gate-1', sessionId: 'dev-gate-1', tokenName: 'Noir Aldika' });
    assert.equal(w.loggedIn, true, 'login berhasil di socket yang sama');
    assert.equal(w.account.nickname, 'Noir', 'nickname akun baru = nama depan Google');
    assert.equal(w.account.avatar, starterAnimalAvatar('uid-gate-1'), 'avatar = hewan starter');
    assert.equal(w.account.coins, 0, 'akun baru bersih nol (clean break)');
    assert.deepEqual(w.account.ownedAvatars, []);
    const list = await g.listRooms();
    assert.ok(Array.isArray(list.rooms), 'pemain login bisa list room');
  } finally {
    g.close();
  }
});

// ---------- (2) sesudah hello ditolak, aksi lain ditolak "Kirim hello dulu ya" ----------

test('login_gate (2): sesudah hello ditolak, list_rooms -> "Kirim hello dulu ya" (bukan room list)', { timeout: 30000 }, async () => {
  const g = await new TClient('GDua').connect();
  try {
    g.send('hello', { nickname: g.nickname });
    await g.waitFor((m) => m.type === 'error');
    g.inbox = [];
    g.send('list_rooms');
    const err = await g.waitFor((m) => m.type === 'error');
    assert.match(err.message, /Kirim hello dulu ya/);
  } finally {
    g.close();
  }
});

// ---------- (3) Arona AI dikecualikan ----------

test('login_gate (3): hello Arona AI dengan aiToken (tanpa idToken) -> welcome isAI', { timeout: 30000 }, async () => {
  const a = await new TClient('Arona').connect();
  try {
    const w = await a.hello({ aiToken: AI_TOKEN });
    assert.equal(w.isAI, true, 'Arona AI masuk tanpa idToken');
    assert.equal(a.closed, false);
  } finally {
    a.close();
  }
});

// ---------- (4) aiToken SALAH tetap ditolak + socket ditutup ----------

test('login_gate (4): hello dengan aiToken SALAH -> ditolak, socket ditutup', { timeout: 30000 }, async () => {
  const a = await new TClient('APls').connect();
  try {
    a.send('hello', { nickname: a.nickname, aiToken: 'token-salah' });
    const start = Date.now();
    while (!a.closed && Date.now() - start < 8000) await sleep(50);
    assert.equal(a.closed, true, 'socket ditutup untuk aiToken palsu');
    assert.equal(a.inbox.some((m) => m.type === 'welcome'), false);
  } finally {
    a.close();
  }
});

// ---------- (5) token TIDAK VALID tetap ditolak ----------

test('login_gate (5): hello dengan token buruk (tanda tangan kunci lain) -> "Login tidak valid"', { timeout: 30000 }, async () => {
  const { privateKey: otherKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const g = await new TClient('GLima').connect();
  try {
    g.send('hello', { nickname: g.nickname, idToken: makeToken('uid-gate-5', otherKey) });
    const err = await g.waitFor((m) => m.type === 'error');
    assert.match(err.message, /Login tidak valid/);
    assert.equal(g.closed, false, 'socket tetap hidup (klien bisa coba token baru)');
  } finally {
    g.close();
  }
});

// ---------- (6) rejoin kursi terverifikasi tanpa token ditolak gate ----------

test('login_gate (6): rejoin kursi terverifikasi TANPA token -> error gate; DENGAN token -> welcome rejoined', { timeout: 30000 }, async () => {
  const a = await new TClient('GRej').connect();
  const b = await new TClient('GRejB').connect();
  try {
    const w = await a.hello({ uid: 'uid-gate-6', sessionId: 'dev-gate-6' });
    const code = await a.joinEmptyPoolRoom('chess');
    const oldId = w.playerId;
    a.close();
    await sleep(200);
    // Rejoin tanpa token: gate error (bukan "Sesi tidak ditemukan" —
    // masalahnya login yang hilang, bukan sesi yang mati).
    b.send('rejoin', { playerId: oldId, code });
    const err = await b.waitFor((m) => m.type === 'error');
    assert.match(err.message, /Masuk dengan Google dulu/);
    assert.equal(b.closed, false, 'socket rejoin tetap hidup');
    // Rejoin dengan token yang benar di socket yang sama: masuk lagi.
    b.inbox = [];
    b.send('rejoin', { playerId: oldId, code, idToken: makeToken('uid-gate-6') });
    const w2 = await b.waitFor((m) => m.type === 'welcome' && m.rejoined);
    assert.equal(w2.playerId, oldId, 'kursi yang sama direklamasi');
  } finally {
    a.close();
    b.close();
  }
});

// ---------- (7) happy path: hello bertoken -> welcome + akun ----------

test('login_gate (7): hello bertoken -> welcome loggedIn + akun lengkap', { timeout: 30000 }, async () => {
  const g = await new TClient('GTujuh').connect();
  try {
    const w = await g.hello({ uid: 'uid-gate-7', sessionId: 'dev-gate-7', tokenName: 'Budi Santoso' });
    assert.equal(w.loggedIn, true);
    assert.equal(w.nickname, 'Budi');
    assert.ok(w.account, 'akun dimuat');
    assert.equal(w.account.nickname, 'Budi');
    assert.equal(w.account.coins, 0);
  } finally {
    g.close();
  }
});

// ================= KLIEN (ekstraksi dari app.js) =================

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');
const styleCss = fs.readFileSync(path.join(__dirname, '..', 'public/style.css'), 'utf8');

function extractSource(name, params) {
  const m = appJs.match(new RegExp('function ' + name + '\\(' + params + '\\) \\{[\\s\\S]*?\\n\\}'));
  assert.ok(m, name + ' missing in app.js');
  return m[0];
}

// --- connect() (pola connect_guard.test.js) ---

class FakeWS {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    FakeWS.instances.push(this);
  }
  send(data) { this.sent.push(data); }
}
FakeWS.OPEN = 1;
FakeWS.CONNECTING = 0;
FakeWS.CLOSED = 3;

function makeConnect(over) {
  const sent = [];
  const fakes = {
    S: { ws: null, fbUser: null, helloSent: false, welcomed: false, _authResolved: true, _authWaiters: null },
    location: { protocol: 'https:', search: '', host: 'example.test' },
    window: {},
    send: (type, data) => { sent.push({ type, data }); },
    loadSession: () => null,
    currentNick: () => 'Tamu',
    sendHello: () => {},
    toast: () => {},
    clientLog: () => {},
    route: () => {},
    getIdToken: async () => 'tok-123',
    ...(over || {}),
  };
  const serverEndpoint = new Function('location', 'window',
    `${extractSource('serverEndpoint', 'proto')}\nreturn serverEndpoint;`)(
    fakes.location, fakes.window);
  const waitForAuth = new Function('S', 'setTimeout', 'clearTimeout', 'Promise',
    `${extractSource('waitForAuth', 'ms')}\nreturn waitForAuth;`)(
    fakes.S, setTimeout, clearTimeout, Promise);
  const fn = new Function('S', 'WebSocket', 'location', 'window', 'send',
    'loadSession', 'currentNick', 'sendHello', 'toast', 'clientLog', 'route',
    'serverEndpoint', 'getIdToken', 'setTimeout', 'waitForAuth',
    `${extractSource('connect', '')}\nreturn connect;`);
  const connect = fn(fakes.S, FakeWS, fakes.location, fakes.window,
    fakes.send, fakes.loadSession, fakes.currentNick, fakes.sendHello,
    fakes.toast, fakes.clientLog, fakes.route, serverEndpoint,
    fakes.getIdToken, setTimeout, waitForAuth);
  return { connect, sent, fakes };
}

// --- route() (pola login_retry.test.js + enterHomeFromGate + clearSession) ---

const LOGIN_RETRY_MAX = Number(appJs.match(/const LOGIN_RETRY_MAX = (\d+);/)[1]);
const LOGIN_RETRY_DELAYS_MS = JSON.parse(appJs.match(/const LOGIN_RETRY_DELAYS_MS = (\[[0-9, ]+\]);/)[1]);

function buildNextDelay(S) {
  const fn = new Function('S', 'LOGIN_RETRY_MAX', 'LOGIN_RETRY_DELAYS_MS',
    extractSource('nextLoginRetryDelay', '') + '\nreturn nextLoginRetryDelay;');
  return fn(S, LOGIN_RETRY_MAX, LOGIN_RETRY_DELAYS_MS);
}

function buildRoute(S, stubs) {
  const noop = () => {};
  const fn = new Function('m', 'S', 'saveSession', 'saveLocalNick', 'flushQueue',
    'applyAccountToLocal', 'renderProfile', 'sendHello', 'replayPendingProfile',
    'hideLoginLoading', 'nextLoginRetryDelay', 'showLoginRetry', 'setTimeout',
    'renderInboxBadge', 'applyMaintenance', 'hideMaintenanceScreen', 'renderAuthUI',
    'toast', 'clientLog', 'clearCooldownMessage',
    'handleProfileError', 'ensureHelloQuiet', 'openGameMenu', 'openNgintip',
    'hideModal', 'renderSpectatorList', 'addChat', 'showEmote', 'showLudoEmote',
    'send', 'requestFriends', 'renderDmMessages', 'renderDmTabBadge',
    'openProfileCard', 'handleSessionReplaced', '$',
    'enterHomeFromGate', 'clearSession', 'syncVoiceUI', 'voiceMgr',
    extractSource('route', 'm') + '\nreturn route;');
  return fn(stubs.m, S, stubs.saveSession || noop, stubs.saveLocalNick || noop,
    stubs.flushQueue || noop, stubs.applyAccountToLocal || (() => false),
    stubs.renderProfile || noop, stubs.sendHello || noop,
    stubs.replayPendingProfile || noop, stubs.hideLoginLoading || noop,
    stubs.nextLoginRetryDelay, stubs.showLoginRetry,
    stubs.setTimeout || setTimeout, stubs.renderInboxBadge || noop,
    stubs.applyMaintenance || noop, stubs.hideMaintenanceScreen || noop,
    stubs.renderAuthUI || noop, stubs.toast || noop, stubs.clientLog || noop,
    stubs.clearCooldownMessage || noop, stubs.handleProfileError || (() => false),
    stubs.ensureHelloQuiet || noop, stubs.openGameMenu || noop,
    stubs.openNgintip || noop, stubs.hideModal || noop,
    stubs.renderSpectatorList || noop, stubs.addChat || noop,
    stubs.showEmote || noop, stubs.showLudoEmote || noop, stubs.send || noop,
    stubs.requestFriends || noop, stubs.renderDmMessages || noop,
    stubs.renderDmTabBadge || noop, stubs.openProfileCard || noop,
    stubs.handleSessionReplaced || noop, stubs.$ || (() => null),
    stubs.enterHomeFromGate || noop, stubs.clearSession || noop,
    stubs.syncVoiceUI || noop, stubs.voiceMgr || { isMicOn: () => false, rejoin: async () => {} });
}

// ---------- (8) onopen tanpa sesi: tanpa fbUser hello TIDAK dikirim; dengan fbUser dikirim ----------

test('login_gate (8): onopen tanpa sesi + fbUser null -> sendHello TIDAK dipanggil; + fbUser -> dipanggil', async () => {
  // Tanpa user: tidak ada hello (gate yang tampil, bukan hello tamu).
  FakeWS.instances.length = 0;
  let helloCalls = 0;
  const c1 = makeConnect({
    S: { ws: null, fbUser: null, helloSent: false, welcomed: false, _authResolved: true, _authWaiters: null },
    loadSession: () => null,
    sendHello: () => { helloCalls += 1; },
  });
  c1.connect();
  await FakeWS.instances[0].onopen();
  assert.strictEqual(helloCalls, 0, 'tanpa fbUser, hello tidak boleh terkirim');
  assert.strictEqual(c1.sent.length, 0, 'tidak ada pesan apa pun yang terkirim');
  // Dengan user: hello dikirim (dengan token, di dalam sendHello).
  FakeWS.instances.length = 0;
  helloCalls = 0;
  const c2 = makeConnect({
    S: { ws: null, fbUser: {}, helloSent: false, welcomed: false, _authResolved: true, _authWaiters: null },
    loadSession: () => null,
    sendHello: () => { helloCalls += 1; },
  });
  c2.connect();
  await FakeWS.instances[0].onopen();
  assert.strictEqual(helloCalls, 1, 'dengan fbUser, hello dikirim sekali');
});

// ---------- (9) error gate di route: fbUser -> retry backoff; tanpa fbUser -> sesi dibersihkan ----------

test('login_gate (9): route error gate + fbUser -> retry terjadwal (backoff); tanpa fbUser -> clearSession', () => {
  // Dengan fbUser: retry pertama dijadwalkan 800ms (token race).
  const S = { fbUser: {}, loggedIn: false, account: null, queue: [] };
  const scheduled = [];
  const fakeSetTimeout = (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; };
  let helloCalls = 0;
  let sessionsCleared = 0;
  const route = buildRoute(S, {
    nextLoginRetryDelay: buildNextDelay(S),
    showLoginRetry: () => {},
    setTimeout: fakeSetTimeout,
    sendHello: () => { helloCalls += 1; },
    clearSession: () => { sessionsCleared += 1; },
  });
  route({ type: 'error', message: 'Masuk dengan Google dulu untuk main' });
  assert.deepStrictEqual(scheduled.map((s) => s.ms), [800], 'retry pertama di 800ms');
  assert.strictEqual(sessionsCleared, 0, 'sesi TIDAK dibersihkan saat masih login');
  scheduled[0].fn();
  assert.strictEqual(helloCalls, 1, 'callback retry memanggil sendHello');
  // Tanpa fbUser: sesi dibersihkan, tidak ada retry.
  const S2 = { fbUser: null, loggedIn: false, account: null, queue: [] };
  const scheduled2 = [];
  let cleared2 = 0;
  const route2 = buildRoute(S2, {
    nextLoginRetryDelay: buildNextDelay(S2),
    showLoginRetry: () => {},
    setTimeout: (fn, ms) => { scheduled2.push({ fn, ms }); return 1; },
    sendHello: () => { helloCalls += 1; },
    clearSession: () => { cleared2 += 1; },
  });
  route2({ type: 'error', message: 'Masuk dengan Google dulu untuk main' });
  assert.strictEqual(cleared2, 1, 'sesi dibersihkan saat tidak ada user');
  assert.strictEqual(scheduled2.length, 0, 'tidak ada retry tanpa user');
});

// ---------- (10) welcome bawa akun membuka home dari gate ----------

test('login_gate (10): welcome bawa akun -> enterHomeFromGate dipanggil', () => {
  const S = { fbUser: {}, loggedIn: false, account: null, queue: [] };
  let homeOpened = 0;
  const route = buildRoute(S, {
    nextLoginRetryDelay: buildNextDelay(S),
    showLoginRetry: () => {},
    enterHomeFromGate: () => { homeOpened += 1; },
  });
  route({
    type: 'welcome', playerId: 'p1', nickname: 'Verif', loggedIn: true,
    account: { nickname: 'Verif', avatar: 'g1', updatedAt: 123 },
    inbox: [], maintenance: null, rejoined: false,
  });
  assert.strictEqual(homeOpened, 1, 'welcome akun membuka home dari gate');
  assert.strictEqual(S.loggedIn, true);
});

// ---------- (11) source-level: gate ada, alur tamu hilang ----------

test('login_gate (11): gate ada di index.html (arona.gif terkunci CSS 112px), tagline baru, alur tamu hilang', () => {
  // Gate section + 4 state view.
  assert.ok(indexHtml.includes('id="screen-login-gate"'), 'section gate ada');
  for (const v of ['loading', 'login', 'connecting', 'error']) {
    assert.ok(indexHtml.includes(`id="gate-view-${v}"`), `gate view ${v} ada`);
  }
  // Maskot arona.gif: img tanpa atribut width/height (kunci via CSS).
  const img = indexHtml.match(/<img[^>]*arona\.gif[^>]*>/);
  assert.ok(img, 'img arona.gif ada di gate');
  assert.ok(!/width=/.test(img[0]) && !/height=/.test(img[0]),
    'img arona.gif TIDAK boleh bawa atribut width/height (pernah bikin strip vertikal)');
  assert.ok(styleCss.includes('.gate-mascot { width: 112px; height: 112px;'),
    'ukuran maskot 112x112 dikunci di CSS');
  // START + teaser + microcopy privasi.
  assert.ok(indexHtml.includes('id="gate-start-btn"'), 'tombol START ada');
  assert.ok(indexHtml.includes('Main dengan Google'), 'label START benar');
  assert.ok(indexHtml.includes('+200 Coin'), 'kartu teaser +200 Coin ada');
  assert.ok(indexHtml.includes('Email tidak disimpan'), 'microcopy privasi ada');
  // Tagline baru.
  assert.ok(indexHtml.includes('Satu akun, semua game, semua teman.'));
  assert.ok(!indexHtml.includes('tanpa daftar, tanpa ribet'), 'tagline lama hilang');
  // Alur tamu hilang dari HTML.
  assert.ok(!indexHtml.includes('btn-login'), 'tombol login landing hilang');
  assert.ok(!indexHtml.includes('nick-modal'), 'modal nickname hilang');
  assert.ok(!indexHtml.includes('Tanpa login pun tetap bisa main'), 'catatan tamu hilang');
  assert.ok(!indexHtml.includes('class="hdr-account" title="Akun Google">Masuk'),
    'chip Masuk hilang');
  assert.ok(indexHtml.includes('class="hdr-account" title="Akun Google">Google'),
    'chip awal sekarang Google');
  // Alur tamu hilang dari app.js.
  assert.ok(!appJs.includes('maybeShowLoginPopup'), 'popup nudge login hilang');
  assert.ok(!appJs.includes('LOGIN_POPUP_KEY'), 'kunci popup nudge hilang');
  assert.ok(!appJs.includes('openNickModal'), 'openNickModal hilang');
  assert.ok(!appJs.includes('saveNickFromModal'), 'saveNickFromModal hilang');
  assert.ok(!appJs.includes('nick-modal'), 'referensi nick-modal hilang');
  assert.ok(!appJs.includes("sendHello(user ? undefined : 'Tamu')"),
    're-hello tamu saat logout hilang');
  // Gate functions ada.
  for (const fn of ['showLoginGate', 'setGateState', 'enterHomeFromGate', 'gateStart', 'tapGateMascot', 'wireGate']) {
    assert.ok(appJs.includes(`function ${fn}(`), `${fn} ada di app.js`);
  }
});

// ---------- (12) chip game gate DIHAPUS (Sensei 2026-11-20): pemain mengira chip itu tombol bermain ----------

test('login_gate (12): chip game gate hilang total dari HTML/CSS/JS; elemen gate lain tetap ada', () => {
  // Markup chip hilang.
  assert.ok(!indexHtml.includes('gate-chips'), 'container gate-chips hilang');
  assert.ok(!indexHtml.includes('gate-chip'), 'tombol gate-chip hilang');
  assert.ok(!indexHtml.includes('data-gate-chip'), 'atribut data-gate-chip hilang');
  assert.ok(!indexHtml.includes('Pilihan game'), 'label aria chip hilang');
  assert.ok(!indexHtml.includes('gate-dot"'), 'dot chip hilang dari HTML');
  // CSS chip + animasi pop hilang (hati-hati: .gate-dots adalah elipsis
  // "Menghubungkan..." — kelas lain, harus TETAP ada).
  assert.ok(!styleCss.includes('.gate-chips'), 'CSS .gate-chips hilang');
  assert.ok(!styleCss.includes('.gate-chip '), 'CSS .gate-chip hilang');
  assert.ok(!styleCss.includes('.gate-dot {'), 'CSS .gate-dot hilang');
  assert.ok(!styleCss.includes('gatePop'), 'keyframes gatePop hilang');
  assert.ok(styleCss.includes('.gate-dots::after'), 'elipsis .gate-dots tetap ada');
  // Handler chip hilang dari app.js.
  assert.ok(!appJs.includes('data-gate-chip'), 'handler chip hilang dari app.js');
  // Elemen gate yang tetap ada (regression guard).
  for (const id of ['gate-mascot-btn', 'gate-bubble', 'gate-start-btn', 'gate-die-btn', 'gate-die-label']) {
    assert.ok(indexHtml.includes(`id="${id}"`), `${id} tetap ada`);
  }
  assert.ok(indexHtml.includes('gate-daily'), 'kartu teaser harian tetap ada');
  assert.ok(indexHtml.includes('TEKAN START UNTUK MASUK'), 'hint START tetap ada');
  assert.ok(indexHtml.includes('Satu akun, semua game, semua teman.'), 'tagline tetap ada');
});
