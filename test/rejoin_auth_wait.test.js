'use strict';
// 2026-11-10 (Sensei): the rejoin must wait for Firebase Auth to
// resolve before it goes out. On a cold refresh onopen can fire
// BEFORE onAuthStateChanged restores the session — S.fbUser is still
// null, the rejoin goes out without idToken, the server (correctly)
// rejects the uid seat, and the client falls back to a fresh identity
// while the old seat sits in grace — one duplicate per refresh
// (3 Kumakuns in Red Room, 10 Nov 06:00 WIB). waitForAuth resolves
// when auth first reports (user or null), or after its timeout — it
// never blocks the rejoin forever.
//
// Client code is a browser script, so waitForAuth is extracted from
// app.js source and run against a fake S (the repo's usual pattern
// for client code — see shop_locked_preview.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');

function extractSource(name) {
  const m = appJs.match(new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'));
  assert.ok(m, name + ' missing in app.js');
  return m[0];
}

// The extracted function closes over the module-level S; run it with
// a fake S in scope via new Function.
function loadWaitForAuth(fakeS) {
  const src = extractSource('waitForAuth');
  const fn = new Function('S', 'setTimeout', 'clearTimeout', 'Promise',
    src + '\nreturn waitForAuth;')(fakeS, setTimeout, clearTimeout, Promise);
  return fn;
}

test('rejoin_auth_wait: resolved langsung bila auth sudah settle', async () => {
  const S = { _authResolved: true, _authWaiters: null };
  const waitForAuth = loadWaitForAuth(S);
  const start = Date.now();
  await waitForAuth(3000);
  assert.ok(Date.now() - start < 200, 'tidak boleh menunggu bila auth sudah resolve');
});

test('rejoin_auth_wait: resolve setelah timeout bila auth tidak pernah settle', async () => {
  const S = { _authResolved: false, _authWaiters: null };
  const waitForAuth = loadWaitForAuth(S);
  const start = Date.now();
  await waitForAuth(80);
  const took = Date.now() - start;
  assert.ok(took >= 70 && took < 1000, 'harus resolve di sekitar timeout, bukan menggantung (took ' + took + 'ms)');
});

test('rejoin_auth_wait: waiter dibangunkan saat auth resolve (tanpa menunggu timeout)', async () => {
  const S = { _authResolved: false, _authWaiters: null };
  const waitForAuth = loadWaitForAuth(S);
  const start = Date.now();
  const p = waitForAuth(5000);
  // Simulate the onAuthStateChanged first fire flushing waiters.
  setTimeout(() => {
    S._authResolved = true;
    (S._authWaiters || []).splice(0).forEach((fn) => fn());
    S._authWaiters = null;
  }, 60);
  await p;
  assert.ok(Date.now() - start < 1000, 'waiter harus dibangunkan auth, bukan timeout 5 detik');
});
