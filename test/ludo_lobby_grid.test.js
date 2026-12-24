'use strict';
/**
 * Ludo lobby 2x2 grid tests (Sensei, 2026-11-08):
 * - Ludo lobby (max 4 players) shows a 2x2 grid with BIG avatars
 *   (88px, up from 40px on phones), so each player is clearly
 *   visible on phones.
 * - Other games keep the 4-column lobby grid with the small avatars.
 * - Empty seats pad the Ludo grid to a full 2x2 so free seats are
 *   visible and cells never shift when players join or leave.
 * - Zone color, Ready, leader/kick and bot slots are untouched.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('ludo lobby is a 2x2 grid with big avatars', () => {
  const grid = css.match(/#lobby-players\.lobby-grid-2x2 \{([^}]*)\}/);
  assert.ok(grid, 'missing #lobby-players.lobby-grid-2x2 rule');
  assert.match(grid[1], /grid-template-columns:\s*repeat\(2,\s*1fr\)/);
  const li = css.match(/#lobby-players\.lobby-grid-2x2 li \{([^}]*)\}/);
  assert.ok(li, 'missing ludo lobby cell rule');
  assert.match(li[1], /aspect-ratio:\s*auto/);
  assert.match(li[1], /min-height:\s*144px/);
  const av = css.match(/#lobby-players\.lobby-grid-2x2 \.avatar-wrap \{([^}]*)\}/);
  assert.ok(av, 'missing ludo lobby avatar size');
  assert.match(av[1], /width:\s*88px/);
  assert.match(av[1], /height:\s*88px/);
  const init = css.match(/#lobby-players\.lobby-grid-2x2 \.avatar-initials \{([^}]*)\}/);
  assert.ok(init, 'missing ludo lobby initials size');
  assert.match(init[1], /font-size:\s*40px/);
  const emoji = css.match(/#lobby-players\.lobby-grid-2x2 \.avatar-emoji \{([^}]*)\}/);
  assert.ok(emoji, 'missing ludo lobby emoji size');
  assert.match(emoji[1], /font-size:\s*48px/);
  const name = css.match(/#lobby-players\.lobby-grid-2x2 \.player-name \{([^}]*)\}/);
  assert.ok(name, 'missing ludo lobby name size');
  assert.match(name[1], /font-size:\s*14px/);
});

test('ludo lobby pads empty seats to a full 2x2', () => {
  const circle = css.match(/#lobby-players \.lobby-empty-circle \{([^}]*)\}/);
  assert.ok(circle, 'missing empty seat circle rule');
  assert.match(circle[1], /border:\s*2px dashed/);
  const emptyName = css.match(/#lobby-players \.lobby-empty-name \{([^}]*)\}/);
  assert.ok(emptyName, 'missing empty seat name rule');
  // onLobby pads with empty seats only for Ludo, up to the per-game
  // play seats (m.seats = 4).
  assert.match(appJs, /if \(m\.game === 'ludo'\) \{\s*const seats = m\.seats \|\| 4;/);
  assert.match(appJs, /li\.className = 'lobby-player-card lobby-empty'/);
  assert.match(appJs, /Menunggu pemain…/);
});

test('only the ludo lobby gets the 2x2 grid; other games unchanged', () => {
  // The base grid stays 4 columns for UNO / Catur / Truth.
  const base = css.match(/#lobby-players \{([^}]*)\}/);
  assert.ok(base, 'missing #lobby-players rule');
  assert.match(base[1], /grid-template-columns:\s*repeat\(4,\s*1fr\)/);
  // The 2x2 class is toggled on the lobby list only for Ludo.
  assert.match(appJs, /ul\.classList\.toggle\('lobby-grid-2x2', m\.game === 'ludo'\)/);
  // The lobby render itself is untouched: same slot, same badges.
  assert.match(appJs, /playerSlotHTML\(p, \{\s*size: 'lg',\s*noTitle: true,/);
});
