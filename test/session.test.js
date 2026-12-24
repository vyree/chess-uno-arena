'use strict';
/**
 * Misi 9 integration tests: the room/session model (Opsi B).
 * - multiplayer rooms come from the server pool (Red/Blue/Green/Yellow
 *   per game); players pick one from the list, no create_room
 * - a room can be joined mid-game: the newcomer spectates (read-only)
 * - after the game (Sensei 2026-11-06): NO decision phase anymore.
 *   Game over -> results -> each player confirms -> the room returns
 *   to its lobby with the surviving players. A rematch is decided in
 *   the lobby via the normal Ready flow (dealer countdown 5s).
 * - un-Ready / leaving the game keeps the player a room member; the
 *   room falls back to its lobby when too few continue
 * Chess carries the flow tests (scholar's mate ends a game fast and
 * deterministically); one UNO smoke test covers the round flow.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3219;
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
  // Opsi B: the dealer starts the game once everyone is Ready.
  async readyUp() { this.send('ready', { ready: true }); }
  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

// Scholar's mate: host (white) mates the guest in 7 half-moves.
const MATE = [
  [0, 'e2', 'e4'], [1, 'e7', 'e5'], [0, 'f1', 'c4'], [1, 'b8', 'c6'],
  [0, 'd1', 'h5'], [1, 'g8', 'f6'], [0, 'h5', 'f7'],
];
async function playMate(a, b) {
  const players = [a, b];
  for (const [who, from, to] of MATE) {
    const c = players[who];
    const other = players[1 - who];
    // wait until it is really this side's turn on the mover's screen
    await c.waitFor((m) => m.type === 'game_state' && m.state
      && m.state.turn === (who === 0 ? 'w' : 'b') && !m.state.over);
    c.send('chess_move', { from, to });
    if (!(from === 'h5' && to === 'f7')) {
      await other.waitFor((m) => m.type === 'game_state' && m.state && m.state.lastMove && m.state.lastMove.to === to);
    }
  }
}

test('SESI: gabung tengah game = penonton; selesai -> lobby; main lagi dari lobby', { timeout: 40000 }, async () => {
  const a = await new TClient(PORT, 'HostSe').connect();
  const b = await new TClient(PORT, 'TamuSe').connect();
  const c = await new TClient(PORT, 'Nyusul').connect();
  const code = await a.joinPoolRoom('chess');
  await b.joinRoom(code);
  await b.waitFor((m) => m.type === 'lobby_update');
  await a.readyUp();
  await b.readyUp();
  await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  // From here no lobby_update arrives until the game ends, so the inbox
  // is clean for the post-game lobby snapshot.
  a.inbox.length = 0; b.inbox.length = 0;

  // C watches mid-game via Ngintip: spectator snapshot, read-only
  c.send('spectate', { code });
  const specSnap = await c.waitFor((m) => m.type === 'game_state');
  assert.equal(specSnap.spectating, true, 'penyusul harus berstatus penonton');
  assert.equal(specSnap.status, 'playing');
  c.send('chess_move', { from: 'e2', to: 'e4' });
  const err = await c.waitFor((m) => m.type === 'error');
  assert.match(err.message, /menonton/);

  await playMate(a, b);
  const over = await a.waitFor((m) => m.type === 'game_over');
  assert.equal(over.decision, undefined, 'tidak ada lagi fase keputusan');
  assert.equal(over.allowRematch, false, 'room multiplayer tidak boleh Main Lagi');
  // No decision_update must ever arrive.
  await sleep(500);
  assert.ok(!a.inbox.some((m) => m.type === 'decision_update'), 'decision_update tidak boleh ada');

  // Everyone returns to the room lobby with the surviving players.
  // (The lobby_update was sent right after game_over and is already in
  // the inbox — it must NOT be cleared away first.)
  const lobby = await a.waitFor((m) => m.type === 'lobby_update');
  assert.equal(lobby.status, 'lobby');
  const ids = lobby.players.map((p) => p.id).sort();
  assert.deepEqual(ids, [a.playerId, b.playerId].sort(),
    'lobby berisi pemain yang bertahan — penonton Ngintip bukan anggota');
  await b.waitFor((m) => m.type === 'lobby_update');
  // The Ngintip watcher is released at game over — no lobby for them.
  await sleep(500);
  assert.ok(!c.inbox.some((m) => m.type === 'lobby_update'), 'penonton Ngintip tidak dapat lobby_update');

  // Rematch is decided in the lobby: both Ready -> dealer starts.
  // Clear first: the new game_state must be the fresh one, not a stale
  // snapshot from the finished game.
  a.inbox.length = 0; b.inbox.length = 0; c.inbox.length = 0;
  await a.readyUp();
  await b.readyUp();
  const newState = await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(newState.players.length, 2, 'catur selalu 2 kursi');
  // The watcher can watch the new game too — through Ngintip again.
  c.send('spectate', { code });
  const cSnap = await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(cSnap.spectating, true, 'penonton Ngintip menonton game baru');
  a.close(); b.close(); c.close();
});

test('KELUAR GAME: kursi jadi bot (takeover), Rejoin merebut kursi kembali', { timeout: 40000 }, async () => {
  const a = await new TClient(PORT, 'HostDu').connect();
  const b = await new TClient(PORT, 'TamuDu').connect();
  const code = await a.joinPoolRoom('chess');
  await b.joinRoom(code);
  await b.waitFor((m) => m.type === 'lobby_update');
  await a.readyUp();
  await b.readyUp();
  await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  a.inbox.length = 0; b.inbox.length = 0;

  // B quits the GAME (not the room): voluntary takeover (Sensei
  // 2026-11-11) — the SAME player object stays in its seat, now
  // bot-held, and the game goes on against the bot. No game_over:
  // only "Menyerah" ends a chess game at once.
  b.send('leave_game');
  const left = await b.waitFor((m) => m.type === 'left_game');
  assert.equal(left.reason, 'exit', 'leave_game membalas reason exit');
  const taken = await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing'
    && m.players.some((p) => p.id === b.playerId && p.takenOver === true));
  const seat = taken.players.find((p) => p.id === b.playerId);
  assert.equal(seat.id, b.playerId, 'kursi tetap objek pemain yang sama');
  assert.equal(seat.isBot, false, 'kursi bukan objek bot baru');
  assert.equal(a.inbox.filter((m) => m.type === 'game_over').length, 0,
    'game lanjut vs bot — tidak ada game_over');
  assert.equal(taken.status, 'playing', 'game tetap berjalan');

  // B takes the seat back with Rejoin: same seat, organic again,
  // and the game is still running.
  b.inbox.length = 0;
  b.send('rejoin_game', { code });
  const back = await b.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  const reseat = back.players.find((p) => p.id === b.playerId);
  assert.ok(reseat, 'kursi pemain ada di game state');
  assert.equal(reseat.takenOver, false, 'kursi kembali organik');
  assert.deepEqual(b.inbox.filter((m) => m.type === 'error'), [], 'rejoin tidak boleh error');
  await sleep(500);
  assert.equal(a.inbox.filter((m) => m.type === 'game_over').length, 0,
    'setelah rejoin pun tidak ada game_over');
  assert.equal(b.inbox.filter((m) => m.type === 'game_over').length, 0);
  a.close(); b.close();
});

test('UNO: ronde selesai -> lobby -> game baru dari lobby (ronde 1, skor reset)', { timeout: 90000 }, async () => {
  const a = await new TClient(PORT, 'UnoSat').connect();
  const b = await new TClient(PORT, 'UnoDua').connect();
  const code = await a.joinPoolRoom('uno');
  await b.joinRoom(code);
  await b.waitFor((m) => m.type === 'lobby_update');
  // dumb autoplay on both sides until the round ends — attach BEFORE the
  // game starts: the opening game_state is what triggers the first move,
  // and a handler attached later never sees it (deadlock).
  const auto = (client) => {
    client.ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.type !== 'game_state' || m.game !== 'uno' || !m.state || m.state.over) return;
      const st = m.state;
      const me = m.players.find((p) => p.id === m.you);
      if (!me || st.turn !== me.seat) return;
      const hand = st.hands[me.seat] || [];
      const idx = st.playable ? st.playable.findIndex(Boolean) : -1;
      // small delay: instant spam trips the server's rate limiter,
      // which silently drops the move and stalls the round
      const act = () => {
        if (idx >= 0) {
          const card = hand[idx];
          client.send('uno_play', {
            cardId: card.id, saidUno: hand.length === 2,
            wildColor: (card.kind === 'wild' || card.kind === 'wild4') ? 'red' : undefined,
          });
        } else if (st.drewThisTurn) client.send('uno_pass');
        else client.send('uno_draw');
      };
      setTimeout(act, 150);
    });
  };
  auto(a); auto(b);
  await a.readyUp();
  await b.readyUp();
  await a.waitFor((m) => m.type === 'game_state' && m.game === 'uno' && m.status === 'playing');
  a.inbox.length = 0; b.inbox.length = 0;
  const over = await a.waitFor((m) => m.type === 'game_over' && m.game === 'uno', 60000);
  assert.equal(over.decision, undefined, 'tidak ada lagi fase keputusan');
  assert.equal(over.allowRematch, false, 'room multiplayer tidak boleh Main Lagi');
  const lobby = await a.waitFor((m) => m.type === 'lobby_update');
  assert.equal(lobby.status, 'lobby');
  assert.equal(lobby.players.length, 2, 'kedua pemain kembali ke lobby');
  await b.waitFor((m) => m.type === 'lobby_update');
  // A fresh lobby start: round 1 again, scores reset (no prevRound).
  // Clear first: round-1 game_states from the finished round are stale.
  a.inbox.length = 0; b.inbox.length = 0;
  await a.readyUp();
  await b.readyUp();
  const round1 = await a.waitFor((m) => m.type === 'game_state' && m.game === 'uno'
    && m.status === 'playing' && m.round === 1, 10000);
  assert.equal(round1.round, 1, 'game baru dari lobby selalu ronde 1');
  a.close(); b.close();
});
