'use strict';
// Anti-exploit coin validator (Sensei 2026-11-08): minimum turns +
// minimum duration per game (AND), below minimum = 0 coins for
// EVERYONE; chess winner-only (200), draw 100 each, loser 0.
// Rules live in game/coinRules.js (single source of truth).
const test = require('node:test');
const assert = require('node:assert/strict');
const coinRules = require('../game/coinRules.js');
const gameover = require('../game/gameover.js');
const accounts = require('../game/accounts.js');
const { createRtdb } = require('../game/rtdb.js');
const uno = require('../game/uno.js');
const ludo = require('../game/ludo.js');

function player(id, seat, uid) {
  return { id, nickname: id, seat, uid: uid === undefined ? `uid-${id}` : uid };
}

async function seededAccount(rtdb, uid, patch) {
  const account = accounts.newAccount(uid, uid, new Date('2026-11-07T05:00:00Z'));
  Object.assign(account, patch || {});
  account.level = accounts.levelForXp(account.xp);
  await rtdb.write(accounts.accountPath(uid), account);
  return account;
}

async function readAccount(rtdb, uid) {
  return accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(uid)));
}

// Seed an account with first-win already granted, so the one-time
// +100 does not fire during the test. Achievements are out of scope
// for the validator (they key on stats, not on the per-game reward)
// — the test measures the per-game reward only.
async function seededAccountNoAch(rtdb, uid) {
  return seededAccount(rtdb, uid, { achievements: { 'first-win': true } });
}

// Fixed clock: `now` is passed to awardGameCoins so durations are
// exact (startedAt = now - ageMs).
// Pinned outside the 27 Dec 2026 - 10 Jan 2027 coin event window.
const NOW = Date.parse('2026-11-08T12:00:00+07:00');
function chessRoom(plies, ageMs) {
  return {
    game: 'chess',
    players: [player('a', 0), player('b', 1)],
    chess: {
      history: Array.from({ length: plies + 1 }, (_, i) => `pos${i}`),
      startedAt: NOW - ageMs,
    },
  };
}
function chessWin() {
  return { result: '1-0', reason: 'checkmate', winnerColor: 'w' };
}

// ---------- coinRules unit ----------

test('coinRules: angka minimum sesuai keputusan Sensei', () => {
  assert.deepEqual(coinRules.MIN_TURNS, { chess: 10, uno: 10, ludo: 40, truth: 8, rocket: 30, tower: 5 });
  assert.deepEqual(coinRules.MIN_DURATION_MS, {
    chess: 60000, uno: 20000, ludo: 90000, truth: 240000, rocket: 60000, tower: 120000,
  });
  assert.equal(coinRules.CHESS_WIN_COINS, 200);
  assert.equal(coinRules.CHESS_DRAW_COINS, 100);
  assert.equal(coinRules.CHESS_LOSE_COINS, 0);
});

test('coinRules.passesValidator: turn DAN durasi harus lolos (AND); data hilang = gagal', () => {
  assert.equal(coinRules.passesValidator('chess', 10, 60000), true);
  assert.equal(coinRules.passesValidator('chess', 9, 60000), false);
  assert.equal(coinRules.passesValidator('chess', 10, 59999), false);
  assert.equal(coinRules.passesValidator('uno', 10, 20000), true);
  assert.equal(coinRules.passesValidator('uno', 10, 19999), false);
  assert.equal(coinRules.passesValidator('ludo', 40, 90000), true);
  assert.equal(coinRules.passesValidator('ludo', 39, 90000), false);
  assert.equal(coinRules.passesValidator('truth', 8, 240000), true);
  assert.equal(coinRules.passesValidator('truth', 7, 240000), false);
  // Rocket 240-tile board (2026-12-27): 30 rolls AND 60s.
  assert.equal(coinRules.passesValidator('rocket', 30, 60000), true);
  assert.equal(coinRules.passesValidator('rocket', 29, 60000), false);
  assert.equal(coinRules.passesValidator('rocket', 30, 59999), false);
  assert.equal(coinRules.passesValidator('chess', null, 60000), false);
  assert.equal(coinRules.passesValidator('chess', 10, null), false);
  assert.equal(coinRules.passesValidator('chess', null, null), false);
});

test('coinRules.coinsForEntry: catur pemenang-saja + seri 100; game lain ikut posisi', () => {
  const win = { position: 1, drawn: false };
  const lose = { position: 2, drawn: false };
  const draw = { position: 1, drawn: true };
  assert.equal(coinRules.coinsForEntry('chess', win, true), 200);
  assert.equal(coinRules.coinsForEntry('chess', lose, true), 0);
  assert.equal(coinRules.coinsForEntry('chess', draw, true), 100);
  assert.equal(coinRules.coinsForEntry('chess', win, false), 0);
  assert.equal(coinRules.coinsForEntry('chess', draw, false), 0);
  assert.equal(coinRules.coinsForEntry('uno', { position: 2, drawn: false }, true, NOW), 150);
  assert.equal(coinRules.coinsForEntry('uno', { position: 4, drawn: false }, true, NOW), 50);
  assert.equal(coinRules.coinsForEntry('ludo', { position: 1, drawn: false }, true, NOW), 200);
  assert.equal(coinRules.coinsForEntry('truth', { position: 3, drawn: false }, false), 0);
});

// ---------- gameMetrics unit ----------

test('gameMetrics: durasi + turn tiap game; data hilang = null', () => {
  const now = NOW;
  // Chess: plies = history.length - 1.
  assert.deepEqual(
    gameover.gameMetrics({ game: 'chess', chess: { history: ['p0', 'p1', 'p2'], startedAt: now - 90000 } }, now),
    { durationMs: 90000, turns: 2 },
  );
  assert.deepEqual(
    gameover.gameMetrics({ game: 'chess', chess: { history: ['p0'], startedAt: now - 1000 } }, now),
    { durationMs: 1000, turns: 0 },
  );
  // UNO: turnCount engine.
  assert.deepEqual(
    gameover.gameMetrics({ game: 'uno', uno: { st: { turnCount: 13 }, startedAt: now - 45000 } }, now),
    { durationMs: 45000, turns: 13 },
  );
  // Ludo: rolls counter.
  assert.deepEqual(
    gameover.gameMetrics({ game: 'ludo', ludo: { st: {}, startedAt: now - 120000, rolls: 45 } }, now),
    { durationMs: 120000, turns: 45 },
  );
  // Truth: turnNumber.
  assert.deepEqual(
    gameover.gameMetrics({ game: 'truth', truth: { st: { turnNumber: 8 }, startedAt: now - 300000 } }, now),
    { durationMs: 300000, turns: 8 },
  );
  // Missing data -> null (validator fails closed).
  assert.deepEqual(gameover.gameMetrics({ game: 'chess' }, now), { durationMs: null, turns: null });
  assert.deepEqual(gameover.gameMetrics({ game: 'chess', chess: { history: [] } }, now), { durationMs: null, turns: null });
  assert.deepEqual(gameover.gameMetrics({ game: 'ludo', ludo: { st: {} } }, now), { durationMs: null, turns: null });
  assert.deepEqual(gameover.gameMetrics({ game: 'uno', uno: { st: {} } }, now), { durationMs: null, turns: null });
  assert.deepEqual(gameover.gameMetrics(null, now), { durationMs: null, turns: null });
});

// ---------- validator via awardGameCoins ----------

test('validator catur: di bawah 10 plies -> 0 untuk semua (termasuk pemenang)', async () => {
  const rtdb = createRtdb({});
  const room = chessRoom(5, 120000); // 5 plies, durasi cukup
  await seededAccountNoAch(rtdb, 'uid-a');
  await seededAccountNoAch(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, chessWin(), NOW);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 0);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0);
  // Stats tetap tercatat (game dimainkan), XP 0.
  assert.deepEqual((await readAccount(rtdb, 'uid-a')).stats, { played: 1, won: 1, lost: 0, drawn: 0 });
  assert.equal((await readAccount(rtdb, 'uid-a')).xp, 0);
});

test('validator catur: di bawah 60 dtk -> 0 untuk semua', async () => {
  const rtdb = createRtdb({});
  const room = chessRoom(12, 30000); // plies cukup, durasi 30 dtk
  await seededAccountNoAch(rtdb, 'uid-a');
  await seededAccountNoAch(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, chessWin(), NOW);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 0);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0);
});

test('validator catur: tepat 10 plies + 60 dtk -> lolos (pemenang 200, kalah 0)', async () => {
  const rtdb = createRtdb({});
  const room = chessRoom(10, 60000);
  await seededAccount(rtdb, 'uid-a');
  await seededAccount(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, chessWin(), NOW);
  // Pemenang 200 game + 100 first-win; kalah 0.
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 300);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0);
});

test('validator catur: menyerah (exploit) dengan state lolos -> penyerah 0, pemenang 200', async () => {
  const rtdb = createRtdb({});
  const room = chessRoom(12, 120000);
  await seededAccount(rtdb, 'uid-a');
  await seededAccount(rtdb, 'uid-b');
  // 'a' (putih) menyerah -> 'b' menang; penyerah TIDAK dapat +150 lagi.
  await gameover.awardGameCoins(rtdb, room, {
    result: '0-1', reason: 'resign', winnerColor: 'b',
  }, NOW);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 0);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 300); // 200 + 100 first-win
});

test('validator catur: menyerah instan (0 plies, detik) -> 0 untuk semua', async () => {
  const rtdb = createRtdb({});
  const room = chessRoom(0, 5000); // pola farming di log: 0 langkah
  await seededAccountNoAch(rtdb, 'uid-a');
  await seededAccountNoAch(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, {
    result: '0-1', reason: 'resign', winnerColor: 'b',
  }, NOW);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 0);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0);
});

test('validator: data hilang (room tanpa state game) -> 0 untuk semua (fail-closed)', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'chess',
    players: [player('a', 0), player('b', 1)],
  };
  await seededAccountNoAch(rtdb, 'uid-a');
  await seededAccountNoAch(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, chessWin(), NOW);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 0);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0);
});

test('validator UNO: turnCount di bawah 10 -> 0 untuk semua', async () => {
  const rtdb = createRtdb({});
  const st = uno.newGame(2);
  st.hands = [[], [{ kind: 'number', value: 5, color: 'red', id: 'n-5' }]];
  st.turnCount = 4; // < 10
  st.over = { winner: 0, reason: 'habis' };
  const room = {
    game: 'uno',
    players: [player('a', 0), player('b', 1)],
    uno: { st, active: [true, true], startedAt: NOW - 60000 },
  };
  await seededAccountNoAch(rtdb, 'uid-a');
  await seededAccountNoAch(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, st.over, NOW);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 0);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0);
});

test('validator UNO: durasi di bawah 20 dtk -> 0 untuk semua', async () => {
  const rtdb = createRtdb({});
  const st = uno.newGame(2);
  st.hands = [[], [{ kind: 'number', value: 5, color: 'red', id: 'n-5' }]];
  st.turnCount = 12; // cukup
  st.over = { winner: 0, reason: 'habis' };
  const room = {
    game: 'uno',
    players: [player('a', 0), player('b', 1)],
    uno: { st, active: [true, true], startedAt: NOW - 5000 }, // 5 dtk
  };
  await seededAccountNoAch(rtdb, 'uid-a');
  await seededAccountNoAch(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, st.over, NOW);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 0);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0);
});

test('validator Ludo: rolls di bawah 40 -> 0 untuk semua', async () => {
  const rtdb = createRtdb({});
  const st = ludo.newGame();
  st.players[0].tokens = [0, 1, 2, 3].map(() => ({ progress: 56 }));
  st.players[1].tokens = [0, 1, 2, 3].map(() => ({ progress: 10 }));
  st.winner = 0;
  st.over = true;
  const room = {
    game: 'ludo',
    players: [player('a', 0), player('b', 1)],
    ludo: { st, startedAt: NOW - 300000, rolls: 12 }, // < 40
  };
  await seededAccountNoAch(rtdb, 'uid-a');
  await seededAccountNoAch(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, { winner: 0, reason: 'ludo' }, NOW);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 0);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0);
});

test('validator Ludo: durasi di bawah 90 dtk -> 0 untuk semua', async () => {
  const rtdb = createRtdb({});
  const st = ludo.newGame();
  st.players[0].tokens = [0, 1, 2, 3].map(() => ({ progress: 56 }));
  st.players[1].tokens = [0, 1, 2, 3].map(() => ({ progress: 10 }));
  st.winner = 0;
  st.over = true;
  const room = {
    game: 'ludo',
    players: [player('a', 0), player('b', 1)],
    ludo: { st, startedAt: NOW - 30000, rolls: 45 }, // 30 dtk < 90
  };
  await seededAccountNoAch(rtdb, 'uid-a');
  await seededAccountNoAch(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, { winner: 0, reason: 'ludo' }, NOW);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 0);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0);
});

test('validator Ludo: tepat 40 rolls + 90 dtk -> lolos (200/150)', async () => {
  const rtdb = createRtdb({});
  const st = ludo.newGame();
  st.players[0].tokens = [0, 1, 2, 3].map(() => ({ progress: 56 }));
  st.players[1].tokens = [0, 1, 2, 3].map(() => ({ progress: 10 }));
  st.winner = 0;
  st.over = true;
  const room = {
    game: 'ludo',
    players: [player('a', 0), player('b', 1)],
    ludo: { st, startedAt: NOW - 90000, rolls: 40 },
  };
  await seededAccount(rtdb, 'uid-a');
  await seededAccount(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, { winner: 0, reason: 'ludo' }, NOW);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 300); // 200 + 100 first-win
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 150);
});

test('validator Truth: putaran di bawah 8 -> 0 untuk semua', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'truth',
    players: [player('a', 0), player('b', 1)],
    truth: {
      st: { players: [{ id: 'a', points: 20 }, { id: 'b', points: 5 }], turnNumber: 4 },
      startedAt: NOW - 600000,
    },
  };
  await seededAccountNoAch(rtdb, 'uid-a');
  await seededAccountNoAch(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, { awards: { topScorer: { playerId: 'a', points: 20 } } }, NOW);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 0);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0);
});

test('validator Truth: durasi di bawah 240 dtk -> 0 untuk semua', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'truth',
    players: [player('a', 0), player('b', 1)],
    truth: {
      st: { players: [{ id: 'a', points: 20 }, { id: 'b', points: 5 }], turnNumber: 8 },
      startedAt: NOW - 60000, // 60 dtk < 240
    },
  };
  await seededAccountNoAch(rtdb, 'uid-a');
  await seededAccountNoAch(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, { awards: { topScorer: { playerId: 'a', points: 20 } } }, NOW);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 0);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0);
});

test('event Coin (Sensei 2026-12-27): Ludo x4, UNO x2, 27 Des 2026 - 10 Jan 2027 WIB', () => {
  const during = Date.parse('2027-01-05T12:00:00+07:00');
  const before = Date.parse('2026-12-26T12:00:00+07:00');
  const after = Date.parse('2027-01-11T00:00:01+07:00');
  assert.equal(coinRules.coinMultiplierFor('ludo', during), 4);
  assert.equal(coinRules.coinMultiplierFor('uno', during), 2);
  assert.equal(coinRules.coinMultiplierFor('chess', during), 1);
  assert.equal(coinRules.coinMultiplierFor('ludo', before), 1);
  assert.equal(coinRules.coinMultiplierFor('ludo', after), 1);
  assert.equal(coinRules.coinsForEntry('ludo', { position: 1 }, true, during), 800);
  assert.equal(coinRules.coinsForEntry('ludo', { position: 4 }, true, during), 200);
  assert.equal(coinRules.coinsForEntry('uno', { position: 2 }, true, during), 300);
  // Event never pays an invalid / surrendered game.
  assert.equal(coinRules.coinsForEntry('ludo', { position: 1 }, false, during), 0);
  assert.equal(coinRules.coinsForEntry('uno', { position: 1, surrendered: true }, true, during), 0);
});
