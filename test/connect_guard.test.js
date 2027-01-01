'use strict';
// 2026-11-09 (Sensei, bug produksi #1): connect() tanpa guard bisa
// membuat dua socket hidup (reconnect onclose 2,5 dtk vs connect()
// manual dari maintenance-lifted / tombol retry) — dan onopen mengirim
// rejoin TANPA idToken, sehingga rejoin pemain login selalu ditolak
// server ("Sesi tidak ditemukan") dan klien jatuh ke identitas baru
// ("double"). connect() diekstrak dari app.js dan dijalankan dengan
// WebSocket palsu (pola room_list_names.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');

function extractSource(name, params) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return m[0];
}

// Fake WebSocket: instances tracked, readyState settable by the test.
class FakeWS {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0; // CONNECTING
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
  // 2026-11-10 (Sensei): onopen awaits waitForAuth — the extracted
  // connect() runs with the REAL helper, bound to the fake S (auth
  // already resolved here unless a test says otherwise).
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

test('connect() kedua saat socket OPEN tidak membuat socket baru', () => {
  FakeWS.instances.length = 0;
  const { connect, fakes } = makeConnect();
  connect();
  assert.strictEqual(FakeWS.instances.length, 1);
  fakes.S.ws.readyState = FakeWS.OPEN; // socket hidup
  connect();
  assert.strictEqual(FakeWS.instances.length, 1, 'guard: jangan buka socket kedua');
});

test('connect() saat socket CONNECTING tidak membuat socket baru', () => {
  FakeWS.instances.length = 0;
  const { connect } = makeConnect();
  connect();
  assert.strictEqual(FakeWS.instances.length, 1);
  connect(); // masih CONNECTING (readyState 0)
  assert.strictEqual(FakeWS.instances.length, 1, 'guard: jangan buka socket kedua');
});

test('connect() sesudah socket CLOSED boleh membuat socket baru', () => {
  FakeWS.instances.length = 0;
  const { connect, fakes } = makeConnect();
  connect();
  fakes.S.ws.readyState = FakeWS.CLOSED; // socket mati — reconnect sah
  connect();
  assert.strictEqual(FakeWS.instances.length, 2);
});

test('onopen kirim rejoin DENGAN idToken bila fbUser ada (pemain login)', async () => {
  FakeWS.instances.length = 0;
  const { connect, sent } = makeConnect({
    S: { ws: null, fbUser: {}, helloSent: false, welcomed: false, _authResolved: true, _authWaiters: null },
    loadSession: () => ({ playerId: 'p1', code: 'ABC123' }),
    getIdToken: async () => 'tok-123',
  });
  connect();
  assert.strictEqual(FakeWS.instances.length, 1);
  await FakeWS.instances[0].onopen();
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual(sent[0], {
    type: 'rejoin',
    data: { playerId: 'p1', code: 'ABC123', idToken: 'tok-123' },
  });
});

test('onopen kirim rejoin TANPA idToken bila tamu (fbUser null)', async () => {
  FakeWS.instances.length = 0;
  const { connect, sent } = makeConnect({
    S: { ws: null, fbUser: null, helloSent: false, welcomed: false, _authResolved: true, _authWaiters: null },
    loadSession: () => ({ playerId: 'p1', code: 'ABC123' }),
  });
  connect();
  await FakeWS.instances[0].onopen();
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].type, 'rejoin');
  assert.strictEqual(sent[0].data.playerId, 'p1');
  assert.strictEqual(sent[0].data.code, 'ABC123');
  assert.ok(!('idToken' in sent[0].data), 'tamu tidak membawa token');
});

test('onopen MENUNGGU auth resolve sebelum kirim rejoin (cold refresh)', async () => {
  FakeWS.instances.length = 0;
  const { connect, sent, fakes } = makeConnect({
    S: { ws: null, fbUser: {}, helloSent: false, welcomed: false, _authResolved: false, _authWaiters: null },
    loadSession: () => ({ playerId: 'p1', code: 'ABC123' }),
    getIdToken: async () => 'tok-123',
  });
  connect();
  const opened = FakeWS.instances[0].onopen();
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(sent.length, 0, 'rejoin belum boleh terkirim sebelum auth resolve');
  // Simulasi onAuthStateChanged pertama: bangunkan waiter.
  fakes.S._authResolved = true;
  (fakes.S._authWaiters || []).splice(0).forEach((fn) => fn());
  await opened;
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual(sent[0], {
    type: 'rejoin',
    data: { playerId: 'p1', code: 'ABC123', idToken: 'tok-123' },
  });
});
