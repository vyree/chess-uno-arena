'use strict';
/**
 * Ludo 'next' phase status line tests (Sensei, 2026-11-07):
 * - In a solo vs-computer game the turn auto-advances and the Next
 *   button is never pressable, yet the status line still said
 *   "Giliranmu selesai — ketuk Next untuk lanjut." — misleading,
 *   since Next cannot be pressed there. In solo the line must never
 *   mention tapping Next.
 * - The same applies while waiting for a bot: bots auto-click Next on
 *   the server (1.5s delay), they never "tap" anything, so the line
 *   must not say "ketuk Next" for them either.
 * - Multiplayer is unchanged: with a human turn holder and an enabled
 *   Next button, the line still says "ketuk Next untuk lanjut."
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

function nextBranch() {
  const start = appJs.indexOf("} else if (myPhase === 'next') {");
  assert.ok(start >= 0, 'missing next-phase status branch');
  return appJs.slice(start, start + 1200);
}

test('solo is detected from the roster (every other player a bot)', () => {
  assert.match(appJs, /const isSolo = m\.players\.every\(\(p\) => p\.id === m\.you \|\| p\.isBot\);/);
});

test('my next-phase line never says "ketuk Next" in solo', () => {
  const branch = nextBranch();
  // The solo/my-turn line is gated on !isSolo && canNext; the fallback
  // is a plain "Giliranmu selesai." with no Next instruction.
  assert.match(branch, /status = \(!isSolo && canNext\) \? 'Giliranmu selesai — ketuk Next untuk lanjut\.' : 'Giliranmu selesai\.';/);
});

test('waiting for a bot never says "ketuk Next"', () => {
  const branch = nextBranch();
  // Bot (or bot-taken-over) turn holder: plain "Menunggu <name>…".
  assert.match(branch, /else if \(turnPlayer && \(turnPlayer\.isBot \|\| turnPlayer\.takenOver\)\) \{/);
  assert.match(branch, /status = `Menunggu \$\{turnPlayer\.nickname\}…`;/);
});

test('waiting for a human still says "ketuk Next"', () => {
  const branch = nextBranch();
  assert.match(branch, /status = `Menunggu \$\{turnPlayer \? turnPlayer\.nickname : ''\} ketuk Next…`;/);
});

test('canNext is computed once and shared by button and status', () => {
  // renderLudo must hoist canNext out of the button block so the
  // status line can use the same ground truth.
  // Ludo Jahat (Sensei 2026-11-09, Part 4): a stunned turn also passes
  // with Next — but only after the player confirmed the stun modal.
  const start = appJs.indexOf('function renderLudo(m)');
  assert.ok(start >= 0, 'missing renderLudo');
  const body = appJs.slice(start, start + 30000);
  assert.match(body, /const canNext = isMyTurn && \(myPhase === 'next' \|\| \(myPhase === 'stun' && ludoStunConfirmedSeq === st\.stunSeq\)\) && !ludoAnimBusy\(\) && !st\.over && !ludoIntroPlaying;/);
  assert.match(body, /nextBtn\.disabled = !canNext;/);
  assert.match(body, /status = \(!isSolo && canNext\)/);
});
