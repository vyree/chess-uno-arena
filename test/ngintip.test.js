'use strict';
/**
 * Ngintip tests (Sensei, 2026-11-06):
 * - watch_list shows ONLY pool rooms that are playing (lobby rooms and
 *   solo bot rooms are excluded); entries carry the players' nicknames
 *   and a spectatorFull flag — never a spectator count or the cap
 * - spectate is the only way to watch: join_room to a playing room is
 *   rejected, spectating a lobby room is rejected, spectating while
 *   already in a room is rejected
 * - cap: MAX_SPECTATORS watchers per room (3 in this test); the 4th
 *   gets a FULL error and the list reports spectatorFull
 * - unspectate returns left_room (reason 'unspectate') and the watcher
 *   can watch again; after game over the watcher gets the results and
 *   leaves through unspectate ("Cari tontonan lain" on the client)
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3244;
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
  server = startServer(PORT, {
    COUNTDOWN_MS: '300', MAX_SPECTATORS: '3',
    ALL_BOT_END_MS: '400', // all-bot draw cepat di tes (5 duo Catur butuh room kosong kembali)
    ALL_BOT_GRACE_MS: '400', // grace 60 dtk -> 400 ms di tes (Keluar Game + Menyerah, 2026-11-11)
  });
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
    // Pool rooms free up asynchronously (a previous test's game must
    // end + clients disconnect first), so retry briefly instead of
    // failing on the first empty list.
    for (let attempt = 0; attempt < 20; attempt++) {
      this.inbox.length = 0;
      this.send('list_rooms');
      const list = await this.waitFor((m) => m.type === 'room_list');
      const room = list.rooms.find((r) => r.game === game
        && r.status === 'lobby' && r.players.length === 0);
      if (room) {
        this.send('join_room', { code: room.code });
        const lobby = await this.waitFor((m) => m.type === 'lobby_update');
        this.code = lobby.code;
        return lobby.code;
      }
      await sleep(500);
    }
    assert.ok(false, `tidak ada pool room ${game} yang kosong`);
  }
  async watchList() {
    this.inbox.length = 0;
    this.send('watch_list');
    return this.waitFor((m) => m.type === 'watch_list');
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

// Start a 2-human game; returns { a, b, code }. Every game starts the
// same way (Ready -> dealer countdown), so the helper is game-agnostic.
async function startDuo(game, n1, n2) {
  const a = await new TClient(PORT, n1).connect();
  const b = await new TClient(PORT, n2).connect();
  const code = await a.joinPoolRoom(game);
  b.send('join_room', { code });
  b.code = code;
  await b.waitFor((m) => m.type === 'lobby_update');
  // 2026-11-06 (Sensei): Ludo Ready needs a zone color first.
  if (game === 'ludo') {
    a.send('set_ludo_color', { color: 'red' });
    b.send('set_ludo_color', { color: 'green' });
  }
  a.send('ready', { ready: true });
  b.send('ready', { ready: true });
  await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  return { a, b, code };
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
    await c.waitFor((m) => m.type === 'game_state' && m.state
      && m.state.turn === (who === 0 ? 'w' : 'b') && !m.state.over);
    c.send('chess_move', { from, to });
    if (!(from === 'h5' && to === 'f7')) {
      await other.waitFor((m) => m.type === 'game_state' && m.state && m.state.lastMove && m.state.lastMove.to === to);
    }
  }
}

test('watch_list: hanya room yang sedang main, tanpa jumlah penonton', async () => {
  const { a, b, code } = await startDuo('chess', 'WLA', 'WLB');
  try {
    const w = await new TClient(PORT, 'WLNont').connect();
    const list = await w.watchList();
    assert.equal(list.rooms.length, 1, 'hanya 1 room yang sedang main');
    const r = list.rooms[0];
    assert.equal(r.code, code);
    assert.equal(r.game, 'chess');
    assert.deepEqual(r.players, [a.nickname, b.nickname]);
    assert.equal(r.spectatorFull, false);
    // The cap and the count are never exposed.
    assert.ok(!('spectatorCount' in r), 'jumlah penonton tidak boleh bocor');
    assert.ok(!('maxSpectators' in r), 'batas maksimal tidak boleh bocor');
    assert.ok(!Object.values(r).some((v) => v === 3), 'angka cap tidak boleh muncul di mana pun');
    w.close();
  } finally {
    a.close(); b.close();
  }
});

test('spectate: snapshot read-only; join_room ke room main ditolak', async () => {
  const { a, b, code } = await startDuo('uno', 'SPA', 'SPB');
  try {
    const w = await new TClient(PORT, 'SPNont').connect();
    w.send('spectate', { code });
    const snap = await w.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    assert.equal(snap.spectating, true, 'penonton harus ber-flag spectating');
    assert.equal(snap.game, 'uno');
    // A late joiner can no longer enter the playing room at all.
    const late = await new TClient(PORT, 'SPTelt').connect();
    late.send('join_room', { code });
    const err = await late.waitFor((m) => m.type === 'error');
    assert.match(err.message, /Ngintip/);
    assert.deepEqual(late.errors().length, 1);
    w.close(); late.close();
  } finally {
    a.close(); b.close();
  }
});

test('spectate ditolak: room lobby & sudah di room lain', async () => {
  const { a, b, code } = await startDuo('ludo', 'RJA', 'RJB');
  try {
    // A lobby room (another game's pool room) cannot be watched.
    const w = await new TClient(PORT, 'RJNont').connect();
    const rooms = await w.watchList();
    assert.ok(rooms.rooms.some((r) => r.code === code), 'room yang sedang main terdaftar');
    assert.ok(!rooms.rooms.some((r) => r.game === 'truth'), 'room lobby tidak boleh terdaftar');
    w.inbox.length = 0;
    w.send('list_rooms');
    const list = await w.waitFor((m) => m.type === 'room_list');
    const lobbyRoom = list.rooms.find((r) => r.game === 'uno' && r.status === 'lobby');
    assert.ok(lobbyRoom, 'ada room UNO di lobby');
    w.send('spectate', { code: lobbyRoom.code });
    const err1 = await w.waitFor((m) => m.type === 'error');
    assert.match(err1.message, /belum mulai main/);
    // A player already sitting in a room cannot spectate another.
    const c = await new TClient(PORT, 'RJDiRm').connect();
    await c.joinPoolRoom('uno');
    c.send('spectate', { code });
    const err2 = await c.waitFor((m) => m.type === 'error');
    assert.match(err2.message, /Keluar dari room/);
    w.close(); c.close();
  } finally {
    a.close(); b.close();
  }
});

test('cap penonton: ke-4 ditolak FULL, list melaporkan FULL tanpa angka', async () => {
  const { a, b, code } = await startDuo('truth', 'CPA', 'CPB');
  const watchers = [];
  try {
    for (let i = 0; i < 3; i++) {
      const w = await new TClient(PORT, `CPN${i}`).connect();
      w.send('spectate', { code });
      await w.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
      watchers.push(w);
    }
    const list = await watchers[0].watchList();
    const r = list.rooms.find((x) => x.code === code);
    assert.equal(r.spectatorFull, true, 'room penuh penonton harus FULL');
    assert.ok(!('spectatorCount' in r), 'jumlah penonton tetap tidak bocor');
    const fourth = await new TClient(PORT, 'CPKemp').connect();
    fourth.send('spectate', { code });
    const err = await fourth.waitFor((m) => m.type === 'error');
    assert.match(err.message, /FULL/);
    assert.ok(!/\d/.test(err.message.replace('FULL', '')), 'pesan FULL tidak boleh menyebut angka');
    fourth.close();
  } finally {
    for (const w of watchers) w.close();
    a.close(); b.close();
  }
});

test('unspectate: keluar -> left_room, bisa nonton lagi', async () => {
  const { a, b, code } = await startDuo('chess', 'USA', 'USB');
  try {
    const w = await new TClient(PORT, 'USNont').connect();
    w.send('spectate', { code });
    await w.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    w.send('unspectate');
    const left = await w.waitFor((m) => m.type === 'left_room');
    assert.equal(left.reason, 'unspectate');
    // Watching again right away works.
    w.send('spectate', { code });
    const snap = await w.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    assert.equal(snap.spectating, true);
    w.close();
  } finally {
    a.close(); b.close();
  }
});

test('game over: penonton dapat hasil, lalu unspectate (Cari tontonan lain)', async () => {
  const { a, b, code } = await startDuo('chess', 'GOA', 'GOB');
  try {
    const w = await new TClient(PORT, 'GONont').connect();
    w.send('spectate', { code });
    await w.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    await playMate(a, b);
    const over = await w.waitFor((m) => m.type === 'game_over');
    assert.equal(over.result.reason, 'checkmate');
    assert.equal(over.allowRematch, false, 'penonton tidak pernah dapat Main Lagi');
    // The client shows "Cari tontonan lain" -> unspectate -> watch list.
    w.send('unspectate');
    const left = await w.waitFor((m) => m.type === 'left_room');
    assert.equal(left.reason, 'unspectate');
    const list = await w.watchList();
    assert.ok(!list.rooms.some((r) => r.code === code), 'game selesai: room ini tidak lagi bisa ditonton');
    w.close();
  } finally {
    a.close(); b.close();
  }
});

test('chat penonton ber-badge mata; chat pemain tidak', async () => {
  const { a, b, code } = await startDuo('chess', 'CBA', 'CBB');
  try {
    const w = await new TClient(PORT, 'CBNont').connect();
    w.send('spectate', { code });
    await w.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    // The spectator's line reaches everyone with fromSpectator: true.
    a.inbox.length = 0; b.inbox.length = 0; w.inbox.length = 0;
    w.send('chat', { text: 'seru banget ini!' });
    const seen = await a.waitFor((m) => m.type === 'chat' && m.text === 'seru banget ini!');
    assert.equal(seen.fromSpectator, true, 'chat penonton harus ber-flag fromSpectator');
    assert.equal(seen.from, w.nickname);
    const seenByW = await w.waitFor((m) => m.type === 'chat' && m.text === 'seru banget ini!');
    assert.equal(seenByW.fromSpectator, true, 'penonton melihat badge di pesannya sendiri juga');
    // A player's line is unflagged.
    await sleep(2100); // chat cooldown 2 detik per socket
    a.send('chat', { text: 'iya, giliranmu!' });
    const pSeen = await b.waitFor((m) => m.type === 'chat' && m.text === 'iya, giliranmu!');
    assert.equal(pSeen.fromSpectator, false, 'chat pemain tidak ber-badge');
    w.close();
  } finally {
    a.close(); b.close();
  }
});

test('daftar penonton di game_state: muncul saat join, hilang saat unspectate', async () => {
  const { a, b, code } = await startDuo('uno', 'DLA', 'DLB');
  try {
    const w = await new TClient(PORT, 'DLNont').connect();
    w.send('spectate', { code });
    await w.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    // The next game_state the players see carries the spectator list.
    const withSpec = await a.waitFor((m) => m.type === 'game_state'
      && Array.isArray(m.spectators) && m.spectators.some((s) => s.id === w.playerId));
    assert.equal(withSpec.spectators.length, 1);
    assert.equal(withSpec.spectators[0].nickname, w.nickname);
    // Leaving drops them from the list right away.
    w.send('unspectate');
    await w.waitFor((m) => m.type === 'left_room');
    const withoutSpec = await a.waitFor((m) => m.type === 'game_state'
      && Array.isArray(m.spectators) && m.spectators.length === 0);
    assert.deepEqual(withoutSpec.spectators, []);
    w.close();
  } finally {
    a.close(); b.close();
  }
});

test('leader kick penonton: penonton keluar, list kosong; non-leader ditolak', async () => {
  const { a, b, code } = await startDuo('ludo', 'KKA', 'KKB');
  try {
    const w = await new TClient(PORT, 'KKNont').connect();
    w.send('spectate', { code });
    await w.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    // A non-leader may not kick.
    b.send('leader_kick', { playerId: w.playerId });
    const err = await b.waitFor((m) => m.type === 'error');
    assert.match(err.message, /Hanya leader/);
    // The leader (a) kicks the spectator.
    a.send('leader_kick', { playerId: w.playerId });
    const left = await w.waitFor((m) => m.type === 'left_room');
    assert.equal(left.reason, 'kicked');
    const refreshed = await a.waitFor((m) => m.type === 'game_state'
      && Array.isArray(m.spectators) && m.spectators.length === 0);
    assert.deepEqual(refreshed.spectators, []);
    w.close();
  } finally {
    a.close(); b.close();
  }
});

test('leave_room penonton: keluar -> left_room, benar-benar lepas (bug Sensei 6 Nov)', async () => {
  const { a, b, code } = await startDuo('chess', 'LRA', 'LRB');
  try {
    const w = await new TClient(PORT, 'LRNont').connect();
    w.send('spectate', { code });
    await w.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    // Spectator clicks "Keluar" (leave_room, NOT unspectate).
    w.send('leave_room');
    const left = await w.waitFor((m) => m.type === 'left_room');
    assert.ok(left, 'penonton mendapat left_room');
    // Server must stop sending game_state to the ex-spectator: a move
    // now must reach the players but NOT the watcher. Before the fix,
    // leave_room never removed the spectator from room.spectators, so
    // game_state kept arriving and the client rendered the same room.
    w.inbox.length = 0;
    a.send('chess_move', { from: 'e2', to: 'e4' });
    await b.waitFor((m) => m.type === 'game_state' && m.state && m.state.lastMove && m.state.lastMove.to === 'e4');
    await sleep(1200);
    assert.equal(w.inbox.filter((m) => m.type === 'game_state').length, 0, 'penonton tidak lagi menerima game_state');
    // The spectator list the players see is empty too.
    const snap = b.inbox.filter((m) => m.type === 'game_state').at(-1);
    assert.deepEqual(snap.spectators, [], 'daftar penonton kosong setelah keluar');
    // Watching again right away works (fully detached).
    w.send('spectate', { code });
    const snap2 = await w.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    assert.equal(snap2.spectating, true);
    w.close();
  } finally {
    a.close(); b.close();
  }
});
