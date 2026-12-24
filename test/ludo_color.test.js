'use strict';
/**
 * Ludo zone color tests (Sensei 2026-11-06): pick your own color in the
 * lobby, first come first served; cancel frees it; Ready needs a color;
 * a color change resets only your Ready and cancels a running countdown;
 * seats follow color order at session start (red 0, green 1, yellow 2,
 * blue 3) with same-color bots filling the leftover seats.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3254; // was 3245 — collided with cosmetics.test.js (Bug #8)
// BUG #8 (2026-11-07): a unique run id — the health check only
// accepts a /healthz that echoes it, so a stale server from an
// earlier run (or another agent's run on the same port) can never
// poison this run.
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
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

before(async () => {
  server = startServer(PORT, {});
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
  latest(type) {
    for (let i = this.inbox.length - 1; i >= 0; i--) {
      if (this.inbox[i].type === type) return this.inbox[i];
    }
    return null;
  }
  // Opsi B: pick an EMPTY pool room for the game from the list and join
  // it. Tests share one server, so each test takes a fresh room.
  async joinPoolRoom(game) {
    this.inbox.length = 0;
    this.send('list_rooms');
    const list = await this.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.game === game
      && r.status === 'lobby' && r.players.length === 0);
    assert.ok(room, `tidak ada pool room ${game} yang kosong`);
    await this.joinRoom(room.code);
    return room.code;
  }
  async joinRoom(code) {
    this.code = code;
    this.send('join_room', { code });
  }
  async readyUp() { this.send('ready', { ready: true }); }
  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

// Fresh lobby snapshot after one action: clear the inbox first (a
// broadcast from an earlier action may still be in flight) and wait
// for a snapshot whose CONTENT matches the expected new state —
// waiting for the first lobby_update is racy, it can be a stale
// broadcast from someone else's earlier action.
async function actLobby(client, type, data, pred) {
  client.inbox.length = 0;
  client.send(type, data);
  return client.waitFor((m) => m.type === 'lobby_update' && (!pred || pred(m)));
}

function row(lobby, client) {
  return lobby.players.find((p) => p.id === client.playerId);
}

test('KLAIM: rebutan warna, cancel membebaskan warna', { timeout: 30000 }, async () => {
  const a = await new TClient(PORT, 'WarnaA').connect();
  const b = await new TClient(PORT, 'WarnaB').connect();
  const c = await new TClient(PORT, 'WarnaC').connect();
  const code = await a.joinPoolRoom('ludo');
  await b.joinRoom(code); await b.waitFor((m) => m.type === 'lobby_update');
  await c.joinRoom(code); await c.waitFor((m) => m.type === 'lobby_update');
  // A claims red
  const l1 = await actLobby(a, 'set_ludo_color', { color: 'red' },
    (m) => row(m, a).zoneColor === 'red');
  assert.equal(row(l1, a).zoneColor, 'red');
  // B tries red -> refused; B claims green instead
  b.inbox.length = 0; b.send('set_ludo_color', { color: 'red' });
  const err = await b.waitFor((m) => m.type === 'error');
  assert.match(err.message, /sudah diambil/);
  const l2 = await actLobby(b, 'set_ludo_color', { color: 'green' },
    (m) => row(m, b).zoneColor === 'green');
  assert.equal(row(l2, b).zoneColor, 'green');
  // C cancels without a color -> refused
  c.inbox.length = 0; c.send('set_ludo_color', { color: null });
  const err2 = await c.waitFor((m) => m.type === 'error');
  assert.match(err2.message, /belum pilih warna/);
  // A cancels red -> free; B takes it (green is freed in turn)
  const l3 = await actLobby(a, 'set_ludo_color', { color: null },
    (m) => row(m, a).zoneColor === null && !m.players.some((p) => p.zoneColor === 'red'));
  assert.equal(row(l3, a).zoneColor, null);
  assert.equal(l3.players.find((p) => p.zoneColor === 'red'), undefined);
  const l4 = await actLobby(b, 'set_ludo_color', { color: 'red' },
    (m) => row(m, b).zoneColor === 'red');
  assert.equal(row(l4, b).zoneColor, 'red');
  assert.equal(l4.players.find((p) => p.zoneColor === 'green'), undefined);
  a.close(); b.close(); c.close();
});

test('READY: tanpa warna tidak bisa Ready; ganti warna reset Ready + batalkan countdown', { timeout: 30000 }, async () => {
  const a = await new TClient(PORT, 'SiapA').connect();
  const b = await new TClient(PORT, 'SiapB').connect();
  const code = await a.joinPoolRoom('ludo');
  await b.joinRoom(code); await b.waitFor((m) => m.type === 'lobby_update');
  // A ready without a color -> refused
  a.inbox.length = 0; a.send('ready', { ready: true });
  const err = await a.waitFor((m) => m.type === 'error');
  assert.match(err.message, /Pilih warna zona/);
  // A claims yellow, then ready -> OK
  await actLobby(a, 'set_ludo_color', { color: 'yellow' },
    (m) => row(m, a).zoneColor === 'yellow');
  const l1 = await actLobby(a, 'ready', { ready: true },
    (m) => row(m, a).ready === true);
  assert.equal(row(l1, a).ready, true);
  // A changes color (yellow -> blue): only A's Ready resets
  const l2 = await actLobby(a, 'set_ludo_color', { color: 'blue' },
    (m) => row(m, a).zoneColor === 'blue' && row(m, a).ready === false);
  assert.equal(row(l2, a).zoneColor, 'blue');
  assert.equal(row(l2, a).ready, false);
  // A cancels: still not ready, and ready is refused again
  await actLobby(a, 'set_ludo_color', { color: null },
    (m) => row(m, a).zoneColor === null);
  a.inbox.length = 0; a.send('ready', { ready: true });
  const err2 = await a.waitFor((m) => m.type === 'error');
  assert.match(err2.message, /Pilih warna zona/);
  // Both claim colors and ready -> countdown runs; A changing color
  // cancels it (no game starts).
  await actLobby(a, 'set_ludo_color', { color: 'red' },
    (m) => row(m, a).zoneColor === 'red');
  await actLobby(b, 'set_ludo_color', { color: 'green' },
    (m) => row(m, b).zoneColor === 'green');
  a.inbox.length = 0; a.send('ready', { ready: true });
  b.inbox.length = 0; b.send('ready', { ready: true });
  const l3 = await a.waitFor((m) => m.type === 'lobby_update' && !!m.countdownEndsAt);
  assert.ok(l3.countdownEndsAt);
  const l4 = await actLobby(a, 'set_ludo_color', { color: 'yellow' },
    (m) => m.countdownEndsAt === null && row(m, a).ready === false);
  assert.equal(l4.countdownEndsAt, null);
  assert.equal(row(l4, a).ready, false);
  a.inbox.length = 0;
  await sleep(1000);
  assert.equal(a.inbox.filter((m) => m.type === 'game_state').length, 0);
  a.close(); b.close();
});

test('SEAT: urutan kursi mengikuti warna; bot isi warna sisa', { timeout: 30000 }, async () => {
  const a = await new TClient(PORT, 'KursiA').connect();
  const b = await new TClient(PORT, 'KursiB').connect();
  const c = await new TClient(PORT, 'KursiC').connect();
  const code = await a.joinPoolRoom('ludo');
  await b.joinRoom(code); await b.waitFor((m) => m.type === 'lobby_update');
  await c.joinRoom(code); await c.waitFor((m) => m.type === 'lobby_update');
  // Join order (A, B, C) differs from color order on purpose.
  await actLobby(a, 'set_ludo_color', { color: 'blue' },
    (m) => row(m, a).zoneColor === 'blue');
  await actLobby(b, 'set_ludo_color', { color: 'red' },
    (m) => row(m, b).zoneColor === 'red');
  await actLobby(c, 'set_ludo_color', { color: 'green' },
    (m) => row(m, c).zoneColor === 'green');
  for (const client of [a, b, c]) { client.inbox.length = 0; client.send('ready', { ready: true }); }
  const gs = await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing', 10000);
  // Engine seats follow color order red/green/yellow/blue.
  assert.deepEqual(gs.state.players.map((p) => p.color), ['red', 'green', 'yellow', 'blue']);
  const bySeat = Object.fromEntries(gs.players.map((p) => [p.seat, p]));
  assert.equal(bySeat[0].nickname, b.nickname);
  assert.equal(bySeat[1].nickname, c.nickname);
  assert.equal(bySeat[2].nickname, 'Komputer Kuning');
  assert.equal(bySeat[2].isBot, true);
  assert.equal(bySeat[3].nickname, a.nickname);
  a.close(); b.close(); c.close();
});

test('BUKAN LUDO: pilih warna ditolak di room lain', { timeout: 30000 }, async () => {
  const a = await new TClient(PORT, 'CaturW').connect();
  await a.joinPoolRoom('chess');
  a.inbox.length = 0; a.send('set_ludo_color', { color: 'red' });
  const err = await a.waitFor((m) => m.type === 'error');
  assert.match(err.message, /hanya di room Ludo/);
  a.close();
});
