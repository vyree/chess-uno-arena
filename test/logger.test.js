'use strict';
/**
 * Logger tests (Sensei 2026-11-06, Fase 1): structured game-event log.
 * - unit: ring buffer caps per room, room bound, entry shape
 * - integration: a Ludo session writes join / ludo_color / ready /
 *   countdown_start / session_start to GET /debug/logs
 * - client_log: valid batches land as client:* entries; an oversized
 *   batch is rejected whole; 13 batches in a minute keep only 12
 * - debug key: /debug/logs is 403 without the key when DEBUG_KEY set
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const { createLogger } = require('../game/logger');

const PORT = 3246;
// BUG #8 (2026-11-07): a unique run id — the health check only
// accepts a /healthz that echoes it, so a stale server from an
// earlier run (or another agent's run on the same port) can never
// poison this run.
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const KEY_PORT = 3258; // was 3247 — collided with extras/inbox.test.js (Bug #8)
let server = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer(port, extraEnv) {
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID, COUNTDOWN_MS: '300', ...extraEnv },
    stdio: 'ignore',
  });
  return proc;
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

async function fetchLogs(port, code, key) {
  const q = `?room=${code}&key=${key || 'kunci-test'}`;
  const r = await fetch(`http://127.0.0.1:${port}/debug/logs${q}`);
  return { status: r.status, body: r.status === 200 ? await r.json() : await r.text() };
}

before(async () => {
  server = startServer(PORT, { DEBUG_KEY: 'kunci-test' });
  await waitHealthy(PORT);
});

after(() => {
  if (server) server.kill('SIGKILL');
});

let seq = 0;
class TClient {
  constructor(port, nickname) {
    this.port = port;
    this.nickname = nickname + (++seq);
    this.inbox = [];
    this.waiters = [];
    this.playerId = null;
    this.code = null;
  }
  async connect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
    this.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'welcome') this.playerId = m.playerId;
      if (m.type === 'lobby_update') this.code = m.code;
      this.inbox.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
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
      this.waiters.push((m) => {
        if (fn(m)) { clearTimeout(timer); resolve(m); return true; }
        return false;
      });
    });
  }
  async joinPoolRoom(game) {
    this.inbox.length = 0;
    this.send('list_rooms');
    const list = await this.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.game === game
      && r.status === 'lobby' && r.players.length === 0);
    assert.ok(room, `tidak ada pool room ${game} yang kosong`);
    this.code = room.code;
    this.send('join_room', { code: room.code });
    return room.code;
  }
  async joinRoom(code) {
    this.code = code;
    this.send('join_room', { code });
  }
  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

// Fresh lobby snapshot after one action: clear the inbox first (a
// broadcast from an earlier action may still be in flight) and wait
// for a snapshot whose CONTENT matches the expected new state.
async function actLobby(client, type, data, pred) {
  client.inbox.length = 0;
  client.send(type, data);
  return client.waitFor((m) => m.type === 'lobby_update' && (!pred || pred(m)));
}

test('logger unit: ring buffer caps, room bound, entry shape', () => {
  const l = createLogger({ maxPerRoom: 3, maxRooms: 2 });
  const r1 = { code: 'AAAAAA', game: 'ludo', sessionId: 's1' };
  const r2 = { code: 'BBBBBB', game: 'chess', sessionId: 's2' };
  const r3 = { code: 'CCCCCC', game: 'uno', sessionId: 's3' };
  l.log(r1, 'join', { player: 'p1' });
  l.log(r1, 'ready', { player: 'p1', ready: true });
  l.log(r1, 'ready', { player: 'p1', ready: false });
  l.log(r1, 'ready', { player: 'p1', ready: true });
  const buf = l.getRoom('AAAAAA');
  assert.equal(buf.length, 3); // capped at maxPerRoom
  assert.equal(buf[0].type, 'ready'); // oldest ('join') dropped
  assert.equal(buf[0].ready, true); // first ready kept
  assert.equal(buf[1].ready, false);
  const e = buf[2];
  assert.equal(e.room, 'AAAAAA');
  assert.equal(e.game, 'ludo');
  assert.equal(e.session, 's1');
  assert.equal(typeof e.ts, 'string');
  // getRoom returns a copy — mutating it must not touch the buffer.
  buf.push({ type: 'fake' });
  assert.equal(l.getRoom('AAAAAA').length, 3);
  // room bound: a third room drops the oldest room buffer.
  l.log(r2, 'join', {});
  l.log(r3, 'join', {});
  assert.deepEqual(l.getRoom('AAAAAA'), []);
  assert.equal(l.getRoom('CCCCCC').length, 1);
  // no-room entries go to stdout only (no buffer, no crash).
  const g = l.log(null, 'error', { where: 'validate' });
  assert.equal(g.room, null);
  assert.equal(g.type, 'error');
});

test('logger integration: Ludo session writes lifecycle to /debug/logs', async () => {
  const c1 = await new TClient(PORT, 'LogA').connect();
  const c2 = await new TClient(PORT, 'LogB').connect();
  const code = await c1.joinPoolRoom('ludo');
  await c2.joinRoom(code);
  await actLobby(c1, 'set_ludo_color', { color: 'red' },
    (m) => m.players.some((p) => p.id === c1.playerId && p.zoneColor === 'red'));
  await actLobby(c2, 'set_ludo_color', { color: 'green' },
    (m) => m.players.some((p) => p.id === c2.playerId && p.zoneColor === 'green'));
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  await c1.waitFor((m) => m.type === 'game_state');
  await sleep(300); // let the last log lines land
  const { status, body } = await fetchLogs(PORT, code);
  assert.equal(status, 200);
  assert.equal(body.room, code);
  const types = body.events.map((e) => e.type);
  for (const t of ['join', 'ludo_color', 'ready', 'countdown_start', 'session_start']) {
    assert.ok(types.includes(t), `log tidak ada: ${t} (ada: ${types.join(',')})`);
  }
  const start = body.events.find((e) => e.type === 'session_start');
  assert.equal(start.game, 'ludo');
  assert.equal(start.seats.length, 4); // 2 humans + 2 color bots
  assert.ok(start.seats.some((s) => s.zoneColor === 'red'));
  assert.ok(start.session); // session id set at start
  assert.ok(body.events.every((e) => e.room === code && typeof e.ts === 'string'));
  c1.close(); c2.close();
});

test('client_log: valid batch lands as client:* entries', async () => {
  const c = await new TClient(PORT, 'LogC').connect();
  const code = await c.joinPoolRoom('chess');
  c.send('client_log', { entries: [
    { type: 'error', msg: 'boom di render papan' },
    { type: 'send:ludo_roll', msg: '{"token":0}' },
  ] });
  await sleep(300);
  const { body } = await fetchLogs(PORT, code);
  const mine = body.events.filter((e) => e.type.startsWith('client:') && e.player === c.playerId);
  assert.equal(mine.length, 2);
  assert.equal(mine[0].type, 'client:error');
  assert.equal(mine[0].msg, 'boom di render papan');
  assert.equal(mine[1].type, 'client:send:ludo_roll');
  c.close();
});

test('client_log: batch > 20 entries ditolak utuh', async () => {
  const c = await new TClient(PORT, 'LogD').connect();
  const code = await c.joinPoolRoom('truth');
  const entries = Array.from({ length: 25 }, (_, i) => ({ type: 'error', msg: `e${i}` }));
  c.send('client_log', { entries });
  const err = await c.waitFor((m) => m.type === 'error');
  assert.match(err.message, /maksimal 20/);
  await sleep(300);
  const { body } = await fetchLogs(PORT, code);
  const mine = body.events.filter((e) => e.type.startsWith('client:') && e.player === c.playerId);
  assert.equal(mine.length, 0);
  c.close();
});

test('client_log: 13 batch dalam semenit hanya 12 yang disimpan', async () => {
  const c = await new TClient(PORT, 'LogE').connect();
  const code = await c.joinPoolRoom('uno');
  for (let i = 0; i < 13; i++) {
    c.send('client_log', { entries: [{ type: 'error', msg: `spam${i}` }] });
  }
  await sleep(500);
  const { body } = await fetchLogs(PORT, code);
  const mine = body.events.filter((e) => e.type.startsWith('client:') && e.player === c.playerId);
  assert.equal(mine.length, 12);
  c.close();
});

test('debug endpoint: 403 tanpa key saat DEBUG_KEY diset', async () => {
  const keyed = startServer(KEY_PORT, { DEBUG_KEY: 'kunci-rahasia' });
  try {
    await waitHealthy(KEY_PORT);
    const noKey = await fetchLogs(KEY_PORT, 'AAAAAA');
    assert.equal(noKey.status, 403);
    const wrong = await fetch(`http://127.0.0.1:${KEY_PORT}/debug/logs?room=AAAAAA&key=salah`);
    assert.equal(wrong.status, 403);
    const ok = await fetchLogs(KEY_PORT, 'AAAAAA', 'kunci-rahasia');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.room, 'AAAAAA');
    assert.deepEqual(ok.body.events, []);
    const noRoom = await fetch(`http://127.0.0.1:${KEY_PORT}/debug/logs?key=kunci-rahasia`);
    assert.equal(noRoom.status, 400);
  } finally {
    keyed.kill('SIGKILL');
  }
});
