'use strict';
/**
 * Ludo server integration tests (Sensei, 2026-11-05 — QC regression).
 * The 2026-11-05 AFK/exit update shipped with functions nested inside
 * `engageTakeover` (ReferenceError on every Ludo action) and Ludo
 * multiplayer could not start at all — both passed the suite because NO
 * test played Ludo through the server. These tests close that gap.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3241;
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
  // Short AFK so the takeover test runs fast; short dealer countdown too.
  server = startServer(PORT, { LUDO_AFK_MS: '800', COUNTDOWN_MS: '300' });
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
    return lobby.code;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

test('Ludo vs bot: roll tanpa error (QC Bug #1)', async () => {
  const c = await new TClient(PORT, 'QCRoll').connect();
  c.send('create_ludo_bot_room', {});
  const gs = await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.game, 'ludo');
  c.send('ludo_roll', {});
  await c.waitFor((m) => m.type === 'game_state' && m.state && m.state.dice !== null);
  assert.deepEqual(c.errors(), [], 'roll tidak boleh menghasilkan error');
  c.close();
});

test('Ludo vs bot: leave -> left_room, room hancur (QC Bug #1)', async () => {
  const c = await new TClient(PORT, 'QCLeave').connect();
  c.send('create_ludo_bot_room', {});
  await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  assert.deepEqual(c.errors(), [], 'leave tidak boleh menghasilkan error');
  c.close();
});

test('Ludo multiplayer: 2 pemain -> Ready semua -> dealer start (QC Bug #2)', async () => {
  const c1 = await new TClient(PORT, 'QCM1').connect();
  const c2 = await new TClient(PORT, 'QCM2').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await sleep(300);
  // 2026-11-06 (Sensei): Ludo Ready needs a zone color first.
  c1.send('set_ludo_color', { color: 'red' });
  c2.send('set_ludo_color', { color: 'green' });
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.ok(gs.state, 'state Ludo harus ada');
  assert.equal(gs.players.length, 4, '2 manusia + 2 bot filler');
  assert.deepEqual(c1.errors(), [], 'start tidak boleh menghasilkan error');
  c1.close(); c2.close();
});

test('Ludo multiplayer: leave saat playing -> left_room', async () => {
  const c1 = await new TClient(PORT, 'QCL1').connect();
  const c2 = await new TClient(PORT, 'QCL2').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await sleep(300);
  // 2026-11-06 (Sensei): Ludo Ready needs a zone color first.
  c1.send('set_ludo_color', { color: 'red' });
  c2.send('set_ludo_color', { color: 'green' });
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  c1.send('leave_room', {});
  await c1.waitFor((m) => m.type === 'left_room');
  assert.deepEqual(c1.errors(), [], 'leave multiplayer tidak boleh error');
  // The other player still gets game state (bot took over the seat).
  await sleep(500);
  assert.ok(c2.inbox.some((m) => m.type === 'game_state'), 'pemain lain tetap di game');
  c1.close(); c2.close();
});

test('Ludo multiplayer AFK: idle -> takenOver, reclaim -> kembali', async () => {
  const c1 = await new TClient(PORT, 'QCA1').connect();
  const c2 = await new TClient(PORT, 'QCA2').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await sleep(300);
  // 2026-11-06 (Sensei): Ludo Ready needs a zone color first.
  c1.send('set_ludo_color', { color: 'red' });
  c2.send('set_ludo_color', { color: 'green' });
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  // Whoever's turn it is goes AFK: wait for the 800ms AFK timer + margin.
  await sleep(2500);
  const latest = [...c1.inbox].reverse().find((m) => m.type === 'game_state');
  const turnSeat = latest.state.turn;
  const turnPlayer = latest.players[turnSeat];
  assert.equal(turnPlayer.takenOver, true, 'pemain yang gilirannya harus takenOver setelah AFK');
  // Reclaim from the AFK player (connect as that player: find whose turn).
  const afkClient = turnSeat === 0 ? c1 : c2;
  // The AFK player's seat is takenOver; reclaim it.
  afkClient.send('ludo_reclaim', {});
  await sleep(500);
  const after = [...afkClient.inbox].reverse().find((m) => m.type === 'game_state');
  const me = after.players.find((p) => p.id === after.you);
  assert.equal(me.takenOver, false, 'reclaim harus mengembalikan kontrol');
  assert.deepEqual(afkClient.errors(), [], 'reclaim tidak boleh error');
  c1.close(); c2.close();
});

test('Ludo: log langkah biasa + keluar permanen tidak bocor (Bug #4, #10)', async () => {
  const c1 = await new TClient(PORT, 'QCLeak1').connect();
  const c2 = await new TClient(PORT, 'QCLeak2').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await sleep(300);
  // 2026-11-06 (Sensei): Ludo Ready needs a zone color first.
  c1.send('set_ludo_color', { color: 'red' });
  c2.send('set_ludo_color', { color: 'green' });
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  // Bug #4: nobody acts — the 800ms AFK timer hands every seat to a bot
  // and the bots play the whole game. A normal advance must appear.
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.state
    && Array.isArray(m.state.log)
    && m.state.log.some((l) => /maju \d+ langkah\./.test(l)), 30000);
  assert.ok(gs.state.log.some((l) => /maju \d+ langkah\./.test(l)),
    'log harus mencatat langkah biasa');
  // Bug #10: c1 leaves mid-game (permanent) — the seat must become a
  // real bot, and c1's next game must start human-driven.
  c1.send('leave_room', {});
  await c1.waitFor((m) => m.type === 'left_room');
  await sleep(500);
  const after = [...c2.inbox].reverse().find((m) => m.type === 'game_state');
  const seat0 = after.players[0]; // c1 joined first, so seat 0
  assert.equal(seat0.isBot, true, 'kursi yang ditinggal harus jadi bot');
  assert.match(seat0.nickname, /bot/, 'nama kursi bot');
  // c1 starts a solo room: the seat must be human-driven from turn 1.
  c1.send('create_ludo_bot_room', {});
  const solo = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  const me = solo.players.find((p) => p.id === solo.you);
  assert.equal(me.takenOver, false, 'kursi solo tidak boleh takenOver');
  assert.equal(me.leftPermanently, false, 'kursi solo tidak boleh leftPermanently');
  assert.equal(me.nickname, 'QCLeak1', 'nama solo harus nama sendiri, bukan bot');
  assert.equal(me.isBot, false, 'kursi solo harus manusia');
  // The seat must NOT auto-play: idle 3s, no bot log lines for c1.
  await sleep(3000);
  const idle = [...c1.inbox].reverse().find((m) => m.type === 'game_state');
  assert.ok(!idle.state.log.some((l) => l.startsWith('QC-Leak1 bot')),
    'kursi solo tidak boleh dimainkan bot');
  // And the human can roll on their own turn (seat 0 starts the game).
  c1.send('ludo_roll', {});
  await c1.waitFor((m) => m.type === 'game_state' && m.state && m.state.dice !== null);
  assert.deepEqual(c1.errors(), [], 'roll solo tidak boleh error');
  c1.close(); c2.close();
});

test('Ludo Bug #14: game selesai -> room kembali ke lobby + muncul di list', async () => {
  // Server sendiri (bot super cepat) supaya game bot-vs-bot selesai dalam
  // hitungan detik, tanpa mengubah env server bersama file ini.
  const PORT2 = 3248;
  const server2 = startServer(PORT2, { LUDO_AFK_MS: '800', COUNTDOWN_MS: '300', LUDO_BOT_THINK_MS: '0' });
  try {
    await waitHealthy(PORT2);
    const c1 = await new TClient(PORT2, 'QCF14A').connect();
    const c2 = await new TClient(PORT2, 'QCF14B').connect();
    const code = await c1.joinPoolRoom('ludo');
    c2.send('join_room', { code });
    await sleep(300);
    c1.send('set_ludo_color', { color: 'red' });
    c2.send('set_ludo_color', { color: 'green' });
    c1.send('ready', { ready: true });
    c2.send('ready', { ready: true });
    await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    // Both humans idle: AFK (800ms) hands every seat to a bot and the bots
    // play the whole game to a finish. Without the Bug #14 fix the room
    // stays status 'over' and never comes back to the list.
    const over = await c1.waitFor((m) => m.type === 'game_over', 120000);
    assert.equal(over.game, 'ludo');
    // A real finish (reason 'ludo'), not the all-bot draw — only
    // ludoFinish exercises the Bug #14 path.
    assert.equal(over.result.reason, 'ludo', 'game harus selesai normal, bukan seri semua-bot');
    assert.equal(typeof over.winnerSeat, 'number', 'harus ada pemenang');
    // The room is full (2 humans + 2 bots), so one human leaves first:
    // a lobby room with a free seat must show up in the list.
    c1.send('leave_room', {});
    await c1.waitFor((m) => m.type === 'left_room');
    // Clear the inbox first: joinPoolRoom left a stale room_list in it
    // and waitFor would return that one instead of the fresh list.
    c1.inbox.length = 0;
    c1.send('list_rooms');
    const list = await c1.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.code === code);
    assert.ok(room, 'room harus muncul lagi di list setelah game selesai');
    assert.equal(room.status, 'lobby', 'room harus kembali ke lobby');
    c1.close(); c2.close();
  } finally {
    server2.kill('SIGKILL');
  }
});

test('Ludo P5: game_over membawa ranking + durasi; game_state membawa playStartedAt', async () => {
  // Server sendiri (bot super cepat) supaya game bot-vs-bot selesai dalam
  // hitungan detik — sama seperti tes Bug #14 di atas.
  const PORT3 = 3251;
  const server3 = startServer(PORT3, { LUDO_AFK_MS: '800', COUNTDOWN_MS: '300', LUDO_BOT_THINK_MS: '0' });
  try {
    await waitHealthy(PORT3);
    const c1 = await new TClient(PORT3, 'QCP5A').connect();
    const c2 = await new TClient(PORT3, 'QCP5B').connect();
    const code = await c1.joinPoolRoom('ludo');
    c2.send('join_room', { code });
    await sleep(300);
    c1.send('set_ludo_color', { color: 'red' });
    c2.send('set_ludo_color', { color: 'green' });
    c1.send('ready', { ready: true });
    c2.send('ready', { ready: true });
    const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    assert.equal(typeof gs.playStartedAt, 'number', 'game_state harus membawa playStartedAt');
    assert.ok(gs.playStartedAt > 0, 'playStartedAt harus timestamp valid');
    // Both humans idle: AFK hands every seat to a bot and the bots play
    // the whole game to a finish.
    const over = await c1.waitFor((m) => m.type === 'game_over', 120000);
    assert.equal(over.game, 'ludo');
    assert.equal(over.result.reason, 'ludo', 'game harus selesai normal, bukan seri semua-bot');
    assert.ok(typeof over.playDurationMs === 'number' && over.playDurationMs > 0,
      'game_over harus membawa durasi game > 0');
    // Ranking: 4 pemain, rank 1..4, juara 1 = pemenang (4/4 masuk).
    assert.ok(Array.isArray(over.ranking), 'game_over harus membawa ranking');
    assert.equal(over.ranking.length, 4, 'ranking harus 4 pemain');
    over.ranking.forEach((r, i) => {
      assert.equal(r.rank, i + 1, `ranking[${i}] harus rank ${i + 1}`);
      assert.equal(typeof r.nickname, 'string');
      assert.ok(Number.isInteger(r.pawnsHome) && r.pawnsHome >= 0 && r.pawnsHome <= 4,
        'pawnsHome harus 0..4');
      assert.ok(Number.isInteger(r.captures) && r.captures >= 0,
        'captures harus bilangan >= 0');
      assert.ok(typeof r.progress === 'number' && r.progress >= 0,
        'progress harus bilangan >= 0');
      assert.equal(typeof r.isBot, 'boolean');
    });
    assert.equal(over.ranking[0].pawnsHome, 4, 'juara 1 harus 4/4 bidak masuk');
    assert.equal(over.ranking[0].nickname, over.winnerNickname,
      'juara 1 harus sama dengan pemenang');
    // Order: pawns home desc, then total progress desc.
    for (let i = 1; i < over.ranking.length; i++) {
      const a = over.ranking[i - 1];
      const b = over.ranking[i];
      assert.ok(a.pawnsHome > b.pawnsHome
        || (a.pawnsHome === b.pawnsHome && a.progress >= b.progress),
        'ranking harus urut: bidak masuk dulu, lalu progres');
    }
    c1.close(); c2.close();
  } finally {
    server3.kill('SIGKILL');
  }
});
