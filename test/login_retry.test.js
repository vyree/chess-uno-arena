'use strict';
// 2026-11-09 (Sensei, bug produksi #3): login Google yang hello-nya
// berangkat tanpa token dijawab server sebagai tamu; retry lama maks
// 2x/800ms lalu MENYERAH PERMANEN (counter tidak pernah di-reset saat
// login baru) — pengguna terjebak tamu sampai refresh manual. Sejak
// fix: hello login pakai token SEGAR (force refresh), backoff
// 800ms → 1,6s → 3,2s → 6s → 12s (maks 5x), counter di-reset tiap
// percobaan login baru, dan sesudah budget habis muncul tombol
// "Coba lagi" — bukan diam jadi tamu. Fungsi klien diekstrak dari
// app.js dan dijalankan dengan DOM palsu (pola room_list_names.test.js).
// route() mengandung template literal, jadi body Function dibangun
// dengan konkatenasi string, BUKAN template literal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');

function extractSource(name, params) {
  const m = appJs.match(new RegExp('function ' + name + '\\(' + params + '\\) \\{[\\s\\S]*?\\n\\}'));
  assert.ok(m, name + ' missing in app.js');
  return m[0];
}

// Konstanta dibaca dari app.js (tes tidak pernah meng-hardcode).
const LOGIN_RETRY_MAX = Number(appJs.match(/const LOGIN_RETRY_MAX = (\d+);/)[1]);
const LOGIN_RETRY_DELAYS_MS = JSON.parse(appJs.match(/const LOGIN_RETRY_DELAYS_MS = (\[[0-9, ]+\]);/)[1]);
const LOGIN_LOADING_TIMEOUT_MS = Number(appJs.match(/const LOGIN_LOADING_TIMEOUT_MS = (\d+);/)[1]);
assert.strictEqual(LOGIN_RETRY_MAX, 5);
assert.deepStrictEqual(LOGIN_RETRY_DELAYS_MS, [800, 1600, 3200, 6000, 12000]);

class FakeEl {
  constructor() {
    this._cls = new Set();
    this.classList = {
      add: (c) => { this._cls.add(c); },
      remove: (c) => { this._cls.delete(c); },
      contains: (c) => this._cls.has(c),
    };
    this.textContent = '';
    this.children = {};
    this.onclick = null;
  }
  querySelector(sel) { return this.children[sel] || null; }
}

function buildNextDelay(S) {
  const fn = new Function('S', 'LOGIN_RETRY_MAX', 'LOGIN_RETRY_DELAYS_MS',
    extractSource('nextLoginRetryDelay', '') + '\nreturn nextLoginRetryDelay;');
  return fn(S, LOGIN_RETRY_MAX, LOGIN_RETRY_DELAYS_MS);
}

function loginOverlayEls() {
  const overlay = new FakeEl();
  const text = new FakeEl(); text.textContent = 'Memuat profil…';
  const sub = new FakeEl(); sub.textContent = 'Mohon tunggu sebentar';
  overlay.children['.login-loading-text'] = text;
  overlay.children['.login-loading-sub'] = sub;
  const btn = new FakeEl(); btn._cls.add('hidden');
  const els = { 'login-loading': overlay, 'login-retry': btn };
  return { els, overlay, text, sub, btn };
}

function buildShowRetry(els) {
  const $ = (id) => els[id] || null;
  const fn = new Function('$',
    extractSource('showLoginRetry', '') + '\nreturn showLoginRetry;');
  return fn($);
}

function buildHideRetry(els) {
  const $ = (id) => els[id] || null;
  const fn = new Function('$',
    extractSource('hideLoginRetry', '') + '\nreturn hideLoginRetry;');
  return fn($);
}

function guestWelcome() {
  return {
    type: 'welcome', playerId: 'p1', nickname: 'Tamu',
    loggedIn: false, account: null, inbox: [], maintenance: null, rejoined: false,
  };
}

function accountWelcome() {
  return {
    type: 'welcome', playerId: 'p1', nickname: 'Verif',
    loggedIn: true,
    account: { nickname: 'Verif', avatar: 'g1', updatedAt: 123 },
    inbox: [], maintenance: null, rejoined: false,
  };
}

// route() + semua nama yang dijalankan cabang 'welcome' — sisanya stub.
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
    'enterHomeFromGate', 'syncVoiceUI', 'voiceMgr',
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
    stubs.enterHomeFromGate || noop,
    stubs.syncVoiceUI || noop, stubs.voiceMgr || { isMicOn: () => false, rejoin: async () => {} });
}

test('backoff: 5 retry 800 -> 1600 -> 3200 -> 6000 -> 12000, ke-6 null', () => {
  const S = {};
  const next = buildNextDelay(S);
  assert.deepStrictEqual([next(), next(), next(), next(), next()],
    [800, 1600, 3200, 6000, 12000]);
  assert.strictEqual(S._loginRetryCount, 5);
  assert.strictEqual(next(), null, 'budget habis -> null, bukan retry ke-6');
  assert.strictEqual(S._loginRetryCount, 5, 'counter tidak naik lagi sesudah habis');
});

test('welcome tamu 5x + 1x: 5 retry terjadwal, ke-6 tombol Coba lagi (bukan diam jadi tamu)', () => {
  const S = { fbUser: {}, loggedIn: false, account: null, queue: [] };
  const scheduled = [];
  const fakeSetTimeout = (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; };
  let retryShown = 0;
  const calls = { sendHello: 0, renderProfile: 0, hideLock: 0 };
  const next = buildNextDelay(S);
  const showRetry = () => { retryShown += 1; };
  const route = buildRoute(S, {
    nextLoginRetryDelay: next,
    showLoginRetry: showRetry,
    setTimeout: fakeSetTimeout,
    sendHello: () => { calls.sendHello += 1; },
    renderProfile: () => { calls.renderProfile += 1; },
    hideLoginLoading: () => { calls.hideLock += 1; },
  });
  for (let i = 0; i < 5; i++) route(guestWelcome());
  assert.deepStrictEqual(scheduled.map((s) => s.ms), [800, 1600, 3200, 6000, 12000]);
  assert.strictEqual(retryShown, 0, 'tombol belum muncul selama retry masih ada');
  assert.strictEqual(calls.sendHello, 0, 'retry hanya TERJADWAL, belum dieksekusi');
  // Callback retry pertama benar-benar memanggil sendHello saat jalan.
  scheduled[0].fn();
  assert.strictEqual(calls.sendHello, 1);
  // Welcome tamu ke-6: budget habis -> tombol Coba lagi muncul.
  route(guestWelcome());
  assert.strictEqual(retryShown, 1, 'sesudah budget habis, showLoginRetry dipanggil');
  assert.strictEqual(scheduled.length, 5, 'tidak ada retry ke-6 yang dijadwalkan');
});

test('welcome bawa akun: adopsi + render + hide lock + counter reset', () => {
  const S = { fbUser: {}, loggedIn: false, account: null, queue: [], _loginRetryCount: 5 };
  let retryShown = 0;
  const calls = { renderProfile: 0, hideLock: 0, sendHello: 0 };
  const next = buildNextDelay(S);
  const route = buildRoute(S, {
    nextLoginRetryDelay: next,
    showLoginRetry: () => { retryShown += 1; },
    applyAccountToLocal: () => false,
    renderProfile: () => { calls.renderProfile += 1; },
    hideLoginLoading: () => { calls.hideLock += 1; },
    sendHello: () => { calls.sendHello += 1; },
  });
  const m = accountWelcome();
  route(m);
  assert.strictEqual(S.loggedIn, true);
  assert.strictEqual(S.account, m.account, 'akun server diadopsi');
  assert.strictEqual(calls.renderProfile, 1, 'profil di-render dari akun');
  assert.strictEqual(calls.hideLock, 1, 'lock disembunyikan');
  assert.strictEqual(S._loginRetryCount, 0, 'counter di-reset saat akun termuat');
  assert.strictEqual(retryShown, 0, 'tidak ada tombol retry saat login sukses');
});

test('showLoginLoading reset counter tiap percobaan login baru', () => {
  const S = { loggedIn: false, account: null, _loginRetryCount: 5, _loginLoadingRearms: 2 };
  const { els, overlay } = loginOverlayEls();
  overlay._cls.add('hidden');
  const $ = (id) => els[id] || null;
  const scheduled = [];
  const fakeSetTimeout = (fn, ms) => { scheduled.push({ fn, ms }); return 1; };
  const hideRetry = buildHideRetry(els);
  const fn = new Function('S', '$', 'hideLoginRetry', 'clearTimeout', 'setTimeout', 'onLoginLoadingTimeout', 'LOGIN_LOADING_TIMEOUT_MS',
    extractSource('showLoginLoading', '') + '\nreturn showLoginLoading;');
  const show = fn(S, $, hideRetry, clearTimeout, fakeSetTimeout, () => {}, LOGIN_LOADING_TIMEOUT_MS);
  show();
  assert.strictEqual(S._loginRetryCount, 0, 'login baru = counter dari 0 lagi');
  assert.strictEqual(S._loginLoadingRearms, 0);
  assert.strictEqual(overlay.classList.contains('hidden'), false, 'lock tampil');
  assert.deepStrictEqual(scheduled.map((s) => s.ms), [10000]);
});

test('onLoginLoadingTimeout: retry berjalan -> re-arm (maks 3x); habis -> tombol; logout -> hide + toast', () => {
  const fn = new Function('S', 'setTimeout', 'showLoginRetry', 'hideLoginLoading', 'toast', 'LOGIN_RETRY_MAX', 'LOGIN_LOADING_TIMEOUT_MS',
    extractSource('onLoginLoadingTimeout', '') + '\nreturn onLoginLoadingTimeout;');
  // 1) Retry masih berjalan (count 2/5): re-arm, tombol belum muncul.
  let S = { fbUser: {}, loggedIn: false, _loginRetryCount: 2, _loginLoadingRearms: 0 };
  let scheduled = 0; let shown = 0; let hidden = 0; const toasts = [];
  let h = fn(S, () => { scheduled += 1; return 1; }, () => { shown += 1; },
    () => { hidden += 1; }, (t) => toasts.push(t), LOGIN_RETRY_MAX, LOGIN_LOADING_TIMEOUT_MS);
  h();
  assert.strictEqual(scheduled, 1, 'timer di-arm ulang selama retry berjalan');
  assert.strictEqual(S._loginLoadingRearms, 1);
  assert.strictEqual(shown, 0);
  // 2) Re-arm ke-3 sudah dipakai: tidak re-arm lagi -> tombol muncul.
  S = { fbUser: {}, loggedIn: false, _loginRetryCount: 2, _loginLoadingRearms: 3 };
  scheduled = 0; shown = 0;
  h = fn(S, () => { scheduled += 1; return 1; }, () => { shown += 1; },
    () => { hidden += 1; }, (t) => toasts.push(t), LOGIN_RETRY_MAX, LOGIN_LOADING_TIMEOUT_MS);
  h();
  assert.strictEqual(scheduled, 0, 're-arm dibatasi 3x, tidak selamanya');
  assert.strictEqual(shown, 1, 'tombol Coba lagi muncul');
  // 3) Budget habis (count 5/5): langsung tombol, tanpa re-arm.
  S = { fbUser: {}, loggedIn: false, _loginRetryCount: 5, _loginLoadingRearms: 0 };
  scheduled = 0; shown = 0;
  h = fn(S, () => { scheduled += 1; return 1; }, () => { shown += 1; },
    () => { hidden += 1; }, (t) => toasts.push(t), LOGIN_RETRY_MAX, LOGIN_LOADING_TIMEOUT_MS);
  h();
  assert.strictEqual(scheduled, 0);
  assert.strictEqual(shown, 1);
  // 4) Sudah logout (fbUser null): hide + toast, bukan tombol.
  S = { fbUser: null, loggedIn: false, _loginRetryCount: 0 };
  scheduled = 0; shown = 0; hidden = 0;
  h = fn(S, () => { scheduled += 1; return 1; }, () => { shown += 1; },
    () => { hidden += 1; }, (t) => toasts.push(t), LOGIN_RETRY_MAX, LOGIN_LOADING_TIMEOUT_MS);
  h();
  assert.strictEqual(hidden, 1);
  assert.strictEqual(shown, 0);
  assert.ok(toasts.some((t) => /Login gagal/.test(t)));
});

test('showLoginRetry/hideLoginRetry: tombol + teks berganti, hide mengembalikan', () => {
  const { els, overlay, text, sub, btn } = loginOverlayEls();
  overlay._cls.add('hidden');
  const show = buildShowRetry(els);
  const hide = buildHideRetry(els);
  show();
  assert.strictEqual(overlay.classList.contains('hidden'), false, 'overlay tampil');
  assert.strictEqual(btn.classList.contains('hidden'), false, 'tombol Coba lagi tampil');
  assert.strictEqual(text.textContent, 'Login belum berhasil');
  assert.match(sub.textContent, /coba lagi/);
  hide();
  assert.strictEqual(btn.classList.contains('hidden'), true, 'tombol disembunyikan lagi');
  assert.strictEqual(text.textContent, 'Memuat profil…');
  assert.strictEqual(sub.textContent, 'Mohon tunggu sebentar');
});

test('retryLogin: counter reset + lock loading lagi + re-hello', () => {
  const S = { _loginRetryCount: 5 };
  const calls = { hide: 0, show: 0, hello: 0 };
  const fn = new Function('S', 'hideLoginLoading', 'showLoginLoading', 'sendHello',
    extractSource('retryLogin', '') + '\nreturn retryLogin;');
  const retry = fn(S,
    () => { calls.hide += 1; },
    () => { calls.show += 1; },
    () => { calls.hello += 1; });
  retry();
  assert.strictEqual(S._loginRetryCount, 0, 'percobaan baru = counter dari 0');
  assert.deepStrictEqual(calls, { hide: 1, show: 1, hello: 1 });
});

test('getIdToken teruskan forceRefresh apa adanya', async () => {
  const seen = [];
  const S = { fbUser: { getIdToken: async (force) => { seen.push(force); return 'tok'; } } };
  const fn = new Function('S',
    // getIdToken is async — the extractor drops the `async` keyword,
    // so it is restored here (same for sendHello below).
    'async ' + extractSource('getIdToken', 'forceRefresh') + '\nreturn getIdToken;');
  const getIdToken = fn(S);
  assert.strictEqual(await getIdToken(true), 'tok');
  assert.strictEqual(await getIdToken(), 'tok');
  assert.deepStrictEqual(seen, [true, false]);
});

test('sendHello pakai token SEGAR (force refresh) saat fbUser ada; tanpa fbUser TIDAK kirim hello', async () => {
  const fn = new Function('S', 'currentNick', 'getAvatarId', 'getFrameId',
    'getSessionId', 'getIdToken', 'send',
    'async ' + extractSource('sendHello', 'nickOverride') + '\nreturn sendHello;');
  // Login: getIdToken dipanggil dengan true, payload membawa token.
  const seen = [];
  const S = {
    fbUser: {}, _helloPending: false, helloSent: false, nickname: '',
  };
  const sent = [];
  const hello = fn(S, () => 'Verif', () => 'g1', () => null,
    () => 'sess-1',
    async (force) => { seen.push(force); return 'tok-abc'; },
    (type, data) => { sent.push({ type, data }); });
  assert.strictEqual(await hello(), true);
  assert.deepStrictEqual(seen, [true], 'sendHello memaksa refresh token');
  assert.strictEqual(sent[0].type, 'hello');
  assert.strictEqual(sent[0].data.idToken, 'tok-abc');
  assert.strictEqual(sent[0].data.sessionId, 'sess-1');
  // Tanpa fbUser (login wajib Opsi A): hello TIDAK dikirim sama
  // sekali — hello tanpa token akan ditolak server di gate.
  seen.length = 0; sent.length = 0;
  const S2 = { fbUser: null, _helloPending: false, helloSent: false, nickname: '' };
  const hello2 = fn(S2, () => 'Tamu', () => 'g1', () => null,
    () => null, async () => { seen.push(1); return 'tok'; },
    (type, data) => { sent.push({ type, data }); });
  assert.strictEqual(await hello2(), false, 'tanpa fbUser, sendHello mengembalikan false');
  assert.deepStrictEqual(seen, [], 'tanpa fbUser, token tidak diminta');
  assert.strictEqual(sent.length, 0, 'tanpa fbUser, tidak ada hello yang terkirim');
  assert.strictEqual(S2.helloSent, false, 'helloSent tetap false');
});
