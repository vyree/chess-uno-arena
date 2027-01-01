'use strict';
/**
 * Opsi B tests (Sensei, 2026-11-05): the dealer-owned room pool.
 * - RoomManager provisions 24 named rooms (Red/Blue/Green/Yellow x
 *   chess/uno/ludo/truth/rocket/tower); pool rooms persist when emptied
 * - the dealer starts a game once EVERYONE is Ready (5s countdown);
 *   one Ready alone never starts; un-Ready cancels the countdown
 * - leader = first joiner: sets UNO mode (resets Ready), kicks members
 *   by hand; takeover needs leader accept, auto-accepts after 30s
 * - create_room / start_game / decide are rejected as unknown commands
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const { RoomManager, ROOM_NAMES } = require('../game/rooms.js');

const mkPlayer = (id, nickname) => ({ id, nickname, socket: null, roomCode: null, seat: 0, connected: true });

// ---------- unit: pool provisioning ----------

test('pool: 24 room bernama, 4 per game, idempotent', () => {
  const rm = new RoomManager();
  assert.equal(rm.provisionPool(), 24);
  assert.equal(rm.provisionPool(), 0, 'provision kedua tidak membuat room baru');
  assert.equal(rm.rooms.size, 24);
  for (const game of ['chess', 'uno', 'ludo', 'truth', 'rocket', 'tower']) {
    const names = rm.list().filter((r) => r.game === game).map((r) => r.name).sort();
    assert.deepEqual(names, [...ROOM_NAMES].sort(), `nama room ${game}`);
  }
  // Play seats per game (displayed capacity; the member cap stays 8).
  const seats = { chess: 2, ludo: 4, uno: 8, truth: 8, rocket: 8, tower: 4 };
  for (const [game, n] of Object.entries(seats)) {
    assert.equal(rm.list().find((r) => r.game === game).seats, n, `kursi ${game}`);
    assert.equal(rm.list().find((r) => r.game === game).maxPlayers, 8, `member cap ${game}`);
  }
});

test('pool: list menampilkan nama + jumlah pemain real-time', () => {
  const rm = new RoomManager();
  rm.provisionPool();
  const room = [...rm.rooms.values()].find((r) => r.game === 'uno' && r.name === 'Red Room');
  rm.addPlayer(room, mkPlayer('p1', 'Andi'));
  const listed = rm.list().find((r) => r.code === room.code);
  assert.equal(listed.name, 'Red Room');
  assert.deepEqual(listed.players, ['Andi']);
  assert.equal(listed.maxPlayers, 8);
});

test('pool: room tidak hancur saat kosong; room ad-hoc tetap hancur', () => {
  const rm = new RoomManager();
  rm.provisionPool();
  const poolRoom = [...rm.rooms.values()].find((r) => r.game === 'ludo' && r.name === 'Blue Room');
  rm.addPlayer(poolRoom, mkPlayer('p1', 'A'));
  rm.removePlayer(poolRoom, 'p1');
  assert.ok(rm.get(poolRoom.code), 'pool room harus tetap ada');
  assert.equal(poolRoom.status, 'lobby');
  assert.equal(poolRoom.leaderId, null, 'leader kosong saat room kosong');
  const adHoc = rm.create('uno', mkPlayer('p9', 'Solo')).room;
  rm.removePlayer(adHoc, 'p9');
  assert.equal(rm.get(adHoc.code), null, 'room ad-hoc (bot) tetap hancur saat kosong');
});

test('pool: leader = joiner pertama, pindah saat leader keluar', () => {
  const rm = new RoomManager();
  rm.provisionPool();
  const room = [...rm.rooms.values()].find((r) => r.game === 'chess' && r.name === 'Green Room');
  rm.addPlayer(room, mkPlayer('p1', 'A'));
  assert.equal(room.leaderId, 'p1');
  rm.addPlayer(room, mkPlayer('p2', 'B'));
  rm.removePlayer(room, 'p1');
  assert.equal(room.leaderId, 'p2', 'leader pindah ke member tertua');
});

// ---------- integration: dealer + leader (real server) ----------

const PORT = 3242;
// BUG #8 (2026-11-07): a unique run id — the health check only
// accepts a /healthz that echoes it, so a stale server from an
// earlier run (or another agent's run on the same port) can never
// poison this run.
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;

function startServer(port, extraEnv) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID,
      COUNTDOWN_MS: '300', LEADER_TAKEOVER_MS: '800',
      RECONNECT_GRACE_MS: '1500', // member lama cepat dibersihkan antar tes
      ...extraEnv,
    },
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

before(async () => {
  server = startServer(PORT);
  await waitHealthy(PORT);
});

after(() => { if (server) server.kill('SIGKILL'); });

class TClient {
  constructor(port, nickname) {
    this.port = port;
    this.nickname = nickname;
    this.inbox = [];
    this.playerId = null;
  }
  async connect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
    this.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'welcome') this.playerId = m.playerId;
      this.inbox.push(m);
    });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.send('hello', { nickname: this.nickname });
    await this.waitFor((m) => m.type === 'welcome');
    return this;
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  waitFor(fn, timeout = 8000) {
    const hit = this.inbox.find(fn);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout menunggu pesan')), timeout);
      const iv = setInterval(() => {
        const h = this.inbox.find(fn);
        if (h) { clearTimeout(timer); clearInterval(iv); resolve(h); }
      }, 50);
    });
  }
  errors() { return this.inbox.filter((m) => m.type === 'error'); }
  async joinPoolRoom(game) {
    this.inbox.length = 0;
    this.send('list_rooms');
    const list = await this.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.game === game
      && r.status === 'lobby' && r.players.length === 0);
    assert.ok(room, `tidak ada pool room ${game} yang kosong`);
    this.send('join_room', { code: room.code });
    const lobby = await this.waitFor((m) => m.type === 'lobby_update');
    return lobby.code;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

test('dealer: semua Ready -> game mulai; satu Ready saja tidak mulai', async () => {
  const a = await new TClient(PORT, 'DSatu').connect();
  const b = await new TClient(PORT, 'DDua').connect();
  const code = await a.joinPoolRoom('chess');
  b.send('join_room', { code });
  await b.waitFor((m) => m.type === 'lobby_update');
  // A alone is Ready: nothing must start.
  a.send('ready', { ready: true });
  await sleep(700);
  assert.ok(!a.inbox.some((m) => m.type === 'game_state' && m.status === 'playing'),
    'satu Ready tidak boleh memulai game');
  // B joins in: dealer countdown fires, game starts.
  b.send('ready', { ready: true });
  const gs = await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.game, 'chess');
  assert.equal(gs.leaderId, a.playerId, 'leader = joiner pertama');
  a.close(); b.close();
});

test('dealer: un-Ready membatalkan countdown', async () => {
  const a = await new TClient(PORT, 'DBatal1').connect();
  const b = await new TClient(PORT, 'DBatal2').connect();
  const code = await a.joinPoolRoom('uno');
  b.send('join_room', { code });
  await b.waitFor((m) => m.type === 'lobby_update');
  a.send('ready', { ready: true });
  b.send('ready', { ready: true });
  await sleep(100); // countdown sedang jalan (300ms)
  a.send('ready', { ready: false });
  await sleep(700);
  assert.ok(!a.inbox.some((m) => m.type === 'game_state' && m.status === 'playing'),
    'countdown yang dibatalkan tidak boleh memulai game');
  // Ready lagi: countdown jalan lagi, game mulai.
  a.send('ready', { ready: true });
  await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  a.close(); b.close();
});

test('leader: set mode UNO reset Ready; non-leader ditolak', async () => {
  const a = await new TClient(PORT, 'DMode1').connect();
  const b = await new TClient(PORT, 'DMode2').connect();
  const code = await a.joinPoolRoom('uno');
  b.send('join_room', { code });
  await b.waitFor((m) => m.type === 'lobby_update');
  a.send('ready', { ready: true });
  b.send('ready', { ready: true });
  await sleep(100);
  a.send('ready', { ready: false });
  b.send('ready', { ready: false });
  // Leader sets chaos: lobby shows it, Ready stays empty.
  a.send('set_uno_mode', { mode: 'chaos', unlimited: false });
  const lobby = await a.waitFor((m) => m.type === 'lobby_update'
    && m.unoMode === 'chaos' && m.ready.length === 0, 4000);
  assert.equal(lobby.unoMode, 'chaos');
  // Non-leader cannot set the mode.
  b.send('set_uno_mode', { mode: 'hell' });
  const err = await b.waitFor((m) => m.type === 'error', 4000);
  assert.match(err.message, /leader/);
  a.close(); b.close();
});

test('leader: kick member; non-leader tidak bisa kick', async () => {
  const a = await new TClient(PORT, 'DKick1').connect();
  const b = await new TClient(PORT, 'DKick2').connect();
  const c = await new TClient(PORT, 'DKick3').connect();
  const code = await a.joinPoolRoom('chess');
  b.send('join_room', { code });
  await b.waitFor((m) => m.type === 'lobby_update');
  c.send('join_room', { code });
  await c.waitFor((m) => m.type === 'lobby_update');
  // Non-leader B tries to kick C: rejected.
  b.send('leader_kick', { playerId: c.playerId });
  const err = await b.waitFor((m) => m.type === 'error', 4000);
  assert.match(err.message, /leader/);
  // Leader A kicks C: C gets left_room with reason, room keeps A + B.
  a.send('leader_kick', { playerId: c.playerId });
  const left = await c.waitFor((m) => m.type === 'left_room', 4000);
  assert.equal(left.reason, 'kicked');
  const lobby = await a.waitFor((m) => m.type === 'lobby_update'
    && m.players.length === 2 && !m.players.some((p) => p.id === c.playerId), 4000);
  assert.equal(lobby.players.length, 2);
  a.close(); b.close(); c.close();
});

test('leader: takeover di-accept leader -> pindah; diam 30 detik -> auto-accept', async () => {
  // Accept path.
  const a = await new TClient(PORT, 'DTake1').connect();
  const b = await new TClient(PORT, 'DTake2').connect();
  const code = await a.joinPoolRoom('chess');
  b.send('join_room', { code });
  await b.waitFor((m) => m.type === 'lobby_update');
  b.send('leader_takeover');
  const req = await a.waitFor((m) => m.type === 'leader_takeover_request', 4000);
  assert.equal(req.requesterId, b.playerId);
  a.send('leader_takeover_response', { accept: true });
  const lobby = await a.waitFor((m) => m.type === 'lobby_update' && m.leaderId === b.playerId, 4000);
  assert.equal(lobby.leaderId, b.playerId, 'leader pindah ke B setelah accept');
  // The answering leader gets a resolved notice (closes their modal).
  await a.waitFor((m) => m.type === 'leader_takeover_resolved', 4000);
  a.close(); b.close();

  // Auto-accept path (LEADER_TAKEOVER_MS=800 di server tes).
  const d = await new TClient(PORT, 'DAuto1').connect();
  const e = await new TClient(PORT, 'DAuto2').connect();
  const code2 = await d.joinPoolRoom('chess');
  e.send('join_room', { code: code2 });
  await e.waitFor((m) => m.type === 'lobby_update');
  e.send('leader_takeover');
  await d.waitFor((m) => m.type === 'leader_takeover_request', 4000);
  // D stays silent: after 800ms the leadership moves on its own.
  const lobby2 = await e.waitFor((m) => m.type === 'lobby_update' && m.leaderId === e.playerId, 4000);
  assert.equal(lobby2.leaderId, e.playerId, 'leader auto-pindah setelah 30 detik diam');
  // The outgoing leader gets a resolved notice so their modal closes.
  await d.waitFor((m) => m.type === 'leader_takeover_resolved', 4000);
  d.close(); e.close();
});

test('pesan lama ditolak: create_room / start_game / decide', async () => {
  const a = await new TClient(PORT, 'DLama').connect();
  a.send('create_room', { game: 'chess' });
  const e1 = await a.waitFor((m) => m.type === 'error', 4000);
  assert.match(e1.message, /tidak dikenal/);
  a.send('start_game', {});
  const e2 = await a.waitFor((m) => m.type === 'error', 4000);
  assert.match(e2.message, /tidak dikenal/);
  a.send('decide', { play: true });
  const e3 = await a.waitFor((m) => m.type === 'error', 4000);
  assert.match(e3.message, /tidak dikenal/);
  a.close();
});
