'use strict';
/**
 * Rocket & Black Holes server integration tests (Sensei 2026-12-27).
 * Solo bot room (2-8), pool-room multiplayer (join/lobby/cap/ready/
 * dealer start), bot fill to the host cap, no-bot tables, roll, bot
 * turns, emote, AFK takeover + reclaim, permanent leave, validator
 * gates (rocket never enters tournaments), coin/XP wiring.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const { validateMessage } = require('../game/validate.js');
const coinRules = require('../game/coinRules.js');
const gameover = require('../game/gameover.js');
const rocket = require('../game/rocket.js');

const PORT = 3325;
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;

before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), TEST_RUN_ID: RUN_ID,
      COUNTDOWN_MS: '300', ROCKET_BOT_THINK_MS: '50', ROCKET_AFK_MS: '800',
      ROCKET_NEXT_GATE_MS: '900',
    },
    stdio: 'ignore',
  });
  const start = Date.now();
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error('server tidak mau naik');
    await sleep(100);
  }
});
after(() => { if (server) server.kill('SIGKILL'); });

class TClient {
  constructor(nickname) {
    this.nickname = nickname;
    this.inbox = [];
  }
  async connect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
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
      }, 25);
    });
  }
  latestState() {
    const states = this.inbox.filter((m) => m.type === 'game_state');
    return states[states.length - 1] || null;
  }
  errors() { return this.inbox.filter((m) => m.type === 'error'); }
  async joinEmptyRocketRoom() {
    this.inbox.length = 0;
    this.send('list_rooms');
    const list = await this.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.game === 'rocket'
      && r.status === 'lobby' && r.players.length === 0);
    assert.ok(room, 'tidak ada pool room rocket yang kosong');
    assert.equal(room.seats, 8);
    assert.equal(room.maxPlayers, 8);
    this.send('join_room', { code: room.code });
    const lobby = await this.waitFor((m) => m.type === 'lobby_update');
    return lobby.code;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

// Roll for whoever holds the turn among `clients` (by nickname seat),
// until `done(state)` is true. Bots roll on their own.
async function driveUntil(clients, done, timeoutMs = 15000) {
  const start = Date.now();
  for (;;) {
    const gs = clients[0].latestState();
    if (gs && done(gs)) return gs;
    if (Date.now() - start > timeoutMs) throw new Error('driveUntil timeout');
    if (gs && gs.state && !gs.state.over) {
      if (gs.nextGate) {
        // Next gate pending: ack it (like pressing Next), never roll
        // into it — the server rejects that with an error.
        for (const c of clients) c.send('rocket_next');
      } else {
        const holder = gs.players.find((p) => p.seat === gs.state.turn);
        const client = holder && clients.find((c) => c.nickname === holder.nickname);
        if (client && !holder.takenOver) client.send('rocket_roll');
      }
    }
    await sleep(120);
  }
}

test('rocket validator: pesan baru diterima, turnamen menolak rocket', () => {
  assert.deepEqual(validateMessage(JSON.stringify({ type: 'rocket_roll', data: {} })),
    { ok: true, type: 'rocket_roll', data: {} });
  assert.equal(validateMessage(JSON.stringify({ type: 'rocket_reclaim', data: {} })).ok, true);
  assert.deepEqual(validateMessage(JSON.stringify({ type: 'rocket_next', data: {} })),
    { ok: true, type: 'rocket_next', data: {} });
  assert.equal(validateMessage(JSON.stringify(
    { type: 'rocket_emote', data: { emote: 'ketawa' } })).ok, true);
  assert.equal(validateMessage(JSON.stringify(
    { type: 'rocket_emote', data: { emote: 'jahat' } })).ok, false);
  assert.deepEqual(validateMessage(JSON.stringify(
    { type: 'create_rocket_bot_room', data: {} })).data, { size: 4 });
  assert.deepEqual(validateMessage(JSON.stringify(
    { type: 'create_rocket_bot_room', data: { size: 8 } })).data, { size: 8 });
  assert.equal(validateMessage(JSON.stringify(
    { type: 'create_rocket_bot_room', data: { size: 9 } })).ok, false);
  assert.deepEqual(validateMessage(JSON.stringify(
    { type: 'set_rocket_size', data: { size: 6 } })).data, { size: 6 });
  assert.equal(validateMessage(JSON.stringify(
    { type: 'set_rocket_size', data: { size: 1 } })).ok, false);
  // Rocket TIDAK masuk turnamen (Sensei): kedua jalur turnamen menolak.
  assert.equal(validateMessage(JSON.stringify({
    type: 'create_tournament_room', data: { title: 'X', game: 'rocket' },
  })).ok, false);
  assert.equal(validateMessage(JSON.stringify({
    type: 'create_tournament_v2',
    data: { title: 'X', game: 'rocket', maxSlots: 4 },
  })).ok, false);
});

test('rocket coin: validator papan 240 = 30 roll/60 dtk, tanpa event multiplier', () => {
  // Raised with the 240-tile board (2026-12-27, from 20/45s): sim
  // median 65 rolls, p5 33, only 2.8% of legit 2P games < 30.
  assert.equal(coinRules.minTurnsFor('rocket'), 30);
  assert.equal(coinRules.minDurationMsFor('rocket'), 60 * 1000);
  assert.equal(coinRules.passesValidator('rocket', 30, 60 * 1000), true);
  assert.equal(coinRules.passesValidator('rocket', 29, 60 * 1000), false);
  assert.equal(coinRules.passesValidator('rocket', 30, 60 * 1000 - 1), false);
  // Di tengah event Ludo x4 / UNO x2 pun rocket tetap x1.
  const duringEvent = Date.parse('2026-12-28T12:00:00+07:00');
  assert.equal(coinRules.coinMultiplierFor('rocket', duringEvent), 1);
  assert.equal(coinRules.coinsForEntry('rocket', { position: 1 }, true, duringEvent), 200);
  assert.equal(coinRules.coinsForEntry('rocket', { position: 8 }, true, duringEvent), 50);
  assert.equal(coinRules.coinsForEntry('rocket', { position: 1 }, false, duringEvent), 0);
  // gameover: posisi dari ranking engine + metrik rolls.
  const st = rocket.newGame(3);
  st.ranking = [2, 0, 1];
  const room = {
    game: 'rocket',
    players: [0, 1, 2].map((i) => ({ id: `p${i}`, seat: i })),
    rocket: { st, startedAt: 1000, rolls: 55 },
  };
  const pos = gameover.positionsForGame(room, { winner: 2, reason: 'rocket' });
  assert.deepEqual(pos.map((e) => e.position), [2, 3, 1]);
  assert.deepEqual(gameover.gameMetrics(room, 1000 + 120000),
    { durationMs: 120000, turns: 55 });
});

test('rocket solo vs bot: room dibuat, roll jalan, bot jalan', async () => {
  const c = await new TClient('RkSolo').connect();
  c.send('create_rocket_bot_room', {});
  const gs = await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.game, 'rocket');
  assert.equal(gs.state.players.length, 4, 'default meja 4');
  assert.equal(gs.state.board.tiles, 240);
  assert.equal(gs.state.board.rows, 40);
  assert.equal(gs.state.board.finishTile, 240);
  assert.equal(gs.state.board.rockets.length, 12);
  assert.equal(gs.state.board.blackHoles.length, 12);
  assert.equal(gs.state.turn, 0);
  assert.equal(gs.state.myPhase, 'roll');
  const done = await driveUntil([c],
    (s) => s.state.lastRollSeat !== null && s.state.lastRollSeat !== 0);
  // Two-dice client contract: dice [a, b], lastRoll = total,
  // playerRolls[seat] = total, anim roll { dice:[a,b], value:total }.
  assert.ok(Array.isArray(done.state.dice) && done.state.dice.length === 2);
  assert.ok(done.state.dice.every((d) => Number.isInteger(d) && d >= 1 && d <= 6));
  assert.equal(done.state.dice[0] + done.state.dice[1], done.state.lastRoll);
  assert.ok(done.state.lastRoll >= 2 && done.state.lastRoll <= 12);
  assert.equal(done.state.playerRolls[done.state.lastRollSeat], done.state.lastRoll);
  const rollEv = done.state.animEvents.find((e) => e.kind === 'roll');
  assert.ok(rollEv, 'event roll terkirim');
  assert.deepEqual(rollEv.dice, done.state.dice);
  assert.equal(rollEv.value, done.state.lastRoll);
  assert.equal(rollEv.seat, done.state.lastRollSeat);
  // Log shows both faces; no guidance flag leaks to the client.
  assert.ok(done.state.log.some((l) => /mengocok: [1-6] \+ [1-6] = \d+\./.test(l)),
    `log dua dadu: ${JSON.stringify(done.state.log)}`);
  assert.ok(!/guid|manip/i.test(JSON.stringify(done.state)));
  assert.ok(done.state.animEvents.length >= 2, 'event animasi terkirim');
  assert.deepEqual(c.errors(), []);
  c.close();
});

test('rocket solo size 8 dan size 2', async () => {
  const c8 = await new TClient('RkDelap').connect();
  c8.send('create_rocket_bot_room', { size: 8 });
  const gs8 = await c8.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs8.state.players.length, 8);
  assert.equal(new Set(gs8.state.players.map((p) => p.color)).size, 8);
  c8.close();
  const c2 = await new TClient('RkDua').connect();
  c2.send('create_rocket_bot_room', { size: 2 });
  const gs2 = await c2.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs2.state.players.length, 2);
  c2.close();
});

test('rocket multiplayer: pool, cap host 3, bot fill, ready, start, emote', async () => {
  const c1 = await new TClient('RkHost').connect();
  const code = await c1.joinEmptyRocketRoom();
  const c2 = await new TClient('RkTamu').connect();
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update' && m.players.length === 2);
  // Host memilih cap 3 -> 2 manusia + 1 bot pengisi.
  c1.inbox.length = 0;
  c1.send('set_rocket_size', { size: 3 });
  const lobby = await c1.waitFor((m) => m.type === 'lobby_update' && m.rocketSize === 3);
  assert.equal(lobby.fillBots, true);
  assert.equal(lobby.seats, 8);
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing', 10000);
  assert.equal(gs.game, 'rocket');
  assert.equal(gs.state.players.length, 3, 'bot mengisi sampai cap 3');
  assert.equal(gs.players.filter((p) => p.isBot).length, 1);
  // Emote menyebar ke semua pemain.
  c2.inbox.length = 0;
  c1.send('rocket_emote', { emote: 'ketawa' });
  const em = await c2.waitFor((m) => m.type === 'rocket_emote');
  assert.equal(em.emote, 'ketawa');
  assert.equal(em.from, 'RkHost');
  // Roll bergiliran sampai bot ikut roll (bot jalan sendiri).
  await driveUntil([c1, c2],
    (s) => s.state.lastRollSeat === 2 || s.state.over);
  assert.deepEqual(c1.errors(), []);
  c1.close(); c2.close();
});

test('rocket multiplayer tanpa bot: 2 manusia saja walau cap 8', async () => {
  const c1 = await new TClient('RkNoBot').connect();
  const code = await c1.joinEmptyRocketRoom();
  const c2 = await new TClient('RkNoBot2').connect();
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update' && m.players.length === 2);
  c1.send('set_rocket_size', { size: 8 });
  c1.send('set_bot_fill', { fill: false });
  await c1.waitFor((m) => m.type === 'lobby_update' && m.fillBots === false);
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing', 10000);
  assert.equal(gs.state.players.length, 2, 'tanpa bot pengisi');
  assert.equal(gs.players.filter((p) => p.isBot).length, 0);
  // Bukan giliran -> error, bukan crash.
  const other = gs.state.turn === 0 ? c2 : c1;
  other.inbox.length = 0;
  other.send('rocket_roll');
  const err = await other.waitFor((m) => m.type === 'error');
  assert.match(err.message, /giliran/);
  c1.close(); c2.close();
});

test('rocket Next gate: bot + timer menunggu ack, cap membuka sendiri', async () => {
  const c = await new TClient('RkNext').connect();
  c.send('create_rocket_bot_room', { size: 2 });
  const gs = await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.nextGate, false, 'giliran pertama tanpa gate');
  assert.ok(gs.deadline > Date.now(), 'timer giliran pertama jalan');
  // Roll manusia -> giliran pindah ke bot, gate menahan semuanya.
  // (Double six = giliran ekstra tanpa gate: roll lagi sampai pindah.)
  let gated = null;
  for (let i = 0; i < 12 && !gated; i++) {
    c.inbox.length = 0;
    c.send('rocket_roll');
    const st = await c.waitFor((m) => m.type === 'game_state' && m.state.lastRollSeat === 0);
    if (st.nextGate) gated = st;
    else await sleep(80); // extraTurn: timer langsung jalan lagi
  }
  assert.ok(gated, 'gate terpasang setelah giliran pindah ke bot');
  assert.equal(gated.state.turn, 1);
  assert.equal(gated.deadline, null, 'timer pemain berikutnya BELUM jalan selama gate');
  // Bot think hanya 50ms di test ini: tanpa ack bot tetap diam.
  await sleep(350);
  assert.equal(c.latestState().state.lastRollSeat, 0, 'bot tidak jalan sebelum Next');
  assert.equal(c.latestState().nextGate, true);
  // Ack Next -> gate buka, bot roll.
  c.send('rocket_next');
  const botRolled = await c.waitFor((m) => m.type === 'game_state'
    && m.state.lastRollSeat === 1, 5000);
  assert.ok(botRolled);
  // Setelah bot, gate untuk manusia: roll sebelum Next ditolak,
  // timer manusia belum jalan; ack membuka timer penuh.
  const humanGate = await c.waitFor((m) => m.type === 'game_state'
    && m.nextGate && m.state.turn === 0, 5000).catch(() => null);
  if (humanGate) {
    assert.equal(humanGate.deadline, null, 'timer manusia belum jalan sebelum Next');
    c.inbox.length = 0;
    c.send('rocket_roll');
    const err = await c.waitFor((m) => m.type === 'error');
    assert.match(err.message, /Next/);
    c.send('rocket_next');
    const opened = await c.waitFor((m) => m.type === 'game_state'
      && !m.nextGate && m.state.turn === 0 && m.deadline > Date.now(), 5000);
    assert.ok(opened.deadline - Date.now() > 55000, 'timer 60 detik penuh setelah Next');
  }
  c.close();

  // Cap anti-macet: tanpa ack sama sekali gate membuka sendiri
  // (ROCKET_NEXT_GATE_MS=900 di test; produksi 12 detik).
  const c2 = await new TClient('RkCap').connect();
  c2.send('create_rocket_bot_room', { size: 2 });
  await c2.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  let capped = null;
  for (let i = 0; i < 12 && !capped; i++) {
    c2.inbox.length = 0;
    c2.send('rocket_roll');
    const st = await c2.waitFor((m) => m.type === 'game_state' && m.state.lastRollSeat === 0);
    if (st.nextGate) capped = st;
    else await sleep(80);
  }
  assert.ok(capped, 'gate terpasang (cap test)');
  const botAfterCap = await c2.waitFor((m) => m.type === 'game_state'
    && m.state.lastRollSeat === 1, 5000);
  assert.ok(botAfterCap, 'bot jalan sendiri setelah cap gate, alur tidak macet');
  c2.close();
});

test('rocket AFK: idle diambil bot, reclaim kembali', async () => {
  const c1 = await new TClient('RkAfk1').connect();
  const code = await c1.joinEmptyRocketRoom();
  const c2 = await new TClient('RkAfk2').connect();
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update' && m.players.length === 2);
  c1.send('set_rocket_size', { size: 2 });
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing', 10000);
  const holderClient = gs.state.turn === 0 ? c1 : c2;
  const holderSeat = gs.state.turn;
  // Diam saja: AFK 800ms -> takenOver.
  const taken = await c1.waitFor((m) => m.type === 'game_state'
    && m.players.some((p) => p.seat === holderSeat && p.takenOver), 10000);
  assert.ok(taken);
  holderClient.send('rocket_reclaim');
  await c1.waitFor((m) => m.type === 'game_state'
    && m.players.every((p) => p.seat !== holderSeat || !p.takenOver), 10000);
  c1.close(); c2.close();
});

test('rocket leave permanen: kursi digantikan bot', async () => {
  const c1 = await new TClient('RkStay').connect();
  const code = await c1.joinEmptyRocketRoom();
  const c2 = await new TClient('RkPergi').connect();
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update' && m.players.length === 2);
  c1.send('set_rocket_size', { size: 2 });
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing', 10000);
  c2.send('leave_room');
  await c2.waitFor((m) => m.type === 'left_room');
  const gs = await c1.waitFor((m) => m.type === 'game_state'
    && m.players.some((p) => p.isBot && /RkPergi bot/.test(p.nickname)), 10000);
  assert.equal(gs.state.players.length, 2, 'engine tetap 2 seat');
  c1.close(); c2.close();
});
