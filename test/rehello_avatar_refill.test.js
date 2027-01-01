'use strict';
// 2026-11-10 (Sensei): a re-hello must NOT wipe an owned avatar from
// the session. The hello validator strips unreleased ids (Vivian f13
// -> null, validAvatarId is false until release), and the re-hello
// branch used to overwrite the session avatar with that stripped
// value WITHOUT refilling from the account — unlike the new-player
// branch, which refills. Consequence: tap "Pakai" on Vivian -> the
// shop/picker save re-hellos -> the lobby shows the "K" initial again
// even though the account still owns + wears f13. The fix refills
// avatar/frame from the account in the re-hello branch (the ownership
// clamp below still strips anything not owned).
//
// The test proves the wiring end to end on a real server: log in,
// equip a released avatar (m1, starter-owned), join a lobby, then
// re-hello with a stripped avatar (f13, as the validator produces) —
// the lobby must still show m1, not a null avatar.
// Ports: 3285 (3284 is free too; 3283 is the highest used elsewhere).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3285;
const PROJECT = 'arena-test-project';
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

function makeToken(sub, name) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: 'testkid', typ: 'JWT' };
  const payload = { iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub, iat: now, exp: now + 3600 };
  if (name) payload.name = name;
  const body = `${b64(header)}.${b64(payload)}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  return `${body}.${sig}`;
}

let server = null;
function startServer() {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), TEST_RUN_ID: RUN_ID, COUNTDOWN_MS: '300',
      FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem,
    },
    stdio: 'ignore',
  });
}
async function waitHealthy() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (res.ok && (await res.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server tidak sehat di port ${PORT} (mungkin dipakai server lain)`);
}

class LiveClient {
  constructor() { this.inbox = []; this.waiters = []; this.playerId = null; }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
      this.ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString());
        this.inbox.push(m);
        if (m.type === 'welcome') this.playerId = m.playerId;
        this.waiters = this.waiters.filter((w) => !w(m));
      });
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
    });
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
  mark() { return this.inbox.length; }
  async waitFrom(from, fn, timeout = 8000) {
    const start = Date.now();
    let idx = from;
    for (;;) {
      while (idx < this.inbox.length) {
        const m = this.inbox[idx++];
        if (fn(m)) return m;
      }
      if (Date.now() - start > timeout) throw new Error('timeout menunggu pesan');
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

test('rehello_avatar_refill: re-hello dengan avatar yang di-strip validator tetap memakai avatar akun (bukan null)', { timeout: 30000 }, async () => {
  server = startServer();
  await waitHealthy();
  const c = new LiveClient();
  const uid = 'uid-rehello-' + Date.now().toString(36);
  const token = makeToken(uid, 'Verif');
  const sessionId = 'sess-' + Date.now().toString(36);
  try {
    await c.connect();
    // (1) Login: akun baru dibuat dari token terverifikasi.
    c.send('hello', { nickname: 'Verif', idToken: token, sessionId });
    await c.waitFor((m) => m.type === 'welcome');
    // (2) Pakai avatar m1 (starter, dimiliki semua akun) via set_profile.
    c.send('set_profile', { avatar: 'm1' });
    await c.waitFor((m) => m.type === 'account'
      && (m.account.avatar === 'm1' || (m.account.profile && m.account.profile.avatar === 'm1')));
    // (3) Masuk lobby Ludo kosong; avatar m1 harus tampil di slot.
    c.send('list_rooms');
    const list = await c.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.game === 'ludo' && r.status === 'lobby' && r.players.length === 0);
    assert.ok(room, 'tidak ada pool room ludo yang kosong');
    c.send('join_room', { code: room.code });
    const lobby1 = await c.waitFor((m) => m.type === 'lobby_update' && m.players.length === 1);
    const slot1 = lobby1.players.find((p) => p.id === c.playerId);
    assert.ok(slot1, 'slot sendiri tidak ada di lobby');
    assert.equal(slot1.avatar && slot1.avatar.id, 'm1', 'avatar m1 harus tampil di lobby sebelum re-hello');
    // (4) Re-hello persis seperti klien setelah "Pakai" di toko/picker:
    // avatar f13 (Vivian, rilis eksklusif 17 Des 2026 tapi TIDAK
    // dimiliki akun ini) dikirim — clamp kepemilikan men-strip-nya,
    // server harus refill dari avatar akun, bukan null.
    const mark = c.mark();
    c.send('hello', { nickname: 'Verif', avatar: 'f13', frame: null, idToken: token, sessionId });
    await c.waitFrom(mark, (m) => m.type === 'welcome');
    const lobby2 = await c.waitFrom(mark, (m) => m.type === 'lobby_update' && m.players.length === 1);
    const slot2 = lobby2.players.find((p) => p.id === c.playerId);
    assert.ok(slot2, 'slot sendiri tidak ada di lobby setelah re-hello');
    assert.ok(slot2.avatar, 'avatar TIDAK BOLEH null setelah re-hello — harus di-refill dari akun');
    assert.equal(slot2.avatar.id, 'm1', 'avatar akun (m1) harus kembali tampil setelah re-hello');
  } finally {
    c.close();
    server.kill();
    server = null;
  }
});
