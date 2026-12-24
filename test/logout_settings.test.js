'use strict';
// Logout in Settings only (2026-11-08, Sensei): source-level checks
// that no logout button exists outside the Settings screen. The
// header chips are an account indicator that opens Me (login wajib
// Opsi A: a logged-out user never leaves the gate, so the chips
// never sign in); the only sign-out path is the Settings "Keluar"
// row behind a Yes/No confirm modal, and signing out returns to
// the login gate — never to a guest session.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

test('app.js: no toggleAuth remains — sign-in and sign-out are separate paths', () => {
  const src = read('public/app.js');
  assert.doesNotMatch(src, /toggleAuth/);
  assert.match(src, /function signInWithGoogle\(\)/);
  assert.match(src, /function confirmLogout\(\)/);
  assert.match(src, /function doSignOut\(\)/);
});

test('app.js: signInWithGoogle never signs out', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function signInWithGoogle'), src.indexOf('// Logout (Sensei 2026-11-08)'));
  assert.doesNotMatch(fn, /signOut/);
  assert.match(fn, /if \(S\.fbUser\) return;/);
});

test('app.js: renderAuthUI never shows a logout label', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function renderAuthUI'), src.indexOf('// One hello carrying nickname'));
  assert.doesNotMatch(fn, /Keluar/);
  // Login wajib (Opsi A): no landing login button anymore — the gate
  // is the only sign-in path. Settings row still shows when logged in.
  assert.doesNotMatch(fn, /btn-login/);
  assert.match(fn, /\$\('settings-logout-row'\)/);
  assert.match(fn, /row\.classList\.toggle\('hidden', !S\.fbUser\)/);
  // Header chips show the name (or 'Google'), never "Masuk" / "Keluar".
  assert.match(fn, /chip\.textContent = name \|\| 'Google';/);
  assert.doesNotMatch(fn, /'Masuk'/);
});

test('app.js: header chips open Me, never sign in or sign out', () => {
  const src = read('public/app.js');
  assert.doesNotMatch(src, /\$\('btn-login'\)/, 'landing login button wiring gone');
  const init = src.slice(src.indexOf("document.querySelectorAll('.hdr-account').forEach"));
  const wiring = init.slice(0, init.indexOf('});') + 3);
  assert.match(wiring, /b\.onclick = \(\) => showScreen\('screen-profile'\);/,
    'chips open Me unconditionally — a logged-out user never leaves the gate');
  assert.doesNotMatch(wiring, /signInWithGoogle/, 'chip wiring never signs in');
  assert.doesNotMatch(wiring, /signOut/, 'chip wiring never signs out');
});

test('app.js: Settings logout uses the shared confirm modal (Yes/No)', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function confirmLogout'), src.indexOf('function doSignOut'));
  assert.match(fn, /showModal\('Keluar dari akun\?'/);
  assert.match(fn, /label: 'Ya, keluar', cls: 'danger', onClick: doSignOut/);
  assert.match(fn, /label: 'Batal', cls: 'secondary', onClick: null/);
  assert.match(fn, /], 'confirm'\)/);
  assert.match(src, /\$\('btn-logout-settings'\)\.onclick = confirmLogout;/);
});

test('app.js: signOut only happens via Settings confirm or forced session-replaced', () => {
  const src = read('public/app.js');
  const signOuts = [...src.matchAll(/\.signOut\(\)/g)].length;
  assert.equal(signOuts, 2, 'exactly two signOut call sites expected');
  assert.match(src, /function doSignOut\(\) \{\s*\n\s*if \(typeof firebase/);
  assert.match(src, /function handleSessionReplaced\(\)/);
});

test('index.html: Settings carries the only logout button', () => {
  const html = read('public/index.html');
  assert.match(html, /id="settings-logout-row"/);
  assert.match(html, /id="btn-logout-settings" class="btn danger small">Keluar<\/button>/);
  // The row starts hidden (guests never see it; renderAuthUI reveals it).
  assert.match(html, /class="setting-row hidden" id="settings-logout-row"/);
  // Plain "Keluar" buttons are the lobby room exit plus the one
  // Settings logout — and only the Settings one is a sign-out.
  // (2026-11-11: btn-leave-truth was removed from the Truth game
  // screen, replaced by the "Keluar Game" + "Menyerah" pair, so the
  // truth exit no longer counts as a plain "Keluar" button.
  // btn-spectate-exit, the "Keluar" button inside the spectator badge,
  // only shows while spectating and exits the watch (unspectate) or
  // the game (leave_game) — never a sign-out.)
  // Identify by id, not by label.
  const plainKeluar = [...html.matchAll(/<button id="([^"]+)"[^>]*>Keluar<\/button>/g)]
    .map((m) => m[1]).sort();
  assert.deepEqual(plainKeluar, ['btn-leave-lobby', 'btn-logout-settings', 'btn-spectate-exit']);
  // The logout button lives inside the Settings screen, nowhere else.
  const settings = html.slice(html.indexOf('id="screen-settings"'), html.indexOf('id="screen-gamemenu"'));
  assert.match(settings, /id="btn-logout-settings"/);
  assert.doesNotMatch(settings, /id="btn-leave-lobby"/);
});

// Logout clears the local profile cache (Sensei 2026-11-08): after
// signing out, Me showed the old account (Harucha) because only the
// login path wiped the cache. The logout path must wipe it too —
// nickname, avatar, frame, bio, skins, owned lists, pending outbox
// AND local stats — then reset the in-memory account and re-render
// Me as a guest. The device session id + user preferences stay.
test('app.js: clearGuestProfileCache also wipes local stats (cua-stats)', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function clearGuestProfileCache'), src.indexOf('// Google sign-in (v39)'));
  assert.match(fn, /PENDING_PROFILE_KEY, STATS_KEY, 'cua-migrated'/);
});

test('app.js: clearGuestProfileCache never wipes the session id or user preferences', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function clearGuestProfileCache'), src.indexOf('// Google sign-in (v39)'));
  assert.doesNotMatch(fn, /SESSION_KEY/);
  assert.doesNotMatch(fn, /cua-session/);
  assert.doesNotMatch(fn, /cua-sound/);
  assert.doesNotMatch(fn, /DARK_KEY|cua-dark-mode/);
  assert.doesNotMatch(fn, /GFX_KEY|cua-gfx/);
});

test('app.js: logout wipes the local cache + resets the account + re-renders Me + shows the gate', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('firebase.auth().onAuthStateChanged'), src.indexOf('// Fresh ID token for the hello'));
  assert.match(fn, /if \(!user && wasLoggedIn\) \{/);
  assert.match(fn, /clearGuestProfileCache\(\);/);
  assert.match(fn, /S\.account = null;/);
  assert.match(fn, /S\.loggedIn = false;/);
  assert.match(fn, /S\.nickname = 'Tamu';/);
  assert.match(fn, /renderProfile\(\);/);
  assert.match(fn, /showLoginGate\(\);/, 'logout returns to the gate');
});

test('app.js: sign-out shows the gate + closes the socket + clears the session (no guest re-hello)', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('firebase.auth().onAuthStateChanged'), src.indexOf('// Fresh ID token for the hello'));
  assert.match(fn, /showLoginGate\(\);/);
  assert.match(fn, /clearSession\(\);/, 'saved session dropped so the next login starts fresh');
  assert.match(fn, /S\._logoutClose = true/, 'socket closed quietly (no reconnect toast)');
  assert.doesNotMatch(fn, /sendHello\(user \? undefined : 'Tamu'\)/,
    'no guest re-hello on sign-out anymore');
});

test('app.js: doSignOut only signs out — the cache wipe lives in onAuthStateChanged (a failed sign-out must not wipe data)', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function doSignOut'), src.indexOf('// Header chips (mobile header + desktop top nav)'));
  assert.match(fn, /firebase\.auth\(\)\.signOut\(\)/);
  assert.doesNotMatch(fn, /clearGuestProfileCache/);
});

// Logout → gate, deterministic (Sensei 2026-11-19): the gate must
// not depend on the auth listener alone — doSignOut shows it as
// soon as signOut resolves, and both paths share one idempotent
// cleanup (handleSignedOut).
test('app.js: handleSignedOut holds the full sign-out cleanup + gate', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function handleSignedOut'), src.indexOf('// Fresh ID token for the hello'));
  assert.match(fn, /clearGuestProfileCache\(\);/);
  assert.match(fn, /S\.account = null;/);
  assert.match(fn, /S\.loggedIn = false;/);
  assert.match(fn, /S\.nickname = 'Tamu';/);
  assert.match(fn, /renderProfile\(\);/);
  assert.match(fn, /clearSession\(\);/);
  assert.match(fn, /S\._logoutClose = true/);
  assert.match(fn, /showLoginGate\(\);/);
  // Idempotent: the socket close is guarded, the gate is the last step.
  assert.match(fn, /if \(S\.ws\) \{ S\._logoutClose = true/);
  assert.match(fn, /showLoginGate\(\);\n\}/);
});

test('app.js: auth listener delegates sign-out to handleSignedOut', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('firebase.auth().onAuthStateChanged'), src.indexOf('// Fresh ID token for the hello'));
  assert.match(fn, /if \(!user && wasLoggedIn\) \{\n\s*handleSignedOut\(\);\n\s*\}/);
});

test('app.js: doSignOut shows the gate on resolve, wipes nothing on failure', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function doSignOut'), src.indexOf('// Header chips (mobile header + desktop top nav)'));
  assert.match(fn, /firebase\.auth\(\)\.signOut\(\)/);
  assert.match(fn, /\.then\(\(\) => \{ handleSignedOut\(\); \}\)/);
  assert.match(fn, /\.catch\(\(\) => toast\('Gagal keluar — coba lagi ya'\)\)/);
  assert.doesNotMatch(fn, /clearGuestProfileCache/);
  assert.doesNotMatch(fn, /showLoginGate\(\);/, 'gate via handleSignedOut, not directly');
});

test('app.js: session-replaced also ends at the gate (no stranded logout path)', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function handleSessionReplaced'), src.indexOf('// ---------- Google login'));
  assert.match(fn, /onClick: \(\) => \{ showLoginGate\(\); renderAuthUI\(\); \}/);
});

test('app.js: showLoginGate still disarms the back guard (logout path)', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function showLoginGate'), src.indexOf('function enterHomeFromGate'));
  assert.match(fn, /backGuardReset\(\);/);
});
