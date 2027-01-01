'use strict';
// Login wajib (Opsi A, Sensei 2026-11-19): popup nudge login 1x/24h
// DIHAPUS — gate login itu sendiri adalah ajakan loginnya, jadi
// tidak ada lagi yang perlu di-nudge. File ini dipertahankan
// (namanya ada di package.json) dan menegaskan PENGHAPUSAN-nya,
// plus bahwa alur login/loading/logout yang tersisa tetap utuh.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const appJs = read('public/app.js');

test('login popup: SELURUH kode nudge dihapus dari app.js', () => {
  assert.ok(!appJs.includes('maybeShowLoginPopup'), 'maybeShowLoginPopup hilang');
  assert.ok(!appJs.includes('loginPopupDue'), 'loginPopupDue hilang');
  assert.ok(!appJs.includes('LOGIN_POPUP_KEY'), 'LOGIN_POPUP_KEY hilang');
  assert.ok(!appJs.includes('LOGIN_POPUP_INTERVAL_MS'), 'LOGIN_POPUP_INTERVAL_MS hilang');
  assert.ok(!appJs.includes('cua-login-popup-last'), 'stamp localStorage popup hilang');
  assert.ok(!appJs.includes('Simpan progresmu!'), 'judul popup hilang');
  assert.ok(!appJs.includes('Masuk sebagai Tamu'), 'opsi tamu hilang');
  assert.ok(!appJs.includes('_loginPopupChecked'), 'flag sekali-per-load hilang');
});

test('login popup: tidak ada hook nudge di onAuthStateChanged', () => {
  const fn = appJs.slice(
    appJs.indexOf('firebase.auth().onAuthStateChanged'),
    appJs.indexOf('// Fresh ID token for the hello'));
  assert.ok(fn.length > 0, 'blok onAuthStateChanged ditemukan');
  assert.ok(!fn.includes('maybeShowLoginPopup'), 'tidak ada pemanggilan nudge di auth callback');
  // Gate yang menggantikannya: resolusi auth pertama memutuskan state gate.
  assert.match(fn, /setGateState\(user \? 'connecting' : 'login'\)/,
    'auth callback memutuskan state gate, bukan menampilkan nudge');
});

// ---------- aturan login + logout tetap utuh ----------
test('login popup: alur login/loading/logout tetap utuh sesudah penghapusan', () => {
  // signInWithGoogle utuh (popup dulu, fallback redirect).
  assert.match(appJs, /function signInWithGoogle\(\) \{/);
  assert.match(appJs, /firebase\.auth\(\)\.signInWithPopup\(provider\)/);
  // Loading lock utuh.
  assert.match(appJs, /const LOGIN_LOADING_TIMEOUT_MS = 10000;/);
  // Aturan logout utuh (clear cache + reset + render + gate).
  const fn = appJs.slice(
    appJs.indexOf('firebase.auth().onAuthStateChanged'),
    appJs.indexOf('// Fresh ID token for the hello'));
  assert.match(fn, /clearGuestProfileCache\(\);/);
  assert.match(fn, /S\.account = null;/);
  assert.match(fn, /S\.loggedIn = false;/);
  assert.match(fn, /S\.nickname = 'Tamu';/);
  assert.match(fn, /showLoginGate\(\);/, 'logout kembali ke gate, bukan jadi tamu');
});
