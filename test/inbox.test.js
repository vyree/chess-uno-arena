'use strict';
// Inbox (2026-11-07, Sensei): developer broadcasts + free gifts.
// - sanitize: corrupt/expired/forged messages never reach a player;
//   a gift must carry a valid catalog reward (coins and/or item)
// - claim sukses: coin + item masuk akun, claimed=true (satu PATCH,
//   di bawah mutex per-uid)
// - claim ditolak tanpa perubahan: sudah diklaim, kedaluwarsa,
//   bukan gift, hadiah invalid, pesan tak dikenal
// - claim 2x concurrent: hanya sekali dibayar
// - markRead: hanya id pesan yang benar-benar ada yang disimpan
// - admin: kirim + hapus pesan (modul); endpoint HTTP dites live
//   (tanpa token -> 403; token salah -> 403; tanpa ADMIN_TOKEN -> 403)
// - tamu tidak bisa klaim (route server menolak; dites live via WS)
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const accounts = require('../game/accounts.js');
const inbox = require('../game/inbox.js');
const { createRtdb } = require('../game/rtdb.js');
const { validateMessage } = require('../game/validate.js');

const UID = 'uid-inbox-1';
const NOW = new Date('2026-11-07T14:00:00+07:00').getTime();
const FUTURE = NOW + 7 * 24 * 3600 * 1000;
const PAST = NOW - 1000;

function giftMsg(overrides) {
  return {
    id: 'm-gift-1',
    type: 'gift',
    title: 'Hadiah Kompensasi',
    body: 'Maaf atas gangguannya — ini hadiah untukmu!',
    gift: { coins: 500, avatarId: null, frameId: null },
    createdAt: NOW - 1000,
    expiresAt: FUTURE,
    ...(overrides || {}),
  };
}
function broadcastMsg(overrides) {
  return {
    id: 'm-bc-1',
    type: 'broadcast',
    title: 'Maintenance Malam Ini',
    body: 'Server istirahat sebentar jam 23.00 WIB.',
    gift: null,
    createdAt: NOW - 2000,
    expiresAt: null,
    ...(overrides || {}),
  };
}
async function seedMessages(rtdb, messages) {
  const map = {};
  for (const m of messages) map[m.id] = m;
  await rtdb.write(inbox.INBOX_MESSAGES_PATH, map);
}
async function seedAccount(rtdb, coins, uid, createdAtMs) {
  const a = accounts.newAccount(uid || UID, 'Noir');
  a.coins = coins;
  // Default: the account predates every seeded message (createdAt
  // before NOW), so the broadcast filter (Sensei 2026-11-08) lets
  // it see them; pass an explicit createdAtMs to test newer accounts.
  a.profile.createdAt = createdAtMs !== undefined ? createdAtMs : NOW - 10000;
  await rtdb.write(accounts.accountPath(uid || UID), a);
  return a;
}

// ---------- sanitize ----------

test('sanitizeInboxMessage: pesan valid lolos; yang rusak dibuang', () => {
  assert.equal(inbox.sanitizeInboxMessage(giftMsg()).id, 'm-gift-1');
  assert.equal(inbox.sanitizeInboxMessage(broadcastMsg()).gift, null);
  assert.equal(inbox.sanitizeInboxMessage(null), null);
  assert.equal(inbox.sanitizeInboxMessage({ ...giftMsg(), type: 'spam' }), null);
  assert.equal(inbox.sanitizeInboxMessage({ ...giftMsg(), title: '' }), null);
  assert.equal(inbox.sanitizeInboxMessage({ ...giftMsg(), title: 'x'.repeat(81) }), null);
  assert.equal(inbox.sanitizeInboxMessage({ ...giftMsg(), body: 'x'.repeat(1001) }), null);
  assert.equal(inbox.sanitizeInboxMessage({ ...giftMsg(), id: 'm/gift' }), null, 'id berisi / ditolak');
  assert.equal(inbox.sanitizeInboxMessage({ ...giftMsg(), gift: null }), null, 'gift tanpa hadiah dibuang');
  assert.equal(inbox.sanitizeInboxMessage({ ...broadcastMsg(), gift: { coins: 5 } }), null, 'broadcast tidak boleh membawa hadiah');
});

test('sanitizeGift: hadiah harus valid; item tak dikenal membatalkan', () => {
  assert.deepEqual(inbox.sanitizeGift({ coins: 500, avatarId: null, frameId: null }), { coins: 500, avatarId: null, frameId: null });
  assert.deepEqual(inbox.sanitizeGift({ coins: 0, avatarId: 'm1', frameId: 'basic-1' }), { coins: 0, avatarId: 'm1', frameId: 'basic-1' });
  // Unreleased items (Sensei 2026-11-08): available:false mengunci
  // TOKO saja — hadiah boleh membawa avatar premium/Vivian yang
  // belum rilis, selama id-nya ada di katalog.
  assert.deepEqual(inbox.sanitizeGift({ coins: 0, avatarId: 'm7', frameId: null }), { coins: 0, avatarId: 'm7', frameId: null });
  assert.deepEqual(inbox.sanitizeGift({ coins: 0, avatarId: 'f13', frameId: null }), { coins: 0, avatarId: 'f13', frameId: null });
  assert.equal(inbox.sanitizeGift({ coins: 0, avatarId: null, frameId: null }), null, 'hadiah kosong ditolak');
  assert.equal(inbox.sanitizeGift({ coins: -5 }), null, 'coin negatif ditolak');
  assert.equal(inbox.sanitizeGift({ coins: 1.5 }), null, 'coin pecahan ditolak');
  assert.equal(inbox.sanitizeGift({ coins: 100001 }), null, 'coin di atas cap ditolak');
  assert.equal(inbox.sanitizeGift({ coins: 10, avatarId: 'xx' }), null, 'avatar tak dikenal ditolak');
  assert.equal(inbox.sanitizeGift({ coins: 10, frameId: 'xx' }), null, 'bingkai tak dikenal ditolak');
  assert.equal(inbox.sanitizeGift(null), null);
});

test('messagesFromMap: kedaluwarsa disembunyikan; terbaru dulu', () => {
  const list = inbox.messagesFromMap({
    a: giftMsg({ id: 'a', createdAt: NOW - 3000 }),
    b: broadcastMsg({ id: 'b', createdAt: NOW - 1000 }),
    c: giftMsg({ id: 'c', createdAt: NOW - 2000, expiresAt: PAST }),
    d: { id: 'd', type: 'gift' }, // rusak -> dibuang
  }, NOW);
  assert.deepEqual(list.map((m) => m.id), ['b', 'a']);
});

test('validateAdminMessage: admin harus kirim judul/isi/hadiah yang sah', () => {
  const ok = inbox.validateAdminMessage({
    type: 'gift', title: 'Bonus', body: 'Selamat!',
    gift: { coins: 200, avatarId: null, frameId: null }, expiresAt: null,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.title, 'Bonus');
  const xss = inbox.validateAdminMessage({
    type: 'broadcast', title: '<script>alert(1)</script>', body: 'Hai <b>semua</b>',
  });
  assert.equal(xss.ok, true);
  assert.equal(xss.data.title.includes('<script>'), false, 'judul di-escape sebelum disimpan');
  assert.equal(inbox.validateAdminMessage({ type: 'gift', title: 'T', body: 'B', gift: { coins: 0 } }).ok, false);
  assert.equal(inbox.validateAdminMessage({ type: 'gift', title: 'T', body: 'B', gift: { coins: 10, avatarId: 'xx' } }).ok, false);
  assert.equal(inbox.validateAdminMessage({ type: 'broadcast', title: '', body: 'B' }).ok, false);
  assert.equal(inbox.validateAdminMessage({ type: 'gift', title: 'T', body: 'B', gift: { coins: 10 }, expiresAt: PAST }).ok, false, 'kedaluwarsa lampau ditolak');
  assert.equal(inbox.validateAdminMessage({ type: 'spam', title: 'T', body: 'B' }).ok, false);
});

// ---------- klaim (pure) ----------

test('applyClaim: hadiah avatar belum rilis (m7/f13) masuk ke owned', () => {
  const account = accounts.newAccount(UID, 'Noir');
  const r = inbox.applyClaim(account, giftMsg({ gift: { coins: 0, avatarId: 'f13', frameId: null } }), NOW);
  assert.equal(r.ok, true);
  assert.equal(account.owned.avatars.f13, true, 'Vivian yang dihadiahkan dimiliki');
  const r2 = inbox.applyClaim(accounts.newAccount(UID, 'Noir'), giftMsg({ gift: { coins: 0, avatarId: 'm7', frameId: null } }), NOW);
  assert.equal(r2.ok, true);
});

test('applyClaim: sukses memberi coin + item + menandai claimed', () => {
  const account = accounts.newAccount(UID, 'Noir');
  account.coins = 100;
  const r = inbox.applyClaim(account, giftMsg({ gift: { coins: 500, avatarId: 'm2', frameId: 'basic-2' } }), NOW);
  assert.equal(r.ok, true);
  assert.deepEqual(r.gift, { coins: 500, avatarId: 'm2', frameId: 'basic-2' });
  assert.equal(account.coins, 600);
  assert.equal(account.owned.avatars.m2, true);
  assert.equal(account.owned.frames['basic-2'], true);
  assert.equal(account.inbox['m-gift-1'].claimed, true);
  assert.equal(account.inbox['m-gift-1'].read, true);
});

test('applyClaim: ditolak tanpa perubahan (sudah klaim / kedaluwarsa / bukan gift)', () => {
  const account = accounts.newAccount(UID, 'Noir');
  account.coins = 100;
  const claimed = inbox.applyClaim(account, giftMsg(), NOW);
  assert.equal(claimed.ok, true);
  const again = inbox.applyClaim(account, giftMsg(), NOW);
  assert.equal(again.ok, false, 'klaim kedua ditolak');
  assert.equal(account.coins, 600, 'saldo tidak berubah pada klaim kedua');
  const expired = inbox.applyClaim(accounts.newAccount(UID, 'Noir'), giftMsg({ expiresAt: PAST }), NOW);
  assert.equal(expired.ok, false);
  const bc = inbox.applyClaim(accounts.newAccount(UID, 'Noir'), broadcastMsg(), NOW);
  assert.equal(bc.ok, false, 'broadcast tidak bisa diklaim');
  const badGift = inbox.applyClaim(accounts.newAccount(UID, 'Noir'), giftMsg({ gift: { coins: 10, avatarId: 'xx' } }), NOW);
  assert.equal(badGift.ok, false, 'hadiah invalid ditolak');
});

// ---------- klaim + baca (stub RTDB) ----------

test('claimGift: sukses end-to-end (stub) + klaim kedua ditolak', async () => {
  const rtdb = createRtdb({});
  await seedMessages(rtdb, [giftMsg()]);
  await seedAccount(rtdb, 100);
  const r = await inbox.claimGift(rtdb, UID, 'm-gift-1', NOW);
  assert.equal(r.ok, true);
  assert.equal(r.account.coins, 600);
  const stored = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(UID)));
  assert.equal(stored.coins, 600);
  assert.equal(stored.inbox['m-gift-1'].claimed, true);
  const again = await inbox.claimGift(rtdb, UID, 'm-gift-1', NOW);
  assert.equal(again.ok, false);
  const stored2 = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(UID)));
  assert.equal(stored2.coins, 600, 'tidak ada pembayaran kedua');
});

test('claimGift: 2 klaim concurrent — hanya sekali dibayar', async () => {
  const rtdb = createRtdb({});
  await seedMessages(rtdb, [giftMsg()]);
  await seedAccount(rtdb, 0);
  const [a, b] = await Promise.all([
    inbox.claimGift(rtdb, UID, 'm-gift-1', NOW),
    inbox.claimGift(rtdb, UID, 'm-gift-1', NOW),
  ]);
  const oks = [a, b].filter((r) => r.ok);
  assert.equal(oks.length, 1, 'tepat satu klaim sukses');
  const stored = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(UID)));
  assert.equal(stored.coins, 500, 'hadiah hanya dibayar sekali');
});

test('claimGift: pesan tak dikenal / kedaluwarsa / tanpa akun ditolak', async () => {
  const rtdb = createRtdb({});
  await seedMessages(rtdb, [giftMsg({ id: 'm-exp', expiresAt: PAST })]);
  await seedAccount(rtdb, 0);
  assert.equal((await inbox.claimGift(rtdb, UID, 'm-tidak-ada', NOW)).ok, false);
  assert.equal((await inbox.claimGift(rtdb, UID, 'm-exp', NOW)).ok, false);
  assert.equal((await inbox.claimGift(rtdb, UID, '../users/x', NOW)).ok, false, 'id path traversal ditolak');
  assert.equal((await inbox.claimGift(rtdb, 'uid-tanpa-akun', 'm-exp', NOW)).ok, false, 'tanpa akun ditolak');
});

test('markRead: hanya id pesan asli yang disimpan', async () => {
  const rtdb = createRtdb({});
  await seedMessages(rtdb, [giftMsg(), broadcastMsg()]);
  await seedAccount(rtdb, 0);
  const r = await inbox.markRead(rtdb, UID, ['m-gift-1', 'm-palsu', 'm-bc-1'], NOW);
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  const stored = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(UID)));
  assert.equal(stored.inbox['m-gift-1'].read, true);
  assert.equal(stored.inbox['m-bc-1'].read, true);
  assert.equal(stored.inbox['m-palsu'], undefined, 'id palsu tidak disimpan');
  const again = await inbox.markRead(rtdb, UID, ['m-gift-1'], NOW);
  assert.equal(again.changed, false, 'sudah terbaca -> tidak ada tulis ulang');
});

test('visibleMessages: hanya akun yang sudah ada saat pesan dikirim; tamu tidak lihat apa pun', async () => {
  const rtdb = createRtdb({});
  await seedMessages(rtdb, [
    giftMsg({ id: 'a', createdAt: NOW - 3000 }),
    broadcastMsg({ id: 'b', createdAt: NOW - 1000 }),
    giftMsg({ id: 'c', createdAt: NOW - 2000, expiresAt: PAST }),
  ]);
  // Akun lama (dibuat sebelum semua pesan) melihat semuanya yang belum kedaluwarsa.
  assert.deepEqual((await inbox.visibleMessages(rtdb, NOW, { uid: UID, createdAt: NOW - 10000 })).map((m) => m.id), ['b', 'a']);
  // Akun yang dibuat DI ANTARA dua pesan hanya melihat yang lebih baru.
  assert.deepEqual((await inbox.visibleMessages(rtdb, NOW, { uid: UID, createdAt: NOW - 2000 })).map((m) => m.id), ['b']);
  // Akun yang dibuat SETELAH semua pesan tidak melihat apa pun.
  assert.deepEqual(await inbox.visibleMessages(rtdb, NOW, { uid: UID, createdAt: NOW + 1000 }), []);
  // Akun yang dibuat TEPAT saat pesan dikirim tetap melihatnya (<=);
  // pesan yang lebih lama dari akun tetap tersembunyi.
  assert.deepEqual((await inbox.visibleMessages(rtdb, NOW, { uid: UID, createdAt: NOW - 1000 })).map((m) => m.id), ['b']);
  // Tamu (viewer null) tidak melihat apa pun — bukan broadcast sekalipun.
  assert.deepEqual(await inbox.visibleMessages(rtdb, NOW, null), []);
  assert.deepEqual(await inbox.visibleMessages(rtdb, NOW, undefined), []);
  // createdAt hilang/0 -> fail-closed: hanya pesan setelah sekarang.
  assert.deepEqual(await inbox.visibleMessages(rtdb, NOW, { uid: UID, createdAt: 0 }), []);
});

test('claimGift: akun baru tidak bisa klaim hadiah lama (filter createdAt)', async () => {
  const rtdb = createRtdb({});
  await seedMessages(rtdb, [giftMsg()]);
  await seedAccount(rtdb, 0, 'uid-baru', NOW + 1000);
  const r = await inbox.claimGift(rtdb, 'uid-baru', 'm-gift-1', NOW);
  assert.equal(r.ok, false, 'hadiah yang dikirim sebelum akun dibuat tidak bisa diklaim');
  const stored = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath('uid-baru')));
  assert.equal(stored.coins, 0, 'tidak ada pembayaran');
});

test('markRead: akun baru tidak bisa menandai pesan lama sebagai dibaca', async () => {
  const rtdb = createRtdb({});
  await seedMessages(rtdb, [giftMsg(), broadcastMsg()]);
  await seedAccount(rtdb, 0, 'uid-baru', NOW + 1000);
  const r = await inbox.markRead(rtdb, 'uid-baru', ['m-gift-1', 'm-bc-1'], NOW);
  assert.equal(r.ok, true);
  assert.equal(r.changed, false, 'pesan lama bukan pesan yang sah untuk akun baru');
  const stored = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath('uid-baru')));
  assert.deepEqual(stored.inbox, {});
});

test('listMessages: hanya yang belum kedaluwarsa, terbaru dulu', async () => {
  const rtdb = createRtdb({});
  await seedMessages(rtdb, [
    giftMsg({ id: 'a', createdAt: NOW - 3000 }),
    broadcastMsg({ id: 'b', createdAt: NOW - 1000 }),
    giftMsg({ id: 'c', createdAt: NOW - 2000, expiresAt: PAST }),
  ]);
  assert.deepEqual((await inbox.listMessages(rtdb, NOW)).map((m) => m.id), ['b', 'a']);
});

test('visibleMessages: pesan personal hanya untuk penerimanya', async () => {
  const rtdb = createRtdb({});
  await seedMessages(rtdb, [
    broadcastMsg({ id: 'bc', createdAt: NOW - 1000 }),
    giftMsg({ id: 'pm', createdAt: NOW - 500, recipientUid: UID }),
  ]);
  // Penerima melihat broadcast + personalnya.
  assert.deepEqual((await inbox.visibleMessages(rtdb, NOW, { uid: UID, createdAt: NOW - 10000 })).map((m) => m.id), ['pm', 'bc']);
  // Pemain lain hanya melihat broadcast.
  assert.deepEqual((await inbox.visibleMessages(rtdb, NOW, { uid: 'uid-lain', createdAt: NOW - 10000 })).map((m) => m.id), ['bc']);
  // Tamu tidak melihat personal sekalipun.
  assert.deepEqual(await inbox.visibleMessages(rtdb, NOW, null), []);
});

test('claimGift: hadiah personal hanya bisa diklaim penerimanya', async () => {
  const rtdb = createRtdb({});
  await seedMessages(rtdb, [giftMsg({ id: 'pm', recipientUid: UID })]);
  await seedAccount(rtdb, 0);
  await seedAccount(rtdb, 0, 'uid-lain', NOW - 10000);
  assert.equal((await inbox.claimGift(rtdb, 'uid-lain', 'pm', NOW)).ok, false, 'bukan penerima -> tidak bisa klaim');
  const r = await inbox.claimGift(rtdb, UID, 'pm', NOW);
  assert.equal(r.ok, true, 'penerima bisa klaim');
  assert.equal(r.account.coins, 500);
});

test('validateAdminMessage: recipientUid opsional, harus uid yang sah', () => {
  const base = {
    type: 'gift', title: 'Bonus', body: 'Selamat!',
    gift: { coins: 200, avatarId: null, frameId: null }, expiresAt: null,
  };
  const ok = inbox.validateAdminMessage({ ...base, recipientUid: 'uid-inbox-1' });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.recipientUid, 'uid-inbox-1');
  assert.equal(inbox.validateAdminMessage(base).data.recipientUid, null, 'tanpa penerima = broadcast');
  assert.equal(inbox.validateAdminMessage({ ...base, recipientUid: '' }).data.recipientUid, null, 'string kosong = broadcast');
  assert.equal(inbox.validateAdminMessage({ ...base, recipientUid: 'uid/buruk' }).ok, false, 'uid berisi / ditolak');
  assert.equal(inbox.validateAdminMessage({ ...base, recipientUid: 123 }).ok, false, 'uid bukan string ditolak');
});

test('sendMessage + deleteMessage: admin menulis & menghapus', async () => {
  const rtdb = createRtdb({});
  const sent = await inbox.sendMessage(rtdb, {
    type: 'gift', title: 'Bonus', body: 'Selamat!',
    gift: { coins: 100, avatarId: null, frameId: null }, expiresAt: null,
  });
  assert.equal(sent.ok, true);
  assert.equal(typeof sent.message.id, 'string');
  assert.deepEqual((await inbox.listMessages(rtdb, NOW)).map((m) => m.id), [sent.message.id]);
  const gone = await inbox.deleteMessage(rtdb, sent.message.id);
  assert.equal(gone.ok, true);
  assert.deepEqual(await inbox.listMessages(rtdb, NOW), []);
  assert.equal((await inbox.deleteMessage(rtdb, sent.message.id)).ok, false, 'hapus dua kali ditolak');
});

test('accounts: inbox ikut sanitize + publicAccount', () => {
  const raw = accounts.newAccount(UID, 'Noir');
  raw.inbox = {
    'm-a': { read: true, claimed: true, claimedAt: NOW },
    'm-b': { read: 'ya', claimed: 1, claimedAt: 'kemarin' },
    'm/c': { read: true },
  };
  const clean = accounts.sanitizeAccount(raw);
  assert.equal(clean.inbox['m-a'].claimed, true);
  assert.equal(clean.inbox['m-a'].claimedAt, NOW);
  assert.equal(clean.inbox['m-b'].read, false, 'nilai non-boolean dibersihkan');
  assert.equal(clean.inbox['m-b'].claimedAt, null);
  assert.equal(clean.inbox['m/c'], undefined, 'id tidak valid dibuang');
  const pub = accounts.publicAccount(clean);
  assert.deepEqual(Object.keys(pub.inbox).sort(), ['m-a', 'm-b']);
  const fresh = accounts.sanitizeAccount(accounts.newAccount(UID, 'Noir'));
  assert.deepEqual(fresh.inbox, {}, 'akun lama tanpa inbox -> {}');
});

// ---------- validator WS ----------

test('validateMessage: inbox / inbox_read / claim_gift', () => {
  assert.equal(validateMessage(JSON.stringify({ type: 'inbox', data: {} })).ok, true);
  assert.equal(validateMessage(JSON.stringify({ type: 'inbox_read', data: { msgIds: ['m-a', 'm-b'] } })).ok, true);
  assert.equal(validateMessage(JSON.stringify({ type: 'inbox_read', data: { msgIds: 'm-a' } })).ok, false);
  assert.equal(validateMessage(JSON.stringify({ type: 'inbox_read', data: { msgIds: ['m/a'] } })).ok, false);
  assert.equal(validateMessage(JSON.stringify({ type: 'inbox_read', data: { msgIds: Array(51).fill('m-a') } })).ok, false);
  assert.equal(validateMessage(JSON.stringify({ type: 'claim_gift', data: { msgId: 'm-gift-1' } })).ok, true);
  assert.equal(validateMessage(JSON.stringify({ type: 'claim_gift', data: { msgId: '' } })).ok, false);
  assert.equal(validateMessage(JSON.stringify({ type: 'claim_gift', data: {} })).ok, false);
});

// ---------- live server: WS tamu + endpoint admin ----------

const PORT = 3256; // was 3247 — collided with extras/logger.test.js (Bug #8)
// BUG #8 (2026-11-07): a unique run id — the health check only
// accepts a /healthz that echoes it, so a stale server from an
// earlier run (or another agent's run on the same port) can never
// poison this run.
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const ADMIN_TOKEN = 'test-admin-token-inbox';
let server;

function startServer(port, extraEnv) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID, COUNTDOWN_MS: '300', ...(extraEnv || {}) },
    stdio: 'ignore',
  });
}
async function waitHealthy(port) {
  for (let i = 0; i < 40; i++) {
    try {
      // BUG #8 (2026-11-07): the fetch MUST time out (a wedged server
      // used to hang the suite for ~11 min) and the body must echo
      // this run's id (a stale server on the port answers too).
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
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', data: { nickname: 'TamuInbx' } })));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'welcome') resolve({ ws, m });
    });
    ws.on('error', reject);
  });
}
function wsWait(ws, type, timeoutMs) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout menunggu ${type}`)), timeoutMs || 5000);
    const h = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === type) { clearTimeout(t); ws.off('message', h); resolve(m); }
    };
    ws.on('message', h);
  });
}

test('live: tamu melihat inbox kosong + klaim ditolak ramah', async () => {
  server = startServer(PORT, { ADMIN_TOKEN });
  await waitHealthy(PORT);
  const { ws, m } = await wsHello(PORT);
  try {
    assert.deepEqual(m.inbox, [], 'welcome membawa daftar inbox (kosong)');
    ws.send(JSON.stringify({ type: 'inbox', data: {} }));
    const list = await wsWait(ws, 'inbox');
    assert.deepEqual(list.messages, []);
    ws.send(JSON.stringify({ type: 'claim_gift', data: { msgId: 'm-gift-1' } }));
    const err = await wsWait(ws, 'error');
    assert.match(err.message, /Masuk dengan Google dulu untuk klaim hadiah/);
  } finally {
    ws.close();
    server.kill();
  }
});

test('live: endpoint admin tanpa token ditolak; dengan token bisa kirim + list + hapus', async () => {
  server = startServer(PORT, { ADMIN_TOKEN });
  await waitHealthy(PORT);
  try {
    const base = `http://127.0.0.1:${PORT}/admin/inbox`;
    const noToken = await fetch(base);
    assert.equal(noToken.status, 403);
    const wrongToken = await fetch(base, { headers: { 'x-admin-token': 'salah' } });
    assert.equal(wrongToken.status, 403);
    const sendRes = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': ADMIN_TOKEN },
      body: JSON.stringify({
        action: 'send',
        message: { type: 'gift', title: 'Bonus Tes', body: 'Hadiah tes admin', gift: { coins: 250, avatarId: null, frameId: null }, expiresAt: null },
      }),
    });
    assert.equal(sendRes.status, 200);
    const sent = await sendRes.json();
    assert.equal(sent.ok, true);
    assert.equal(sent.message.title, 'Bonus Tes');
    const badGift = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': ADMIN_TOKEN },
      body: JSON.stringify({
        action: 'send',
        message: { type: 'gift', title: 'Rusak', body: 'x', gift: { coins: 0 }, expiresAt: null },
      }),
    });
    assert.equal(badGift.status, 400, 'hadiah kosong ditolak admin');
    const listRes = await fetch(base, { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } });
    assert.equal(listRes.status, 200);
    const listed = await listRes.json();
    assert.equal(listed.messages.length, 1);
    assert.equal(listed.messages[0].gift.coins, 250);
    const delRes = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': ADMIN_TOKEN },
      body: JSON.stringify({ action: 'delete', msgId: sent.message.id }),
    });
    assert.equal(delRes.status, 200);
    const after = await (await fetch(base, { headers: { 'x-admin-token': ADMIN_TOKEN } })).json();
    assert.deepEqual(after.messages, []);
  } finally {
    server.kill();
  }
});

test('live: endpoint admin MATI bila ADMIN_TOKEN tidak diset', async () => {
  const s2 = startServer(PORT + 1, {});
  await waitHealthy(PORT + 1);
  try {
    const res = await fetch(`http://127.0.0.1:${PORT + 1}/admin/inbox`, {
      headers: { 'x-admin-token': ADMIN_TOKEN },
    });
    assert.equal(res.status, 403);
    assert.equal(await res.text(), 'admin tidak aktif');
  } finally {
    s2.kill();
  }
});
