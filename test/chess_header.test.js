'use strict';
/**
 * Chess header tests (Sensei, 2026-11-08):
 * - 3-column header: my slot left, "vs" + turn text + timer in the
 *   middle, opponent slot right (was: opponent slot + turn badge left,
 *   timer right, "vs" as a name prefix on the opponent)
 * - Turn text logic is unchanged, only its position moved (centre,
 *   under "vs"); the timer stays visible in the same middle column
 * - Spectator mode: left = White (seat 0), right = Black (seat 1),
 *   turn text stays "Giliran Putih/Hitam"
 * - Board, matebar, status line and other games are untouched
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
const theme = fs.readFileSync(path.join(__dirname, '..', 'public', 'theme.css'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

function chessBarHtml() {
  const start = html.indexOf('<section id="screen-chess"');
  assert.ok(start >= 0, 'missing #screen-chess');
  const end = html.indexOf('<div id="chess-status"', start);
  assert.ok(end > start, 'missing #chess-status after the header');
  return html.slice(start, end);
}

test('(i) header: my slot left, vs + turn + timer centre, opponent right', () => {
  const bar = chessBarHtml();
  const me = bar.indexOf('<span id="chess-me"></span>');
  const mid = bar.indexOf('<div class="game-bar-mid">');
  const vs = bar.indexOf('<span class="chess-vs">vs</span>');
  const turn = bar.indexOf('<span id="chess-turn" class="turn-badge"></span>');
  const timer = bar.indexOf('<div id="chess-timer" class="timer">--</div>');
  const opp = bar.indexOf('<span id="chess-opponent"></span>');
  for (const [name, idx] of [['#chess-me', me], ['.game-bar-mid', mid], ['.chess-vs', vs], ['#chess-turn', turn], ['#chess-timer', timer], ['#chess-opponent', opp]]) {
    assert.ok(idx >= 0, `missing ${name} in the chess header`);
  }
  assert.ok(me < mid && mid < opp, 'order must be: me, middle, opponent');
  assert.ok(vs > mid && turn > vs && timer > turn, '"vs" then turn then timer inside the middle column');
  assert.ok(bar.indexOf('</div>', timer) > timer, 'middle column closes after the timer');
  // The old single-row layout must be gone.
  assert.doesNotMatch(bar, /game-bar-left/);
  // Both slots render through playerSlotHTML in renderChess.
  const fn = appJs.slice(appJs.indexOf('function renderChess'), appJs.indexOf('function renderChess') + 2000);
  assert.match(fn, /\$\('chess-me'\)\.innerHTML = left \? playerSlotHTML\(left, \{ size: 'sm' \}\)/);
  assert.match(fn, /\$\('chess-opponent'\)\.innerHTML = right \? playerSlotHTML\(right, \{ size: 'sm' \}\)/);
  assert.doesNotMatch(fn, /namePrefix: 'vs '/);
});

test('(j) turn text logic unchanged, only its position moved', () => {
  const fn = appJs.slice(appJs.indexOf('function renderChess'), appJs.indexOf('function renderChess') + 2000);
  assert.match(fn, /badge\.textContent = 'Selesai'/);
  assert.match(fn, /badge\.textContent = st\.turn === 'w' \? 'Giliran Putih' : 'Giliran Hitam'/);
  assert.match(fn, /badge\.textContent = 'Giliranmu!'/);
  assert.match(fn, /badge\.textContent = opp\.nickname \+ ' is thinking'/);
  assert.match(fn, /badge\.textContent = 'Giliran lawan'/);
  // The badge keeps its id + classes, so the same CSS still styles it.
  assert.match(html, /<span id="chess-turn" class="turn-badge"><\/span>/);
});

test('(k) timer stays visible in the header, fixed-width figures', () => {
  const bar = chessBarHtml();
  assert.ok(bar.includes('<div id="chess-timer" class="timer">--</div>'),
    'timer must stay inside the chess header');
  // BUG #5: tabular figures + fixed 3ch width keep the timer still.
  const m = css.match(/\.timer \{([^}]*)\}/);
  assert.ok(m, 'missing .timer rule');
  assert.match(m[1], /font-variant-numeric:\s*tabular-nums/);
  assert.match(m[1], /min-width:\s*3ch/);
  // The ticker still writes the timer by id.
  assert.match(appJs, /for \(const id of \['chess-timer', 'uno-timer', 'truth-timer', 'ludo-timer', 'rocket-timer'\]\)/);
});

test('(l) spectator mode: White left, Black right, turn text correct', () => {
  const fn = appJs.slice(appJs.indexOf('function renderChess'), appJs.indexOf('function renderChess') + 2000);
  assert.match(fn, /const left = S\.spectating\s*\n\s*\? \(m\.players\.find\(\(p\) => p\.seat === 0\) \|\| m\.players\[0\]\)/);
  assert.match(fn, /const right = S\.spectating\s*\n\s*\? \(m\.players\.find\(\(p\) => p\.seat === 1\) \|\| m\.players\[1\]\)/);
  // A spectator is never "Giliranmu!" — the guard is unchanged.
  assert.match(fn, /const isMyTurn = !S\.spectating && st\.turn === color && !st\.over/);
});

test('(m) no regression: status line, matebar, board, other games', () => {
  // Status line (skak indicator) stays directly under the header.
  assert.ok(html.includes('<div id="chess-status" class="status-line"></div>'),
    'missing #chess-status');
  const fn = appJs.slice(appJs.indexOf('function renderChess'), appJs.indexOf('function renderChess') + 2000);
  assert.match(fn, /\$\('chess-status'\)\.textContent = st\.inCheck/);
  // Matebar + board + action buttons untouched.
  assert.ok(html.includes('<div id="chess-matebar" class="matebar hidden">'),
    'missing #chess-matebar');
  assert.ok(html.includes('<div id="board" class="board"></div>'), 'missing #board');
  assert.ok(html.includes('id="btn-resign"'), 'missing Menyerah button');
  // The 3-column rules are scoped to #screen-chess only.
  assert.match(css, /#screen-chess \.game-bar-mid \{[^}]*flex-direction:\s*column/);
  assert.doesNotMatch(css, /#screen-uno \.game-bar-mid|#screen-ludo \.game-bar-mid/);
  // UNO/Ludo/Truth headers keep their own .game-bar rules.
  assert.match(css, /#screen-ludo \.game-bar \{/);
  assert.match(theme, /#screen-uno \.game-bar \{ display: contents/);
});
