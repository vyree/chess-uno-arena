'use strict';
/**
 * Chess lobby 1x2 grid tests (Sensei, 2026-11-08):
 * - Chess lobby (max 2 players) shows a 1-row x 2-column "versus"
 *   grid with BIG avatars (88px, up from 40px on phones), so each
 *   player is clearly visible on phones.
 * - Each occupied slot shows its color under the name — seat 0 =
 *   Putih (White), seat 1 = Hitam (Black), derived from p.seat
 *   (server chessColor) — so the first-move color is obvious before
 *   the game starts.
 * - Ludo keeps its 2x2 grid; UNO and Truth keep the 4-column lobby
 *   grid with the small avatars.
 * - Empty seats pad the Chess grid to a full row so the free seat is
 *   visible and cells never shift when the second player joins.
 * - Ready, leader/kick and bot slots are untouched.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('chess lobby is a 1-row x 2-column grid with big avatars', () => {
  const grid = css.match(/#lobby-players\.lobby-grid-1x2 \{([^}]*)\}/);
  assert.ok(grid, 'missing #lobby-players.lobby-grid-1x2 rule');
  assert.match(grid[1], /grid-template-columns:\s*repeat\(2,\s*1fr\)/);
  const li = css.match(/#lobby-players\.lobby-grid-1x2 li \{([^}]*)\}/);
  assert.ok(li, 'missing chess lobby cell rule');
  assert.match(li[1], /aspect-ratio:\s*auto/);
  assert.match(li[1], /min-height:\s*160px/);
  const av = css.match(/#lobby-players\.lobby-grid-1x2 \.avatar-wrap \{([^}]*)\}/);
  assert.ok(av, 'missing chess lobby avatar size');
  assert.match(av[1], /width:\s*88px/);
  assert.match(av[1], /height:\s*88px/);
  const init = css.match(/#lobby-players\.lobby-grid-1x2 \.avatar-initials \{([^}]*)\}/);
  assert.ok(init, 'missing chess lobby initials size');
  assert.match(init[1], /font-size:\s*40px/);
  const emoji = css.match(/#lobby-players\.lobby-grid-1x2 \.avatar-emoji \{([^}]*)\}/);
  assert.ok(emoji, 'missing chess lobby emoji size');
  assert.match(emoji[1], /font-size:\s*48px/);
  const name = css.match(/#lobby-players\.lobby-grid-1x2 \.player-name \{([^}]*)\}/);
  assert.ok(name, 'missing chess lobby name size');
  assert.match(name[1], /font-size:\s*14px/);
  const sub = css.match(/#lobby-players\.lobby-grid-1x2 \.player-sub \{([^}]*)\}/);
  assert.ok(sub, 'missing chess lobby color sub-line rule');
  assert.match(sub[1], /font-size:\s*12px/);
  const dotW = css.match(/#lobby-players \.chess-dot\.w \{([^}]*)\}/);
  assert.ok(dotW, 'missing white chess dot rule');
  assert.match(dotW[1], /background:\s*#fff/);
  const dotB = css.match(/#lobby-players \.chess-dot\.b \{([^}]*)\}/);
  assert.ok(dotB, 'missing black chess dot rule');
  assert.match(dotB[1], /background:\s*#1a1a1a/);
});

test('chess lobby shows Putih/Hitam from the seat and pads the empty seat', () => {
  // The color sub is derived from p.seat (seat 0 = White, seat 1 =
  // Black — the server's chessColor), only in the Chess lobby.
  assert.match(appJs, /const chessColorSub = m\.game === 'chess' && typeof p\.seat === 'number'/);
  assert.match(appJs, /<span class="chess-dot w"><\/span> Putih/);
  assert.match(appJs, /<span class="chess-dot b"><\/span> Hitam/);
  assert.match(appJs, /sub: chessColorSub,/);
  // onLobby pads with the empty seat only for Chess, up to the
  // per-game play seats (m.seats = 2).
  assert.match(appJs, /if \(m\.game === 'chess'\) \{\s*const seats = m\.seats \|\| 2;/);
  assert.match(appJs, /li\.className = 'lobby-player-card lobby-empty'/);
});

test('only the chess lobby gets the 1x2 grid; ludo 2x2 and others unchanged', () => {
  // The base grid stays 4 columns for UNO / Truth.
  const base = css.match(/#lobby-players \{([^}]*)\}/);
  assert.ok(base, 'missing #lobby-players rule');
  assert.match(base[1], /grid-template-columns:\s*repeat\(4,\s*1fr\)/);
  // The 1x2 class is toggled on the lobby list only for Chess.
  assert.match(appJs, /ul\.classList\.toggle\('lobby-grid-1x2', m\.game === 'chess'\)/);
  // The Ludo 2x2 toggle is untouched.
  assert.match(appJs, /ul\.classList\.toggle\('lobby-grid-2x2', m\.game === 'ludo'\)/);
  assert.match(appJs, /if \(m\.game === 'ludo'\) \{\s*const seats = m\.seats \|\| 4;/);
  // The lobby render itself is untouched: same slot, same badges.
  assert.match(appJs, /playerSlotHTML\(p, \{\s*size: 'lg',\s*noTitle: true,/);
});
