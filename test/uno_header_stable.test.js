'use strict';
/**
 * UNO header stability tests (Sensei, 2026-11-07):
 * - The header must never change size because of its text. The playing
 *   duration ticked every second and, in the proportional Nunito font,
 *   made the header pill jitter a few px every second (and "Turn 9 →
 *   Turn 10" / "1:01:13" grew it further); the turn timer pill shrank
 *   visibly when the countdown went 10 → 9.
 * - The duration is removed from the header (still shown frozen in the
 *   results panel). The Turn pill is fixed-width (tabular figures,
 *   min-width 8ch — constant up to Turn 999) and the turn timer is a
 *   fixed 40px circle, so no header element ever resizes on mobile.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
const theme = fs.readFileSync(path.join(__dirname, '..', 'public', 'theme.css'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('UNO header shows only the turn number, no duration', () => {
  const m = html.match(/<div id="uno-play-meta" class="timer">([^<]*)<\/div>/);
  assert.ok(m, 'missing #uno-play-meta');
  assert.equal(m[1], 'Turn 1');
  // The header meta writer must not mention the duration any more.
  const start = appJs.indexOf('function updateUnoPlayMeta');
  assert.ok(start >= 0, 'missing updateUnoPlayMeta');
  const block = appJs.slice(start, start + 600);
  assert.doesNotMatch(block, /fmtPlayTime/);
  assert.doesNotMatch(block, /🕐|🔄/);
  assert.match(block, /el\.textContent = `Turn \$\{turn\}`/);
  // The ticker must reuse the same writer (it used to write its own
  // "mm:ss · Turn N" string, so the pill jumped between two widths).
  assert.doesNotMatch(appJs, /fmtPlayTime\(Date\.now\(\) - S\.unoMeta\.playStartedAt\)/);
});

test('duration is still shown frozen in the results panel', () => {
  // Removing it from the header must not remove it from results.
  assert.match(appJs, /Waktu bermain: <strong>\$\{fmtPlayTime\(durMs\)\}<\/strong>/);
});

test('Turn pill is fixed-width with tabular figures', () => {
  const m = css.match(/#uno-play-meta \{([^}]*)\}/);
  assert.ok(m, 'missing #uno-play-meta rule');
  assert.match(m[1], /font-variant-numeric:\s*tabular-nums/);
  assert.match(m[1], /min-width:\s*8ch/);
  assert.match(m[1], /text-align:\s*center/);
});

test('turn timer is a fixed circle', () => {
  const m = css.match(/#uno-timer \{([^}]*)\}/);
  assert.ok(m, 'missing #uno-timer rule');
  assert.match(m[1], /width:\s*40px/);
  assert.match(m[1], /height:\s*40px/);
  assert.match(m[1], /padding:\s*0/);
  assert.match(m[1], /display:\s*inline-flex/);
  assert.match(m[1], /align-items:\s*center/);
  assert.match(m[1], /justify-content:\s*center/);
  assert.match(m[1], /font-variant-numeric:\s*tabular-nums/);
});

test('desktop side panel keeps natural sizes and the Turn label', () => {
  // The desktop INFO GAME panel is a labelled column, so the fixed
  // mobile sizes are undone there — and the stale "Waktu · Turn"
  // label (the duration is gone) now reads just "Turn".
  assert.match(theme, /#screen-uno \.game-bar-right #uno-play-meta::before \{ content: "Turn"; \}/);
  const desk = theme.indexOf('@media (min-width: 1024px)');
  assert.ok(desk >= 0, 'missing desktop media query');
  const rule = theme.indexOf('#screen-uno .game-bar-right #uno-play-meta,', desk);
  assert.ok(rule > desk, 'missing desktop meta/timer rule');
  const block = theme.slice(rule, rule + 700);
  assert.match(block, /width:\s*auto/);
  assert.match(block, /height:\s*auto/);
  assert.match(block, /text-align:\s*left/);
});
