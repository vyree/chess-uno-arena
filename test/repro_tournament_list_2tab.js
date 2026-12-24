'use strict';
// REPRO (one-off, bukan test suite): anomali daftar turnamen kosong di
// tab kedua (staging v116, 21 Nov 2026).
//
// Skenario live: tab 1 (Noir) buat room turnamen; tab 2 (tab baru,
// akun Google SAMA, sessionId SAMA karena localStorage cua-session
// dibagi) buka daftar turnamen -> "Belum ada turnamen" padahal room live.
//
// Eksperimen:
//  E1: tab1 hello(uid U, session S) -> buat room turnamen.
//      tab2 hello(uid U, session S) -> list_tournament_rooms.
//      Apakah tab2 menerima room itu? Apakah tab1 jadi yatim
//      ("Kirim hello dulu ya") sesudah tab2 hello?
//  E2 (kontrol): tab3 hello(uid LAIN) -> list_tournament_rooms.
//      Apakah room terlihat untuk akun lain?
const crypto = require('crypto');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 3311;
const PROJECT = 'arena-test-project';
const RUN_ID = 'r' + Date.now().toString(36);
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
  const log = fs.openSync('/tmp/repro_server.log', 'w');
  return spawn(process.execPath, [require('path').join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), TEST_RUN_ID: RUN_ID,
      FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem,
      COUNTDOWN_MS: '300', RECONNECT_GRACE_MS: '500', ROOM_IDLE_MS: '3000',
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
    this.ws.on('close', () => { this.closed = true; });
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
  async hello(uid, sessionId) {
    this.send('hello', { nickname: this.name, idToken: makeToken(uid), sessionId });
    return this.waitNext((m) => m.type === 'welcome');
  }
  async listTournaments() {
    this.send('list_tournament_rooms');
    return this.waitNext((m) => m.type === 'tournament_list' || m.type === 'error');
  }
  close() { try { this.ws.close(); } catch { /* gone */ } }
}

(async () => {
  const server = startServer();
  try {
    await waitHealthy();
    const tab1 = await new C('Noir').connect();
    await tab1.hello('uid-noir', 'shared-session-1');
    tab1.send('create_tournament_room', { title: 'Tes Turnamen Arona', game: 'uno', mode: 'normal' });
    const lobby = await tab1.waitNext((m) => m.type === 'lobby_update' && m.isTournament === true);
    console.log('E1 tab1: room dibuat, code =', lobby.code, '| title =', lobby.title);

    const tab2 = await new C('Noir').connect();
    await tab2.hello('uid-noir', 'shared-session-1');
    console.log('E1 tab2: hello OK, playerId =', tab2.playerId, '| tab1 playerId =', tab1.playerId,
      '| SAMA:', tab2.playerId === tab1.playerId);
    const list2 = await tab2.listTournaments();
    if (list2.type === 'error') console.log('E1 tab2: list -> ERROR:', list2.message);
    else console.log('E1 tab2: list ->', list2.rooms.length, 'room:', JSON.stringify(list2.rooms.map((r) => ({ code: r.code, title: r.title }))));

    // Apakah tab1 kini yatim? (soket lama setelah rebind)
    tab1.send('list_tournament_rooms');
    const list1 = await tab1.waitNext((m) => m.type === 'tournament_list' || m.type === 'error');
    if (list1.type === 'error') console.log('E1 tab1 pasca-rebind: list -> ERROR:', list1.message);
    else console.log('E1 tab1 pasca-rebind: list ->', list1.rooms.length, 'room');

    // E2 kontrol: akun lain
    const tab3 = await new C('Tamu').connect();
    await tab3.hello('uid-lain', 'session-lain');
    const list3 = await tab3.listTournaments();
    if (list3.type === 'error') console.log('E2 akun lain: list -> ERROR:', list3.message);
    else console.log('E2 akun lain: list ->', list3.rooms.length, 'room:', JSON.stringify(list3.rooms.map((r) => ({ code: r.code, title: r.title }))));

    // E3: boot tab kedua yang sebenarnya — localStorage 'cua' dibagi,
    // jadi tab 2 REJOIN dengan playerId + code tab 1 (bukan hello baru).
    const tab2b = await new C('Noir').connect();
    tab2b.send('rejoin', { playerId: tab1.playerId, code: lobby.code, idToken: makeToken('uid-noir') });
    const rj = await tab2b.waitNext((m) => m.type === 'welcome' || m.type === 'error');
    if (rj.type === 'error') console.log('E3 tab2 rejoin -> ERROR:', rj.message);
    else console.log('E3 tab2 rejoin -> welcome, rejoined =', rj.rejoined, '| playerId =', tab2b.playerId);
    const list2b = await tab2b.listTournaments();
    if (list2b.type === 'error') console.log('E3 tab2 pasca-rejoin: list -> ERROR:', list2b.message);
    else console.log('E3 tab2 pasca-rejoin: list ->', list2b.rooms.length, 'room:', JSON.stringify(list2b.rooms.map((r) => ({ code: r.code, title: r.title }))));
    // Apakah tab1 kini yatim sesudah rejoin tab2?
    tab1.send('list_tournament_rooms');
    const list1b = await tab1.waitNext((m) => m.type === 'tournament_list' || m.type === 'error');
    if (list1b.type === 'error') console.log('E3 tab1 pasca-rejoin: list -> ERROR:', list1b.message);
    else console.log('E3 tab1 pasca-rejoin: list ->', list1b.rooms.length, 'room');

    // E4 (idle-kick): room turnamen hanya berisi wasit, tanpa aktivitas.
    // ROOM_IDLE_MS=3 dtk di server ini. Apakah idle-kick menghancurkan
    // room turnamen (removePlayer: non-pool + member 0 -> destroy)?
    const idle1 = await new C('Wasit').connect();
    await idle1.hello('uid-idle', 'session-idle');
    idle1.send('create_tournament_room', { title: 'Room Idle', game: 'uno', mode: 'normal' });
    const idleLobby = await idle1.waitNext((m) => m.type === 'lobby_update' && m.isTournament === true);
    console.log('E4 room idle dibuat:', idleLobby.code, '| menunggu 4,5 dtk tanpa aktivitas...');
    await sleep(4500);
    const idleLeft = idle1.inbox.find((m) => m.type === 'left_room');
    console.log('E4 wasit dapat left_room?', idleLeft ? `YA reason=${idleLeft.reason}` : 'TIDAK');
    const chk = await new C('Cek').connect();
    await chk.hello('uid-cek', 'session-cek');
    const list4 = await chk.listTournaments();
    console.log('E4 daftar pasca-idle:', list4.type === 'error' ? 'ERROR ' + list4.message
      : list4.rooms.length + ' room: ' + JSON.stringify(list4.rooms.map((r) => r.code)));

    // E5 (soket basi): tab1 buat room, tab2 rejoin (curi kursi), lalu
    // soket tab1 DITUTUP. Apakah disconnect soket lama ikut mengeluarkan
    // wasit (kursi tab2) + menghancurkan room?
    const s1 = await new C('NoirS').connect();
    await s1.hello('uid-stale', 'session-stale');
    s1.send('create_tournament_room', { title: 'Room Stale', game: 'uno', mode: 'normal' });
    const sLobby = await s1.waitNext((m) => m.type === 'lobby_update' && m.isTournament === true);
    const s2 = await new C('NoirS').connect();
    s2.send('rejoin', { playerId: s1.playerId, code: sLobby.code, idToken: makeToken('uid-stale') });
    await s2.waitNext((m) => m.type === 'welcome');
    console.log('E5 rejoin tab2 OK, menutup soket tab1...');
    s1.close();
    await sleep(2500); // lewati RECONNECT_GRACE_MS=500 + jeda
    const list5 = await chk.listTournaments();
    console.log('E5 daftar pasca-tutup-soket-lama:', list5.type === 'error' ? 'ERROR ' + list5.message
      : list5.rooms.length + ' room: ' + JSON.stringify(list5.rooms.map((r) => r.code)));
    const s2left = s2.inbox.find((m) => m.type === 'left_room');
    console.log('E5 wasit (tab2) dapat left_room?', s2left ? `YA reason=${s2left.reason}` : 'TIDAK');

    tab1.close(); tab2.close(); tab2b.close(); tab3.close();
    idle1.close(); chk.close(); s1.close(); s2.close();
  } finally {
    server.kill();
  }
  process.exit(0);
})().catch((e) => { console.error('REPRO GAGAL:', e.message); process.exit(1); });
