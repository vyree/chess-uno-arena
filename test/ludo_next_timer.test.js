'use strict';
/**
 * Ludo Next button countdown badge tests (Sensei, 2026-11-07):
 * - The 3s auto-press timer used to be written into the button label
 *   ("Next → (3)"), which stretched the button wider every second.
 * - The number now lives in a small badge pinned to the button's
 *   top-right corner, so the label ("Next →") and the button size
 *   never change while the timer runs.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('Next button carries a hidden timer badge, label stays plain', () => {
  const m = html.match(/<button id="btn-ludo-next"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(m, 'missing #btn-ludo-next');
  assert.match(m[1], /Next →/);
  assert.match(m[1], /<span id="ludo-next-timer" class="next-timer-badge hidden"><\/span>/);
  assert.doesNotMatch(m[1], /\(\d\)/, 'countdown must not be in the label');
});

test('timer badge is absolutely positioned on the button corner', () => {
  const btn = css.match(/#btn-ludo-next \{([^}]*)\}/);
  assert.ok(btn, 'missing #btn-ludo-next rule');
  assert.match(btn[1], /position:\s*relative/);
  const badge = css.match(/\.next-timer-badge \{([^}]*)\}/);
  assert.ok(badge, 'missing .next-timer-badge rule');
  assert.match(badge[1], /position:\s*absolute/);
  assert.match(badge[1], /top:\s*-8px/);
  assert.match(badge[1], /right:\s*-8px/);
  assert.match(badge[1], /pointer-events:\s*none/);
});

test('countdown updates the badge, never the button label', () => {
  // No innerHTML write may touch the Next button label any more.
  assert.doesNotMatch(appJs, /btn-ludo-next[^;]*innerHTML/);
  assert.doesNotMatch(appJs, /innerHTML = [`'"]Next/);
  assert.doesNotMatch(appJs, /Next &rarr; \(\$\{ludoNextCountdown\}\)/);
  // A badge helper exists and the timer uses it.
  assert.match(appJs, /function ludoNextBadge\(n\)/);
  assert.match(appJs, /ludoNextBadge\(ludoNextCountdown\)/);
  assert.match(appJs, /ludoNextBadge\(null\)/);
});

test('badge helper shows the number and hides on clear', () => {
  const start = appJs.indexOf('function ludoNextBadge');
  assert.ok(start >= 0, 'missing ludoNextBadge');
  const block = appJs.slice(start, start + 500);
  assert.match(block, /\$\('ludo-next-timer'\)/);
  assert.match(block, /badge\.textContent = String\(n\)/);
  assert.match(block, /badge\.classList\.remove\('hidden'\)/);
  assert.match(block, /badge\.classList\.add\('hidden'\)/);
});
