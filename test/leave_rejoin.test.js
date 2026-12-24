'use strict';
/**
 * Leave Game + Surrender tests (Sensei, 2026-11-11 — locked design).
 *
 * Wire contract under test (same contract the Server team implements
 * in parallel; do NOT change it here — report mismatches to the
 * coordinator instead):
 * - leave_game {} — voluntary takeover: the SAME player object stays
 *   in its seat (takenOver=true, identity kept), roomCode=null, and
 *   the leaver gets { type: 'left_game', reason: 'exit' }.
 * - surrender {} — surrendered=true + takenOver=true, roomCode=null,
 *   { type: 'left_game', reason: 'surrender' }; chess ends at once
 *   (the surrenderer loses). A surrendered seat can never rejoin.
 * - rejoin_game { code } — only the seat owner, only while the seat
 *   is bot-held and not surrendered, only while the room is playing.
 *   Success returns the seat (takenOver=false) + a game state.
 * - Room list entries carry rejoinable:true for a player who owns a
 *   bot-held, non-surrendered seat in a playing room.
 * - organicPlayers() = !isBot && !isAI && !takenOver && connected.
 *   Arona AI never counts as organic.
 * - All-bot: last human gone -> 60s grace -> 15s countdown -> draw
 *   (reason 'semua_bot'), room back to lobby. Any organic return
 *   cancels both timers.
 * - Prizes at game over: a seat still bot-held at the end earns 0,
 *   a surrendered seat earns 0 (+ 'menyerah'), NO pass-down — the
 *   organic rank 2 keeps the rank-2 prize (150), never 200.
 *
 * STATUS (2026-11-11): the Server team landed the implementation in
 * the working tree (leave_game / surrender / rejoin_game routes,
 * ALL_BOT_GRACE_MS, organicPlayers excluding isAI + takenOver,
 * rejoinable list flag, botHeld/surrendered prize rules). This file
 * verifies that implementation; any failure below is either a server
 * bug or a test bug to report to the coordinator, not an expected
 * "not implemented yet" failure.
 *
 * Timing seams: the suite shortens every timer through env vars —
 * ALL_BOT_END_MS=400 (15s countdown), RECONNECT_GRACE_MS=400 and
 * ALL_BOT_GRACE_MS=400 (60s grace). NOTE: ALL_BOT_GRACE_MS is a
 * GUESS at the env name the Server team will use for the unified
 * grace; if they name it differently, the grace tests (2, 3, 7 and
 * the Arona test 1) will time out waiting for the draw and that is a
 * contract mismatch to report, not a test bug. The "not yet drawn"
 * checks below are placed at 600ms: after the OLD 400ms all-bot
 * timer would already have fired, but before the NEW 400+400ms
 * grace+countdown can fire — so they fail on old behaviour and pass
 * on the new contract.
 */
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

// Unit-level imports (no server needed): prize rules.
const gameover = require('../game/gameover.js');
const coinRules = require('../game/coinRules.js');
const accounts = require('../game/accounts.js');
const { createRtdb } = require('../game/rtdb.js');
const ludo = require('../game/ludo.js');

const PORT = 3287;
const AI_TOKEN = 'test-ai-token-1234';
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;
let prober = null;

function startServer(port, extraEnv) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      TEST_RUN_ID: RUN_ID,
      COUNTDOWN_MS: '300',
      ALL_BOT_END_MS: '400', // 15s all-bot countdown, shortened
      ALL_BOT_GRACE_MS: '400', // 60s unified grace, shortened (see header)
      RECONNECT_GRACE_MS: '400', // 60s disconnect grace, shortened
      BOT_TAKEOVER_MS: '5000', // keep disconnect takeover out of the way
      AI_TOKEN,
      ...extraEnv,
    },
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
    if (Date.now() - start > 8000) throw new Error(`server tidak mau naik di port ${port}`);
    await sleep(100);
  }
}

before(async () => {
  server = startServer(PORT);
  await waitHealthy(PORT);
  prober = await new TClient('Probe').connect();
  liveClients.delete(prober); // the prober lives for the whole file
});

after(() => {
  try { if (prober) prober.close(); } catch { /* ignore */ }
  if (server) server.kill('SIGKILL');
});

// A failed test must not leak live sockets: every client ever
// connected is closed between tests, so a failure cannot strand a
// pool room (or keep the runner alive) for the next test.
const liveClients = new Set();
afterEach(() => {
  for (const c of liveClients) c.close();
  liveClients.clear();
});

class TClient {
  constructor(nickname) {
    this.nickname = nickname;
    this.inbox = [];
    this.waiters = [];
    this.playerId = null;
    this.code = null;
  }
  async connect(aiToken) {
    liveClients.add(this);
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.type === 'welcome') this.playerId = m.playerId;
      if (m.type === 'lobby_update') this.code = m.code;
      this.inbox.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.send('hello', aiToken
      ? { nickname: 'Arona', aiToken }
      : { nickname: this.nickname });
    await this.waitFor((m) => m.type === 'welcome');
    return this;
  }
  // Reconnect the same identity after a drop (the OLD rejoin route).
  async reconnect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.type === 'welcome') this.playerId = m.playerId;
      if (m.type === 'lobby_update') this.code = m.code;
      this.inbox.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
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
      const waiter = (m) => {
        if (fn(m)) { clearTimeout(timer); resolve(m); return true; }
        return false;
      };
      // A timed-out waiter MUST be removed: a stale waiter keeps the
      // test process alive at exit (observed: the runner wedged with
      // 1s CPU after all tests had finished).
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error('timeout menunggu pesan'));
      }, timeout);
      this.waiters.push(waiter);
    });
  }
  mark() { return this.inbox.length; }
  waitFrom(from, fn, timeout = 8000) {
    for (let i = from; i < this.inbox.length; i++) {
      if (fn(this.inbox[i])) return Promise.resolve(this.inbox[i]);
    }
    return new Promise((resolve, reject) => {
      const iv = setInterval(() => {
        for (let i = from; i < this.inbox.length; i++) {
          if (fn(this.inbox[i])) { clearTimeout(timer); clearInterval(iv); resolve(this.inbox[i]); }
        }
      }, 25);
      // A timed-out poll MUST clear its interval, or the 25ms timer
      // keeps the test process alive forever after the run (same wedge
      // as the waiter above).
      const timer = setTimeout(() => {
        clearInterval(iv);
        reject(new Error('timeout menunggu pesan'));
      }, timeout);
    });
  }
  errors() { return this.inbox.filter((m) => m.type === 'error'); }
  latest(type) {
    for (let i = this.inbox.length - 1; i >= 0; i--) {
      if (this.inbox[i].type === type) return this.inbox[i];
    }
    return null;
  }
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
    const from = this.mark();
    this.send('list_rooms');
    return this.waitFrom(from, (m) => m.type === 'room_list');
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

// Poll the room list (via the shared prober) until pred(room) holds.
async function waitRoomState(code, pred, timeout = 9000) {
  const start = Date.now();
  for (;;) {
    const list = await prober.listRooms();
    const room = list.rooms.find((r) => r.code === code);
    if (room && pred(room)) return room;
    if (Date.now() - start > timeout) {
      throw new Error(`room ${code} tidak mencapai state yang ditunggu: ${JSON.stringify(room)}`);
    }
    await sleep(150);
  }
}

// Close every client, then wait until the room is an empty lobby again
// (disconnect -> grace -> forfeit -> all-bot draw -> resetPoolRoom).
async function endRoom(code, clients) {
  for (const c of clients) c.close();
  await waitRoomState(code, (r) => r.status === 'lobby' && r.players.length === 0);
}

// dispName() appends ' bot' to a taken-over seat — the base nickname is
// what identifies the same player object across snapshots.
function baseNick(nickname) { return String(nickname || '').replace(/ bot$/, ''); }
function seatEntry(state, playerId) {
  return (state.players || []).find((p) => p.id === playerId) || null;
}
// Deep-scan a payload for objects carrying surrendered === true.
function findSurrendered(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.surrendered === true) out.push(node);
  for (const v of Object.values(node)) findSurrendered(v, out);
  return out;
}

// Start a 2-human Ludo game; returns { c1, c2, code }.
async function startLudoDuo(n1, n2) {
  const c1 = await new TClient(n1).connect();
  const c2 = await new TClient(n2).connect();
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

// Start a 2-human Chess game; returns { c1, c2, code }.
async function startChessDuo(n1, n2) {
  const c1 = await new TClient(n1).connect();
  const c2 = await new TClient(n2).connect();
  const code = await c1.joinPoolRoom('chess');
  c2.send('join_room', { code });
  c2.code = code;
  await c2.waitFor((m) => m.type === 'lobby_update');
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  const state = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  return { c1, c2, code, state };
}

// Start a Chess game with Arona AI as the second seat. The AI client
// joins the room directly (the invite_arona flow only forwards an
// invite to the agent process; the server-side seat is a plain join).
async function startChessWithArona(humanNick) {
  const c1 = await new TClient(humanNick).connect();
  const arona = await new TClient('Arona').connect(AI_TOKEN);
  const code = await c1.joinPoolRoom('chess');
  arona.send('join_room', { code });
  arona.code = code;
  await arona.waitFor((m) => m.type === 'lobby_update');
  c1.send('ready', { ready: true });
  arona.send('ready', { ready: true });
  await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  return { c1, arona, code };
}

async function spectate(nick, code) {
  const spec = await new TClient(nick).connect();
  spec.send('spectate', { code });
  const snap = await spec.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(snap.spectating, true, 'penonton harus ber-flag spectating');
  return spec;
}

// ---------- 1. Arona AI is not organic ----------
test('Arona tak dihitung organik: manusia keluar -> Arona + bot saja -> seri', { timeout: 30000 }, async () => {
  const { c1, arona, code } = await startChessWithArona('ArH1');
  const spec = await spectate('ArS1', code);
  const from = spec.mark();
  c1.send('leave_game', {});
  const left = await c1.waitFor((m) => m.type === 'left_game');
  assert.equal(left.reason, 'exit', 'leave_game membalas reason exit');
  // Grace first: at 600ms the OLD 400ms all-bot timer would already
  // have fired, but the NEW grace (400) + countdown (400) cannot have.
  await sleep(600);
  assert.equal(spec.inbox.slice(from).filter((m) => m.type === 'game_over').length, 0,
    'selama grace tidak boleh ada game_over');
  const over = await spec.waitFrom(from, (m) => m.type === 'game_over' && m.result && m.result.reason === 'semua_bot');
  assert.equal(over.game, 'chess');
  // Chess omits winnerNickname on a draw (it is only set when a
  // winnerColor exists); Ludo/UNO set it to null explicitly — either
  // way there must be no winner.
  assert.ok(over.winnerNickname == null, 'seri: tidak ada pemenang');
  // The room is back to an empty lobby for the next players.
  await waitRoomState(code, (r) => r.status === 'lobby' && r.players.length === 0);
  assert.deepEqual(c1.errors(), [], 'leave tidak boleh error');
  c1.close(); arona.close(); spec.close();
});

// ---------- 2. Grace 60 + countdown 15 -> draw ----------
test('Grace 60 + seri 15: manusia terakhir hilang -> TIDAK langsung seri', { timeout: 30000 }, async () => {
  const { c1, c2, code } = await startLudoDuo('GrA2', 'GrB2');
  const spec = await spectate('GrS2', code);
  const from = spec.mark();
  c1.send('leave_game', {});
  await c1.waitFor((m) => m.type === 'left_game' && m.reason === 'exit');
  c2.send('leave_game', {});
  await c2.waitFor((m) => m.type === 'left_game' && m.reason === 'exit');
  // 600ms: past the old 400ms timer, inside the new grace+countdown.
  await sleep(600);
  assert.equal(spec.inbox.slice(from).filter((m) => m.type === 'game_over').length, 0,
    'grace 60 detik: game belum boleh berakhir seri');
  const over = await spec.waitFrom(from, (m) => m.type === 'game_over' && m.result && m.result.reason === 'semua_bot');
  assert.equal(over.game, 'ludo');
  assert.equal(over.winnerNickname, null, 'seri: tidak ada pemenang');
  assert.match(over.reasonText, /seri/i, 'alasan harus menyebut seri');
  await waitRoomState(code, (r) => r.status === 'lobby' && r.players.length === 0);
  c1.close(); c2.close(); spec.close();
});

// ---------- 3. Rejoin cancels the grace + countdown ----------
test('Rejoin membatalkan: disconnect -> grace -> rejoin sebelum habis -> timer batal', { timeout: 30000 }, async () => {
  const { c1, c2, code } = await startLudoDuo('RjA3', 'RjB3');
  c1.close(); // drop, not leave
  c2.close();
  await sleep(100); // both disconnects processed; grace armed
  await c1.reconnect();
  assert.equal(c1.code, code, 'rejoin ke room yang sama');
  // Past grace (400) + countdown (400): the rejoin must have cancelled both.
  await sleep(1500);
  assert.equal(c1.inbox.filter((m) => m.type === 'game_over').length, 0, 'rejoin membatalkan draw');
  await waitRoomState(code, (r) => r.status === 'playing', 5000);
  await endRoom(code, [c1, c2]);
});

// ---------- 4. leave_game: same seat object, voluntary takeover ----------
test('Keluar Game: kursi TETAP objek pemain yang sama (takenOver, bukan bot baru)', { timeout: 30000 }, async () => {
  const { c1, c2, code } = await startLudoDuo('LvA4', 'LvB4');
  const fromC2 = c2.mark();
  c1.send('leave_game', {});
  const left = await c1.waitFor((m) => m.type === 'left_game');
  assert.equal(left.reason, 'exit', 'leave_game membalas reason exit');
  // The survivor sees the SAME seat object, now bot-held.
  const state = await c2.waitFrom(fromC2, (m) => m.type === 'game_state'
    && seatEntry(m, c1.playerId) && seatEntry(m, c1.playerId).takenOver === true);
  const seat = seatEntry(state, c1.playerId);
  assert.equal(seat.id, c1.playerId, 'id kursi tidak berubah');
  assert.equal(baseNick(seat.nickname), c1.nickname, 'nickname kursi tetap milik pemain');
  assert.ok(!String(seat.id).startsWith('bot-'), 'kursi BUKAN objek bot baru (tanpa id bot-...)');
  assert.equal(seat.isBot, false, 'kursi bukan bot');
  // Room list: this room is rejoinable for the leaver.
  const list = await c1.listRooms();
  const entry = list.rooms.find((r) => r.code === code);
  assert.ok(entry, 'room tetap terdaftar');
  assert.equal(entry.status, 'playing');
  assert.equal(entry.rejoinable, true, 'room membawa rejoinable:true untuk pemilik kursi');
  // roomCode is null: the leaver can immediately join another room.
  const unoCode = await c1.joinPoolRoom('uno');
  assert.ok(unoCode, 'pemain yang keluar game bisa gabung room lain');
  c1.send('leave_room', {});
  await c1.waitFor((m) => m.type === 'left_room');
  await endRoom(code, [c1, c2]);
});

// ---------- 5. rejoin_game succeeds ----------
test('Rejoin berhasil: pemilik kursi kembali organik + dapat game state', { timeout: 30000 }, async () => {
  const { c1, c2, code } = await startLudoDuo('RjA5', 'RjB5');
  c1.send('leave_game', {});
  await c1.waitFor((m) => m.type === 'left_game' && m.reason === 'exit');
  const from = c1.mark();
  c1.send('rejoin_game', { code });
  const state = await c1.waitFrom(from, (m) => m.type === 'game_state' && m.status === 'playing');
  const seat = seatEntry(state, c1.playerId);
  assert.ok(seat, 'kursi pemain ada di game state');
  assert.equal(seat.takenOver, false, 'kursi kembali organik');
  assert.equal(baseNick(seat.nickname), c1.nickname, 'identitas kursi dipertahankan');
  assert.deepEqual(c1.errors(), [], 'rejoin tidak boleh error');
  // The room is no longer rejoinable for this player (seat reclaimed).
  const list = await c1.listRooms();
  const entry = list.rooms.find((r) => r.code === code);
  assert.notEqual(entry && entry.rejoinable, true, 'kursi yang sudah direbut tidak lagi rejoinable');
  await endRoom(code, [c1, c2]);
});

// ---------- 6. rejoin_game rejections ----------
test('Rejoin ditolak: pemain lain bukan pemilik kursi', { timeout: 30000 }, async () => {
  const { c1, c2, code } = await startLudoDuo('RjA6', 'RjB6');
  c1.send('leave_game', {});
  await c1.waitFor((m) => m.type === 'left_game' && m.reason === 'exit');
  const from = c2.mark();
  c2.send('rejoin_game', { code });
  const err = await c2.waitFrom(from, (m) => m.type === 'error');
  assert.ok(err.message, 'penolakan membawa pesan error');
  // The seat is unchanged: still bot-held, still rejoinable for its owner.
  const list = await c1.listRooms();
  const entry = list.rooms.find((r) => r.code === code);
  assert.equal(entry.rejoinable, true, 'kursi tetap rejoinable untuk pemiliknya');
  await endRoom(code, [c1, c2]);
});

test('Rejoin ditolak: kursi masih organik (belum bot-held)', { timeout: 30000 }, async () => {
  const { c1, c2, code } = await startLudoDuo('RjA7', 'RjB7');
  const from = c1.mark();
  c1.send('rejoin_game', { code });
  await c1.waitFrom(from, (m) => m.type === 'error');
  // Nothing changed: no left_game, no game_over, game still playing.
  assert.equal(c1.inbox.filter((m) => m.type === 'left_game').length, 0);
  assert.equal(c1.inbox.filter((m) => m.type === 'game_over').length, 0);
  const state = c1.latest('game_state');
  assert.ok(state && seatEntry(state, c1.playerId), 'kursi tetap ada');
  assert.equal(seatEntry(state, c1.playerId).takenOver, false, 'kursi tetap organik');
  await endRoom(code, [c1, c2]);
});

test('Rejoin ditolak: kursi surrendered tidak bisa direbut balik', { timeout: 30000 }, async () => {
  const { c1, c2, code } = await startLudoDuo('SrA8', 'SrB8');
  c1.send('surrender', {});
  const left = await c1.waitFor((m) => m.type === 'left_game');
  assert.equal(left.reason, 'surrender', 'surrender membalas reason surrender');
  const from = c1.mark();
  c1.send('rejoin_game', { code });
  await c1.waitFrom(from, (m) => m.type === 'error');
  // The room is NOT rejoinable for a surrendered seat.
  const list = await c1.listRooms();
  const entry = list.rooms.find((r) => r.code === code);
  assert.notEqual(entry && entry.rejoinable, true, 'kursi surrendered tidak rejoinable');
  await endRoom(code, [c1, c2]);
});

// ---------- 7. Surrender (Ludo): flag + 0 points at game over ----------
test('Menyerah: surrendered + takenOver, rejoin ditolak, 0 poin + flag di akhir', { timeout: 30000 }, async () => {
  const { c1, c2, code } = await startLudoDuo('SrA9', 'SrB9');
  const spec = await spectate('SrS9', code);
  const fromC2 = c2.mark();
  c1.send('surrender', {});
  const left = await c1.waitFor((m) => m.type === 'left_game');
  assert.equal(left.reason, 'surrender', 'surrender membalas reason surrender');
  const state = await c2.waitFrom(fromC2, (m) => m.type === 'game_state'
    && seatEntry(m, c1.playerId) && seatEntry(m, c1.playerId).takenOver === true);
  assert.equal(baseNick(seatEntry(state, c1.playerId).nickname), c1.nickname,
    'kursi menyerah tetap objek pemain yang sama');
  // Rejoin after surrender is refused.
  const from = c1.mark();
  c1.send('rejoin_game', { code });
  await c1.waitFrom(from, (m) => m.type === 'error');
  // The game plays out for the survivor, then ends as an all-bot draw
  // once the last human leaves too — the payload must flag the
  // surrenderer and pay them 0 points.
  const fromSpec = spec.mark();
  c2.send('leave_game', {});
  await c2.waitFor((m) => m.type === 'left_game' && m.reason === 'exit');
  const over = await spec.waitFrom(fromSpec, (m) => m.type === 'game_over' && m.result && m.result.reason === 'semua_bot');
  const flagged = findSurrendered(over);
  assert.ok(flagged.length >= 1, `game_over harus membawa flag surrendered (keys: ${Object.keys(over).join(',')})`);
  const mine = flagged.filter((e) => JSON.stringify(e).includes(c1.nickname) || JSON.stringify(e).includes(c1.playerId));
  assert.ok(mine.length >= 1, 'flag surrendered harus menunjuk pemain yang menyerah');
  for (const e of mine) {
    if (typeof e.points === 'number') assert.equal(e.points, 0, 'yang menyerah 0 poin');
    if (typeof e.score === 'number') assert.equal(e.score, 0, 'yang menyerah 0 poin');
  }
  const others = flagged.filter((e) => JSON.stringify(e).includes(c2.nickname));
  assert.equal(others.length, 0, 'pemain yang hanya keluar game TIDAK ber-flag surrendered');
  await waitRoomState(code, (r) => r.status === 'lobby' && r.players.length === 0);
  c1.close(); c2.close(); spec.close();
});

// ---------- 9. Chess surrender ends the game at once ----------
test('Catur menyerah: game langsung berakhir, lawan menang, yang menyerah 0', { timeout: 30000 }, async () => {
  const { c1, c2, code, state } = await startChessDuo('ChA', 'ChB');
  const myColor = seatEntry(state, c1.playerId).color; // 'w' or 'b'
  assert.ok(myColor === 'w' || myColor === 'b', 'kursi catur membawa warna');
  c1.send('surrender', {});
  const left = await c1.waitFor((m) => m.type === 'left_game');
  assert.equal(left.reason, 'surrender', 'surrender membalas reason surrender');
  const over = await c2.waitFor((m) => m.type === 'game_over');
  assert.equal(over.game, 'chess');
  assert.equal(over.result.reason, 'forfeit', 'menyerah di catur = kalah (forfeit)');
  assert.equal(over.result.result, myColor === 'w' ? '0-1' : '1-0', 'lawan menang');
  assert.equal(over.winnerNickname, c2.nickname, 'pemenang = lawan yang bertahan');
  // The room is back in its lobby; the winner can leave cleanly.
  await waitRoomState(code, (r) => r.status === 'lobby', 9000);
  c2.send('leave_room', {});
  await c2.waitFor((m) => m.type === 'left_room');
  c1.close(); c2.close();
});

// ---------- 10. Solo room: leave_game must not break the solo flow ----------
test('Room solo: leave_game tidak merusak alur solo (error/teardown lalu bisa main lagi)', { timeout: 30000 }, async () => {
  const c = await new TClient('SoA').connect();
  c.send('create_ludo_bot_room', {});
  await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  const from = c.mark();
  c.send('leave_game', {});
  await sleep(600);
  // Current behaviour is an error ('Di room solo, pakai Keluar Room
  // saja ya'); the locked design allows the solo buttons to tear the
  // room down instead — either way the client must not be stuck and
  // no game_over may fire for a solo table.
  const replies = c.inbox.slice(from);
  assert.ok(replies.some((m) => m.type === 'error' || m.type === 'left_game'),
    'leave_game di room solo membalas error atau left_game');
  assert.equal(replies.filter((m) => m.type === 'game_over').length, 0,
    'room solo tidak boleh game_over karena leave_game');
  // The player can always leave and start again afterwards.
  const from2 = c.mark();
  c.send('leave_room', {});
  const done = await Promise.race([
    c.waitFrom(from2, (m) => m.type === 'left_room').then(() => 'left_room'),
    c.waitFrom(from2, (m) => m.type === 'error').then(() => 'error'),
  ]);
  assert.ok(done === 'left_room' || done === 'error',
    'leave_room setelah leave_game harus dijawab (room sudah teardown = error)');
  const code = await c.joinPoolRoom('ludo');
  assert.ok(code, 'pemain tidak stuck: bisa gabung room baru');
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  c.close();
});

// ---------- 8. Prizes: bot-held / surrendered seats earn 0, no pass-down ----------
// Unit-level: positionsForGame must carry botHeld + surrendered, and
// coinsForEntry must return 0 for either flag FIRST — before the
// chess draw branch and before the position table. The validator is
// passed explicitly (true) so the test measures the rule, not the
// anti-exploit validator (see test/coin_validator.test.js).
function ludoPrizeRoom() {
  const st = ludo.newGame(); // all 4 colors active
  // Seat 0: 4 tokens home -> rank 1. Seat 1: mid progress -> rank 2.
  // Seat 2: low progress -> rank 3.
  st.players[0].tokens.forEach((t) => { t.progress = 56; });
  st.players[1].tokens.forEach((t) => { t.progress = 50; });
  st.players[2].tokens.forEach((t) => { t.progress = 10; });
  const room = {
    game: 'ludo',
    players: [
      { id: 'p0', nickname: 'p0', seat: 0, uid: 'uid-p0', takenOver: true },
      { id: 'p1', nickname: 'p1', seat: 1, uid: 'uid-p1' },
      { id: 'p2', nickname: 'p2', seat: 2, uid: 'uid-p2', surrendered: true, takenOver: true },
    ],
    ludo: { st, startedAt: Date.now() - 120000, rolls: 45 }, // passes validator
  };
  return room;
}

test('Hadiah hangus: positionsForGame membawa botHeld + surrendered', () => {
  const room = ludoPrizeRoom();
  const entries = gameover.positionsForGame(room, { winner: 0, reason: 'ludo' });
  assert.equal(entries.length, 3);
  const byId = new Map(entries.map((e) => [e.player.id, e]));
  assert.equal(byId.get('p0').position, 1);
  assert.equal(byId.get('p0').botHeld, true, 'juara bot-held ber-flag botHeld');
  assert.equal(byId.get('p1').position, 2);
  assert.equal(byId.get('p1').botHeld, false);
  assert.equal(byId.get('p1').surrendered, false);
  assert.equal(byId.get('p2').position, 3);
  assert.equal(byId.get('p2').surrendered, true, 'yang menyerah ber-flag surrendered');
});

test('Hadiah hangus: juara 1 bot-held 0, juara 2 organik TETAP 150 (tanpa pass-down)', () => {
  const room = ludoPrizeRoom();
  const entries = gameover.positionsForGame(room, { winner: 0, reason: 'ludo' });
  const byId = new Map(entries.map((e) => [e.player.id, e]));
  assert.equal(coinRules.coinsForEntry('ludo', byId.get('p0'), true), 0, 'bot-held juara 1 = 0');
  assert.equal(coinRules.coinsForEntry('ludo', byId.get('p1'), true), 150,
    'juara 2 organik tetap 150 — TIDAK naik jadi 200');
  assert.equal(coinRules.coinsForEntry('ludo', byId.get('p2'), true), 0, 'surrendered = 0');
  // Controls: the same positions pay normally without the flags.
  assert.equal(coinRules.coinsForEntry('ludo', { position: 1 }, true), 200);
  assert.equal(coinRules.coinsForEntry('ludo', { position: 3 }, true), 100);
  assert.equal(coinRules.coinsForEntry('ludo', { position: 1 }, false), 0, 'validator gagal tetap 0');
});

test('Hadiah hangus: catur seri + surrendered = 0 (cek flag SEBELUM cabang draw)', () => {
  assert.equal(
    coinRules.coinsForEntry('chess', { position: 1, drawn: true, surrendered: true }, true),
    0, 'surrendered tidak boleh dapat 100 seri');
  assert.equal(
    coinRules.coinsForEntry('chess', { position: 1, drawn: true, botHeld: true }, true),
    0, 'bot-held tidak boleh dapat 100 seri');
  assert.equal(
    coinRules.coinsForEntry('chess', { position: 1, drawn: true }, true),
    100, 'seri organik tetap 100 masing-masing');
  assert.equal(
    coinRules.coinsForEntry('chess', { position: 1, botHeld: true }, true),
    0, 'bot-held tidak boleh dapat 200 menang');
});

async function seededAccount(rtdb, uid) {
  const account = accounts.newAccount(uid, uid, new Date('2026-11-07T05:00:00Z'));
  // Pre-grant every achievement so no +100 bonus pollutes the coin
  // count — the test measures the game reward only.
  account.achievements = {
    'first-win': true, 'win-5': true, 'games-10': true,
    'first-buy': true, 'streak-7': true, 'level-5': true,
  };
  account.stats = { played: 10, won: 5, lost: 5, drawn: 0 };
  await rtdb.write(accounts.accountPath(uid), account);
  return account;
}

test('Hadiah hangus end-to-end: awardGameCoins membayar 0 / 150 / 0', async () => {
  const rtdb = createRtdb({});
  const room = ludoPrizeRoom();
  for (const uid of ['uid-p0', 'uid-p1', 'uid-p2']) await seededAccount(rtdb, uid);
  const out = await gameover.awardGameCoins(rtdb, room, { winner: 0, reason: 'ludo' });
  assert.equal(out.length, 3);
  const byId = new Map(out.map((o) => [o.player.id, o]));
  assert.equal(byId.get('p0').earned.xp, 0, 'bot-held juara 1: 0 XP');
  assert.equal(byId.get('p1').earned.xp, 150, 'juara 2 organik: 150 XP');
  assert.equal(byId.get('p2').earned.xp, 0, 'surrendered: 0 XP');
  assert.equal((await accounts.sanitizeAccount(await rtdb.read(accounts.accountPath('uid-p0')))).coins, 0);
  assert.equal((await accounts.sanitizeAccount(await rtdb.read(accounts.accountPath('uid-p1')))).coins, 150);
  assert.equal((await accounts.sanitizeAccount(await rtdb.read(accounts.accountPath('uid-p2')))).coins, 0);
});
