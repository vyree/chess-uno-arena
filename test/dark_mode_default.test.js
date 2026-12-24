'use strict';
// Default dark mode (Sensei, 2026-11-08): the game opens dark unless
// the player explicitly chose light. A device with no stored
// preference (fresh install / first open) gets dark; '1' stays dark;
// '0' stays light — an explicit light choice is never overridden.
// Client code is a browser script, so darkModeOn is extracted from
// app.js source and run against a fake localStorage (the repo's usual
// pattern for client code — see announce.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const appJs = read('public/app.js');

// Extract one top-level function from app.js source and return it
// as a callable (the function must not reference other app globals
// besides the constants passed in `prelude`).
function extractFn(name, params, prelude) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return new Function(`${prelude || ''}\n${m[0]};\nreturn ${name};`)();
}

// Build the fake localStorage as an inline object literal inside the
// evaluated scope (the test-file helpers are NOT visible to it).
function darkModeOnWith(stored) {
  const getItem = stored === 'throw'
    ? 'getItem() { throw new Error("denied"); }'
    : `getItem(k) { return k === 'cua-dark-mode' ? ${stored === null ? 'null' : JSON.stringify(stored)} : null; }`;
  const prelude = `const DARK_KEY = 'cua-dark-mode';\nconst localStorage = { ${getItem} };`;
  return extractFn('darkModeOn', '', prelude)();
}

test('dark mode: no stored preference -> dark (fresh device)', () => {
  assert.equal(darkModeOnWith(null), true);
});

test('dark mode: stored 1 -> dark', () => {
  assert.equal(darkModeOnWith('1'), true);
});

test('dark mode: stored 0 -> light (explicit choice is respected)', () => {
  assert.equal(darkModeOnWith('0'), false);
});

test('dark mode: localStorage unavailable (private mode) -> dark', () => {
  assert.equal(darkModeOnWith('throw'), true);
});

test('app.js: default is documented as dark, no stale light default', () => {
  assert.doesNotMatch(appJs, /Default stays light/);
  assert.match(appJs, /Default is dark/);
});

test('app.js: applyDarkMode still toggles body.dark + Settings checkbox', () => {
  const fn = appJs.slice(appJs.indexOf('function applyDarkMode'), appJs.indexOf('function setDarkMode'));
  assert.match(fn, /document\.body\.classList\.toggle\('dark', darkModeOn\(\)\)/);
  assert.match(fn, /\$\('set-dark'\)/);
  assert.match(fn, /t\.checked = darkModeOn\(\)/);
});
