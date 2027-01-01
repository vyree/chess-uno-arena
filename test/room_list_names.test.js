'use strict';
// 2026-11-09 (Sensei, staging bug): the room list ("dashboard") never
// showed WHO is in a room — only the headcount (e.g. "Ludo · 2/4") —
// even though the server already sends the nicknames in rooms.list().
// renderRoomList now renders them on a second muted line, same pattern
// as the Ngintip list (renderWatchList). First line unchanged.
// Client code is a browser script, so renderRoomList is extracted from
// app.js source and run against a fake DOM (the repo's usual pattern
// for client code — see announce.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');

function extractSource(name, params) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return m[0];
}

class FakeEl {
  constructor() {
    this.children = [];
    this.innerHTML = '';
    this.className = '';
    this.textContent = '';
    this.disabled = false;
    this.onclick = null;
  }
  appendChild(c) { this.children.push(c); return c; }
}

// Build the real renderRoomList with a fake DOM + fake app state.
function makeRender(box, game) {
  const fn = new Function('box', 'S', 'GAME_LABEL', 'GAME_NAME', 'document', `
    const $ = (id) => box;
    ${extractSource('escapeHtml', 's')}
    ${extractSource('roomColorClass', 'name')}
    ${extractSource('roomOccupancyDots', 'filled, total')}
    ${extractSource('renderRoomList', 'rooms')}
    return renderRoomList;
  `);
  return fn(
    box,
    { game: game || 'ludo' },
    { ludo: 'Ludo', uno: 'UNO', chess: 'Catur', truth: 'Truth' },
    { ludo: 'Ludo', uno: 'UNO', chess: 'Catur', truth: 'Truth' },
    { createElement: () => new FakeEl() },
  );
}

function ludoRoom(over) {
  return {
    code: 'ABC123', name: 'Red Room', game: 'ludo', status: 'lobby',
    players: ['Verif', 'Neko'], maxPlayers: 8, seats: 4, fillBots: true,
    ...(over || {}),
  };
}

test('room list: player names shown on a muted second line', () => {
  const box = new FakeEl();
  makeRender(box)([ludoRoom()]);
  assert.equal(box.children.length, 1, 'one room row');
  const row = box.children[0].innerHTML;
  // First line unchanged: room name, game label, headcount.
  assert.match(row, /Red Room/, 'room name on first line');
  assert.match(row, /Ludo · 2\/4/, 'headcount on first line');
  // Second line: ALL player names, muted, same pattern as Ngintip.
  assert.match(row, /<br><span class="muted">Verif, Neko<\/span>/,
    'both nicknames on the muted second line');
});

test('room list: empty room shows no name line', () => {
  const box = new FakeEl();
  makeRender(box)([ludoRoom({ players: [] })]);
  const row = box.children[0].innerHTML;
  assert.match(row, /Ludo · 0\/4/, 'headcount 0/4');
  assert.ok(!row.includes('<br>'), 'no second line for an empty room');
});

test('room list: nicknames are HTML-escaped (XSS)', () => {
  const box = new FakeEl();
  makeRender(box)([ludoRoom({ players: ['<script>alert(1)</script>', 'A&B'] })]);
  const row = box.children[0].innerHTML;
  assert.ok(!row.includes('<script>'), 'raw script tag never rendered');
  assert.match(row, /&lt;script&gt;alert\(1\)&lt;\/script&gt;, A&amp;B/,
    'nicknames escaped on the name line');
});

// Staging branch (Part 4, Ludo Jahat): the client HAS Jahat mode —
// a Jahat room must show its badge. The "no Jahat in prod" guard
// lives on prod-bugfixes; here the badge is the expected behaviour.
test('room list: Jahat badge shown for Jahat rooms (staging)', () => {
  const box = new FakeEl();
  makeRender(box)([ludoRoom({ status: 'playing', ludoMode: 'jahat', players: ['Verif'] })]);
  const row = box.children[0].innerHTML;
  assert.match(row, /sedang bermain/, 'playing status kept');
  assert.ok(row.includes('Jahat'), 'Jahat badge shown on staging');
  // The button is a child element, not part of div.innerHTML.
  const btn = box.children[0].children[0];
  assert.equal(btn.textContent, 'Bermain…', 'playing room button kept disabled label');
  assert.equal(btn.disabled, true, 'playing room button disabled');
  assert.match(row, /<span class="muted">Verif<\/span>/, 'name line still shown');
});

test('room list: rooms of another game are not listed', () => {
  const box = new FakeEl();
  makeRender(box)([ludoRoom(), { ...ludoRoom(), code: 'ZZZ999', name: 'Blue Room', game: 'uno', players: ['UnoPlayer'] }]);
  assert.equal(box.children.length, 1, 'only the Ludo room renders');
  assert.ok(!box.children[0].innerHTML.includes('UnoPlayer'), 'UNO player not leaked into Ludo list');
});

test('room list: empty nicknames (inactive placeholders) are skipped, no stray commas', () => {
  const box = new FakeEl();
  // A playing Ludo room with fillBots=false carries inactive
  // placeholders with nickname '' in room.players — they must not
  // leave stray commas on the name line.
  makeRender(box)([ludoRoom({ players: ['Verif', '', 'Neko'] })]);
  const row = box.children[0].innerHTML;
  assert.match(row, /<span class="muted">Verif, Neko<\/span>/,
    'empty nickname filtered out of the name line');
  assert.ok(!row.includes(', ,'), 'no stray double comma');
});
