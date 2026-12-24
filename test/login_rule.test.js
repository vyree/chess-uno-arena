'use strict';
// Aturan login (Sensei, 2026-11-08): cerminan aturan logout — habis
// login, progress akun (Coin/Level/statistik) harus langsung tampil
// tanpa refresh halaman (kadang butuh refresh berkali-kali sebelumnya).
// Dua celah yang diperbaiki:
//  (a) renderProfile() di handler welcome hanya dipanggil bila
//      applyAccountToLocal() return true (ada field kosmetik berubah).
//      Kini SELALU dipanggil bila welcome membawa akun.
//  (b) hello login kadang terkirim tanpa token (token gagal/lambat
//      sesaat) tanpa retry otomatis — welcome kembali sebagai tamu.
//      Kini hello diulang otomatis dengan backoff (800ms → 1,6s →
//      3,2s → 6s → 12s, maks 5x, tanpa loop); sesudah budget habis
//      muncul tombol "Coba lagi" — bukan diam jadi tamu (2026-11-09).
// Plus loading screen (Sensei): overlay yang MENGUNCI layar sesaat
// setelah login Google berhasil, sampai profil tampil. Kalau login
// GAGAL: pesan gagal tampil, loading ditutup, kembali ke halaman
// semula sebagai tamu — bisa coba lagi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

// ---------- aturan (a): render tanpa syarat ----------
test('login rule (a): welcome bawa akun → renderProfile() SELALU dipanggil', () => {
  const src = read('public/app.js');
  const w = src.indexOf("case 'welcome':");
  const ifIdx = src.indexOf('if (S.loggedIn && S.account) {', w);
  const endIdx = src.indexOf('hideLoginLoading();', ifIdx) + 'hideLoginLoading();'.length;
  assert.ok(ifIdx !== -1 && endIdx > ifIdx, 'cabang welcome bawa akun harus ada');
  const branch = src.slice(ifIdx, endIdx);
  // Gerbang lama (render hanya bila field kosmetik berubah) HARUS hilang.
  assert.doesNotMatch(branch, /if \(applyAccountToLocal\(S\.account\)\) \{/,
    'render tidak boleh lagi digerbang applyAccountToLocal');
  // applyAccountToLocal tetap jalan (sinkronisasi cache) + re-hello bila pindah.
  assert.match(branch, /const moved = applyAccountToLocal\(S\.account\);/);
  assert.match(branch, /if \(moved && S\.helloSent\) sendHello\(\);/);
  // renderProfile dipanggil tanpa syarat — dan SEBELUM re-hello.
  const renderIdx = branch.indexOf('renderProfile();');
  const helloIdx = branch.indexOf('if (moved && S.helloSent)');
  assert.ok(renderIdx !== -1 && helloIdx !== -1 && renderIdx < helloIdx,
    'renderProfile harus dipanggil tanpa syarat');
  // Loading lock dibuka begitu akun terload dan profil tampil.
  assert.match(branch, /S\._loginRetryCount = 0;/);
  assert.match(branch, /hideLoginLoading\(\);/);
});

// ---------- aturan (b): hello ulang terbatas ----------
test('login rule (b): welcome tamu padahal S.fbUser ada → hello ulang bawa token, terbatas', () => {
  const src = read('public/app.js');
  const w = src.indexOf("case 'welcome':");
  const elseIdx = src.indexOf('} else if (S.fbUser) {', w);
  assert.ok(elseIdx !== -1, 'cabang retry hello harus ada');
  const endIdx = src.indexOf("case 'maintenance':", elseIdx);
  const branch = src.slice(elseIdx, endIdx);
  // Terbatas: backoff 5x lewat nextLoginRetryDelay — tidak boleh loop;
  // sesudah budget habis, tombol "Coba lagi" (bukan diam jadi tamu).
  assert.match(src, /const LOGIN_RETRY_MAX = 5;/);
  assert.match(src, /const LOGIN_RETRY_DELAYS_MS = \[800, 1600, 3200, 6000, 12000\];/);
  assert.match(branch, /const delay = nextLoginRetryDelay\(\);/);
  assert.match(branch, /if \(delay === null\) showLoginRetry\(\);/);
  // Dijeda (backoff), dan hanya bila masih login (fbUser ada).
  assert.match(branch, /setTimeout/);
  assert.match(branch, /if \(S\.fbUser\) sendHello\(\);/);
  assert.match(branch, /nextLoginRetryDelay/);
});

// ---------- loading: tampil saat login, hilang saat logout ----------
test('onAuthStateChanged: login tampilkan loading lock, logout sembunyikan', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('firebase.auth().onAuthStateChanged'), src.indexOf('// Fresh ID token for the hello'));
  // Login (user baru + re-hello): kunci layar sampai akun terload.
  assert.match(fn, /if \(user\) showLoginLoading\(\);/);
  // Logout: jangan biarkan loading tertinggal + reset hitung retry.
  assert.match(fn, /S\._loginRetryCount = 0;/);
  assert.match(fn, /hideLoginLoading\(\);/);
  // Aturan logout (f28a930) tetap utuh: clear cache + reset + render tamu.
  assert.match(fn, /clearGuestProfileCache\(\);/);
  assert.match(fn, /S\.account = null;/);
  assert.match(fn, /S\.loggedIn = false;/);
  assert.match(fn, /S\.nickname = 'Tamu';/);
  assert.match(fn, /renderProfile\(\);/);
});

// ---------- loading: gagal/batal → pesan + kembali ke halaman semula ----------
test('signInWithGoogle: gagal/batal sembunyikan loading + toast gagal', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function signInWithGoogle'), src.indexOf('// Logout (Sensei 2026-11-08)'));
  // Semua jalur gagal/batal menutup loading (tidak ada layar terkunci).
  assert.match(fn, /hideLoginLoading\(\);/);
  // Pesan gagal tampil (kecuali batal tutup popup — tanpa toast).
  assert.match(fn, /toast\('Login gagal — coba lagi ya'\)/);
  assert.match(fn, /auth\/popup-closed-by-user/);
});

test('getRedirectResult: login redirect tampilkan loading, error sembunyikan', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('firebase.auth().getRedirectResult()'), src.indexOf('firebase.auth().onAuthStateChanged'));
  assert.match(fn, /if \(res && res\.user\) showLoginLoading\(\);/);
  assert.match(fn, /hideLoginLoading\(\);/);
  assert.match(fn, /toast\('Login gagal — coba lagi ya'\)/);
});

// ---------- fungsi loading: timeout + guard ----------
test('showLoginLoading/hideLoginLoading: timeout 10 detik + guard akun sudah terload', () => {
  const src = read('public/app.js');
  assert.match(src, /const LOGIN_LOADING_TIMEOUT_MS = 10000;/);
  assert.match(src, /const LOGIN_RETRY_DELAYS_MS = \[800, 1600, 3200, 6000, 12000\];/);
  const show = src.slice(src.indexOf('function showLoginLoading'), src.indexOf('function hideLoginLoading'));
  // Guard: jangan menutupi profil yang sudah terload.
  assert.match(show, /if \(S\.loggedIn && S\.account\) return;/);
  assert.match(show, /el\.classList\.remove\('hidden'\)/);
  // Login baru = counter retry dari 0 lagi (2026-11-09, Sensei).
  assert.match(show, /S\._loginRetryCount = 0;/);
  // Timeout lewat handler bernama (re-arm selama retry berjalan).
  assert.match(show, /setTimeout\(onLoginLoadingTimeout, LOGIN_LOADING_TIMEOUT_MS\)/);
  // Timeout: tutup lock + pesan gagal (jangan nyangkut selamanya) —
  // perilakunya tinggal di onLoginLoadingTimeout (di slice yang sama).
  assert.match(show, /hideLoginLoading\(\);/);
  assert.match(show, /toast\('Login gagal — coba lagi ya'\)/);
  // Budget habis -> tombol Coba lagi, bukan diam jadi tamu.
  assert.match(show, /showLoginRetry\(\);/);
  const hide = src.slice(src.indexOf('function hideLoginLoading'), src.indexOf('// Local profile cache, wiped on login'));
  assert.match(hide, /clearTimeout\(S\._loginLoadingTimer\)/);
  assert.match(hide, /el\.classList\.add\('hidden'\)/);
});

// ---------- overlay HTML + CSS: mengunci layar ----------
test('index.html: overlay login-loading ada (bukan spinner kecil)', () => {
  const html = read('public/index.html');
  assert.match(html, /id="login-loading" class="login-loading hidden"/);
  assert.match(html, /Memuat profil…/);
  assert.match(html, /Mohon tunggu sebentar/);
  assert.match(html, /login-loading-spinner/);
  // 2026-11-09 (Sensei): tombol retry manual bila backoff habis.
  assert.match(html, /id="login-retry"/);
  assert.match(html, /Coba lagi/);
});

test('style.css: overlay mengunci layar (fixed, inset 0, z-index 300)', () => {
  const css = read('public/style.css');
  const rule = css.slice(css.indexOf('.login-loading {'), css.indexOf('.login-loading-card'));
  assert.match(rule, /position: fixed/);
  assert.match(rule, /inset: 0/);
  assert.match(rule, /z-index: 300/);
  // Di atas semua modal/picker (110) — tidak ada yang bisa diklik di belakangnya.
  assert.match(css, /@keyframes loginSpin/);
  assert.match(css, /\.login-loading-spinner \{[^}]*animation: loginSpin/);
  assert.match(css, /\.login-loading-spinner \{[^}]*#ff5da2/);
});

// ---------- perilaku runtime (vm): show/hide/timeout ----------
function loadLoginLoading() {
  const src = read('public/app.js');
  const start = src.indexOf('const LOGIN_LOADING_TIMEOUT_MS');
  const end = src.indexOf('// Local profile cache, wiped on login');
  assert.ok(start !== -1 && end > start, 'blok fungsi loading harus ada');
  const code = src.slice(start, end);
  const classes = new Set(['hidden']);
  const textEl = { textContent: 'Memuat profil…' };
  const subEl = { textContent: 'Mohon tunggu sebentar' };
  const makeEl = () => ({
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    querySelector: (sel) => (sel === '.login-loading-text' ? textEl
      : sel === '.login-loading-sub' ? subEl : null),
  });
  // 2026-11-09: showLoginLoading/hideLoginLoading kini menyentuh
  // tombol retry (#login-retry) + teks overlay via querySelector —
  // sandbox harus menyediakannya (el terpisah per id).
  const el = makeEl();
  const btnClasses = new Set(['hidden']);
  const btn = {
    classList: {
      add: (c) => btnClasses.add(c),
      remove: (c) => btnClasses.delete(c),
      contains: (c) => btnClasses.has(c),
    },
  };
  const timers = new Map();
  let nextId = 1;
  const toasts = [];
  const sandbox = {
    S: {},
    $: (id) => (id === 'login-retry' ? btn : el),
    toast: (m) => toasts.push(m),
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { sandbox, classes, btnClasses, timers, toasts };
}

test('login loading (vm): tampil saat login, hilang saat hide, timer dibatalkan', () => {
  const { sandbox, classes, timers, toasts } = loadLoginLoading();
  assert.equal(classes.has('hidden'), true, 'awal: overlay tersembunyi');
  sandbox.showLoginLoading();
  assert.equal(classes.has('hidden'), false, 'show: overlay tampil (mengunci layar)');
  assert.equal(timers.size, 1, 'show: satu timer timeout dipasang');
  const [timer] = [...timers.values()];
  assert.equal(timer.ms, 10000, 'timeout 10 detik');
  // Hide sebelum timeout: timer dibatalkan, overlay hilang, tanpa toast.
  sandbox.hideLoginLoading();
  assert.equal(classes.has('hidden'), true, 'hide: overlay hilang');
  assert.equal(timers.size, 0, 'hide: timer dibatalkan (tidak akan toast belakangan)');
  assert.deepEqual(toasts, [], 'hide normal: tanpa toast gagal');
});

test('login loading (vm): timeout menyembunyikan + toast gagal (tidak nyangkut)', () => {
  const { sandbox, classes, timers, toasts } = loadLoginLoading();
  sandbox.showLoginLoading();
  assert.equal(classes.has('hidden'), false);
  const [timer] = [...timers.values()];
  timer.fn(); // simulasikan 10 detik berlalu tanpa welcome
  assert.equal(classes.has('hidden'), true, 'timeout: overlay hilang');
  assert.deepEqual(toasts, ['Login gagal — coba lagi ya'], 'timeout: pesan gagal tampil');
});

test('login loading (vm): tidak tampil bila akun sudah terload (guard)', () => {
  const { sandbox, classes, timers } = loadLoginLoading();
  sandbox.S.loggedIn = true;
  sandbox.S.account = { nickname: 'Noir' };
  sandbox.showLoginLoading();
  assert.equal(classes.has('hidden'), true, 'guard: overlay tidak tampil bila akun sudah ada');
  assert.equal(timers.size, 0, 'guard: tanpa timer');
});
