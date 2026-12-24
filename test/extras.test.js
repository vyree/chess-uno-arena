'use strict';
// Fase 5: achievement (server grant, sekali per akun) + spin gratis
// 1x/hari (bobot server-side) + leaderboard mingguan (server agregasi,
// cache) + tamu tidak terpengaruh. Semua angka datang dari server;
// klien tidak pernah mengirim hadiah, progres, atau peringkat.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const accounts = require('../game/accounts.js');
const achievements = require('../game/achievements.js');
const gameover = require('../game/gameover.js');
const daily = require('../game/daily.js');
const shop = require('../game/shop.js');
const spin = require('../game/spin.js');
const leaderboard = require('../game/leaderboard.js');
const { createRtdb } = require('../game/rtdb.js');
const { validateMessage } = require('../game/validate.js');

// WIB dates as UTC instants: 17:00 UTC = 00:00 WIB next day.
const SAT = new Date('2026-11-06T17:00:00Z'); // Sat 2026-11-07 WIB
const MON = new Date('2026-11-08T17:00:00Z'); // Mon 2026-11-09 WIB
const FRI = new Date('2026-11-05T17:00:00Z'); // Fri 2026-11-06 WIB

function player(id, seat, uid) {
  return { id, nickname: id, seat, uid: uid === undefined ? `uid-${id}` : uid };
}

async function seededAccount(rtdb, uid, patch, now) {
  const account = accounts.newAccount(uid, uid, now || SAT);
  Object.assign(account, patch || {});
  account.level = accounts.levelForXp(account.xp);
  await rtdb.write(accounts.accountPath(uid), account);
  return account;
}

async function readAccount(rtdb, uid) {
  return accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(uid)));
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

// ---------- weekIdFor ----------

test('weekIdFor: minggu = Senin–Minggu WIB (Sabtu 7 Nov -> Senin 2 Nov)', () => {
  assert.equal(accounts.weekIdFor(SAT), '2026-11-02'); // Sabtu 7 Nov
  assert.equal(accounts.weekIdFor(MON), '2026-11-09'); // Senin 9 Nov
  assert.equal(accounts.weekIdFor(new Date('2026-11-07T17:00:00Z')), '2026-11-02'); // Minggu 8 Nov
  assert.equal(accounts.weekIdFor(new Date('2026-11-08T17:00:00Z')), '2026-11-09'); // Senin 9 Nov
});

// ---------- achievements (murni) ----------

test('checkAchievements: menang pertama beri +100 sekali; panggilan ke-2 kosong', () => {
  const a = accounts.newAccount('u1', 'Noir');
  a.stats.won = 1;
  const first = achievements.checkAchievements(a);
  assert.equal(first.length, 1);
  assert.equal(first[0].id, 'first-win');
  assert.equal(first[0].coins, 100);
  assert.equal(a.coins, 100);
  assert.equal(a.achievements['first-win'], true);
  assert.deepEqual(achievements.checkAchievements(a), []);
  assert.equal(a.coins, 100, 'tidak dibayar dua kali');
});

test('grantAchievement: first-buy eksplisit, sekali saja; id tak dikenal -> null', () => {
  const a = accounts.newAccount('u1', 'Noir');
  const g = achievements.grantAchievement(a, 'first-buy');
  assert.equal(g.id, 'first-buy');
  assert.equal(g.coins, 100);
  assert.equal(achievements.grantAchievement(a, 'first-buy'), null);
  assert.equal(achievements.grantAchievement(a, 'palsu'), null);
  assert.equal(a.coins, 100);
});

test('ACHIEVEMENTS: 6 id tetap, semua +100 coin', () => {
  assert.deepEqual(
    achievements.ACHIEVEMENTS.map((x) => x.id),
    ['first-win', 'win-5', 'games-10', 'first-buy', 'streak-7', 'level-5']);
  assert.ok(achievements.ACHIEVEMENTS.every((x) => x.coins === 100));
  assert.equal(achievements.ACHIEVEMENT_COIN_REWARD, 100);
});

// ---------- achievements via game_over / beli / klaim ----------

test('game_over: menang pertama -> first-win +100 (total 300), game ke-2 tanpa bonus lagi', async () => {
  const rtdb = createRtdb({});
  const room = { game: 'chess', players: [player('a', 0), player('b', 1)], chess: chessState(SAT) };
  await seededAccount(rtdb, 'uid-a');
  await seededAccount(rtdb, 'uid-b');
  const win = { result: '1-0', reason: 'checkmate', winnerColor: 'w' };
  const out = await gameover.awardGameCoins(rtdb, room, win, SAT);
  assert.deepEqual(out[0].newAchievements.map((x) => x.id), ['first-win']);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 300); // 200 game + 100 achievement
  assert.equal((await readAccount(rtdb, 'uid-a')).achievements['first-win'], true);
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0); // kalah catur: 0, tanpa achievement
  room.coinsAwarded = false; // game baru
  await gameover.awardGameCoins(rtdb, room, win, SAT);
  assert.equal((await readAccount(rtdb, 'uid-a')).coins, 500); // hanya +200 game
});

test('game_over: menang ke-10 -> games-10; menang ke-5 (akun lama) -> win-5 + first-win', async () => {
  const rtdb = createRtdb({});
  const room = { game: 'chess', players: [player('a', 0), player('b', 1)], chess: chessState(SAT) };
  await seededAccount(rtdb, 'uid-a', { stats: { played: 9, won: 0, lost: 9, drawn: 0 } });
  await seededAccount(rtdb, 'uid-b');
  const loss = { result: '0-1', reason: 'checkmate', winnerColor: 'b' }; // a kalah
  await gameover.awardGameCoins(rtdb, room, loss, SAT);
  const a = await readAccount(rtdb, 'uid-a');
  assert.equal(a.coins, 100); // 0 kalah catur + 100 games-10
  assert.equal(a.achievements['games-10'], true);
  assert.equal(a.achievements['first-win'], undefined, 'kalah bukan menang');

  const rtdb2 = createRtdb({});
  const room2 = { game: 'chess', players: [player('a', 0), player('b', 1)], chess: chessState(SAT) };
  await seededAccount(rtdb2, 'uid-a', { stats: { played: 4, won: 4, lost: 0, drawn: 0 } });
  await seededAccount(rtdb2, 'uid-b');
  await gameover.awardGameCoins(rtdb2, room2,
    { result: '1-0', reason: 'checkmate', winnerColor: 'w' }, SAT);
  const a2 = await readAccount(rtdb2, 'uid-a');
  assert.equal(a2.coins, 400); // 200 game + 100 first-win + 100 win-5
  assert.equal(a2.achievements['first-win'], true);
  assert.equal(a2.achievements['win-5'], true);
});

test('game_over: capai Level 5 -> level-5 +100 (di atas bonus naik level +200)', async () => {
  const rtdb = createRtdb({});
  const room = { game: 'chess', players: [player('a', 0), player('b', 1)], chess: chessState(SAT) };
  await seededAccount(rtdb, 'uid-a', { xp: 1900, coins: 0 });
  await seededAccount(rtdb, 'uid-b');
  const out = await gameover.awardGameCoins(rtdb, room,
    { result: '1-0', reason: 'checkmate', winnerColor: 'w' }, SAT);
  const a = await readAccount(rtdb, 'uid-a');
  assert.equal(a.level, 5);
  // 200 game + 200 naik level + 100 first-win + 100 level-5
  assert.equal(a.coins, 600);
  assert.deepEqual(
    out[0].newAchievements.map((x) => x.id).sort(), ['first-win', 'level-5']);
});

test('beli pertama -> first-buy +100 sekali; beli ke-2 tanpa bonus lagi', async () => {
  const rtdb = createRtdb({});
  await seededAccount(rtdb, 'uid-1', { coins: 5000 });
  const r1 = await shop.buyItem(rtdb, 'uid-1', 'frame', 'basic-1');
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.newAchievements.map((x) => x.id), ['first-buy']);
  const after1 = await readAccount(rtdb, 'uid-1');
  assert.equal(after1.coins, 5000 - 999 + 100); // harga + bonus achievement
  assert.equal(after1.achievements['first-buy'], true);
  const r2 = await shop.buyItem(rtdb, 'uid-1', 'frame', 'basic-2');
  assert.deepEqual(r2.newAchievements, []);
  assert.equal((await readAccount(rtdb, 'uid-1')).coins, 5000 - 999 - 999 + 100);
});

test('klaim daily: streak 7 -> streak-7 +100 (di atas hadiah harian 350)', async () => {
  const rtdb = createRtdb({});
  await seededAccount(rtdb, 'uid-1', {
    daily: { lastClaimDate: '2026-11-06', streak: 6, lastSpinDate: null },
  }, FRI);
  const r = await daily.claimDaily(rtdb, 'uid-1', SAT);
  assert.equal(r.ok, true);
  assert.equal(r.coins, 450); // 350 Sabtu + 100 streak-7
  assert.deepEqual(r.newAchievements.map((x) => x.id), ['streak-7']);
  const a = await readAccount(rtdb, 'uid-1');
  assert.equal(a.daily.streak, 7);
  assert.equal(a.coins, 450);
});

// ---------- XP mingguan ----------

test('weekly XP: diakumulasi dalam minggu yang sama, reset saat ganti minggu', async () => {
  const rtdb = createRtdb({});
  const room = { game: 'chess', players: [player('a', 0), player('b', 1)], chess: chessState(SAT) };
  await seededAccount(rtdb, 'uid-a');
  await seededAccount(rtdb, 'uid-b');
  const win = { result: '1-0', reason: 'checkmate', winnerColor: 'w' };
  await gameover.awardGameCoins(rtdb, room, win, SAT);
  let a = await readAccount(rtdb, 'uid-a');
  assert.deepEqual(a.weekly, { weekId: '2026-11-02', xp: 200 });
  room.coinsAwarded = false;
  await gameover.awardGameCoins(rtdb, room, win, MON); // minggu baru
  a = await readAccount(rtdb, 'uid-a');
  assert.deepEqual(a.weekly, { weekId: '2026-11-09', xp: 200 }); // reset, bukan 400
});

// ---------- spin ----------

test('pickSpinPrize: batas bobot 20/30/50/100/200 terpetakan benar', () => {
  assert.equal(spin.pickSpinPrize(() => 0), 20);
  assert.equal(spin.pickSpinPrize(() => 0.299), 20);
  assert.equal(spin.pickSpinPrize(() => 0.30), 30);
  assert.equal(spin.pickSpinPrize(() => 0.549), 30);
  assert.equal(spin.pickSpinPrize(() => 0.55), 50);
  assert.equal(spin.pickSpinPrize(() => 0.749), 50);
  assert.equal(spin.pickSpinPrize(() => 0.75), 100);
  assert.equal(spin.pickSpinPrize(() => 0.899), 100);
  assert.equal(spin.pickSpinPrize(() => 0.90), 200);
  assert.equal(spin.pickSpinPrize(() => 0.999), 200);
});

test('spin: bobot total 100, semua hadiah 20–200, expected value 58.5', () => {
  assert.equal(spin.SPIN_TOTAL_WEIGHT, 100);
  assert.equal(spin.SPIN_PRIZES.reduce((s, p) => s + p.weight, 0), 100);
  assert.deepEqual(spin.SPIN_PRIZES.map((p) => p.coins), [20, 30, 50, 100, 200]);
  assert.equal(spin.SPIN_EXPECTED_VALUE, 58.5);
  const ev = spin.SPIN_PRIZES.reduce((s, p) => s + p.coins * p.weight / 100, 0);
  assert.equal(ev, 58.5);
});

test('applySpin: pertama ok, ke-2 di hari sama ditolak, besok boleh lagi', () => {
  const a = accounts.newAccount('u1', 'Noir');
  const first = spin.applySpin(a, SAT, () => 0);
  assert.equal(first.ok, true);
  assert.equal(first.prize, 20);
  assert.equal(a.coins, 20);
  assert.equal(a.daily.lastSpinDate, '2026-11-07');
  const second = spin.applySpin(a, SAT, () => 0.99);
  assert.equal(second.ok, false);
  assert.equal(a.coins, 20, 'spin ke-2 tidak membayar');
  const nextDay = spin.applySpin(a, new Date('2026-11-07T17:00:00Z'), () => 0.99);
  assert.equal(nextDay.ok, true);
  assert.equal(nextDay.prize, 200);
  assert.equal(a.coins, 220);
});

test('spin (stub RTDB): 2x concurrent di hari sama -> hanya satu yang dibayar', async () => {
  const rtdb = createRtdb({});
  await seededAccount(rtdb, 'uid-1', { coins: 0 });
  const [r1, r2] = await Promise.all([
    spin.spin(rtdb, 'uid-1', SAT, () => 0),
    spin.spin(rtdb, 'uid-1', SAT, () => 0.99),
  ]);
  const oks = [r1, r2].filter((r) => r.ok);
  assert.equal(oks.length, 1, 'tepat satu spin lolos');
  assert.equal(oks[0].prize, 20);
  const a = await readAccount(rtdb, 'uid-1');
  assert.equal(a.coins, 20);
  assert.equal(a.daily.lastSpinDate, '2026-11-07');
  // Public view menandai spin hari ini sudah dipakai.
  assert.equal(oks[0].account.spin.usedToday, true);
});

test('spin: uid tanpa akun / uid tidak valid ditolak (spin tidak pernah membuat akun)', async () => {
  const rtdb = createRtdb({});
  assert.equal((await spin.spin(rtdb, 'uid-hantu', SAT)).ok, false);
  assert.equal((await spin.spin(rtdb, null, SAT)).ok, false);
  assert.equal((await spin.spin(rtdb, 'uid/buruk', SAT)).ok, false);
  assert.equal(await rtdb.read(accounts.accountPath('uid-hantu')), null);
});

// ---------- leaderboard ----------

async function seedUsersNode(rtdb, entries, now) {
  // entries: [{ uid, nickname, xp, weeklyXp }] — weekId dari `now`.
  // Ditulis dua arah: node `users` (yang dibaca leaderboard) DAN
  // path per-akun (yang dibaca myRank) — stub RTDB menyimpan tiap
  // path sebagai key terpisah, jadi keduanya harus di-seed.
  const users = {};
  for (const e of entries) {
    const a = accounts.newAccount(e.uid, e.nickname, now);
    a.xp = e.xp;
    a.level = accounts.levelForXp(e.xp);
    a.weekly = { weekId: accounts.weekIdFor(now), xp: e.weeklyXp };
    users[e.uid] = a;
    await rtdb.write(accounts.accountPath(e.uid), a);
  }
  await rtdb.write('users', users);
}

test('leaderboard: ranking XP mingguan desc, seri urut nickname, hanya 3 field publik', async () => {
  const rtdb = createRtdb({});
  leaderboard.resetLeaderboardCache();
  await seedUsersNode(rtdb, [
    { uid: 'u-a', nickname: 'Ari', xp: 500, weeklyXp: 500 },
    { uid: 'u-b', nickname: 'Budi', xp: 300, weeklyXp: 300 },
    { uid: 'u-c', nickname: 'Citra', xp: 300, weeklyXp: 300 },
    { uid: 'u-d', nickname: 'Dewi', xp: 100, weeklyXp: 100 },
    { uid: 'u-e', nickname: 'Eko', xp: 900, weeklyXp: 0 }, // tidak main minggu ini
  ], SAT);
  const lb = await leaderboard.getLeaderboard(rtdb, 'u-b', SAT);
  assert.equal(lb.weekId, '2026-11-02');
  assert.deepEqual(lb.rows.map((r) => r.nickname), ['Ari', 'Budi', 'Citra', 'Dewi']);
  assert.deepEqual(lb.rows.map((r) => r.weeklyXp), [500, 300, 300, 100]);
  assert.deepEqual(Object.keys(lb.rows[0]).sort(), ['level', 'nickname', 'weeklyXp']);
  assert.equal(lb.myRank, 2); // 1 pemain di atas Budi
  assert.equal(lb.myWeeklyXp, 300);
  // Top 10: hanya 4 pemain aktif minggu ini, Eko (0 XP) tidak masuk.
  assert.equal(lb.rows.length, 4);
});

test('leaderboard: cache 5 menit — panggilan ke-2 tidak baca ulang users', async () => {
  const raw = createRtdb({});
  leaderboard.resetLeaderboardCache();
  await seedUsersNode(raw, [{ uid: 'u-a', nickname: 'Ari', xp: 500, weeklyXp: 500 }], SAT);
  let usersReads = 0;
  const rtdb = {
    ...raw,
    read: async (p) => { if (p === 'users') usersReads++; return raw.read(p); },
  };
  await leaderboard.getLeaderboard(rtdb, null, SAT);
  assert.equal(usersReads, 1);
  await leaderboard.getLeaderboard(rtdb, null, SAT);
  assert.equal(usersReads, 1, 'cache dipakai, users tidak dibaca ulang');
  leaderboard.resetLeaderboardCache();
  await leaderboard.getLeaderboard(rtdb, null, SAT);
  assert.equal(usersReads, 2, 'setelah reset, users dibaca lagi');
});

test('leaderboard: tamu (uid null) boleh lihat rows, myRank null', async () => {
  const rtdb = createRtdb({});
  leaderboard.resetLeaderboardCache();
  await seedUsersNode(rtdb, [{ uid: 'u-a', nickname: 'Ari', xp: 500, weeklyXp: 500 }], SAT);
  const lb = await leaderboard.getLeaderboard(rtdb, null, SAT);
  assert.equal(lb.rows.length, 1);
  assert.equal(lb.myRank, null);
  assert.equal(lb.myWeeklyXp, 0);
});

test('leaderboard: pemain tanpa XP minggu ini -> myRank null, bukan rank palsu', async () => {
  const rtdb = createRtdb({});
  leaderboard.resetLeaderboardCache();
  await seedUsersNode(rtdb, [{ uid: 'u-a', nickname: 'Ari', xp: 500, weeklyXp: 500 }], SAT);
  await seededAccount(rtdb, 'uid-1', { xp: 900 }); // weekly 0
  const lb = await leaderboard.getLeaderboard(rtdb, 'uid-1', SAT);
  assert.equal(lb.myRank, null);
  assert.equal(lb.myWeeklyXp, 0);
});

// ---------- tamu tidak terpengaruh ----------

test('tamu (tanpa uid) main game -> tanpa achievement, tanpa error', async () => {
  const rtdb = createRtdb({});
  const room = {
    game: 'chess',
    players: [player('a', 0, null), player('b', 1)], // a = tamu
    chess: chessState(SAT),
  };
  await seededAccount(rtdb, 'uid-b');
  const out = await gameover.awardGameCoins(rtdb, room,
    { result: '1-0', reason: 'checkmate', winnerColor: 'w' }, SAT);
  assert.equal(out.length, 1); // hanya pemain login
  assert.equal(out[0].player.id, 'b');
  assert.equal((await readAccount(rtdb, 'uid-b')).coins, 0); // kalah catur: 0, tanpa achievement
});

// ---------- validator: spin/leaderboard tanpa data ----------

test('validator: spin + leaderboard diterima tanpa data; hadiah kiriman klien dibuang', () => {
  assert.equal(validateMessage(JSON.stringify({ type: 'spin', data: {} })).ok, true);
  assert.equal(validateMessage(JSON.stringify({ type: 'leaderboard', data: {} })).ok, true);
  const forged = validateMessage(JSON.stringify({ type: 'spin', data: { prize: 200 } }));
  assert.equal(forged.ok, true);
  assert.deepEqual(forged.data, {}, 'angka hadiah dari klien tidak diteruskan');
});

// ---------- publicAccount: achievement + spin + weeklyXp ----------

test('publicAccount: bawa daftar achievement + status spin + XP mingguan', () => {
  const a = accounts.newAccount('u1', 'Noir', SAT);
  a.achievements['first-win'] = true;
  a.daily.lastSpinDate = '2026-11-07';
  a.weekly = { weekId: '2026-11-02', xp: 250 };
  const pub = accounts.publicAccount(a, SAT);
  assert.deepEqual(pub.achievements, ['first-win']);
  assert.equal(pub.spin.usedToday, true);
  assert.equal(pub.weeklyXp, 250);
  const stale = accounts.publicAccount({ ...a, weekly: { weekId: '2026-10-26', xp: 250 } }, SAT);
  assert.equal(stale.weeklyXp, 0, 'minggu lama tidak dihitung');
});

// ---------- WS: tamu ditolak spin, tamu boleh lihat leaderboard ----------

const PORT = 3247;
// BUG #8 (2026-11-07): a unique run id — the health check only
// accepts a /healthz that echoes it, so a stale server from an
// earlier run (or another agent's run on the same port) can never
// poison this run.
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
let server = null;

function startServer(port) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID, COUNTDOWN_MS: '300' },
    stdio: 'ignore',
  });
}

async function waitHealthy(port) {
  const start = Date.now();
  for (;;) {
    try {
            // BUG #8 (2026-11-07): the fetch MUST time out (a wedged server
      // used to hang the suite for ~11 min) and the body must echo
      // this run's id (a stale server on the port answers too).
const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error(`server tidak mau naik di port ${port} (mungkin dipakai server lain)`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('WS: tamu kirim spin -> ditolak ramah; tamu kirim leaderboard -> dapat ranking publik', async (t) => {
  server = startServer(PORT);
  await waitHealthy(PORT);
  t.after(() => { if (server) server.kill('SIGKILL'); });
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const inbox = [];
  ws.on('message', (raw) => { inbox.push(JSON.parse(raw.toString())); });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  ws.send(JSON.stringify({ type: 'hello', data: { nickname: 'TamuSpin' } }));
  await sleep(500);
  assert.ok(inbox.some((m) => m.type === 'welcome'), 'hello tamu diterima');
  ws.send(JSON.stringify({ type: 'spin', data: {} }));
  await sleep(500);
  const err = inbox.find((m) => m.type === 'error');
  assert.ok(err, 'server menolak spin tamu');
  assert.match(err.message, /Masuk dengan Google/);
  assert.equal(inbox.some((m) => m.type === 'account'), false, 'tamu tidak menerima state akun');
  ws.send(JSON.stringify({ type: 'leaderboard', data: {} }));
  await sleep(500);
  const lb = inbox.find((m) => m.type === 'leaderboard');
  assert.ok(lb, 'tamu tetap boleh melihat leaderboard publik');
  assert.ok(Array.isArray(lb.rows), 'rows berupa array');
  assert.equal(lb.myRank, null, 'tamu tidak punya peringkat sendiri');
  ws.close();
});
