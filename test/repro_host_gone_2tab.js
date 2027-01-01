'use strict';
// REPRO-2 (one-off): varian live tes D staging v117 — dua tab (dua soket,
// satu player), keduanya PING tiap 2 dtk seperti klien asli; tutup soket
// live (tab 2), lalu tutup soket basi (tab 1); apakah host-gone timer
// tetap menghancurkan room turnamen?
//
// Server: ROOM_IDLE_MS=300, RECONNECT_GRACE_MS=300,
// TOURNAMENT_HOST_GONE_MS=600 (jendela pendek, jalur sama).
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3314;
const PROJECT = 'arena-test-project';
const RUN_ID = 'd' + Date.now().toString(36);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeToken(sub) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'RS256', kid: 'testkid', typ: 'JWT' })}.${b64({
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub,
    iat: now, exp: now + 3600, name: sub,
  })}`;
  return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
}

function startServer() {
  const fs = require('fs');
  const log = fs.openSync('/tmp/repro2_server.log', 'w');
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), TEST_RUN_ID: RUN_ID,
      FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem,
      COUNTDOWN_MS: '300', RECONNECT_GRACE_MS: '300',
      ROOM_IDLE_MS: '300', TOURNAMENT_HOST_GONE_MS: '600',
    },
    stdio: ['ignore', log, log],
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

class C {
  constructor(name) { this.name = name; this.inbox = []; this.waiters = []; }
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
  startPing() { this.pingTimer = setInterval(() => { try { this.send('ping'); } catch { /* closed */ } }, 2000); }
  stopPing() { if (this.pingTimer) clearInterval(this.pingTimer); }
  async hello(uid, sessionId) {
    this.send('hello', { nickname: this.name, idToken: makeToken(uid), sessionId });
    return this.waitNext((m) => m.type === 'welcome');
  }
  async listTournaments() {
    this.send('list_tournament_rooms');
    return this.waitNext((m) => m.type === 'tournament_list');
  }
  close() { this.stopPing(); try { this.ws.close(); } catch { /* gone */ } }
}

(async () => {
  const server = startServer();
  try {
    await waitHealthy();
    // Tab 1: hello dulu (soket basi), lalu tab 2: rejoin (curi kursi wasit)
    // — meniru persis urutan live: tab 1 buka duluan, tab 2 rejoin.
    const tab1 = await new C('Noir').connect();
    await tab1.hello('uid-noir', 'shared-session');
    tab1.startPing();
    tab1.send('create_tournament_room', { title: 'Tes Host Gone', game: 'uno', mode: 'normal' });
    const lobby = await tab1.waitNext((m) => m.type === 'lobby_update' && m.isTournament === true);
    console.log('room dibuat:', lobby.code, '| wasit playerId =', tab1.playerId);

    const tab2 = await new C('Noir').connect();
    tab2.send('rejoin', { playerId: tab1.playerId, code: lobby.code, idToken: makeToken('uid-noir') });
    await tab2.waitNext((m) => m.type === 'welcome');
    tab2.startPing();
    console.log('tab2 rejoin OK (curi kursi wasit); kedua tab ping tiap 2 dtk');
    await sleep(2500); // biarkan ping flap p.socket beberapa kali

    console.log('tutup tab2 (soket live)...');
    tab2.close();
    await sleep(1000); // tab1 masih ping
    console.log('tutup tab1 (soket basi)...');
    tab1.close();
    console.log('kedua soket tertutup; menunggu grace (300ms) + host-gone (600ms) + margin...');
    await sleep(2500);

    const chk = await new C('Cek').connect();
    await chk.hello('uid-cek', 'session-cek');
    const list = await chk.listTournaments();
    const gone = !list.rooms.some((r) => r.code === lobby.code);
    console.log('daftar pasca-host-gone:', list.rooms.length, 'room | room tes HILANG?', gone ? 'YA (host-gone jalan)' : 'TIDAK (BUG)');
    chk.close();
  } finally {
    server.kill();
  }
  process.exit(0);
})().catch((e) => { console.error('REPRO-2 GAGAL:', e.message); process.exit(1); });
