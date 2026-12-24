'use strict';
// Turnamen: tanpa auto-delete (Sensei 2026-11-22). Room turnamen HANYA
// bisa dihancurkan oleh host lewat tombol destroy, atau bila host putus
// koneksi lama (grace 60 dtk + TOURNAMENT_HOST_GONE_MS).
//
// Root cause yang diperbaiki (22 Nov 2026, skill systematic-debugging):
// idle-kick 60 dtk mengeluarkan wasit yang sendirian di lobby, lalu
// removePlayer menghancurkan room non-pool saat member 0 — tanpa
// pengecualian turnamen. Daftar turnamen pun kosong padahal room live.
//
// Server di sini memakai jendela pendek (idle 300ms, grace 300ms,
// host-gone 600ms) agar tes berjalan cepat; nilai produksi
// (60 dtk / 60 dtk / 5 menit) hanya beda angka, jalurnya sama.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3313;
const PROJECT = 'arena-test-project';
const RUN_ID = 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeToken(sub) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'RS256', kid: 'testkid', typ: 'JWT' })}.${b64({
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub,
    iat: now, exp: now + 3600, name: sub,
  })}`;
  return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
}

let server = null;
function startServer() {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), TEST_RUN_ID: RUN_ID,
      FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem,
      COUNTDOWN_MS: '300', RECONNECT_GRACE_MS: '300',
      ROOM_IDLE_MS: '300', TOURNAMENT_HOST_GONE_MS: '600',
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
    await sleep(250);
  }
  throw new Error('server tidak sehat');
}

let seq = 0;
const liveClients = new Set();
class C {
  constructor() {
    this.nickname = 'P' + (++seq);
    this.inbox = [];
    this.waiters = [];
    liveClients.add(this);
  }
  async connect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'welcome') this.playerId = m.playerId;
      this.inbox.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    return this;
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  waitNext(fn, timeout = 5000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout: ' + fn.toString().slice(0, 80))), timeout);
      this.waiters.push((m) => { if (fn(m)) { clearTimeout(t); resolve(m); return true; } return false; });
    });
  }
  async helloUid(uid) {
    this.send('hello', { nickname: this.nickname, idToken: makeToken(uid), sessionId: 's-' + uid + '-' + seq });
    return this.waitNext((m) => m.type === 'welcome');
  }
  async createTournament(title = 'Piala Tes') {
    this.send('create_tournament_room', { title, game: 'uno', mode: 'normal' });
    const lobby = await this.waitNext((m) => m.type === 'lobby_update' && m.isTournament === true);
    this.code = lobby.code;
    return lobby;
  }
  async listTournaments() {
    this.send('list_tournament_rooms');
    return this.waitNext((m) => m.type === 'tournament_list');
  }
  close() { try { this.ws.close(); } catch { /* gone */ } }
}

test.before(async () => { server = startServer(); await waitHealthy(); });
test.after(() => {
  for (const c of liveClients) c.close();
  if (server) server.kill();
});

test('turnamen: wasit sendirian di lobby TIDAK kena idle-kick, room tetap di daftar', async () => {
  const ref = await new C().connect();
  await ref.helloUid('uid-idle-ref');
  const lobby = await ref.createTournament('Room Idle');
  await sleep(900); // 3x jendela idle (300ms)
  assert.equal(ref.inbox.some((m) => m.type === 'left_room'), false, 'wasit tidak boleh di-kick idle');
  const list = await ref.listTournaments();
  assert.ok(list.rooms.some((r) => r.code === lobby.code), 'room turnamen harus tetap di daftar');
});

test('turnamen: wasit keluar sukarela (unspectate) — room tetap ada, wasit bisa masuk lagi', async () => {
  const ref = await new C().connect();
  await ref.helloUid('uid-leave-ref');
  const lobby = await ref.createTournament('Room Tinggal');
  ref.send('unspectate');
  await ref.waitNext((m) => m.type === 'left_room' && m.reason === 'unspectate');
  const list = await ref.listTournaments();
  assert.ok(list.rooms.some((r) => r.code === lobby.code), 'room harus bertahan setelah wasit keluar');
  ref.send('ref_join', { code: lobby.code });
  const back = await ref.waitNext((m) => m.type === 'lobby_update' && m.code === lobby.code);
  assert.equal(back.isTournament, true);
});

test('turnamen: host putus koneksi lama — room dihancurkan, pemain dapat left_room host_gone', async () => {
  const ref = await new C().connect();
  await ref.helloUid('uid-gone-ref');
  const lobby = await ref.createTournament('Room Hilang');
  const player = await new C().connect();
  await player.helloUid('uid-gone-p1');
  player.send('join_room', { code: lobby.code });
  await player.waitNext((m) => m.type === 'lobby_update' && m.code === lobby.code);
  ref.close(); // host putus koneksi
  const left = await player.waitNext((m) => m.type === 'left_room', 5000);
  assert.equal(left.reason, 'host_gone', 'pemain harus diberitahu host-nya hilang, bukan idle');
  const list = await player.listTournaments();
  assert.equal(list.rooms.some((r) => r.code === lobby.code), false, 'room host yang hilang harus dihancurkan');
});

test('turnamen: host kembali sebelum batas host-gone — room selamat', async () => {
  const ref = await new C().connect();
  await ref.helloUid('uid-back-ref');
  const lobby = await ref.createTournament('Room Kembali');
  const player = await new C().connect();
  await player.helloUid('uid-back-p1');
  player.send('join_room', { code: lobby.code });
  await player.waitNext((m) => m.type === 'lobby_update' && m.code === lobby.code);
  ref.close(); // host putus koneksi
  await sleep(450); // lewat grace (300ms), belum sampai host-gone (600ms)
  const ref2 = await new C().connect();
  await ref2.helloUid('uid-back-ref'); // akun yang sama, soket baru
  ref2.send('ref_join', { code: lobby.code });
  await ref2.waitNext((m) => m.type === 'lobby_update' && m.code === lobby.code);
  await sleep(700); // lewati batas host-gone
  assert.equal(player.inbox.some((m) => m.type === 'left_room'), false, 'pemain tidak boleh dikeluarkan');
  const list = await player.listTournaments();
  assert.ok(list.rooms.some((r) => r.code === lobby.code), 'room harus selamat karena host kembali');
});
