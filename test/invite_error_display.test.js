'use strict';
// Invite errors must be VISIBLE (2026-11-18, Sensei): the error router
// used to send every message matching /room|kode/i to the #join-error
// line under the Kode room box — so an invite rejection ("Arona sedang
// bermain di room lain") arriving while the leader sat in the lobby was
// never seen, and the stale line haunted the room list afterwards.
// Source-level checks (same pattern as logout_settings.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

test('app.js: room/kode errors go to join-error ONLY while the game menu is visible', () => {
  const src = read('public/app.js');
  const branch = src.slice(src.indexOf("} else if (/room|kode/i.test(m.message))"));
  // The guarded write: join-error is only written when the game menu
  // screen is visible (the write sits on the same line as the guard).
  assert.match(branch, /\$\('screen-gamemenu'\)\.classList\.contains\('hidden'\)\) j\.textContent = m\.message;/);
  assert.match(branch, /const j = \$\('join-error'\);/);
});

test('app.js: room/kode errors toast when the game menu is NOT visible', () => {
  const src = read('public/app.js');
  const branch = src.slice(src.indexOf("} else if (/room|kode/i.test(m.message))"));
  const end = branch.indexOf('case \'session_replaced\'');
  const block = branch.slice(0, end);
  // Off-menu fallback: the message must reach the user as a toast.
  assert.match(block, /else toast\(m\.message\);/);
  // The old unconditional write must be gone: no bare
  // "$('join-error').textContent = m.message;" outside the guarded branch.
  const bare = (src.match(/\}\s*else if \(\/room\|kode\/i\.test\(m\.message\)\) \$\('join-error'\)\.textContent = m\.message;/g) || []).length;
  assert.equal(bare, 0, 'unconditional join-error write must not exist');
});

test('app.js: openGameMenu clears any stale join-error', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function openGameMenu()'), src.indexOf('function openTestBot()'));
  assert.match(fn, /\$\('join-error'\)\.textContent = '';/);
});
