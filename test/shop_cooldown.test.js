'use strict';
// Shop "Pakai" cooldown sync (Sensei, 2026-11-08): wearing an owned
// avatar/frame from the shop goes through set_profile exactly like a
// picker save in Me/Profile — same "Yakin?" confirm, same per-field
// cooldown (nickname 1 hour, the rest 5 minutes — Sensei 2026-11-10),
// same stamp on the account. So the shop and the main menu lock each
// other: wear here -> the menu field is locked, and vice versa.
// Buying never stamps a cooldown
// (buy != wear), and a bare hello (localStorage + hello) can never
// rewrite the stored account avatar.
//
// Server tests use the same test-only seam as guest_login.test.js:
// FIREBASE_PROJECT_ID + TEST_AUTH_PUBKEY (server.js) + RS256 tokens
// minted here with the matching test keypair. Port: 3268.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const accounts = require('../game/accounts.js');
const shop = require('../game/shop.js');
const { createRtdb } = require('../game/rtdb.js');
const { starterAnimalAvatar } = require('../game/cosmetics.js');

const PORT = 3268;
const PROJECT = 'arena-test-project';
const AI_TOKEN = 'test-ai-token';
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeToken(sub, name) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: 'testkid', typ: 'JWT' };
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT, sub, iat: now, exp: now + 3600,
  };
  if (name) payload.name = name;
  const body = `${b64(header)}.${b64(payload)}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  return `${body}.${sig}`;
}

// ---------- (d) beli tidak memicu cooldown ----------

test('shop_cooldown (d): beli avatar TIDAK men-stempel cooldown — Pakai sesudah beli tetap diizinkan', async () => {
  const rtdb = createRtdb({});
  const uid = 'uid-shopcd-buy';
  const a = accounts.newAccount(uid, 'Noir');
  a.coins = 5000;
  await rtdb.write(accounts.accountPath(uid), a);
  const bought = await shop.buyItem(rtdb, uid, 'avatar', 'm2');
  assert.equal(bought.ok, true, 'beli m2 berhasil');
  const stored = await rtdb.read(accounts.accountPath(uid));
  assert.equal(stored.owned.avatars.m2, true, 'm2 masuk owned');
  assert.equal(stored.profile.lastAvatarChangeAt, null, 'beli tidak men-stempel avatar');
  // Wearing it right after the purchase is allowed: no cooldown
  // came from the buy, only the wear itself stamps.
  const wear = await accounts.setProfile(rtdb, uid, { avatar: 'm2' }, false);
  assert.equal(wear.ok, true, 'Pakai sesudah beli diizinkan');
  assert.ok(wear.account.cooldowns.avatar > 0, 'stempel baru dari setProfile, bukan dari beli');
});

// ---------- harness server-live ----------

let server = null;
function startServer() {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), TEST_RUN_ID: RUN_ID, COUNTDOWN_MS: '300',
      FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem, AI_TOKEN,
      RECONNECT_GRACE_MS: '300',
    },
    stdio: 'ignore',
  });
}
async function waitHealthy(port = PORT, runId = RUN_ID) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (res.ok && (await res.text()).trim() === `ok ${runId}`) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server tidak sehat di port ${port} (mungkin dipakai server lain)`);
}

let seq = 0;
class TClient {
  constructor(nickname) {
    this.nickname = (nickname || 'Pemain') + (++seq);
    this.inbox = [];
    this.waiters = [];
  }
  async connect(port = PORT) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}`);
    this.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      this.inbox.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    return this;
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  waitFor(fn, timeout = 8000) {
    const hit = this.inbox.find(fn);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout menunggu pesan')), timeout);
      this.waiters.push((m) => {
        if (fn(m)) { clearTimeout(timer); resolve(m); return true; }
        return false;
      });
    });
  }
  async hello({ uid, avatar, frame } = {}) {
    const data = { nickname: this.nickname };
    if (uid) data.idToken = makeToken(uid, 'Noir Aldika');
    if (avatar !== undefined) data.avatar = avatar;
    if (frame !== undefined) data.frame = frame;
    this.send('hello', data);
    return this.waitFor((m) => m.type === 'welcome');
  }
  async setProfile(fields) {
    // Clear the inbox first: waitFor matches any queued message, and
    // the previous set_profile's 'account' reply would satisfy this
    // wait immediately (stale) instead of the new call's answer.
    this.inbox = [];
    this.send('set_profile', fields);
    return this.waitFor((m) => (m.type === 'account' && !m.purchased)
      || (m.type === 'error' && (m.error === 'cooldown' || /profil|avatar|bingkai/i.test(m.message || ''))));
  }
  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

test.before(async () => {
  server = startServer();
  await waitHealthy();
});
test.after(() => { if (server) server.kill('SIGKILL'); });

// ---------- (b) sinkron toko <-> menu utama ----------

test('shop_cooldown (b): Pakai toko sinkron dengan menu utama — satu stempel avatar mengunci keduanya', { timeout: 30000 }, async () => {
  const c = await new TClient('ShopCd').connect();
  try {
    const w = await c.hello({ uid: 'uid-shopcd-1' });
    assert.equal(w.loggedIn, true, 'login berhasil');
    assert.equal(w.account.avatar, starterAnimalAvatar('uid-shopcd-1'), 'avatar awal = hewan starter');
    // "Pakai" di toko: set_profile avatar m1 (Kaito, gratis untuk semua).
    const wear = await c.setProfile({ avatar: 'm1' });
    assert.equal(wear.type, 'account', 'Pakai pertama diterima server');
    assert.equal(wear.account.avatar, 'm1', 'avatar akun berubah jadi m1');
    assert.ok(wear.account.cooldowns.avatar > 0, 'stempel avatar naik');
    // Ganti avatar lagi — seolah dari menu utama — DITOLAK: stempel
    // yang sama, dari jalur toko, mengunci field avatar 5 menit.
    const again = await c.setProfile({ avatar: 'a-panda' });
    assert.equal(again.type, 'error', 'ganti avatar kedua ditolak');
    assert.equal(again.error, 'cooldown', 'alasan = cooldown');
    assert.equal(again.field, 'avatar', 'field yang terkunci = avatar');
    assert.ok(again.retryAfterMs > 0, 'sisa waktu cooldown dibawa');
    assert.ok(/5 menit sekali/.test(again.message || ''), 'pesan server ramah Bahasa Indonesia (avatar = 5 menit)');
    // Bingkai punya stempel sendiri: ganti bingkai tetap lolos walau
    // avatar sedang cooldown.
    const frame = await c.setProfile({ frame: 'free-1' });
    assert.equal(frame.type, 'account', 'ganti bingkai lolos walau avatar cooldown');
    assert.equal(frame.account.frame, 'free-1');
    const frameAgain = await c.setProfile({ frame: '' });
    assert.equal(frameAgain.type, 'error', 'ganti bingkai kedua ditolak');
    assert.equal(frameAgain.error, 'cooldown');
    assert.equal(frameAgain.field, 'frame');
  } finally {
    c.close();
  }
});

// ---------- (d-live) hello tidak menulis akun ----------

test('shop_cooldown (d-live): hello + localStorage saja TIDAK bisa ganti avatar akun', { timeout: 30000 }, async () => {
  const c = await new TClient('HelloCd').connect();
  try {
    const w = await c.hello({ uid: 'uid-shopcd-2' });
    assert.equal(w.loggedIn, true, 'login berhasil');
    const wear = await c.setProfile({ avatar: 'm1' });
    assert.equal(wear.type, 'account', 'Pakai m1 diterima');
    assert.equal(wear.account.avatar, 'm1');
    // Bypass lama: kirim hello dengan avatar lain (seolah "Pakai"
    // toko lama yang hanya tulis localStorage + sendHello).
    c.inbox = [];
    const w2 = await c.hello({ uid: 'uid-shopcd-2', avatar: 'a-panda' });
    assert.equal(w2.loggedIn, true, 're-hello tetap login');
    assert.equal(w2.account.avatar, 'm1', 'avatar AKUN tetap m1 — hello tidak menulis akun');
    // Stempelnya pun utuh: Pakai avatar lain tetap ditolak cooldown.
    const again = await c.setProfile({ avatar: 'a-panda' });
    assert.equal(again.type, 'error', 'Pakai avatar lain tetap ditolak');
    assert.equal(again.error, 'cooldown');
    assert.equal(again.field, 'avatar');
    await sleep(100);
  } finally {
    c.close();
  }
});
