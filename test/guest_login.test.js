'use strict';
// Login wajib (Opsi A, Sensei 2026-11-19): tidak ada lagi tamu.
// Hello tanpa token DITOLAK di gate (bukan lagi diterima sebagai
// tamu), dan tidak ada lagi "tamu yang login" — login selalu
// dimulai dari akun yang bersih, lewat hello bertoken langsung.
//
// Verified logins use the same test-only seam as single_session.test.js:
// FIREBASE_PROJECT_ID + TEST_AUTH_PUBKEY (server.js) + RS256 tokens
// minted here with the matching test keypair. Port: 3267.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const { starterAnimalAvatar } = require('../game/cosmetics.js');

const PORT = 3267;
const PROJECT = 'arena-test-project';
const AI_TOKEN = 'test-ai-token';
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeToken(sub, key, name) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: 'testkid', typ: 'JWT' };
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT, sub, iat: now, exp: now + 3600,
  };
  if (name) payload.name = name;
  const body = `${b64(header)}.${b64(payload)}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(body), key || privateKey).toString('base64url');
  return `${body}.${sig}`;
}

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

// An old client still sends a migration payload at login — the
// server must ignore it entirely (Sensei 2026-11-08, clean break).
const MIG = {
  avatars: ['m2'], frames: ['free-1'], avatar: 'm2', frame: 'free-1',
  bio: 'Bio tamu', unoBack: 'bintang', ludoAccent: 'laut',
};

let seq = 0;
class TClient {
  constructor(nickname) {
    this.nickname = (nickname || 'Pemain') + (++seq);
    this.inbox = [];
    this.waiters = [];
    this.closed = false;
    this.playerId = null;
    this.code = null;
  }
  async connect(port = PORT) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}`);
    this.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'welcome') this.playerId = m.playerId;
      if (m.type === 'lobby_update') this.code = m.code;
      this.inbox.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
    this.ws.on('close', () => { this.closed = true; });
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
  async hello({ uid: sub, sessionId, aiToken, migration, tokenName } = {}) {
    const data = { nickname: this.nickname };
    if (sub) data.idToken = makeToken(sub, undefined, tokenName);
    if (sessionId) data.sessionId = sessionId;
    if (aiToken) data.aiToken = aiToken;
    if (migration) data.migration = migration;
    this.send('hello', data);
    return this.waitFor((m) => m.type === 'welcome');
  }
  async joinEmptyPoolRoom(game) {
    this.send('list_rooms');
    const list = await this.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.game === game
      && r.status === 'lobby' && r.players.length === 0);
    assert.ok(room, `tidak ada pool room ${game} yang kosong`);
    this.send('join_room', { code: room.code });
    await this.waitFor((m) => m.type === 'lobby_update');
    return room.code;
  }
  async joinRoom(code) {
    this.inbox = [];
    this.send('join_room', { code });
    await this.waitFor((m) => m.type === 'lobby_update');
    return code;
  }
  async listRooms() {
    this.inbox = [];
    this.send('list_rooms');
    return this.waitFor((m) => m.type === 'room_list');
  }
  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

test.before(async () => {
  server = startServer();
  await waitHealthy();
});
test.after(() => { if (server) server.kill('SIGKILL'); });

// ---------- (1) hello tanpa token ditolak; hello bertoken -> akun bersih ----------

test('guest_login (1): hello tanpa token DITOLAK di gate; hello bertoken di socket sama -> akun BERSIH (migrasi diabaikan)', { timeout: 30000 }, async () => {
  const g = await new TClient('TamuLog').connect();
  try {
    // Tanpa token: bukan lagi tamu — ditolak di gate.
    g.send('hello', { nickname: g.nickname });
    const err = await g.waitFor((m) => m.type === 'error');
    assert.equal(err.message, 'Masuk dengan Google dulu untuk main');
    assert.equal(g.closed, false, 'socket tetap hidup');
    assert.equal(g.inbox.some((m) => m.type === 'welcome'), false);
    // Hello bertoken di socket yang sama (+ payload migrasi klien
    // lama, yang harus diabaikan). Token membawa nama Google
    // 'Noir Aldika' — nickname akun baru adalah kata depannya
    // (Sensei 2026-11-08), BUKAN nama ketikan.
    g.inbox = [];
    const w = await g.hello({ uid: 'uid-guest-1', sessionId: 'dev-guest-1', migration: MIG, tokenName: 'Noir Aldika' });
    assert.equal(w.loggedIn, true, 'login berhasil');
    assert.ok(w.playerId, 'pemain login punya playerId');
    assert.equal(g.playerId, w.playerId, 'socket terikat ke pemain login');
    assert.equal(g.closed, false, 'socket tetap hidup');
    // The account is clean: nothing from the migration payload.
    assert.equal(w.account.nickname, 'Noir', 'nickname akun baru = nama depan Google');
    assert.equal(w.account.avatar, starterAnimalAvatar('uid-guest-1'), 'avatar = hewan starter, bukan m2 dari migrasi');
    assert.equal(w.account.coins, 0);
    assert.equal(w.account.frame, null, 'frame tidak di-seed dari migrasi');
    assert.equal(w.account.bio, null, 'bio tidak di-seed dari migrasi');
    assert.equal(w.account.unoBack, 'klasik');
    assert.equal(w.account.ludoAccent, 'klasik');
    assert.deepEqual(w.account.ownedAvatars, [], 'avatar tidak di-seed dari migrasi');
    assert.ok(w.account.ownedFrames.includes('free-1'), 'frame gratis tetap diberikan');
    assert.ok(w.account.ownedFrames.includes('free-2'), 'frame gratis tetap diberikan');
    // The fresh player still works: a room list answers on it.
    const list = await g.listRooms();
    assert.ok(Array.isArray(list.rooms), 'pemain baru bisa list room');
  } finally {
    g.close();
  }
});

// ---------- (2) hello tanpa token tidak pernah masuk room ----------

test('guest_login (2): pemain terverifikasi di room; hello tanpa token ditolak — room hanya berisi pemain terverifikasi', { timeout: 30000 }, async () => {
  const h = await new TClient('ManusA').connect();
  const g = await new TClient('TamuRm').connect();
  try {
    await h.hello({ uid: 'uid-guest-2', sessionId: 'dev-guest-2', tokenName: 'ManusA' });
    const code = await h.joinEmptyPoolRoom('chess');
    // Hello tanpa token: ditolak, tidak pernah jadi pemain.
    g.send('hello', { nickname: g.nickname });
    const err = await g.waitFor((m) => m.type === 'error');
    assert.equal(err.message, 'Masuk dengan Google dulu untuk main');
    // Join room tanpa hello: ditolak "Kirim hello dulu ya".
    g.inbox = [];
    g.send('join_room', { code });
    const err2 = await g.waitFor((m) => m.type === 'error');
    assert.match(err2.message, /Kirim hello dulu ya/);
    // The room is consistent: only the verified player is in it.
    await sleep(300);
    const after = await h.listRooms();
    const roomAfter = after.rooms.find((r) => r.code === code);
    assert.ok(roomAfter, 'room tetap ada');
    assert.equal(roomAfter.status, 'lobby');
    assert.equal(roomAfter.players.length, 1, 'hanya satu pemain di room');
    assert.ok(roomAfter.players.includes('ManusA'), 'pemain terverifikasi tetap di room');
    assert.ok(!roomAfter.players.includes(g.nickname), 'tamu tidak pernah masuk room');
  } finally {
    g.close();
    h.close();
  }
});
