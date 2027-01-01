'use strict';
// Profile sync, Tahap F (audit + tes anti-abuse, plan §3.7 / §6):
// 1 akun = 1x klaim — daily login, daily draw (spin), misi,
// achievement dan gift inbox tidak bisa di-claim lagi walau ganti
// perangkat. Penegakan server-side per akun: semua jalur klaim
// membaca akun segar + mengecek tanggal/flag DI DALAM
// rtdb.runLocked(uid), dan tanggal dihitung server (WIB) —
// klien tidak pernah mengirim tanggal, uid, atau jumlah coin.
//
// Cara tes ini memodelkan "perangkat lain": state klaim hidup
// HANYA di RTDB (tidak ada flag klaim di localStorage, tidak ada
// state per-socket), jadi klaim dari perangkat B adalah panggilan
// klaim kedua dengan uid yang sama terhadap akun server yang sama.
// Replay lintas perangkat lewat WS live dengan uid terverifikasi
// tidak bisa dites di sandbox (tanpa FIREBASE_PROJECT_ID, hello
// dengan idToken ditolak — token tidak pernah dipercaya buta);
// sebagai gantinya tes live di bawah membuktikan route WS
// mengabaikan uid/tanggal palsu di payload dan menolak tamu.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const accounts = require('../game/accounts.js');
const daily = require('../game/daily.js');
const spin = require('../game/spin.js');
const inbox = require('../game/inbox.js');
const { createRtdb } = require('../game/rtdb.js');
const { validateMessage } = require('../game/validate.js');

const UID = 'uid-abuse-1';
// WIB dates as UTC instants: 17:00 UTC = 00:00 WIB next day.
const SAT = new Date('2026-11-06T17:00:00Z'); // Sat 2026-11-07 WIB
const MON = new Date('2026-11-08T17:00:00Z'); // Mon 2026-11-09 WIB
const TUE = new Date('2026-11-09T17:00:00Z'); // Tue 2026-11-10 WIB
const NOW = new Date('2026-11-07T14:00:00+07:00').getTime();
const FUTURE = NOW + 7 * 24 * 3600 * 1000;

async function seedAccount(rtdb, uid, now) {
  const a = accounts.newAccount(uid || UID, 'Noir', now);
  await rtdb.write(accounts.accountPath(uid || UID), a);
  return a;
}

async function storedCoins(rtdb, uid) {
  const a = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(uid || UID)));
  return a.coins;
}

// Two "devices" are two independent claim attempts against the same
// server-side account (same uid, same stub RTDB). The device label
// exists only to make the replay scenario readable — the server
// never sees it.
async function claimDailyAsDevice(rtdb, uid, now) {
  return daily.claimDaily(rtdb, uid, now);
}

// ---------- (1) dua claimDaily bersamaan ----------

test('anti-abuse (1): dua claimDaily bersamaan (satu uid) -> hanya satu dibayar', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, UID, MON);
  const [a, b] = await Promise.all([
    claimDailyAsDevice(rtdb, UID, MON),
    claimDailyAsDevice(rtdb, UID, MON),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1, 'tepat satu klaim sukses');
  assert.equal(await storedCoins(rtdb), 200, 'Senin WIB = 200, sekali saja');
});

// ---------- (2) replay lintas perangkat ----------

test('anti-abuse (2): klaim daily di perangkat A -> perangkat B klaim lagi hari yang sama -> ditolak', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, UID, MON);
  const fromA = await claimDailyAsDevice(rtdb, UID, MON);
  assert.equal(fromA.ok, true);
  assert.equal(fromA.coins, 200);
  const fromB = await claimDailyAsDevice(rtdb, UID, MON);
  assert.equal(fromB.ok, false, 'perangkat B ditolak di hari yang sama');
  assert.match(fromB.error, /sudah diklaim/);
  assert.equal(await storedCoins(rtdb), 200, 'tidak ada pembayaran kedua');
  // Perangkat B mencoba lagi (spam) — tetap ditolak.
  assert.equal((await claimDailyAsDevice(rtdb, UID, MON)).ok, false);
  assert.equal(await storedCoins(rtdb), 200);
});

// ---------- (3) klaim ulang setelah re-login ----------

test('anti-abuse (3): klaim ulang setelah re-login di hari yang sama -> ditolak', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, UID, SAT);
  assert.equal((await daily.claimDaily(rtdb, UID, SAT)).ok, true); // Sabtu = 350
  assert.equal(await storedCoins(rtdb), 350);
  // Re-login: hello memuat ulang akun dari server (loadOrCreate) —
  // state klaim ikut akun, tidak pernah di-reset oleh login baru.
  const reloaded = await accounts.loadOrCreate(rtdb, UID, 'Noir', SAT);
  assert.equal(reloaded.daily.lastClaimDate, '2026-11-07');
  const afterLogin = await daily.claimDaily(rtdb, UID, SAT);
  assert.equal(afterLogin.ok, false, 're-login tidak membuka klaim kedua');
  assert.equal(await storedCoins(rtdb), 350);
});

// ---------- (4) spin / gift / misi ganda ----------

test('anti-abuse (4a): spin dua kali di hari yang sama -> kedua ditolak', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, UID, MON);
  const first = await spin.spin(rtdb, UID, MON, () => 0.05); // roll 5 -> 20 coin
  assert.equal(first.ok, true);
  assert.equal(first.prize, 20);
  assert.equal(await storedCoins(rtdb), 20);
  // Concurrent burst + sequential retry: keduanya ditolak.
  const [a, b] = await Promise.all([
    spin.spin(rtdb, UID, MON, () => 0.05),
    spin.spin(rtdb, UID, MON, () => 0.05),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 0, 'tidak ada spin kedua yang dibayar');
  assert.equal((await spin.spin(rtdb, UID, MON, () => 0.05)).ok, false);
  const stored = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(UID)));
  assert.equal(stored.coins, 20, 'hadiah spin hanya sekali');
  assert.equal(stored.daily.lastSpinDate, '2026-11-09');
});

test('anti-abuse (4b): claimGift dua kali -> kedua ditolak', async () => {
  const rtdb = createRtdb({});
  await rtdb.write(inbox.INBOX_MESSAGES_PATH, {
    'm-gift-1': {
      id: 'm-gift-1', type: 'gift', title: 'Bonus', body: 'Hadiah tes',
      gift: { coins: 500, avatarId: null, frameId: null },
      createdAt: NOW - 1000, expiresAt: FUTURE,
    },
  });
  await seedAccount(rtdb, UID, MON);
  // The account must predate the message (Sensei 2026-11-08): a
  // gift sent before the account existed is invisible to it.
  const acc = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(UID)));
  acc.profile.createdAt = NOW - 10000;
  await rtdb.write(accounts.accountPath(UID), acc);
  const [a, b] = await Promise.all([
    inbox.claimGift(rtdb, UID, 'm-gift-1', NOW),
    inbox.claimGift(rtdb, UID, 'm-gift-1', NOW),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1, 'tepat satu klaim sukses');
  assert.equal((await inbox.claimGift(rtdb, UID, 'm-gift-1', NOW)).ok, false, 'klaim kedua ditolak');
  assert.equal(await storedCoins(rtdb), 500, 'hadiah hanya dibayar sekali');
  const stored = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(UID)));
  assert.equal(stored.inbox['m-gift-1'].claimed, true);
});

test('anti-abuse (4c): claimMission dua kali -> kedua ditolak; bonus all-clear hanya sekali', async () => {
  const rtdb = createRtdb({});
  const seeded = accounts.newAccount(UID, 'Noir', SAT); // rotate game = chess
  daily.applyMissionProgress(seeded, 'chess', { position: 1, drawn: false }, SAT);
  await rtdb.write(accounts.accountPath(UID), seeded);
  const [a, b] = await Promise.all([
    daily.claimMission(rtdb, UID, 'play-1', SAT),
    daily.claimMission(rtdb, UID, 'play-1', SAT),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1, 'tepat satu klaim sukses');
  assert.equal(await storedCoins(rtdb), 100);
  assert.equal((await daily.claimMission(rtdb, UID, 'play-1', SAT)).ok, false);
  // Klaim dua misi tersisa: yang ketiga membayar 100 + bonus 200.
  assert.deepEqual(
    await daily.claimMission(rtdb, UID, 'win-1', SAT).then((r) => ({ ok: r.ok, coins: r.coins, bonus: r.bonus })),
    { ok: true, coins: 100, bonus: 0 },
  );
  const third = await daily.claimMission(rtdb, UID, 'rotate-1', SAT);
  assert.deepEqual({ ok: third.ok, coins: third.coins, bonus: third.bonus }, { ok: true, coins: 300, bonus: 200 });
  assert.equal(await storedCoins(rtdb), 500, 'total misi 500/hari, tanpa ganda');
  // Setelah bonus dibayar, klaim ulang misi ketiga tetap ditolak.
  assert.equal((await daily.claimMission(rtdb, UID, 'rotate-1', SAT)).ok, false);
  assert.equal(await storedCoins(rtdb), 500);
});

// ---------- (5) jam perangkat dimundurkan ----------

test('anti-abuse (5): jam perangkat dimundurkan — validator membuang tanggal klien, server menilai dari jam sendiri (WIB)', () => {
  // Klien mencoba mengirim tanggal/uid/jumlah lewat payload klaim:
  // validator membangun ulang data dari allowlist saja — field
  // tanggal, uid dan coin tidak pernah sampai ke route.
  for (const type of ['claim_daily', 'spin']) {
    const v = validateMessage(JSON.stringify({
      type, data: { date: '2026-11-08', today: '2026-11-08', uid: 'uid-korban', coins: 99999 },
    }));
    assert.equal(v.ok, true);
    assert.deepEqual(v.data, {}, `${type}: payload klien dibuang total`);
  }
  for (const [type, data] of [
    ['claim_mission', { missionId: 'play-1', date: '2026-11-08', uid: 'uid-korban' }],
    ['claim_gift', { msgId: 'm-gift-1', date: '2026-11-08', uid: 'uid-korban' }],
    ['buy_item', { kind: 'avatar', id: 'm1', price: 0, date: '2026-11-08' }],
  ]) {
    const v = validateMessage(JSON.stringify({ type, data }));
    assert.equal(v.ok, true);
    assert.equal(v.data.date, undefined, `${type}: tanggal klien tidak diteruskan`);
    assert.equal(v.data.uid, undefined, `${type}: uid klien tidak diteruskan`);
    assert.equal(v.data.coins, undefined, `${type}: coin klien tidak diteruskan`);
    assert.equal(v.data.price, undefined, `${type}: harga klien tidak diteruskan`);
  }
});

test('anti-abuse (5b): tanggal penentu adalah jam server — klaim kedua di hari server yang sama ditolak, esok hari server dibayar lagi', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, UID, MON);
  assert.equal((await daily.claimDaily(rtdb, UID, MON)).ok, true);
  // "Perangkat yang jamnya dimundurkan ke kemarin" tidak punya cara
  // menyampaikan tanggal itu ke server: route memanggil claimDaily
  // tanpa `now`, jadi todayWIB memakai jam server (MON) — klaim
  // kedua tetap ditolak.
  assert.equal((await daily.claimDaily(rtdb, UID, MON)).ok, false);
  assert.equal(await storedCoins(rtdb), 200);
  // Begitu jam SERVER berganti hari (TUE), klaim baru dibayar lagi —
  // yang bergerak adalah kalender server, bukan perangkat.
  const next = await daily.claimDaily(rtdb, UID, TUE);
  assert.equal(next.ok, true);
  assert.equal(next.coins, 200);
  assert.equal(await storedCoins(rtdb), 400);
});

// ---------- live: route WS mengabaikan uid/tanggal palsu ----------

const PORT = 3260; // bebas: 3217-3219, 3241-3247, 3249-3250, 3252-3256, 3258-3259 terpakai tes lain
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
let server = null;

function startServer(port) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID, COUNTDOWN_MS: '300' },
    stdio: 'ignore',
  });
}

async function waitHealthy(port) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (res.ok && (await res.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server tidak sehat di port ${port} (mungkin dipakai server lain)`);
}

function wsHello(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', data: { nickname: 'TamuAbus' } })));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'welcome') resolve(ws);
    });
    ws.on('error', reject);
  });
}

function wsWaitError(ws, timeoutMs) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout menunggu error')), timeoutMs || 5000);
    const h = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'error') { clearTimeout(t); ws.off('message', h); resolve(m); }
    };
    ws.on('message', h);
  });
}

test('live: tamu mengirim klaim dengan uid + tanggal palsu -> semua ditolak sebagai tamu (payload diabaikan)', async () => {
  server = startServer(PORT);
  await waitHealthy(PORT);
  const ws = await wsHello(PORT);
  try {
    // Setiap jalur klaim dicoba dengan uid korban + tanggal kemarin
    // di payload — route hanya melihat player.uid sesi (null untuk
    // tamu) dan tidak pernah membaca field-field ini.
    const attempts = [
      ['claim_daily', { uid: 'uid-korban', date: '2026-11-08' }],
      ['claim_mission', { missionId: 'play-1', uid: 'uid-korban', date: '2026-11-08' }],
      ['spin', { uid: 'uid-korban', date: '2026-11-08' }],
      ['claim_gift', { msgId: 'm-gift-1', uid: 'uid-korban', date: '2026-11-08' }],
      ['buy_item', { kind: 'avatar', id: 'm1', price: 0, uid: 'uid-korban' }],
    ];
    for (const [type, data] of attempts) {
      ws.send(JSON.stringify({ type, data }));
      const err = await wsWaitError(ws);
      assert.match(err.message, /Masuk dengan Google dulu/, `${type}: tamu ditolak, bukan klaim korban`);
    }
  } finally {
    ws.close();
    server.kill();
    server = null;
  }
});
