'use strict';
// Fase 4: toko + pembelian atomik.
// - harga OTORITATIF dari manifest server (itemPrice / resolve*);
//   harga palsu dari klien tidak pernah dibaca (validator membuang
//   field price; buyItem tidak menerima harga sama sekali)
// - beli sukses: saldo berkurang tepat harga + item masuk owned
//   (satu multi-path PATCH, di bawah mutex per-uid)
// - beli ditolak tanpa perubahan: coin tidak cukup, sudah dimiliki,
//   id tak dikenal, tamu tanpa akun
// - beli 2x concurrent: hanya sekali dibayar
// - bingkai free-1/free-2 diberikan saat akun Google dibuat
//   (dan di-backfill saat login lama yang belum memilikinya)
// - clampOwnedCosmetics: hello yang membawa item premium yang tidak
//   dimiliki tidak bisa dipakai untuk pamer
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const accounts = require('../game/accounts.js');
const shop = require('../game/shop.js');
const { createRtdb } = require('../game/rtdb.js');
const { validateMessage } = require('../game/validate.js');
const { resolveAvatar, resolveFrame, itemPrice } = require('../game/cosmetics.js');

const UID = 'uid-shop-1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function seedAccount(rtdb, coins, uid) {
  const a = accounts.newAccount(uid || UID, 'Noir');
  a.coins = coins;
  await rtdb.write(accounts.accountPath(uid || UID), a);
  return a;
}

// ---------- harga otoritatif server ----------

test('itemPrice: harga dari manifest server per tier (COIN, Sensei 7 Nov 12:40)', () => {
  assert.equal(itemPrice('avatar', 'm1'), 1999); // basic
  assert.equal(itemPrice('avatar', 'f4'), 1999);
  assert.equal(itemPrice('avatar', 'm13'), 999); // Tora, Furr Pack: 1999 coret -> 999
  assert.equal(itemPrice('avatar', 'm5'), 9999); // premium
  assert.equal(itemPrice('avatar', 'f6'), 9999);
  // 12 avatar premium dirilis 17 Des 2026 (Sensei): bisa dibeli 9999.
  assert.equal(itemPrice('avatar', 'm7'), 9999);
  assert.equal(itemPrice('avatar', 'f12'), 9999);
  assert.equal(itemPrice('avatar', 'f7'), 9999); // Rin: harga sama, gerbangnya password
  assert.equal(itemPrice('avatar', 'f13'), null); // Vivian eksklusif buyable:false
  assert.equal(itemPrice('avatar', 'm14'), 999);
  assert.equal(itemPrice('avatar', 'f19'), 999);
  assert.equal(itemPrice('frame', 'free-1'), 0); // hadiah tautkan akun
  assert.equal(itemPrice('frame', 'free-2'), 0);
  assert.equal(itemPrice('frame', 'basic-1'), 999);
  assert.equal(itemPrice('frame', 'premium-1'), 4999);
  assert.equal(itemPrice('frame', 'glory-1'), 6999);
  assert.equal(itemPrice('frame', 'glory-2'), 6999);
  assert.equal(itemPrice('avatar', 'xx'), null, 'id tak dikenal -> null');
  assert.equal(itemPrice('frame', 'xx'), null);
  assert.equal(itemPrice('stiker', 'm1'), null, 'kind tak dikenal -> null');
  assert.equal(itemPrice('avatar', null), null);
  assert.equal(itemPrice('avatar', 5), null);
});

test('resolveAvatar/resolveFrame: membawa harga manifest', () => {
  assert.equal(resolveAvatar('m1').price, 1999);
  assert.equal(resolveAvatar('m5').price, 9999);
  assert.equal(resolveFrame('basic-2').price, 999);
  assert.equal(resolveFrame('free-1').price, 0);
  assert.equal(resolveAvatar('xx'), null);
  assert.equal(resolveFrame('xx'), null);
});

// ---------- applyPurchase (murni) ----------

test('applyPurchase: sukses kurangi saldo tepat harga + item masuk owned', () => {
  const a = accounts.newAccount(UID, 'Noir');
  a.coins = 5000;
  const r = shop.applyPurchase(a, 'avatar', 'm2');
  assert.equal(r.ok, true);
  assert.equal(r.price, 1999);
  assert.equal(a.coins, 3001);
  assert.equal(a.owned.avatars.m2, true);
});

test('applyPurchase: coin tidak cukup -> ditolak, saldo + owned tidak berubah', () => {
  const a = accounts.newAccount(UID, 'Noir');
  a.coins = 1998;
  const r = shop.applyPurchase(a, 'avatar', 'm2');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Coin tidak cukup');
  assert.equal(a.coins, 1998);
  assert.equal(a.owned.avatars.m2, undefined);
});

test('applyPurchase: saldo pas harga -> boleh, saldo jadi 0 (tidak negatif)', () => {
  const a = accounts.newAccount(UID, 'Noir');
  a.coins = 999;
  const r = shop.applyPurchase(a, 'frame', 'basic-3');
  assert.equal(r.ok, true);
  assert.equal(a.coins, 0);
});

test('applyPurchase: sudah dimiliki -> ditolak tanpa kurangi coin', () => {
  const a = accounts.newAccount(UID, 'Noir');
  a.coins = 5000;
  a.owned.avatars.m2 = true;
  const r = shop.applyPurchase(a, 'avatar', 'm2');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Item ini sudah kamu miliki');
  assert.equal(a.coins, 5000);
});

test('applyPurchase: id tak dikenal / kind tak dikenal -> ditolak tanpa perubahan', () => {
  const a = accounts.newAccount(UID, 'Noir');
  a.coins = 99999;
  assert.equal(shop.applyPurchase(a, 'avatar', 'zz').ok, false);
  assert.equal(shop.applyPurchase(a, 'frame', 'zz').ok, false);
  assert.equal(shop.applyPurchase(a, 'stiker', 'm1').ok, false);
  assert.equal(a.coins, 99999);
  assert.deepEqual(a.owned, { avatars: {}, frames: {}, cards: {} });
});

// ---------- buyItem (mutex + persist) ----------

test('buyItem: sukses tersimpan — baca ulang saldo + owned cocok', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, 5000);
  const r = await shop.buyItem(rtdb, UID, 'frame', 'premium-1');
  assert.equal(r.ok, true);
  assert.equal(r.price, 4999);
  assert.equal(r.kind, 'frame');
  assert.equal(r.id, 'premium-1');
  const after = await rtdb.read(accounts.accountPath(UID));
  // Fase 5: beli pertama juga memberi achievement first-buy +100.
  assert.equal(after.coins, 101); // 5000 - 4999 + 100 first-buy
  assert.equal(after.owned.frames['premium-1'], true);
  // publicAccount yang dikirim ke pemilik membawa saldo + owned baru
  assert.equal(r.account.coins, 101);
  assert.ok(r.account.ownedFrames.includes('premium-1'));
});

test('buyItem: coin tidak cukup -> ditolak, RTDB tidak berubah', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, 100);
  const r = await shop.buyItem(rtdb, UID, 'avatar', 'm5');
  assert.equal(r.ok, false);
  const after = await rtdb.read(accounts.accountPath(UID));
  assert.equal(after.coins, 100);
  assert.deepEqual(after.owned, { avatars: {}, frames: {}, cards: {} });
});

test('buyItem: sudah dimiliki -> ditolak, coin utuh', async () => {
  const rtdb = createRtdb({});
  const a = await seedAccount(rtdb, 5000);
  a.owned.avatars.m2 = true;
  await rtdb.write(accounts.accountPath(UID), a);
  const r = await shop.buyItem(rtdb, UID, 'avatar', 'm2');
  assert.equal(r.ok, false);
  const after = await rtdb.read(accounts.accountPath(UID));
  assert.equal(after.coins, 5000);
});

test('buyItem: Furr Pack -> bayar harga diskon 999, bukan 1999', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, 1500); // cukup untuk 999, tidak cukup untuk 1999
  const r = await shop.buyItem(rtdb, UID, 'avatar', 'm14');
  assert.equal(r.ok, true);
  assert.equal(r.price, 999);
  const after = await rtdb.read(accounts.accountPath(UID));
  // 1500 - 999 + 100 first-buy.
  assert.equal(after.coins, 601);
  assert.equal(after.owned.avatars.m14, true);
});

test('buyItem: Furr Pack frame -> bayar harga diskon 499, bukan 999', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, 600); // cukup untuk 499, tidak cukup untuk 999
  const r = await shop.buyItem(rtdb, UID, 'frame', 'furr-tiger');
  assert.equal(r.ok, true);
  assert.equal(r.price, 499);
  const after = await rtdb.read(accounts.accountPath(UID));
  // 600 - 499 + 100 first-buy.
  assert.equal(after.coins, 201);
  assert.equal(after.owned.frames['furr-tiger'], true);
});

test('buyItem: id tak dikenal -> ditolak, RTDB tidak berubah', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, 5000);
  const r = await shop.buyItem(rtdb, UID, 'avatar', 'm99');
  assert.equal(r.ok, false);
  const after = await rtdb.read(accounts.accountPath(UID));
  assert.equal(after.coins, 5000);
  assert.deepEqual(after.owned, { avatars: {}, frames: {}, cards: {} });
});

test('buyItem: Vivian eksklusif -> ditolak meski coin cukup', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, 20000); // jauh di atas harga 14999: bukan soal coin
  const r = await shop.buyItem(rtdb, UID, 'avatar', 'f13');
  assert.equal(r.ok, false);
  const after = await rtdb.read(accounts.accountPath(UID));
  assert.equal(after.coins, 20000);
  assert.deepEqual(after.owned, { avatars: {}, frames: {}, cards: {} });
});

test('buyItem: uid tanpa akun -> ditolak (klaim tidak pernah membuat akun)', async () => {
  const rtdb = createRtdb({});
  const r = await shop.buyItem(rtdb, UID, 'avatar', 'm2');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Akun tidak ditemukan — masuk ulang ya');
});

test('buyItem: 2x concurrent item sama -> hanya sekali dibayar', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, 5000);
  const [r1, r2] = await Promise.all([
    shop.buyItem(rtdb, UID, 'avatar', 'm2'),
    shop.buyItem(rtdb, UID, 'avatar', 'm2'),
  ]);
  const oks = [r1, r2].filter((r) => r.ok);
  assert.equal(oks.length, 1, 'tepat satu pembelian lolos');
  assert.equal(oks[0].price, 1999);
  const after = await rtdb.read(accounts.accountPath(UID));
  // Fase 5: 5000 - 1999 + 100 first-buy (sekali saja, walau 2x concurrent).
  assert.equal(after.coins, 3101, 'hanya sekali 1999 yang terpotong');
  assert.equal(after.owned.avatars.m2, true);
});

test('buyItem: 2x concurrent item beda -> keduanya bayar (saldo cukup untuk keduanya)', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, 5000);
  const [r1, r2] = await Promise.all([
    shop.buyItem(rtdb, UID, 'frame', 'basic-1'),
    shop.buyItem(rtdb, UID, 'frame', 'basic-2'),
  ]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  const after = await rtdb.read(accounts.accountPath(UID));
  // Fase 5: 5000 - 999 - 999 + 100 first-buy (hanya pembelian pertama).
  assert.equal(after.coins, 5000 - 999 - 999 + 100);
});

// ---------- validator: harga klien tidak pernah dibaca ----------

test('validate buy_item: hanya {kind, id} yang lolos — harga palsu dibuang', () => {
  const ok = validateMessage(JSON.stringify({
    type: 'buy_item', data: { kind: 'avatar', id: 'm5', price: 1 },
  }));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.data, { kind: 'avatar', id: 'm5' });
  assert.equal('price' in ok.data, false, 'harga kiriman klien tidak diteruskan');
  const badKind = validateMessage(JSON.stringify({
    type: 'buy_item', data: { kind: 'stiker', id: 'm1' },
  }));
  assert.equal(badKind.ok, false);
  const badId = validateMessage(JSON.stringify({
    type: 'buy_item', data: { kind: 'avatar', id: '' },
  }));
  assert.equal(badId.ok, false);
  const noId = validateMessage(JSON.stringify({
    type: 'buy_item', data: { kind: 'avatar' },
  }));
  assert.equal(noId.ok, false);
});

// ---------- bingkai free (hadiah tautkan akun Google) ----------

test('loadOrCreate: akun Google baru langsung punya free-1 + free-2', async () => {
  const rtdb = createRtdb({});
  const a = await accounts.loadOrCreate(rtdb, 'uid-baru', 'Noir', null);
  assert.equal(a.owned.frames['free-1'], true);
  assert.equal(a.owned.frames['free-2'], true);
  assert.equal(a.coins, 0, 'bingkai free tidak memotong coin');
  const stored = await rtdb.read(accounts.accountPath('uid-baru'));
  assert.equal(stored.owned.frames['free-1'], true);
  assert.equal(stored.owned.frames['free-2'], true);
});

test('loadOrCreate: akun lama tanpa free frame di-backfill saat login', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, 2500, 'uid-lama'); // dibuat tanpa free frame
  const a = await accounts.loadOrCreate(rtdb, 'uid-lama', 'Noir', null);
  assert.equal(a.owned.frames['free-1'], true);
  assert.equal(a.owned.frames['free-2'], true);
  assert.equal(a.coins, 2500, 'backfill tidak mengubah saldo');
  const stored = await rtdb.read(accounts.accountPath('uid-lama'));
  assert.equal(stored.owned.frames['free-2'], true);
});

test('loadOrCreate: beli free-1 (sudah dimiliki dari hadiah) -> ditolak', async () => {
  const rtdb = createRtdb({});
  await accounts.loadOrCreate(rtdb, 'uid-free', 'Noir', null);
  const r = await shop.buyItem(rtdb, 'uid-free', 'frame', 'free-1');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Item ini sudah kamu miliki');
});

// ---------- clampOwnedCosmetics ----------

test('clampOwnedCosmetics: milik dipertahankan, bukan milik dibuang, m1 selalu boleh', () => {
  const a = accounts.newAccount(UID, 'Noir');
  a.owned.avatars.m5 = true;
  a.owned.frames['free-1'] = true;
  assert.deepEqual(
    accounts.clampOwnedCosmetics(a, 'm5', 'free-1'),
    { avatar: 'm5', frame: 'free-1' });
  assert.deepEqual(
    accounts.clampOwnedCosmetics(a, 'm6', 'glory-1'),
    { avatar: null, frame: null }, 'premium yang belum dibeli tidak bisa dipakai');
  assert.deepEqual(
    accounts.clampOwnedCosmetics(a, 'm1', null),
    { avatar: 'm1', frame: null }, 'starter m1 gratis untuk semua');
  assert.deepEqual(
    accounts.clampOwnedCosmetics(null, 'm5', 'glory-1'),
    { avatar: 'm5', frame: 'glory-1' }, 'tamu tidak di-clamp');
});

// ---------- WS: tamu tidak boleh membeli ----------

const PORT = 3255; // was 3246 — collided with logger.test.js (Bug #8)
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
    await sleep(100);
  }
}

test('WS: tamu kirim buy_item -> ditolak ramah, bukan error kasar', async (t) => {
  server = startServer(PORT);
  await waitHealthy(PORT);
  t.after(() => { if (server) server.kill('SIGKILL'); });
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const inbox = [];
  ws.on('message', (raw) => { inbox.push(JSON.parse(raw.toString())); });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  ws.send(JSON.stringify({ type: 'hello', data: { nickname: 'TamuBeli' } }));
  await sleep(500);
  assert.ok(inbox.some((m) => m.type === 'welcome'), 'hello tamu diterima');
  ws.send(JSON.stringify({ type: 'buy_item', data: { kind: 'avatar', id: 'm5', price: 1 } }));
  await sleep(500);
  const err = inbox.find((m) => m.type === 'error');
  assert.ok(err, 'server menolak pembelian tamu');
  assert.match(err.message, /Masuk dengan Google/);
  assert.equal(inbox.some((m) => m.type === 'account'), false, 'tamu tidak menerima state akun');
  ws.close();
});

test('profile card (Sensei 2026-12-27): beli 2999, pasang via setProfile, tanpa milik ditolak', async () => {
  const rtdb = createRtdb({});
  await seedAccount(rtdb, 5000, 'uid-card');
  const buy = await shop.buyItem(rtdb, 'uid-card', 'card', 'chibi-ichigo');
  assert.equal(buy.ok, true);
  assert.equal(buy.price, 2999);
  assert.ok(buy.account.ownedCards.includes('chibi-ichigo'));
  const set = await accounts.setProfile(rtdb, 'uid-card', { card: 'chibi-ichigo' }, false);
  assert.equal(set.ok, true);
  assert.equal(set.account.card, 'chibi-ichigo');
  const denied = await accounts.setProfile(rtdb, 'uid-card', { card: 'chibi-yume' }, false);
  assert.equal(denied.ok, false, 'card belum dimiliki tidak bisa dipasang');
  const again = await shop.buyItem(rtdb, 'uid-card', 'card', 'chibi-ichigo');
  assert.equal(again.ok, false, 'beli dua kali ditolak');
});
