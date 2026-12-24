'use strict';
// 2026-11-09 (Sensei, bug produksi #1/#2): rejoin pemain LOGIN selalu
// gagal — klien mengirim rejoin TANPA idToken, server menolak kursi
// ber-uid ("Sesi tidak ditemukan"), klien lalu hello baru = identitas
// kedua ("double"). Sejak fix, onopen membawa idToken bila fbUser ada.
// Tes ini membuktikan protokolnya di server nyata (seam TEST_AUTH_PUBKEY
// + token RS256, pola single_session.test.js). Port 3273 (bebas).
const test = require('node:test');
const { before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3273;
const PROJECT = 'arena-test-project';
const AI_TOKEN = 'test-ai-token-1234';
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

let server = null;

class Client {
  constructor(nick) {
    this.nick = nick;
    this.msgs = [];
    this.playerId = null;
    this.errors = [];
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
      this.ws.on('message', (raw) => {
        let m;
        try { m = JSON.parse(raw.toString()); } catch { return; }
        if (m.type === 'welcome') this.playerId = m.playerId;
        if (m.type === 'error') this.errors.push(m.message);
        this.msgs.push(m);
      });
    });
  }
  hello(idToken) { this.send('hello', { nickname: this.nick, ...(idToken ? { idToken } : {}) }); }
  send(type, data) { this.ws.send(JSON.stringify({ type, data: data || {} })); }
  close() { try { this.ws.terminate(); } catch { /* already gone */ } }
  mark() { return this.msgs.length; }
  async waitFrom(from, pred, timeoutMs, label) {
    const start = Date.now();
    let idx = from;
    for (;;) {
      while (idx < this.msgs.length) {
        const m = this.msgs[idx++];
        if (pred(m)) return m;
      }
      if (Date.now() - start > timeoutMs) throw new Error(`timeout: ${label} [${this.nick}]`);
      await sleep(25);
    }
  }
  waitNext(pred, timeoutMs, label) { return this.waitFrom(this.msgs.length, pred, timeoutMs, label); }
  async waitFor(pred, timeoutMs, label) { return this.waitFrom(0, pred, timeoutMs, label); }
}

before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT), TEST_RUN_ID: RUN_ID,
      COUNTDOWN_MS: '300',
      BOT_TAKEOVER_MS: '500',
      RECONNECT_GRACE_MS: '10000', // grace panjang: kursi bertahan selama tes rejoin
      UNO_BOT_THINK_MS: '50',
      FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem, AI_TOKEN,
    },
    stdio: 'ignore',
  });
  const start = Date.now();
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) break;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error(`server tidak mau naik di port ${PORT}`);
    await sleep(100);
  }
});

after(() => { if (server) server.kill('SIGKILL'); });

async function joinEmptyRoom(client, game) {
  client.send('list_rooms');
  const list = await client.waitFor((m) => m.type === 'room_list', 4000, 'room list');
  const room = list.rooms.find((r) => r.game === game
    && r.status === 'lobby' && r.players.length === 0);
  assert.ok(room, `tidak ada pool room ${game} yang kosong`);
  client.send('join_room', { code: room.code });
  await client.waitFor((m) => m.type === 'lobby_update', 4000, 'lobby');
  return room.code;
}

test('rejoin login TANPA token DITOLAK di gate (login wajib Opsi A)', { timeout: 20000 }, async () => {
  const a = new Client('Alpha');
  await a.connect();
  a.hello(makeToken('user-a', 'Alpha'));
  await a.waitFor((m) => m.type === 'welcome', 4000, 'welcome login');
  const code = await joinEmptyRoom(a, 'uno');
  const oldId = a.playerId;
  a.close(); // koneksi putus mendadak
  await sleep(200);
  // Socket baru, rejoin TANPA idToken: gate error (bukan lagi
  // "Sesi tidak ditemukan" — masalahnya login yang hilang).
  const a2 = new Client('Alpha');
  await a2.connect();
  a2.send('rejoin', { playerId: oldId, code });
  const err = await a2.waitFor((m) => m.type === 'error', 4000, 'error rejoin tanpa token');
  assert.match(err.message, /Masuk dengan Google dulu/);
  a2.close();
});

test('rejoin login DENGAN token benar DITERIMA, kursi sama, tidak double', { timeout: 20000 }, async () => {
  const a = new Client('Beta');
  await a.connect();
  const token = makeToken('user-b', 'Beta');
  a.hello(token);
  await a.waitFor((m) => m.type === 'welcome', 4000, 'welcome login');
  const code = await joinEmptyRoom(a, 'uno');
  const oldId = a.playerId;
  a.close();
  await sleep(200);
  // Socket baru, rejoin ala klien BARU (bawa idToken segar, uid sama).
  const a2 = new Client('Beta');
  await a2.connect();
  const mark = a2.mark();
  a2.send('rejoin', { playerId: oldId, code, idToken: makeToken('user-b', 'Beta') });
  const w = await a2.waitFrom(mark, (m) => m.type === 'welcome' && m.rejoined, 4000, 'welcome rejoin');
  assert.strictEqual(w.playerId, oldId);
  // Tidak double: daftar room hanya menampilkan SATU pemain di room ini.
  a2.send('list_rooms');
  const list = await a2.waitFrom(a2.mark(), (m) => m.type === 'room_list', 4000, 'room list sesudah rejoin');
  const room = list.rooms.find((r) => r.code === code);
  assert.ok(room, 'room masih ada');
  assert.strictEqual(room.players.length, 1);
  a2.close();
});

test('kursi terverifikasi TIDAK BISA rejoin tanpa token (login wajib Opsi A); dengan token kursi direklamasi', { timeout: 20000 }, async () => {
  const a = new Client('TamuKu');
  await a.connect();
  a.hello(makeToken('user-c', 'Cakra'));
  await a.waitFor((m) => m.type === 'welcome', 4000, 'welcome login');
  const code = await joinEmptyRoom(a, 'uno');
  const oldId = a.playerId;
  a.close();
  await sleep(200);
  const a2 = new Client('TamuKu');
  await a2.connect();
  // Tanpa token: gate error, kursi TIDAK direklamasi.
  a2.send('rejoin', { playerId: oldId, code });
  const err = await a2.waitFor((m) => m.type === 'error', 4000, 'error rejoin tanpa token');
  assert.match(err.message, /Masuk dengan Google dulu/);
  // Dengan token yang benar (uid sama): kursi direklamasi.
  const mark = a2.mark();
  a2.send('rejoin', { playerId: oldId, code, idToken: makeToken('user-c', 'Cakra') });
  const w = await a2.waitFrom(mark, (m) => m.type === 'welcome' && m.rejoined, 4000, 'welcome rejoin');
  assert.strictEqual(w.playerId, oldId);
  a2.close();
});
