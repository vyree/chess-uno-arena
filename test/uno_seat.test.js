'use strict';
/**
 * UNO seat style tests (Sensei, 2026-11-07):
 * - UNO table seats have NO white card: the #uno-ring override strips
 *   the .seat-chip background/box/shadow, scoped to #uno-ring only
 * - Truth keeps its white seat card (the shared .seat-chip is untouched)
 * - UNO avatar is ~20% larger than the shared sm slot (34px -> 41px)
 * - UNO ring is pulled in (36%) so the taller chips stay in the arena
 * - UNO seat (Sensei, 2026-11-08): NO title badge; name + card count on
 *   ONE line ("Neko (6)"), count in the theme text color (.slot-count)
 * - Truth seats are untouched: star points stay a separate .cnt row
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('UNO seats: box-free override scoped to #uno-ring', () => {
  const m = css.match(/#uno-ring \.seat-chip \{([^}]*)\}/);
  assert.ok(m, 'missing #uno-ring .seat-chip override');
  const body = m[1];
  assert.match(body, /background:\s*transparent/);
  assert.match(body, /box-shadow:\s*none/);
  assert.match(body, /padding:\s*0/);
  assert.match(body, /max-width:\s*none/);
});

test('shared seat card kept for Truth', () => {
  // The base .seat-chip still carries a background (Truth reuses it).
  assert.match(css, /\.seat-chip \{[^}]*background:/);
  assert.match(css, /#truth-ring \.seat-chip\.turn/);
});

test('UNO avatar ~20% larger than shared sm slot', () => {
  const sm = css.match(/\.slot-sm \.avatar-wrap \{[^}]*width:\s*(\d+)px/);
  assert.ok(sm, 'missing .slot-sm size');
  const uno = css.match(/#uno-ring \.slot-sm \.avatar-wrap \{[^}]*width:\s*(\d+)px/);
  assert.ok(uno, 'missing UNO avatar size override');
  const base = Number(sm[1]);
  const grown = Number(uno[1]);
  assert.ok(grown > base * 1.15 && grown < base * 1.25,
    `UNO avatar ${grown}px should be ~20% larger than shared ${base}px`);
});

test('UNO ring pulled in for taller box-free chips', () => {
  assert.match(appJs, /chip\.style\.top = \(50 \+ 36 \* Math\.sin\(ang\)\)/);
});

test('UNO seat: no title badge, name + card count on one line', () => {
  const start = appJs.indexOf('function renderUnoRing');
  assert.ok(start >= 0, 'missing renderUnoRing');
  const end = appJs.indexOf('\nfunction ', start + 1);
  const fn = appJs.slice(start, end === -1 ? undefined : end);
  // Title badge hidden (same noTitle pattern as lobby seats).
  assert.match(fn, /playerSlotHTML\(p, \{[^}]*noTitle: true/);
  // Count rides inside the name line, not as a separate row.
  assert.match(fn, /nameSuffix: ' <span class="slot-count">\(' \+ count \+ '\)<\/span>'/);
  // No separate .cnt element is created in the UNO ring any more.
  assert.doesNotMatch(fn, /cnt\.className = 'cnt'/);
  assert.doesNotMatch(fn, /chip\.appendChild\(cnt\)/);
  // The UNO! badge (1 card left) and FINIS badge are untouched.
  assert.match(fn, /className = 'uno-badge'/);
  assert.match(fn, /FINIS #\$\{fin\.rank\}/);
});

test('.slot-count uses the theme text color, never the name color', () => {
  const m = css.match(/\.slot-count \{([^}]*)\}/);
  assert.ok(m, 'missing .slot-count rule');
  assert.match(m[1], /color:\s*var\(--ink\)/);
});

test('--ink flips white in dark mode / ink in light mode', () => {
  const theme = fs.readFileSync(path.join(__dirname, '..', 'public', 'theme.css'), 'utf8');
  assert.match(theme, /:root \{[^}]*--ink: #2b2b33;/);
  assert.match(theme, /body\.dark \{[^}]*--ink: #f0ede6;/);
});

test('Truth seats unchanged: star points as a separate .cnt row', () => {
  const start = appJs.indexOf('function renderTruthWheel');
  assert.ok(start >= 0, 'missing renderTruthWheel');
  const end = appJs.indexOf('\nfunction ', start + 1);
  const fn = appJs.slice(start, end === -1 ? undefined : end);
  assert.match(fn, /\.className = 'cnt'/);
  assert.match(fn, /textContent = `⭐ \$\{pointsOf\(p\.id\)\}`/);
  assert.doesNotMatch(fn, /noTitle/);
  assert.doesNotMatch(fn, /slot-count/);
});
