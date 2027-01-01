'use strict';
/**
 * UNO lobby 3x3 grid tests (Sensei, 2026-11-08):
 * - UNO lobby (max 8 players) shows a 3x3 grid with BIG avatars
 *   (72px, up from 40px on phones), so each player is clearly
 *   visible on phones.
 * - Ludo keeps its 2x2 grid, Chess keeps its 1-row x 2-column grid,
 *   Truth keeps the 4-column lobby grid with the small avatars.
 * - Empty seats pad the UNO grid up to the per-game play seats
 *   (m.seats = 8) so free seats are visible and cells never shift
 *   when players join or leave. The grid has 9 positions but the
 *   play seats are 8 — a full room shows 8 filled cells, never a
 *   misleading empty seat.
 * - Ready, leader/kick and bot slots are untouched; the in-game UNO
 *   UI (cards, turns) is untouched.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('uno lobby is a 3x3 grid with big avatars', () => {
  const grid = css.match(/#lobby-players\.lobby-grid-3x3 \{([^}]*)\}/);
  assert.ok(grid, 'missing #lobby-players.lobby-grid-3x3 rule');
  assert.match(grid[1], /grid-template-columns:\s*repeat\(3,\s*1fr\)/);
  const li = css.match(/#lobby-players\.lobby-grid-3x3 li \{([^}]*)\}/);
  assert.ok(li, 'missing uno lobby cell rule');
  assert.match(li[1], /aspect-ratio:\s*auto/);
  assert.match(li[1], /min-height:\s*124px/);
  const av = css.match(/#lobby-players\.lobby-grid-3x3 \.avatar-wrap \{([^}]*)\}/);
  assert.ok(av, 'missing uno lobby avatar size');
  assert.match(av[1], /width:\s*72px/);
  assert.match(av[1], /height:\s*72px/);
  const init = css.match(/#lobby-players\.lobby-grid-3x3 \.avatar-initials \{([^}]*)\}/);
  assert.ok(init, 'missing uno lobby initials size');
  assert.match(init[1], /font-size:\s*32px/);
  const emoji = css.match(/#lobby-players\.lobby-grid-3x3 \.avatar-emoji \{([^}]*)\}/);
  assert.ok(emoji, 'missing uno lobby emoji size');
  assert.match(emoji[1], /font-size:\s*40px/);
  const name = css.match(/#lobby-players\.lobby-grid-3x3 \.player-name \{([^}]*)\}/);
  assert.ok(name, 'missing uno lobby name size');
  assert.match(name[1], /font-size:\s*12px/);
});

test('uno lobby pads empty seats up to the play seats (8), not 9', () => {
  const circle = css.match(/#lobby-players \.lobby-empty-circle \{([^}]*)\}/);
  assert.ok(circle, 'missing empty seat circle rule');
  assert.match(circle[1], /border:\s*2px dashed/);
  // onLobby pads with empty seats only for UNO, up to the per-game
  // play seats (m.seats = 8).
  // Rocket shares the same 8-seat padding branch.
  assert.match(appJs, /if \(m\.game === 'uno' \|\| m\.game === 'rocket'\) \{\s*const seats = m\.seats \|\| 8;/);
  assert.match(appJs, /li\.className = 'lobby-player-card lobby-empty'/);
  assert.match(appJs, /Menunggu pemain…/);
});

test('uno + rocket lobbies get the 3x3 grid; ludo 2x2, chess 1x2, truth unchanged', () => {
  // The base grid stays 4 columns for Truth.
  const base = css.match(/#lobby-players \{([^}]*)\}/);
  assert.ok(base, 'missing #lobby-players rule');
  assert.match(base[1], /grid-template-columns:\s*repeat\(4,\s*1fr\)/);
  // The 3x3 class is toggled on the lobby list for UNO + Rocket (8 seats each).
  // Rocket (2026-12-27) shares the 8-seat 3x3 lobby grid with UNO.
  assert.match(appJs, /ul\.classList\.toggle\('lobby-grid-3x3', m\.game === 'uno' \|\| m\.game === 'rocket'\)/);
  // The Ludo 2x2 and Chess 1x2 toggles are untouched.
  assert.match(appJs, /ul\.classList\.toggle\('lobby-grid-2x2', m\.game === 'ludo'\)/);
  assert.match(appJs, /ul\.classList\.toggle\('lobby-grid-1x2', m\.game === 'chess'\)/);
  assert.match(appJs, /if \(m\.game === 'ludo'\) \{\s*const seats = m\.seats \|\| 4;/);
  assert.match(appJs, /if \(m\.game === 'chess'\) \{\s*const seats = m\.seats \|\| 2;/);
  // The lobby render itself is untouched: same slot, same badges.
  assert.match(appJs, /playerSlotHTML\(p, \{\s*size: 'lg',\s*noTitle: true,/);
});
