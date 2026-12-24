'use strict';
/**
 * All-bot auto-end tests (Sensei, 2026-11-06):
 * - a multiplayer session with no organic player left ends as a draw
 *   within 15s (ALL_BOT_END_MS) and the room is emptied
 * - one human staying keeps the game alive; a rejoin cancels the timer;
 *   spectators never count; solo bot rooms are untouched
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3243;
// BUG #8 (2026-11-07): a unique run id — the health check only
// accepts a /healthz that echoes it, so a stale server from an
// earlier run (or another agent's run on the same port) can never
// poison this run.
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;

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
  // Short all-bot window + dealer countdown so the tests run fast.
  // ALL_BOT_GRACE_MS (Sensei 2026-11-11): the 60s grace before the
  // 15s draw timer — shortened like ALL_BOT_END_MS, or test 1 (both
  // humans out -> draw) times out waiting for the draw.
  server = startServer(PORT, { ALL_BOT_END_MS: '400', ALL_BOT_GRACE_MS: '400', COUNTDOWN_MS: '300', LUDO_AFK_MS: '800' });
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
    this.playerId = null;
    this.code = null;
  }
  async connect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
    this.ws.on('message', (raw) => { this.inbox.push(JSON.parse(raw.toString())); });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.send('hello', { nickname: this.nickname });
    const welcome = await this.waitFor((m) => m.type === 'welcome');
    this.playerId = welcome.playerId;
    return this;
  }
  // Reconnect the same identity (disconnect -> rejoin path).
  async reconnect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
    this.ws.on('message', (raw) => { this.inbox.push(JSON.parse(raw.toString())); });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.send('rejoin', { playerId: this.playerId, code: this.code });
    await this.waitFor((m) => m.type === 'welcome' && m.rejoined);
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
  // Opsi B: pick an EMPTY pool room for the game from the list and join it.
  async joinPoolRoom(game) {
    this.inbox.length = 0;
    this.send('list_rooms');
    const list = await this.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.game === game
      && r.status === 'lobby' && r.players.length === 0);
    assert.ok(room, `tidak ada pool room ${game} yang kosong`);
    this.send('join_room', { code: room.code });
    const lobby = await this.waitFor((m) => m.type === 'lobby_update');
    this.code = lobby.code;
    return lobby.code;
  }
  async listRooms() {
    this.inbox.length = 0; // fresh list, not a stale one from join
    this.send('list_rooms');
    return this.waitFor((m) => m.type === 'room_list');
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

// Start a 2-human Ludo game; returns { c1, c2, code }.
async function startLudoDuo(n1, n2) {
  const c1 = await new TClient(PORT, n1).connect();
  const c2 = await new TClient(PORT, n2).connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  c2.code = code;
  await sleep(300);
  // 2026-11-06 (Sensei): Ludo Ready needs a zone color first.
  c1.send('set_ludo_color', { color: 'red' });
  c2.send('set_ludo_color', { color: 'green' });
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  return { c1, c2, code };
}

test('all-bot Ludo: kedua manusia keluar -> seri, room dikosongkan', async () => {
  const { c1, c2, code } = await startLudoDuo('ABA', 'ABB');
  // A spectator watches the game via Ngintip (2026-11-06).
  const spec = await new TClient(PORT, 'ABNont').connect();
  spec.send('spectate', { code });
  const specState = await spec.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(specState.spectating, true, 'penonton harus ber-flag spectating');
  c1.send('leave_room', {});
  await c1.waitFor((m) => m.type === 'left_room');
  c2.send('leave_room', {});
  await c2.waitFor((m) => m.type === 'left_room');
  // The spectator sees the draw (no winner counted).
  const over = await spec.waitFor((m) => m.type === 'game_over' && m.result && m.result.reason === 'semua_bot');
  assert.equal(over.game, 'ludo');
  assert.equal(over.winnerNickname, null, 'seri: tidak ada pemenang');
  assert.match(over.reasonText, /seri/i, 'alasan harus menyebut seri');
  // The room is back to an empty lobby for the next players.
  spec.send('list_rooms');
  const list = await spec.waitFor((m) => m.type === 'room_list');
  const room = list.rooms.find((r) => r.code === code);
  assert.ok(room, 'pool room tetap ada');
  assert.equal(room.status, 'lobby');
  assert.deepEqual(room.players, [], 'room dikosongkan');
  assert.deepEqual(c1.errors(), [], 'leave tidak boleh error');
  c1.close(); c2.close(); spec.close();
});

test('all-bot: satu manusia bertahan -> game jalan terus', async () => {
  const { c1, c2 } = await startLudoDuo('ABC', 'ABD');
  c1.send('leave_room', {});
  await c1.waitFor((m) => m.type === 'left_room');
  // Past the 400ms window: no draw must have fired for the survivor.
  await sleep(1200);
  assert.equal(c2.inbox.filter((m) => m.type === 'game_over').length, 0, 'game harus lanjut');
  assert.ok(c2.inbox.some((m) => m.type === 'game_state'), 'penyintas tetap di game');
  c1.close(); c2.close();
});

test('all-bot: rejoin sebelum timer habis membatalkan draw', async () => {
  const { c1, c2, code } = await startLudoDuo('ABE', 'ABF');
  c1.close(); // drop, not leave
  c2.close();
  await sleep(100); // both disconnects processed; timer armed
  await c1.reconnect();
  assert.equal(c1.code, code, 'rejoin ke room yang sama');
  // Past the window: the rejoin must have cancelled the draw.
  await sleep(1200);
  assert.equal(c1.inbox.filter((m) => m.type === 'game_over').length, 0, 'rejoin membatalkan draw');
  const list = await c1.listRooms();
  const room = list.rooms.find((r) => r.code === code);
  assert.equal(room.status, 'playing', 'game tetap berjalan');
  c1.close(); c2.close();
});

test('all-bot: room solo lawan komputer tidak kena', async () => {
  const c = await new TClient(PORT, 'ABG').connect();
  c.send('create_ludo_bot_room', {});
  await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  await sleep(900); // past the 400ms window
  assert.equal(c.inbox.filter((m) => m.type === 'game_over').length, 0, 'room solo hancur sendiri');
  c.close();
});
