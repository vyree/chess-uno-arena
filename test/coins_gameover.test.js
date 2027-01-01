'use strict';
// Fase 2: coin/XP/stats dari game_over — mapping posisi -> coin tiap
// game, seri/draw, forfeit, anti-double-award, tamu tanpa coin, dan
// naik level (+200 sekali per level). Currency is COIN everywhere;
// Score stays a separate local/game concept and is never mixed in.
const test = require('node:test');
const assert = require('node:assert/strict');
const gameover = require('../game/gameover.js');
const accounts = require('../game/accounts.js');
const { createRtdb } = require('../game/rtdb.js');
const uno = require('../game/uno.js');
const ludo = require('../game/ludo.js');

const N = (kind, value) => ({ kind, value, color: 'red', id: `${kind}-${value}` });

// Logged-in roster player (uid) vs guest/bot (no uid).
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

// ---------- anti-exploit validator helpers (Sensei 2026-11-08) ----------
// Rooms below build game state that PASSES the validator (turns +
// duration both at/above the minimum), so the test measures the
// reward rule itself — not the validator. Validator-specific cases
// (below minimum, missing data) live in test/coin_validator.test.js.
function chessState(plies = 12, ageMs = 120000) {
  // history.length - 1 = plies; startedAt 2 menit lalu (> 60 dtk).
  return {
    history: Array.from({ length: plies + 1 }, (_, i) => `pos${i}`),
    startedAt: Date.now() - ageMs,
  };
}
function unoState(st, ageMs = 60000) {
  st.turnCount = 12; // > 10
  return { st, startedAt: Date.now() - ageMs }; // > 20 dtk
}
function ludoState(st, ageMs = 120000) {
  return { st, startedAt: Date.now() - ageMs, rolls: 45 }; // > 90 dtk, > 40
}
function truthState(players, ageMs = 300000) {
  return { st: { players, turnNumber: 8 }, startedAt: Date.now() - ageMs }; // 8 putaran, > 240 dtk
}

// ---------- position mapping ----------

test('catur: juara 1 = +200, lawan 2 = +0 (hanya pemenang dibayar; Sensei 2026-11-08)', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'chess',
    players: [player('a', 0), player('b', 1)],
    chess: chessState(),
  };
  await seededAccount(rtdb, 'uid-a');
  await seededAccount(rtdb, 'uid-b');
  const out = await gameover.awardGameCoins(rtdb, room, { result: '1-0', reason: 'checkmate', winnerColor: 'w' });
  assert.equal(out.length, 2);
  // Fase 5: menang pertama juga memberi achievement first-win +100.
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 300); // 200 game + 100 first-win
  assert.equal((await readAccount(rtdb, 'uid-a')).xp, 200);
  assert.deepEqual((await readAccount(rtdb, 'uid-a')).stats, { played: 1, won: 1, lost: 0, drawn: 0 });
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0); // kalah = 0 (bukan 150)
  assert.equal((await readAccount(rtdb, 'uid-b')).xp, 0);
  assert.deepEqual((await readAccount(rtdb, 'uid-b')).stats, { played: 1, won: 0, lost: 1, drawn: 0 });
});

test('catur seri (stalemate): keduanya 100 rata, stats drawn', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'chess',
    players: [player('a', 0), player('b', 1)],
    chess: chessState(),
  };
  await seededAccount(rtdb, 'uid-a');
  await seededAccount(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, { result: '1/2-1/2', reason: 'stalemate', winnerColor: null });
  for (const uid of ['uid-a', 'uid-b']) {
    const a = await readAccount(rtdb, uid);
    assert.equal(a.coins, 100); // seri = 100 masing-masing (rata)
    assert.equal(a.xp, 100);
    assert.deepEqual(a.stats, { played: 1, won: 0, lost: 0, drawn: 1 });
  }
});

test('catur forfeit: leaver 0, pemenang +200', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'chess',
    players: [player('a', 0), player('b', 1)],
    chess: chessState(),
  };
  await seededAccount(rtdb, 'uid-a');
  await seededAccount(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, {
    result: '0-1', reason: 'forfeit', winnerColor: 'b', leaverId: 'a',
  });
  // Forfeit = kalah: 0 coin (hanya pemenang dibayar) — bukan +150.
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 0);
  assert.deepEqual((await readAccount(rtdb, 'uid-a')).stats, { played: 1, won: 0, lost: 1, drawn: 0 });
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 300); // Fase 5: 200 game + 100 first-win
});

test('UNO: ranking kartu tersedikit -> 200/150/100', async () => {
  const rtdb = createRtdb({});
  const st = uno.newGame(3);
  // Winner emptied the hand; the rest rank by fewest card points.
  st.hands = [[], [N('number', 9)], [N('number', 5), N('number', 5)]];
  st.over = { winner: 0, reason: 'habis' };
  const room = {
    game: 'uno',
    players: [player('a', 0), player('b', 1), player('c', 2)],
    uno: { ...unoState(st), active: [true, true, true] },
  };
  for (const uid of ['uid-a', 'uid-b', 'uid-c']) await seededAccount(rtdb, uid);
  await gameover.awardGameCoins(rtdb, room, st.over);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 300); // Fase 5: 200 game + 100 first-win
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 150); // 9 pts < 10 pts
  assert.equal((await readAccount(rtdb, 'uid-c')).coins, 100);
});

test('UNO deck_habis (seri): posisi ikut ranking, stats semua drawn', async () => {
  const rtdb = createRtdb({});
  const st = uno.newGame(3);
  st.hands = [[N('number', 1)], [N('number', 5), N('number', 5)], [N('number', 9)]];
  st.over = { winner: null, reason: 'deck_habis' };
  const room = {
    game: 'uno',
    players: [player('a', 0), player('b', 1), player('c', 2)],
    uno: { ...unoState(st), active: [true, true, true] },
  };
  for (const uid of ['uid-a', 'uid-b', 'uid-c']) await seededAccount(rtdb, uid);
  await gameover.awardGameCoins(rtdb, room, st.over);
  // Fewest cards first: a (1 kartu) 200, c (1 kartu, 9 poin) 150, b 100.
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 200);
  assert.equal((await readAccount(rtdb, 'uid-c')).coins, 150);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 100);
  for (const uid of ['uid-a', 'uid-b', 'uid-c']) {
    assert.deepEqual((await readAccount(rtdb, uid)).stats, { played: 1, won: 0, lost: 0, drawn: 1 });
  }
});

test('UNO forfeit: kursi nonaktif (kartu 0) dipaksa posisi terakhir, bukan rank 2', async () => {
  const rtdb = createRtdb({});
  const st = uno.newGame(3);
  // Seat 1 left mid-game: hand returned to the deck (empty = 0 points),
  // which the raw engine ranking would score as rank 2 (+150). The
  // forfeiter must rank last instead (position 3 -> +100 here).
  st.hands = [[], [], [N('number', 9)]];
  st.over = { winner: 0, reason: 'habis' };
  const room = {
    game: 'uno',
    players: [player('a', 0), player('b', 1), player('c', 2)],
    uno: { ...unoState(st), active: [true, false, true] },
  };
  for (const uid of ['uid-a', 'uid-b', 'uid-c']) await seededAccount(rtdb, uid);
  await gameover.awardGameCoins(rtdb, room, st.over);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 300); // Fase 5: 200 game + 100 first-win
  assert.equal((await readAccount(rtdb, 'uid-c')).coins, 150);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 100); // last, not 150
  assert.deepEqual((await readAccount(rtdb, 'uid-b')).stats, { played: 1, won: 0, lost: 1, drawn: 0 });
});

test('Ludo: ranking pawnsHome lalu progress -> 200/150/100/50', async () => {
  const rtdb = createRtdb({});
  const st = ludo.newGame();
  const setTokens = (seat, home, progress) => {
    st.players[seat].tokens = [0, 1, 2, 3].map((i) => ({
      progress: i < home ? 56 : progress,
    }));
  };
  setTokens(0, 4, 0); // winner: 4 home
  setTokens(1, 2, 40); // 2 home, progress 40
  setTokens(2, 2, 10); // 2 home, progress 10
  setTokens(3, 0, 30); // 0 home
  st.winner = 0;
  st.over = true;
  const room = {
    game: 'ludo',
    players: [player('a', 0), player('b', 1), player('c', 2), player('d', 3)],
    ludo: ludoState(st),
  };
  for (const uid of ['uid-a', 'uid-b', 'uid-c', 'uid-d']) await seededAccount(rtdb, uid);
  await gameover.awardGameCoins(rtdb, room, { winner: 0, reason: 'ludo' });
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 300); // Fase 5: 200 game + 100 first-win
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 150);
  assert.equal((await readAccount(rtdb, 'uid-c')).coins, 100);
  assert.equal((await readAccount(rtdb, 'uid-d')).coins, 50);
});

test('Ludo semua_bot (seri): semua posisi 1, +200, stats drawn', async () => {
  const rtdb = createRtdb({});
  const st = ludo.newGame();
  st.winner = -1;
  st.over = true;
  const room = {
    game: 'ludo',
    players: [player('a', 0), player('b', 1)],
    ludo: ludoState(st),
  };
  await seededAccount(rtdb, 'uid-a');
  await seededAccount(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, { winner: -1, reason: 'semua_bot' });
  for (const uid of ['uid-a', 'uid-b']) {
    const a = await readAccount(rtdb, uid);
    assert.equal(a.coins, 200);
    assert.deepEqual(a.stats, { played: 1, won: 0, lost: 0, drawn: 1 });
  }
});

test('Truth: ranking dari skor, seri poin = posisi sama (1224)', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'truth',
    players: [player('a', 0), player('b', 1), player('c', 2), player('d', 3)],
    truth: truthState([
      { id: 'a', points: 30 },
      { id: 'b', points: 30 },
      { id: 'c', points: 10 },
      { id: 'd', points: 0 },
    ]),
  };
  for (const uid of ['uid-a', 'uid-b', 'uid-c', 'uid-d']) await seededAccount(rtdb, uid);
  await gameover.awardGameCoins(rtdb, room, { awards: { topScorer: { playerId: 'a', points: 30 } } });
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 300); // Fase 5: 200 + 100 first-win, tied rank 1
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 300); // Fase 5: 200 + 100 first-win, tied rank 1
  assert.equal((await readAccount(rtdb, 'uid-c')).coins, 100); // rank 3 (1224)
  assert.equal((await readAccount(rtdb, 'uid-d')).coins, 50); // rank 4
  assert.equal((await readAccount(rtdb, 'uid-a')).stats.won, 1);
  assert.equal((await readAccount(rtdb, 'uid-c')).stats.lost, 1);
});

test('Truth tanpa skor (semua_bot): semua posisi 1, stats drawn', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'truth',
    players: [player('a', 0), player('b', 1)],
    truth: truthState([]),
  };
  await seededAccount(rtdb, 'uid-a');
  await seededAccount(rtdb, 'uid-b');
  await gameover.awardGameCoins(rtdb, room, { awards: [], reason: 'semua_bot' });
  for (const uid of ['uid-a', 'uid-b']) {
    const a = await readAccount(rtdb, uid);
    assert.equal(a.coins, 200);
    assert.deepEqual(a.stats, { played: 1, won: 0, lost: 0, drawn: 1 });
  }
});

// ---------- anti-double-award ----------

test('anti-double-award: award 2x (re-broadcast) -> coin hanya sekali', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'chess',
    players: [player('a', 0), player('b', 1)],
    chess: chessState(),
  };
  await seededAccount(rtdb, 'uid-a');
  await seededAccount(rtdb, 'uid-b');
  const result = { result: '1-0', reason: 'checkmate', winnerColor: 'w' };
  const first = await gameover.awardGameCoins(rtdb, room, result);
  const second = await gameover.awardGameCoins(rtdb, room, result);
  assert.equal(first.length, 2);
  assert.deepEqual(second, []);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 300); // Fase 5: 200 game + 100 first-win
  assert.equal((await readAccount(rtdb, 'uid-a')).stats.played, 1);
});

test('anti-double-award: dua panggilan bersamaan (concurrent) -> sekali', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'chess',
    players: [player('a', 0), player('b', 1)],
    chess: chessState(),
  };
  await seededAccount(rtdb, 'uid-a');
  await seededAccount(rtdb, 'uid-b');
  const result = { result: '1-0', reason: 'checkmate', winnerColor: 'w' };
  const [first, second] = await Promise.all([
    gameover.awardGameCoins(rtdb, room, result),
    gameover.awardGameCoins(rtdb, room, result),
  ]);
  assert.equal(first.length + second.length, 2);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 300); // Fase 5: 200 game + 100 first-win
});

test('game baru boleh dapat coin lagi (flag direset per game)', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'chess',
    players: [player('a', 0), player('b', 1)],
    chess: chessState(),
  };
  await seededAccount(rtdb, 'uid-a');
  await gameover.awardGameCoins(rtdb, room, { result: '1-0', reason: 'checkmate', winnerColor: 'w' });
  room.coinsAwarded = false; // what startSession does for a new game
  await gameover.awardGameCoins(rtdb, room, { result: '1-0', reason: 'checkmate', winnerColor: 'w' });
  // Fase 5: game 1 = 200 + 100 first-win (300), game 2 = +200 saja.
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 500);
});

// ---------- tamu / level ----------

test('tamu (tanpa uid) tidak dapat coin, tanpa error', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'chess',
    players: [player('a', 0, null), player('b', 1)], // a = guest
    chess: chessState(),
  };
  await seededAccount(rtdb, 'uid-b');
  const out = await gameover.awardGameCoins(rtdb, room, { result: '1-0', reason: 'checkmate', winnerColor: 'w' });
  assert.equal(out.length, 1); // only the logged-in player
  assert.equal(out[0].player.id, 'b');
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0); // kalah catur = 0
});

test('naik level: +200 coin sekali per level (XP 400 + menang 200 -> level 2)', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'chess',
    players: [player('a', 0), player('b', 1)],
    chess: chessState(),
  };
  await seededAccount(rtdb, 'uid-a', { xp: 400, coins: 0 });
  const out = await gameover.awardGameCoins(rtdb, room, { result: '1-0', reason: 'checkmate', winnerColor: 'w' });
  const a = await readAccount(rtdb, 'uid-a');
  assert.equal(a.xp, 600);
  assert.equal(a.level, 2);
  assert.equal(a.coins, 500); // Fase 5: 200 game + 200 level-up + 100 first-win
  assert.equal(out[0].earned.coins, 500);
  assert.equal(out[0].earned.levelsGained, 1);
});

test('naik level bertahap: tiap level bayar +200 tepat sekali (XP 900, 3x menang)', async () => {
  // One game pays at most 200 XP, so a single game can never jump two
  // levels (500 XP each) — the per-level bonus is verified across
  // consecutive games instead: each level-up pays exactly once.
  const rtdb = createRtdb({});
  const room = {
    game: 'chess',
    players: [player('a', 0), player('b', 1)],
    chess: chessState(),
  };
  await seededAccount(rtdb, 'uid-a', { xp: 900, coins: 0 });
  const win = { result: '1-0', reason: 'checkmate', winnerColor: 'w' };
  await gameover.awardGameCoins(rtdb, room, win); // 900 -> 1100, level 3
  let a = await readAccount(rtdb, 'uid-a');
  assert.equal(a.level, 3);
  assert.equal(a.coins, 500); // Fase 5: 200 game + 200 level-up + 100 first-win
  room.coinsAwarded = false; // new game
  await gameover.awardGameCoins(rtdb, room, win); // 1100 -> 1300, no level-up
  a = await readAccount(rtdb, 'uid-a');
  assert.equal(a.level, 3);
  assert.equal(a.coins, 700); // only the 200 game reward, no bonus
  room.coinsAwarded = false; // new game
  await gameover.awardGameCoins(rtdb, room, win); // 1300 -> 1500, level 4
  a = await readAccount(rtdb, 'uid-a');
  assert.equal(a.level, 4);
  assert.equal(a.coins, 1100); // 700 + 200 game + 200 level-up
});

test('applyGameReward murni: tanpa level-up, bonus 0', () => {
  const account = accounts.newAccount('u1', 'Noir');
  const earned = gameover.applyGameReward(account, { position: 2, drawn: false, forfeited: false });
  assert.deepEqual(earned, { coins: 150, xp: 150, levelsGained: 0, newLevel: 1, newAchievements: [] });
  assert.equal(account.coins, 150);
  assert.equal(account.level, 1);
});
