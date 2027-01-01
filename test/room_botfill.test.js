'use strict';
/**
 * Bot-fill option tests (Sensei, 2026-11-06, P3).
 * A Ludo lobby's leader can turn bot fill off: empty seats are then
 * NOT filled with bots at game start. 2026-11-06 (bug Sensei): game
 * 2-3 pemain TANPA bot kini jalan — kursi kosong jadi placeholder
 * "inactive" yang di-skip engine (active seats), bukan penghalang
 * start. Default stays ON (old behavior). Only initialization is
 * affected — AFK takeover still works.
 */
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3250;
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
  server = startServer(PORT, { COUNTDOWN_MS: '300', LUDO_BOT_THINK_MS: '0' });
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

// Fresh pool room: bot fill defaults to ON (old behavior).
async function freshLobby(c1) {
  const code = await c1.joinPoolRoom('ludo');
  const lobby = c1.inbox.filter((m) => m.type === 'lobby_update').at(-1);
  assert.equal(lobby.fillBots, true, 'bot fill harus default ON');
  return code;
}

test('Bot fill default ON: 2 manusia -> game mulai dengan 2 bot', async () => {
  const c1 = await new TClient(PORT, 'QCB1').connect();
  const c2 = await new TClient(PORT, 'QCB2').connect();
  await freshLobby(c1);
  const code = c1.inbox.filter((m) => m.type === 'lobby_update').at(-1).code;
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  c1.send('set_ludo_color', { color: 'red' });
  c2.send('set_ludo_color', { color: 'green' });
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.players.length, 4, 'Ludo selalu 4 kursi');
  assert.equal(gs.players.filter((p) => p.isBot).length, 2, '2 kursi kosong diisi bot');
  assert.equal(gs.players.filter((p) => !p.isBot).length, 2, '2 manusia ikut main');
  c1.close(); c2.close();
});

test('Leader bisa matikan bot; non-leader ditolak; ganti setting reset Ready', async () => {
  const c1 = await new TClient(PORT, 'QCB3').connect();
  const c2 = await new TClient(PORT, 'QCB4').connect();
  const code = await freshLobby(c1);
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  // Non-leader may not touch the setting.
  c2.send('set_bot_fill', { fill: false });
  await sleep(300);
  assert.ok(c2.errors().some((e) => /Hanya leader/.test(e.message)),
    'non-leader harus ditolak');
  // Leader readies first, then flips the setting: Ready must reset.
  c1.send('set_ludo_color', { color: 'red' });
  c1.send('ready', { ready: true });
  await sleep(200);
  c1.send('set_bot_fill', { fill: false });
  const lobby = await c1.waitFor((m) => m.type === 'lobby_update' && m.fillBots === false);
  assert.equal(lobby.fillBots, false, 'lobby harus menunjukkan bot fill OFF');
  assert.deepEqual(lobby.ready, [], 'ganti setting harus reset Ready semua pemain');
  // The room list shows the same flag (for the 'Tanpa Bot' badge).
  c1.inbox.length = 0;
  c1.send('list_rooms');
  const list = await c1.waitFor((m) => m.type === 'room_list');
  const room = list.rooms.find((r) => r.code === code);
  assert.equal(room.fillBots, false, 'room list harus membawa fillBots=false');
  c1.close(); c2.close();
});

test('Bot fill OFF + 2 manusia Ready -> game MULAI 2 manusia, 0 bot (bug Sensei 6 Nov)', async () => {
  const c1 = await new TClient(PORT, 'QCB5').connect();
  const c2 = await new TClient(PORT, 'QCB6').connect();
  const code = await freshLobby(c1);
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  c1.send('set_bot_fill', { fill: false });
  await c1.waitFor((m) => m.type === 'lobby_update' && m.fillBots === false);
  c1.send('set_ludo_color', { color: 'red' });
  c2.send('set_ludo_color', { color: 'yellow' });
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.players.length, 2, 'hanya 2 manusia di daftar pemain (kursi kosong disaring)');
  assert.equal(gs.players.filter((p) => p.isBot).length, 0, 'tidak boleh ada bot');
  // Engine tetap 4 kursi (seat = color index) tapi hanya 2 yang aktif.
  const active = gs.state.players.filter((p) => p.active);
  assert.equal(active.length, 2, 'engine: 2 kursi aktif');
  assert.deepEqual(active.map((p) => p.color).sort(), ['red', 'yellow'], 'kursi aktif = red + yellow');
  assert.equal(gs.state.players.filter((p) => !p.active).length, 2, 'engine: 2 kursi kosong');
  // 2026-11-06 (bug nama Ludo, laporan Sensei + screenshot): seat harus
  // tetap color index (red=0, yellow=2), BUKAN indeks array (0,1).
  // Kalau seat jadi 0,1, klien menaruh nama pemain ke-2 di zona hijau
  // dan bidak zona kosong ikut tampil. Klien memakai p.seat + active.
  const bySeat = new Map(gs.players.map((p) => [p.seat, p]));
  assert.equal(bySeat.get(0).nickname, 'QCB5', 'seat 0 (red) = pemain 1');
  assert.equal(bySeat.get(2).nickname, 'QCB6', 'seat 2 (yellow) = pemain 2');
  assert.equal(bySeat.has(1), false, 'tidak ada pemain di seat 1 (green)');
  assert.equal(bySeat.has(3), false, 'tidak ada pemain di seat 3 (blue)');
  c1.close(); c2.close();
});

test('Bot fill OFF + 4 manusia Ready -> game mulai 4 manusia, 0 bot', async () => {
  const clients = [];
  for (let i = 0; i < 4; i++) clients.push(await new TClient(PORT, `QCB${7 + i}`).connect());
  const [c1, c2, c3, c4] = clients;
  const code = await freshLobby(c1);
  for (const c of [c2, c3, c4]) {
    c.send('join_room', { code });
    await c.waitFor((m) => m.type === 'lobby_update');
  }
  c1.send('set_bot_fill', { fill: false });
  await c1.waitFor((m) => m.type === 'lobby_update' && m.fillBots === false);
  const colors = ['red', 'green', 'yellow', 'blue'];
  clients.forEach((c, i) => c.send('set_ludo_color', { color: colors[i] }));
  await sleep(200);
  clients.forEach((c) => c.send('ready', { ready: true }));
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.players.length, 4, 'Ludo selalu 4 kursi');
  assert.equal(gs.players.filter((p) => p.isBot).length, 0, 'tidak boleh ada bot');
  assert.equal(gs.players.filter((p) => !p.isBot).length, 4, '4 manusia ikut main');
  clients.forEach((c) => c.close());
});
