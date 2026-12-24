'use strict';
// Fase 3: daily login claim (1x/hari WIB, streak, hadiah ikut hari)
// + daily missions (3/hari, progres dari hasil game server-side,
// klaim eksplisit, bonus +200 saat ketiganya diklaim). Semua angka
// datang dari server; klien hanya mengirim "claim" (+ id misi dari
// allowlist tetap). Currency is COIN everywhere.
const test = require('node:test');
const assert = require('node:assert/strict');
const accounts = require('../game/accounts.js');
const daily = require('../game/daily.js');
const gameover = require('../game/gameover.js');
const { createRtdb } = require('../game/rtdb.js');
const { validateMessage } = require('../game/validate.js');

// WIB dates as UTC instants: 17:00 UTC = 00:00 WIB next day.
const SAT = new Date('2026-11-06T17:00:00Z'); // Sat 2026-11-07 WIB
const SUN = new Date('2026-11-07T17:00:00Z'); // Sun 2026-11-08 WIB
const MON = new Date('2026-11-08T17:00:00Z'); // Mon 2026-11-09 WIB
const TUE = new Date('2026-11-09T17:00:00Z'); // Tue 2026-11-10 WIB
const WED = new Date('2026-11-10T17:00:00Z'); // Wed 2026-11-11 WIB
const FRI = new Date('2026-11-12T17:00:00Z'); // Fri 2026-11-13 WIB

function freshAccount(now) {
  return accounts.newAccount('uid-1', 'Noir', now);
}

// Chess state that passes the coin validator (Sensei 2026-11-08):
// 10 plies (history.length - 1) + started 2 min before `now`.
function chessState(now) {
  const nowMs = now instanceof Date ? now.getTime() : now;
  return {
    history: Array.from({ length: 11 }, (_, i) => `pos${i}`),
    startedAt: nowMs - 120000,
  };
}

// ---------- rotation (misi 3) ----------

test('rotateGameFor: deterministik per tanggal WIB, siklus 3 hari Ludo-UNO-Catur', () => {
  // 2026-11-07 = day-of-year 311 (311 % 3 = 2) -> Catur.
  assert.equal(accounts.rotateGameFor('2026-11-07'), 'chess');
  assert.equal(accounts.rotateGameFor('2026-11-08'), 'ludo'); // 312 % 3 = 0
  assert.equal(accounts.rotateGameFor('2026-11-09'), 'uno'); // 313 % 3 = 1
  assert.equal(accounts.rotateGameFor('2026-11-10'), 'chess'); // 314 % 3 = 2
  assert.equal(accounts.rotateGameFor('2026-11-11'), 'ludo');
  assert.equal(accounts.rotateGameFor('bukan-tanggal'), 'ludo');
  assert.deepEqual(accounts.ROTATE_GAMES, ['ludo', 'uno', 'chess']);
  const a = freshAccount(SAT);
  assert.equal(a.missions.list[2].type, 'rotate');
  assert.equal(a.missions.list[2].game, 'chess');
  assert.equal(a.missions.bonusClaimed, false);
});

test('yesterdayWIB: sehari sebelum tanggal WIB (lintas bulan)', () => {
  assert.equal(accounts.yesterdayWIB('2026-11-09'), '2026-11-08');
  assert.equal(accounts.yesterdayWIB('2026-11-01'), '2026-10-31');
  assert.equal(accounts.yesterdayWIB('bukan-tanggal'), null);
});

// ---------- daily login ----------

test('hadiah login ikut hari WIB: Senin 200, Jumat 200, Sabtu/Minggu 350', () => {
  assert.equal(accounts.dailyCoinsFor('2026-11-09'), 200); // Senin
  assert.equal(accounts.dailyCoinsFor('2026-11-13'), 200); // Jumat
  assert.equal(accounts.dailyCoinsFor('2026-11-07'), 350); // Sabtu
  assert.equal(accounts.dailyCoinsFor('2026-11-08'), 350); // Minggu
});

test('applyDailyClaim: klaim pertama Senin +200, streak 1; klaim 2x sehari ditolak', () => {
  const a = freshAccount(MON);
  const first = daily.applyDailyClaim(a, MON);
  assert.deepEqual(first, { ok: true, coins: 200 });
  assert.equal(a.coins, 200);
  assert.equal(a.daily.streak, 1);
  assert.equal(a.daily.lastClaimDate, '2026-11-09');
  const second = daily.applyDailyClaim(a, MON);
  assert.equal(second.ok, false);
  assert.equal(a.coins, 200); // no double pay
  assert.equal(a.daily.streak, 1);
});

test('applyDailyClaim: akhir pekan +350, tanpa bonus hari ke-7', () => {
  const a = freshAccount(SAT);
  assert.deepEqual(daily.applyDailyClaim(a, SAT), { ok: true, coins: 350 });
  const b = freshAccount(SUN);
  assert.deepEqual(daily.applyDailyClaim(b, SUN), { ok: true, coins: 350 });
});

test('applyDailyClaim: streak naik di hari berturut-turut, reset ke 1 bila bolos sehari', () => {
  const a = freshAccount(MON);
  daily.applyDailyClaim(a, MON); // streak 1
  daily.applyDailyClaim(a, TUE); // streak 2
  assert.equal(a.daily.streak, 2);
  const b = freshAccount(MON);
  daily.applyDailyClaim(b, MON); // streak 1
  daily.applyDailyClaim(b, WED); // skipped Tuesday -> reset
  assert.equal(b.daily.streak, 1);
  assert.equal(b.daily.lastClaimDate, '2026-11-11');
});

test('claimDaily (stub RTDB): klaim 2x bersamaan -> hanya satu yang dibayar', async () => {
  const rtdb = createRtdb({});
  const seeded = accounts.newAccount('uid-1', 'Noir', MON);
  await rtdb.write(accounts.accountPath('uid-1'), seeded);
  const [r1, r2] = await Promise.all([
    daily.claimDaily(rtdb, 'uid-1', MON),
    daily.claimDaily(rtdb, 'uid-1', MON),
  ]);
  const paid = [r1, r2].filter((r) => r.ok);
  assert.equal(paid.length, 1);
  assert.equal(paid[0].coins, 200);
  const stored = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath('uid-1')));
  assert.equal(stored.coins, 200);
  assert.equal(stored.daily.streak, 1);
  // Public view carries the claim state for the Me screen.
  assert.equal(paid[0].account.daily.claimedToday, true);
  assert.equal(paid[0].account.daily.rewardToday, 200);
  assert.equal(paid[0].account.daily.streak, 1);
});

test('claimDaily: uid tanpa akun ditolak (claim tidak pernah membuat akun)', async () => {
  const rtdb = createRtdb({});
  const r = await daily.claimDaily(rtdb, 'uid-hantu', MON);
  assert.equal(r.ok, false);
  assert.equal(await rtdb.read(accounts.accountPath('uid-hantu')), null);
  assert.equal((await daily.claimDaily(rtdb, 'uid/buruk', MON)).ok, false);
});

// ---------- mission reset ----------

test('ensureMissionsToday: ganti tanggal -> set baru, progres lama hilang', () => {
  const a = freshAccount(SAT);
  a.missions.list[0].progress = 1;
  a.missions.list[0].done = true;
  a.missions.list[0].claimed = true;
  a.missions.bonusClaimed = true;
  assert.equal(daily.ensureMissionsToday(a, SAT), false); // same day
  assert.equal(a.missions.list[0].done, true);
  assert.equal(daily.ensureMissionsToday(a, SUN), true); // new day
  assert.equal(a.missions.date, '2026-11-08');
  assert.equal(a.missions.list[2].game, 'ludo'); // Sunday rotation
  assert.deepEqual(a.missions.list.map((m) => m.done), [false, false, false]);
  assert.deepEqual(a.missions.list.map((m) => m.claimed), [false, false, false]);
  assert.equal(a.missions.bonusClaimed, false);
});

// ---------- mission progress ----------

test('applyMissionProgress: menang Catur di hari Catur -> ketiganya selesai', () => {
  const a = freshAccount(SAT); // rotate game = chess
  const changed = daily.applyMissionProgress(a, 'chess', { position: 1, drawn: false }, SAT);
  assert.equal(changed, true);
  assert.deepEqual(a.missions.list.map((m) => m.done), [true, true, true]);
});

test('applyMissionProgress: kalah -> main + rotasi selesai, menang tidak', () => {
  const a = freshAccount(SAT);
  daily.applyMissionProgress(a, 'chess', { position: 2, drawn: false }, SAT);
  assert.deepEqual(a.missions.list.map((m) => m.done), [true, false, true]);
});

test('applyMissionProgress: seri bukan menang; game lain tidak isi rotasi', () => {
  const a = freshAccount(SAT); // rotate = chess
  daily.applyMissionProgress(a, 'uno', { position: 1, drawn: true }, SAT);
  assert.deepEqual(a.missions.list.map((m) => m.done), [true, false, false]);
  const b = freshAccount(SAT);
  daily.applyMissionProgress(b, 'uno', { position: 1, drawn: false }, SAT);
  assert.deepEqual(b.missions.list.map((m) => m.done), [true, true, false]);
});

test('applyMissionProgress: Truth (bukan target rotasi) hanya isi main', () => {
  const a = freshAccount(SAT);
  daily.applyMissionProgress(a, 'truth', { position: 2, drawn: false }, SAT);
  assert.deepEqual(a.missions.list.map((m) => m.done), [true, false, false]);
});

// ---------- mission claim ----------

test('applyMissionClaim: belum selesai ditolak; klaim 2x ditolak; bonus +200 di klaim ketiga', () => {
  const a = freshAccount(SAT);
  assert.equal(daily.applyMissionClaim(a, 'play-1', SAT).ok, false); // not done
  daily.applyMissionProgress(a, 'chess', { position: 1, drawn: false }, SAT);
  const first = daily.applyMissionClaim(a, 'play-1', SAT);
  assert.deepEqual(first, { ok: true, coins: 100, bonus: 0 });
  assert.equal(daily.applyMissionClaim(a, 'play-1', SAT).ok, false); // double
  assert.equal(a.coins, 100);
  const second = daily.applyMissionClaim(a, 'win-1', SAT);
  assert.deepEqual(second, { ok: true, coins: 100, bonus: 0 });
  const third = daily.applyMissionClaim(a, 'rotate-1', SAT);
  assert.deepEqual(third, { ok: true, coins: 300, bonus: 200 }); // 100 + bonus
  assert.equal(a.coins, 500); // total 500/day from missions
  assert.equal(a.missions.bonusClaimed, true);
  assert.equal(daily.applyMissionClaim(a, 'tidak-ada', SAT).ok, false);
});

test('claimMission (stub RTDB): klaim 2x bersamaan -> hanya satu yang dibayar', async () => {
  const rtdb = createRtdb({});
  const seeded = accounts.newAccount('uid-1', 'Noir', SAT);
  daily.applyMissionProgress(seeded, 'chess', { position: 1, drawn: false }, SAT);
  await rtdb.write(accounts.accountPath('uid-1'), seeded);
  const [r1, r2] = await Promise.all([
    daily.claimMission(rtdb, 'uid-1', 'play-1', SAT),
    daily.claimMission(rtdb, 'uid-1', 'play-1', SAT),
  ]);
  assert.equal([r1, r2].filter((r) => r.ok).length, 1);
  const stored = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath('uid-1')));
  assert.equal(stored.coins, 100);
  assert.equal(stored.missions.list[0].claimed, true);
  assert.equal((await daily.claimMission(rtdb, 'uid-1', 'palsu', SAT)).ok, false);
  assert.equal((await daily.claimMission(rtdb, 'uid-hantu', 'play-1', SAT)).ok, false);
});

// ---------- validators ----------

test('validator: claim_daily + claim_mission (id allowlist)', () => {
  assert.equal(validateMessage(JSON.stringify({ type: 'claim_daily', data: {} })).ok, true);
  const ok = validateMessage(JSON.stringify({ type: 'claim_mission', data: { missionId: 'win-1' } }));
  assert.equal(ok.ok, true);
  assert.equal(ok.data.missionId, 'win-1');
  assert.equal(validateMessage(JSON.stringify({ type: 'claim_mission', data: { missionId: 'palsu' } })).ok, false);
  assert.equal(validateMessage(JSON.stringify({ type: 'claim_mission', data: {} })).ok, false);
});

// ---------- sanitize (akun lama Fase 1/2) ----------

test('sanitizeAccount: misi lama tanpa game diisi rotasi; list rusak -> set baru', () => {
  const old = accounts.sanitizeAccount({
    missions: {
      date: '2026-11-07',
      list: [
        { id: 'play-1', type: 'play', progress: 1, target: 1, done: false, claimed: false },
        { id: 'win-1', type: 'win', progress: 0, target: 1, done: false, claimed: false },
        { id: 'rotate-1', type: 'rotate', progress: 0, target: 1, done: false, claimed: false },
      ],
    },
  });
  assert.equal(old.missions.list[2].game, 'chess'); // filled from the date
  assert.equal(old.missions.list[0].done, true); // progress drives done
  const broken = accounts.sanitizeAccount({
    missions: { date: '2026-11-07', list: [{ id: 'palsu', type: 'play' }] },
  });
  assert.deepEqual(broken.missions.list.map((m) => m.id), ['play-1', 'win-1', 'rotate-1']);
  assert.equal(broken.missions.list[2].game, 'chess');
  const claimedUndone = accounts.sanitizeAccount({
    missions: {
      date: '2026-11-07',
      list: [
        { id: 'play-1', type: 'play', progress: 0, target: 1, done: false, claimed: true },
        { id: 'win-1', type: 'win', progress: 0, target: 1, done: false, claimed: false },
        { id: 'rotate-1', type: 'rotate', progress: 0, target: 1, done: false, claimed: false, game: 'ludo' },
      ],
    },
  });
  assert.equal(claimedUndone.missions.list[0].claimed, false); // claimed needs done
  assert.equal(claimedUndone.missions.list[2].game, 'ludo'); // valid stored game kept
});

// ---------- integration: game_over -> mission progress -> claim ----------

test('integrasi: menang Catur isi misi; klaim ketiganya total 500 (game coin terpisah)', async () => {
  const rtdb = createRtdb({});
  const player = (id, seat) => ({ id, nickname: id, seat, uid: `uid-${id}` });
  const room = { game: 'chess', players: [player('a', 0), player('b', 1)], chess: chessState(SAT) };
  for (const uid of ['uid-a', 'uid-b']) {
    await rtdb.write(accounts.accountPath(uid), accounts.newAccount(uid, uid, SAT));
  }
  await gameover.awardGameCoins(rtdb, room,
    { result: '1-0', reason: 'checkmate', winnerColor: 'w' }, SAT);
  const a = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath('uid-a')));
  // Fase 5: 200 game + 100 first-win achievement — missions NOT auto-paid.
  assert.equal(a.coins, 300);
  assert.deepEqual(a.missions.list.map((m) => m.done), [true, true, true]);
  assert.deepEqual(a.missions.list.map((m) => m.claimed), [false, false, false]);
  // Loser: play + rotate done, win not.
  const b = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath('uid-b')));
  assert.equal(b.coins, 0); // kalah catur: 0
  assert.deepEqual(b.missions.list.map((m) => m.done), [true, false, true]);
  // Winner claims all three: 100 + 100 + (100 + 200 bonus) = 500.
  await daily.claimMission(rtdb, 'uid-a', 'play-1', SAT);
  await daily.claimMission(rtdb, 'uid-a', 'win-1', SAT);
  const last = await daily.claimMission(rtdb, 'uid-a', 'rotate-1', SAT);
  assert.deepEqual({ coins: last.coins, bonus: last.bonus }, { coins: 300, bonus: 200 });
  const done = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath('uid-a')));
  assert.equal(done.coins, 800); // Fase 5: 300 (200 game + 100 first-win) + 500 missions
  assert.equal(done.missions.bonusClaimed, true);
  // Public view for the Me screen shows the mission set.
  assert.deepEqual(last.account.missions.list.map((m) => m.claimed), [true, true, true]);
  assert.equal(last.account.missions.bonusClaimed, true);
});

test('integrasi: tamu (tanpa uid) main game -> tanpa misi, tanpa error', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'chess',
    players: [{ id: 'a', nickname: 'a', seat: 0, uid: null }, { id: 'b', nickname: 'b', seat: 1, uid: 'uid-b' }],
    chess: chessState(SAT),
  };
  await rtdb.write(accounts.accountPath('uid-b'), accounts.newAccount('uid-b', 'b', SAT));
  const out = await gameover.awardGameCoins(rtdb, room,
    { result: '1-0', reason: 'checkmate', winnerColor: 'w' }, SAT);
  assert.equal(out.length, 1); // only the logged-in player
});
