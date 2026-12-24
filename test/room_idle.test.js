'use strict';
/**
 * Idle-room auto-kick tests (Sensei, 2026-11-06).
 * A lobby with no activity at all for ROOM_IDLE_MS is emptied: every
 * member still stuck there is kicked, but the room itself stays a
 * visible, joinable lobby. Any room action resets the room-wide timer;
 * heartbeat pings and client_log telemetry do NOT.
 */
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3249;
// BUG #8 (2026-11-07): a unique run id — the health check only
// accepts a /healthz that echoes it, so a stale server from an
// earlier run (or another agent's run on the same port) can never
// poison this run.
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;

// A failed test must not leave WS clients open — an open socket keeps
// the node:test process alive forever after the run.
const liveClients = new Set();
afterEach(() => { for (const c of liveClients) c.close(); liveClients.clear(); });

function startServer(port, extraEnv) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID, ...extraEnv },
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
  server = startServer(PORT, { ROOM_IDLE_MS: '800', COUNTDOWN_MS: '300', LUDO_AFK_MS: '800' });
  await waitHealthy(PORT);
});

after(() => {
  if (server) server.kill('SIGKILL');
});

class TClient {
  constructor(port, nickname) {
    this.port = port;
    this.nickname = nickname;
    this.inbox = [];
  }
  async connect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
    liveClients.add(this);
    this.ws.on('message', (raw) => { this.inbox.push(JSON.parse(raw.toString())); });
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

test('Idle lobby: semua member di-kick, room tetap di list + bisa dimasuki', async () => {
  const c1 = await new TClient(PORT, 'QCI1').connect();
  const c2 = await new TClient(PORT, 'QCI2').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  // Nobody does anything: the room-wide timer must fire and kick both,
  // leader included.
  const k1 = await c1.waitFor((m) => m.type === 'left_room' && m.reason === 'idle', 5000);
  const k2 = await c2.waitFor((m) => m.type === 'left_room' && m.reason === 'idle', 5000);
  assert.equal(k1.reason, 'idle');
  assert.equal(k2.reason, 'idle');
  // The room itself survives: still listed as an empty lobby...
  c1.inbox.length = 0;
  c1.send('list_rooms');
  const list = await c1.waitFor((m) => m.type === 'room_list');
  const room = list.rooms.find((r) => r.code === code);
  assert.ok(room, 'room harus tetap ada di list setelah idle-kick');
  assert.equal(room.status, 'lobby', 'room harus tetap lobby');
  assert.equal(room.players.length, 0, 'room harus kosong setelah idle-kick');
  // ...and joinable again.
  c1.send('join_room', { code });
  await c1.waitFor((m) => m.type === 'lobby_update');
  c1.close(); c2.close();
});

test('Aktivitas me-reset timer: chat menunda kick', async () => {
  const c1 = await new TClient(PORT, 'QCI3').connect();
  const c2 = await new TClient(PORT, 'QCI4').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  // Chat 500ms after the last join: the 800ms deadline moves to
  // 800ms after the chat, not after the join.
  await sleep(500);
  c1.send('chat', { text: 'masih di sini' });
  await sleep(600); // 1100ms after the join — past the original deadline
  assert.equal(
    c1.inbox.filter((m) => m.type === 'left_room').length, 0,
    'tidak boleh di-kick sebelum 800ms berlalu sejak aktivitas terakhir',
  );
  assert.equal(
    c2.inbox.filter((m) => m.type === 'left_room').length, 0,
    'tidak boleh di-kick sebelum 800ms berlalu sejak aktivitas terakhir',
  );
  // The kick still comes, ~800ms after the chat.
  const k1 = await c1.waitFor((m) => m.type === 'left_room' && m.reason === 'idle', 5000);
  assert.equal(k1.reason, 'idle');
  c1.close(); c2.close();
});

test('Game yang sedang berjalan tidak kena idle-kick (lobby saja)', async () => {
  const c1 = await new TClient(PORT, 'QCI5').connect();
  const c2 = await new TClient(PORT, 'QCI6').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await sleep(300);
  c1.send('set_ludo_color', { color: 'red' });
  c2.send('set_ludo_color', { color: 'green' });
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  // Wait more than 2x the idle window: a playing room must never be kicked.
  await sleep(2000);
  assert.equal(
    c1.inbox.filter((m) => m.type === 'left_room').length, 0,
    'pemain di game yang berjalan tidak boleh di-kick',
  );
  assert.equal(
    c2.inbox.filter((m) => m.type === 'left_room').length, 0,
    'pemain di game yang berjalan tidak boleh di-kick',
  );
  c1.close(); c2.close();
});
