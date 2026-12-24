'use strict';
// Dark-mode guard (Sensei, 2026-11-19): staging v108 verification
// found the theme flipping light -> dark by itself during the UNO
// flow. Code investigation proved there is NO in-app path that flips
// the theme without a real Settings-checkbox toggle:
// - setDarkMode is the ONLY writer of cua-dark-mode, called only
//   from #set-dark onchange + the boot default (ensureDarkPreference)
// - no prefers-color-scheme, no storage listener (before this fix),
//   no localStorage.clear, no server push, no duplicate #set-dark
// - clearGuestProfileCache explicitly preserves DARK_KEY (pinned in
//   logout_settings.test.js)
// The strongest remaining explanation is a cross-tab write: another
// tab of the same origin changed the preference, and this tab only
// surfaced it on the next reload (after the "Login gagal" reload),
// because nothing listened for storage events. This file pins the
// guards: single writer, boot default persisted explicitly, live
// cross-tab sync + logging, and the lobby contrast fixes that rode
// along (stepper pill, leader-settings rows, bot-fill wrap).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const appJs = read('public/app.js');
const theme = read('public/theme.css');
const style = read('public/style.css');

test('theme: setDarkMode is the ONLY writer of cua-dark-mode', () => {
  const writes = appJs.match(/localStorage\.setItem\(DARK_KEY/g) || [];
  assert.equal(writes.length, 1, 'exactly one setItem(DARK_KEY — inside setDarkMode');
  const fn = appJs.slice(appJs.indexOf('function setDarkMode'), appJs.indexOf('function ensureDarkPreference'));
  assert.match(fn, /localStorage\.setItem\(DARK_KEY, on \? '1' : '0'\)/);
});

test('theme: setDarkMode has exactly two callers (Settings switch + boot default)', () => {
  const calls = appJs.match(/setDarkMode\(/g) || [];
  // Definition + onchange + ensureDarkPreference.
  assert.equal(calls.length, 3, 'def + 2 call sites, no other writer path');
  assert.match(appJs, /\$\('set-dark'\)\.onchange = \(e\) => setDarkMode\(e\.target\.checked\);/);
  const ensure = appJs.slice(appJs.indexOf('function ensureDarkPreference'), appJs.indexOf('// Local skins'));
  assert.match(ensure, /setDarkMode\(true\)/);
});

test('theme: boot default only persists when no key is stored', () => {
  const ensure = appJs.slice(appJs.indexOf('function ensureDarkPreference'), appJs.indexOf('// Local skins'));
  assert.match(ensure, /localStorage\.getItem\(DARK_KEY\) === null/);
  assert.ok(ensure.indexOf('getItem(DARK_KEY) === null') < ensure.indexOf('setDarkMode(true)'),
    'write happens only inside the null check');
  // The boot wiring calls it before the first applyDarkMode.
  const bootStart = appJs.indexOf('prefillLocalNick();');
  const boot = appJs.slice(bootStart, appJs.indexOf('applyUnoBack();', bootStart));
  assert.ok(boot.indexOf('ensureDarkPreference();') >= 0, 'boot calls ensureDarkPreference');
  assert.ok(boot.indexOf('ensureDarkPreference();') < boot.indexOf('applyDarkMode();'),
    'default persisted before the first theme apply');
});

test('theme: every change is logged to the client ring buffer', () => {
  const fn = appJs.slice(appJs.indexOf('function setDarkMode'), appJs.indexOf('function ensureDarkPreference'));
  assert.match(fn, /clientLog\('theme', 'dark mode ' \+ \(on \? 'on' : 'off'\)\)/);
});

test('theme: cross-tab sync via storage listener (reads only, DARK_KEY only)', () => {
  assert.match(appJs, /window\.addEventListener\('storage', \(e\) => \{/);
  const fn = appJs.slice(appJs.indexOf("window.addEventListener('storage'"), appJs.indexOf('// Klik di luar popup'));
  assert.match(fn, /if \(e\.key !== DARK_KEY\) return;/);
  assert.match(fn, /clientLog\('theme', 'synced from another tab/);
  assert.match(fn, /applyDarkMode\(\);/);
  assert.doesNotMatch(fn, /setDarkMode\(/, 'listener never writes — it only re-applies');
});

test('theme: no OS/media-query theme source, no storage wipe', () => {
  assert.doesNotMatch(appJs, /prefers-color-scheme/);
  // matchMedia exists but only for reduced-motion (one-time reads,
  // no listeners) — it can never flip the theme.
  const queries = [...appJs.matchAll(/matchMedia\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(queries.length > 0, 'matchMedia calls found');
  for (const q of queries) assert.equal(q, '(prefers-reduced-motion: reduce)');
  assert.doesNotMatch(appJs, /localStorage\.clear\(\)/);
  assert.doesNotMatch(appJs, /localStorage\.removeItem\(DARK_KEY\)/);
});

test('theme: only applyDarkMode toggles body.dark', () => {
  const toggles = appJs.match(/classList\.toggle\('dark'/g) || [];
  assert.equal(toggles.length, 1, 'one body.dark toggle — inside applyDarkMode');
  assert.doesNotMatch(appJs, /classList\.(add|remove)\('dark'/);
});

test('contrast: stepper pill + leader-settings rows go dark in dark mode', () => {
  // --color-bg (#f4f1fd) is never redefined for dark, so near-white
  // text sat on a light pill (~1.2:1). Same #2e2e3d surface as the
  // UNO bubbles (11.41:1 with ink) — the repo's BUG #9 pattern.
  assert.match(theme, /body\.dark \.stepper \{ background: #2e2e3d; \}/);
  assert.match(theme, /body\.dark \.lobby-card \.extreme-row,\s*\nbody\.dark \.lobby-card \.ludo-color-row,\s*\nbody\.dark \.lobby-card \.truth-rules \{ background: #2e2e3d; \}/);
});

test('contrast: stepper value has an explicit theme color', () => {
  assert.match(style, /\.stepper-value \{[^}]*color: var\(--ink\);/);
});

test('layout: lobby settings rows are full-width (label left, control right)', () => {
  // The bot-fill label wrapped its checkbox awkwardly; the lobby
  // rows are now real settings rows. The menu keeps the inline chip.
  assert.match(style, /\.lobby-card \.extreme-toggle \{ display: flex; justify-content: space-between; gap: 8px; \}/);
  assert.match(style, /\.lobby-card \.extreme-toggle input, \.lobby-card \.extreme-toggle select \{ flex-shrink: 0; \}/);
  assert.match(style, /\.extreme-toggle \{ display: inline-flex;/);
});

test('theme: lobby panel follows the theme (nit 4 guard)', () => {
  // The v108 report claimed the lobby panel looked dark in both
  // themes; the CSS audit found no hardcoded dark surface — .card
  // follows var(--card) (white light / #24242f dark). The sighting
  // is explained by the self-toggle bug itself (dark was ON during
  // the Ludo/Catur/Truth checks). Pin the themed background.
  assert.match(theme, /\.card \{\s*\n  background: var\(--card\);/);
  assert.match(theme, /\.chat-panel \{\s*\n(?:[^}]*\n)*?  background: rgba\(255, 255, 255, 0\.92\);/);
});
