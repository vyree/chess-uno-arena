'use strict';
/**
 * Lobby slot caps tests (Sensei, 2026-11-08):
 * - Lobby grids show PLAYABLE seats per game: Chess 2, Ludo 4,
 *   UNO 8. The server sends BOTH m.maxPlayers (ROOM capacity, 8 for
 *   every game — game/rooms.js MAX_PLAYERS) and m.seats (play seats
 *   per game — game/rooms.js SEATS); the lobby padding must use
 *   m.seats, never m.maxPlayers. Padding with m.maxPlayers showed
 *   8 seats in a 2-player Chess lobby (screenshot 8 Nov 19:20).
 * - The behavioral test runs the REAL padding blocks from
 *   public/app.js in a vm with a mock DOM, feeding the REAL server
 *   payload (maxPlayers: 8 for every game) — a mock that assumes
 *   per-game maxPlayers can never hide this bug again.
 * - UNO is unchanged (8 seats); Truth has no padding block.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');
const vm = require('node:vm');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const roomsJs = fs.readFileSync(path.join(__dirname, '..', 'game', 'rooms.js'), 'utf8');
const serverJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

test('lobby padding uses per-game play seats (m.seats), never room capacity', () => {
  // Server: SEATS is the per-game play seats; MAX_PLAYERS is room capacity.
  assert.match(roomsJs, /const SEATS = \{ chess: 2, ludo: 4, uno: 8, truth: 8, rocket: 8, tower: 4 \};/);
  assert.match(roomsJs, /const MAX_PLAYERS = \{ chess: 8, uno: 8, truth: 8, ludo: 8, rocket: 8, tower: 8 \};/);
  // Server: the lobby payload carries both fields.
  assert.match(serverJs, /seats: SEATS\[room\.game\],/);
  assert.match(serverJs, /maxPlayers: MAX_PLAYERS\[room\.game\],/);
  // Client: each padding block reads m.seats (with the per-game fallback).
  assert.match(appJs, /if \(m\.game === 'ludo'\) \{\s*const seats = m\.seats \|\| 4;/);
  assert.match(appJs, /if \(m\.game === 'chess'\) \{\s*const seats = m\.seats \|\| 2;/);
  assert.match(appJs, /if \(m\.game === 'uno' \|\| m\.game === 'rocket'\) \{\s*const seats = m\.seats \|\| 8;/);
  // ... and no padding block reads m.maxPlayers any more.
  assert.doesNotMatch(appJs, /const seats = m\.maxPlayers/);
});

// Mock DOM (minimal): the padding blocks only append <li> cells to ul.
function mockUl() {
  const children = [];
  return { children, appendChild: (li) => { children.push(li); } };
}
function mockLi() { return { className: '', innerHTML: '' }; }

function paddingCells(game, players, seats, maxPlayers) {
  const start = appJs.indexOf("if (m.game === 'ludo') {");
  const end = appJs.indexOf('  // Ready button:');
  const code = appJs.slice(start, end);
  const ul = mockUl();
  const sandbox = {
    ul,
    m: {
      game,
      seats,
      maxPlayers,
      players: Array.from({ length: players }, (_, i) => ({ id: 'p' + i })),
    },
    document: { createElement: () => mockLi() },
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return ul.children;
}

test('lobby slot counts with the real server payload (maxPlayers 8 for every game)', () => {
  // Chess: 2 slots total, even though the room holds 8 members.
  assert.equal(paddingCells('chess', 1, 2, 8).length, 1); // 1 empty seat
  assert.equal(paddingCells('chess', 2, 2, 8).length, 0); // full
  // Ludo: 4 slots total.
  assert.equal(paddingCells('ludo', 1, 4, 8).length, 3);
  assert.equal(paddingCells('ludo', 4, 4, 8).length, 0);
  // UNO: 8 slots total (unchanged).
  assert.equal(paddingCells('uno', 1, 8, 8).length, 7);
  assert.equal(paddingCells('uno', 5, 8, 8).length, 3);
  assert.equal(paddingCells('uno', 8, 8, 8).length, 0);
  // Truth: no padding block at all.
  assert.equal(paddingCells('truth', 3, 8, 8).length, 0);
  // Fallback: a payload without seats still caps per game.
  assert.equal(paddingCells('chess', 1, undefined, 8).length, 1);
  assert.equal(paddingCells('ludo', 1, undefined, 8).length, 3);
  assert.equal(paddingCells('uno', 1, undefined, 8).length, 7);
  // Every padded cell is a "Menunggu pemain…" placeholder.
  for (const cell of paddingCells('chess', 1, 2, 8)) {
    assert.match(cell.className, /lobby-empty/);
    assert.match(cell.innerHTML, /Menunggu pemain…/);
  }
  for (const cell of paddingCells('ludo', 2, 4, 8)) {
    assert.match(cell.className, /lobby-empty/);
    assert.match(cell.innerHTML, /Menunggu pemain…/);
  }
});
