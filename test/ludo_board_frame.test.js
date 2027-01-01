'use strict';
/**
 * Ludo board frame + mobile fit tests (Sensei, 2026-11-07):
 * - The board wears a solid ink frame (Minimalista #2b2b33, 10px
 *   thick, 28px round — 2026-11-07 correction: thicker + rounder
 *   so the frame matches the big corner avatars); the bg + AFK
 *   overlay use the inner radius (28px - 10px = 18px)
 * - The board fits the phone screen: the wrap is 91% of the stage
 *   with 4.5% side margins (2026-11-07: bigger board, thin margins —
 *   was 86% + 7%). The avatars are 16.2cqw with centres shifted 4cqw
 *   inward, so they hang only 4.1cqw off each edge: 91% x (1 + 2 x
 *   4.1%) = 98.5% of the stage, inside the 4.5% margins; the stage
 *   may shrink below its content
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
const theme = fs.readFileSync(path.join(__dirname, '..', 'public', 'theme.css'), 'utf8');

test('Ludo board wears an ink frame', () => {
  const m = css.match(/\.ludo-board \{([^}]*)\}/);
  assert.ok(m, 'missing .ludo-board rule');
  assert.match(m[1], /border:\s*10px solid #2b2b33/);
  assert.match(m[1], /border-radius:\s*28px/);
});

test('Ludo board bg and AFK overlay use the inner radius', () => {
  // Frame is 10px on a 28px outer radius, so the inner edge is 18px.
  const bg = css.match(/\.ludo-board-bg \{([^}]*)\}/);
  assert.ok(bg, 'missing .ludo-board-bg rule');
  assert.match(bg[1], /border-radius:\s*18px/);
  const afk = css.match(/\.ludo-afk-overlay \{([^}]*)\}/);
  assert.ok(afk, 'missing .ludo-afk-overlay rule');
  assert.match(afk[1], /border-radius:\s*18px/);
});

test('Ludo wrap leaves room for its side margins on phones', () => {
  // Mobile wrap width must be 91% with 4.5% side margins (= 100%):
  // the avatars are 16.2cqw with centres shifted 4cqw inward, so they
  // hang only 4.1cqw off each edge — 91% x (1 + 2 x 4.1%) = 98.5% of
  // the stage, inside the 4.5% margins with room to spare. With the
  // old 100% width + 7% margins the wrap measured 114% of the stage
  // and the board's right edge ran off the viewport.
  const m = theme.match(/#screen-ludo:not\(\.hidden\) \.ludo-wrap \{([^}]*)\}/);
  assert.ok(m, 'missing #screen-ludo .ludo-wrap width rule');
  assert.match(m[1], /width:\s*min\(480px,\s*91%,\s*52dvh\)/);
  // Desktop keeps its own wider rule (inside min-width:1024px).
  const desk = theme.indexOf('@media (min-width: 1024px)');
  assert.ok(desk >= 0, 'missing desktop media query');
  const deskRule = theme.indexOf('.ludo-wrap { width: min(560px, 100%, 60dvh); }', desk);
  assert.ok(deskRule > desk, 'desktop .ludo-wrap width rule changed');
});

test('Ludo stage may shrink below its content on phones', () => {
  // The stage is a flex item; without min-width:0 its min-content can
  // force it wider than the screen. Desktop already has min-width:0.
  const mq = css.indexOf('@media (max-width: 1023px)');
  assert.ok(mq >= 0, 'missing max-width:1023px media query');
  const rule = css.indexOf('.ludo-stage { order: -1; min-width: 0; }', mq);
  assert.ok(rule > mq, 'missing mobile .ludo-stage min-width:0');
});
