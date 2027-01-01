'use strict';
// Ludo Jahat server integration tests (Sensei 2026-11-09, Part 4):
// mode propagation (solo + lobby + room list + Ngintip), the
// set_ludo_mode rules, the ludo_attack error path, and the dead-code
// trap (ludoAutoStep must never call a function that does not exist).
// Attack resolution itself is covered at engine level
// (test/ludo_attack_blocks.test.js) — the dice cannot be seeded, so
// reaching an attack phase over plain WS would be non-deterministic.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');

const PORT = 3242;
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
      const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error('server tidak mau naik');
    await sleep(100);
  }
}

before(async () => {
  server = startServer(PORT, { LUDO_AFK_MS: '60000', COUNTDOWN_MS: '300' });
  await waitHealthy(PORT);
});

after(() => { if (server) server.kill('SIGKILL'); });

class TClient {
  constructor(port, nickname) {
    this.port = port;
    this.nickname = nickname;
    this.inbox = [];
  }
  async connect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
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

// ---------- dead-code trap (source-level regression) ----------
test('jebakan: ludoAutoStep tidak memanggil fungsi yang tidak ada', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(!src.includes('doLudoDefense'), 'doLudoDefense harus sudah dihapus');
  assert.ok(!src.includes('doLudoSwap'), 'doLudoSwap harus sudah dihapus');
  assert.ok(src.includes('function doLudoPassAttack'), 'doLudoPassAttack harus ada');
});

// ---------- solo mode ----------
test('solo vs bot: mode jahat / normal / default terbawa ke state', async () => {
  const c = await new TClient(PORT, 'SoloJ').connect();
  c.send('create_ludo_bot_room', { mode: 'jahat' });
  const gs = await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.state.mode, 'jahat');
  assert.equal(gs.state.attack, null);
  assert.deepEqual(gs.state.effects.poisoned, [0, 0, 0, 0]);
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  c.close();

  const c2 = await new TClient(PORT, 'SoloN').connect();
  c2.send('create_ludo_bot_room', { mode: 'normal' });
  const gs2 = await c2.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs2.state.mode, 'normal');
  c2.send('leave_room', {});
  await c2.waitFor((m) => m.type === 'left_room');
  c2.close();

  const c3 = await new TClient(PORT, 'SoloD').connect();
  c3.send('create_ludo_bot_room', {});
  const gs3 = await c3.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs3.state.mode, 'normal');
  c3.close();
});

test('solo vs bot: ludo_attack di luar fase attack ditolak, game jalan terus', async () => {
  const c = await new TClient(PORT, 'SoloA').connect();
  c.send('create_ludo_bot_room', { mode: 'jahat' });
  await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  c.inbox.length = 0;
  c.send('ludo_attack', { target: { player: 1, token: 0 } });
  const err = await c.waitFor((m) => m.type === 'error');
  assert.match(err.message, /bukan waktunya menyerang/);
  // Game tidak crash: roll masih bisa jalan.
  c.send('ludo_roll', {});
  await c.waitFor((m) => m.type === 'game_state' && m.state && m.state.dice !== null);
  assert.deepEqual(c.errors().filter((e) => e !== err), []);
  c.close();
});

// ---------- lobby mode ----------
test('lobby: leader set mode jahat; non-leader ditolak; mode bogus jadi normal', async () => {
  const c1 = await new TClient(PORT, 'LeadJ').connect();
  const c2 = await new TClient(PORT, 'MberJ').connect();
  await c1.joinPoolRoom('ludo');
  const code = c1.inbox.find((m) => m.type === 'lobby_update').code;
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');

  c1.inbox.length = 0;
  c1.send('set_ludo_mode', { mode: 'jahat' });
  const upd = await c1.waitFor((m) => m.type === 'lobby_update' && m.ludoMode === 'jahat');
  assert.equal(upd.ludoMode, 'jahat');

  c2.inbox.length = 0;
  c2.send('set_ludo_mode', { mode: 'normal' });
  const err = await c2.waitFor((m) => m.type === 'error');
  assert.match(err.message, /Hanya leader/);

  c1.inbox.length = 0;
  c1.send('set_ludo_mode', { mode: 'hell' });
  const upd2 = await c1.waitFor((m) => m.type === 'lobby_update' && m.ludoMode === 'normal');
  assert.equal(upd2.ludoMode, 'normal');
  c1.close(); c2.close();
});

test('room list + ngintip: mode jahat tampil; game jahat mulai dengan mode jahat', async () => {
  const c1 = await new TClient(PORT, 'ListJ').connect();
  const c2 = await new TClient(PORT, 'ListK').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  c1.send('set_ludo_mode', { mode: 'jahat' });
  await c1.waitFor((m) => m.type === 'lobby_update' && m.ludoMode === 'jahat');

  c1.inbox.length = 0;
  c1.send('list_rooms');
  const list = await c1.waitFor((m) => m.type === 'room_list');
  const room = list.rooms.find((r) => r.code === code);
  assert.equal(room.ludoMode, 'jahat');

  // Ludo butuh warna sebelum Ready.
  for (const c of [c1, c2]) {
    c.inbox.length = 0;
    c.send('set_ludo_color', { color: c === c1 ? 'red' : 'green' });
    await c.waitFor((m) => m.type === 'lobby_update');
    c.send('ready', { ready: true });
  }
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.state.mode, 'jahat');

  const c3 = await new TClient(PORT, 'Ngintip').connect();
  c3.send('watch_list');
  const watch = await c3.waitFor((m) => m.type === 'watch_list');
  const wroom = watch.rooms.find((r) => r.code === code);
  assert.ok(wroom, 'room jahat yang bermain harus ada di Ngintip');
  assert.equal(wroom.ludoMode, 'jahat');
  c1.close(); c2.close(); c3.close();
});
