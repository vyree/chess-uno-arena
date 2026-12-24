'use strict';
// Tournament Fase 2 (Sensei 2026-11-21, keputusan no. 1): referee
// pause — freeze every game clock for at most 5 minutes, then
// auto-resume. Moves are rejected while paused; chat, kick, resume
// and leaving still work.
//
// Two servers: A (port 3303, PAUSE_MAX_MS 6000, TRUTH_SPIN_MS 4000,
// LUDO_AFK_MS 3000) for the manual pause/resume tests; B (port 3304,
// PAUSE_MAX_MS 1200) for the auto-resume test. The turn timer is
// 60s with no env override, so the freeze is proven by deadline
// arithmetic (remaining time preserved across the pause), not by
// waiting for a timeout.
//
// NOT covered live here (see the caveats in the Fase 2 report):
// the UNO negate/gift window freeze — opening a window live needs a
// rigged deal the WS API cannot arrange. The window freeze reuses
// the same arm/expire functions the normal flow uses (covered by the
// existing Misi 10 tests), and its remaining-time math is identical
// to the turn-timer math proven below.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const { validateMessage } = require('../game/validate');

const PORT_A = 3303;
const PORT_B = 3304;
const PROJECT = 'arena-test-project';
const AI_TOKEN = 'test-ai-token';
const RUN_ID = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeToken(sub, key, name) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: 'testkid', typ: 'JWT' };
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT, sub, iat: now, exp: now + 3600,
  };
  if (name) payload.name = name;
  const body = `${b64(header)}.${b64(payload)}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(body), key || privateKey).toString('base64url');
  return `${body}.${sig}`;
}

// ---------- validators (no server) ----------

const v = (type, data) => validateMessage(JSON.stringify({ type, data }));

test('validator: ref_pause / ref_resume tidak butuh payload', () => {
  for (const r of [v('ref_pause', {}), v('ref_resume', {}), v('ref_pause', { junk: 1 })]) {
    assert.equal(r.ok, true);
    assert.deepEqual(r.data, {});
  }
});

// ---------- live WS ----------

let serverA = null;
let serverB = null;
function startServer(port, extraEnv) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID,
      COUNTDOWN_MS: '300', RECONNECT_GRACE_MS: '300',
      FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem, AI_TOKEN,
      ...extraEnv,
    },
    stdio: 'ignore',
  });
}
async function waitHealthy(port) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (res.ok && (await res.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error(`server tidak sehat di port ${port}`);
}

let seq = 0;
const liveClients = new Set();
class TClient {
  constructor(nickname) {
    this.nickname = (nickname || 'Pemain') + (++seq);
    this.inbox = [];
    this.waiters = [];
    this.playerId = null;
    this.code = null;
    liveClients.add(this);
  }
  async connect(port = PORT_A) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}`);
    this.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'welcome') this.playerId = m.playerId;
      if (m.type === 'lobby_update') this.code = m.code;
      if (m.type === 'game_state') this.code = m.code;
      this.inbox.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    return this;
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  waitFor(fn, timeout = 8000) {
    const hit = this.inbox.find(fn);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout menunggu pesan: ' + fn.toString().slice(0, 120))), timeout);
      this.waiters.push((m) => {
        if (fn(m)) { clearTimeout(timer); resolve(m); return true; }
        return false;
      });
    });
  }
  waitNext(fn, timeout = 8000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout menunggu pesan baru: ' + fn.toString().slice(0, 120))), timeout);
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
  async helloUid(uid, name) {
    this.send('hello', { nickname: this.nickname, idToken: makeToken(uid, undefined, name || this.nickname) });
    return this.waitFor((m) => m.type === 'welcome');
  }
  async waitError(match, timeout = 8000) {
    const m = await this.waitFor((x) => x.type === 'error' && (!match || x.message.includes(match)), timeout);
    return m.message;
  }
  async createTournament(data, port) {
    this.send('create_tournament_room', data);
    const lobby = await this.waitFor((m) => m.type === 'lobby_update' && m.isTournament === true);
    this.code = lobby.code;
    return lobby;
  }
  async join(code) {
    this.send('join_room', { code });
    const lobby = await this.waitFor((m) => m.type === 'lobby_update' && m.code === code);
    this.code = code;
    return lobby;
  }
  async readyIt() {
    this.send('ready', { ready: true });
    await this.waitFor((m) => m.type === 'lobby_update' && m.ready && m.ready.includes(this.playerId));
  }
  async waitGameStart() {
    return this.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  }
  async pauseIt() {
    this.send('ref_pause', {});
    return this.waitFor((m) => m.type === 'game_state' && m.paused === true);
  }
  async resumeIt() {
    this.send('ref_resume', {});
    return this.waitNext((m) => m.type === 'game_state' && m.paused === false);
  }
  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

test.before(async () => {
  serverA = startServer(PORT_A, { PAUSE_MAX_MS: '6000', TRUTH_SPIN_MS: '4000', LUDO_AFK_MS: '3000' });
  serverB = startServer(PORT_B, { PAUSE_MAX_MS: '1200' });
  await waitHealthy(PORT_A);
  await waitHealthy(PORT_B);
});
test.after(() => {
  if (serverA) serverA.kill('SIGKILL');
  if (serverB) serverB.kill('SIGKILL');
});
test.afterEach(() => {
  for (const c of liveClients) c.close();
  liveClients.clear();
});

async function startUnoTournament(n, port = PORT_A) {
  const ref = new TClient('Wasit');
  await ref.connect(port);
  await ref.helloUid('uid-ref-' + (++seq), 'Wasit');
  const lobby = await ref.createTournament({ title: 'Piala UNO ' + seq, game: 'uno' });
  const code = lobby.code;
  const players = [];
  for (let i = 0; i < n; i++) {
    const p = new TClient('Pemain');
    await p.connect(port);
    await p.helloUid('uid-p-' + (++seq), 'Pemain');
    await p.join(code);
    players.push(p);
  }
  for (const p of players) await p.readyIt();
  await ref.waitGameStart();
  for (const p of players) await p.waitGameStart();
  return { ref, players, code };
}

function seatOf(state, playerId) {
  const p = state.players.find((x) => x.id === playerId);
  return p ? p.seat : null;
}

test('live: pause membekukan turn timer — sisa waktu utuh setelah resume', async () => {
  const { ref, players } = await startUnoTournament(2);
  const before = ref.latest('game_state');
  assert.ok(before.deadline, 'game jalan punya deadline');
  const tPause = Date.now();
  const remainingBefore = before.deadline - tPause;
  assert.ok(remainingBefore > 30000, 'deadline 60 dtk masih jauh');
  const paused = await ref.pauseIt();
  assert.equal(paused.paused, true);
  assert.equal(paused.deadline, null); // timer dicabut selama jeda
  // pauseEndsAt = awal jeda + cap 6000 (dibaca ~segera setelah jeda).
  const toCap = paused.pauseEndsAt - Date.now();
  assert.ok(toCap > 4000 && toCap <= 6000, `sisa cap ${toCap}ms harus di (4000, 6000]`);
  await sleep(1200); // time passes, but the frozen clock must not
  const tResume = Date.now();
  const resumed = await ref.resumeIt();
  assert.equal(resumed.paused, false);
  assert.equal(resumed.pauseEndsAt, null);
  assert.ok(resumed.deadline, 'timer jalan lagi setelah resume');
  // Remaining after resume ~= remaining at pause (tolerance 800ms
  // for scheduling jitter; the 1200ms pause must NOT be eaten).
  const remainingAfter = resumed.deadline - tResume;
  assert.ok(Math.abs(remainingAfter - remainingBefore) < 800,
    `sisa ${remainingAfter}ms harus ~= ${remainingBefore}ms (jeda 1200ms tidak boleh termakan)`);
  // And the game still answers moves after the resume.
  const holder = players.find((p) => seatOf(resumed, p.playerId) === resumed.state.turn);
  holder.send('uno_draw', {});
  const after = await holder.waitNext((m) => m.type === 'game_state');
  assert.equal(after.status, 'playing');
});

test('live: langkah ditolak saat pause; chat + kick tetap jalan', async () => {
  const { ref, players } = await startUnoTournament(3);
  await ref.pauseIt();
  const holder = players.find((p) => seatOf(ref.latest('game_state'), p.playerId) === ref.latest('game_state').state.turn);
  holder.send('uno_draw', {});
  await holder.waitError('dijeda');
  holder.send('uno_play', { cardId: 'nope', saidUno: false });
  await holder.waitError('dijeda');
  // Chat still flows while paused.
  players[0].send('chat', { text: 'jeda dulu ya' });
  const chat = await players[1].waitFor((m) => m.type === 'chat' && m.text === 'jeda dulu ya');
  assert.ok(chat);
  // The referee can still kick during a pause — and the game stays paused.
  ref.send('ref_kick', { playerId: players[2].playerId });
  await players[2].waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  const still = await ref.waitFor((m) => m.type === 'game_state'
    && m.players.find((p) => p.id === players[2].playerId).kicked === true);
  assert.equal(still.paused, true);
  assert.equal(still.status, 'playing');
  await ref.resumeIt();
});

test('live: langkah Catur + Ludo ditolak saat pause', async () => {
  // Chess: any chess_move hits the pause guard before the engine.
  const ref = new TClient('Wasit');
  await ref.connect();
  await ref.helloUid('uid-ref-chess-p', 'Wasit');
  const lobby = await ref.createTournament({ title: 'Catur Jeda', game: 'chess' });
  const code = lobby.code;
  const a = new TClient('Pemain');
  await a.connect();
  await a.helloUid('uid-chess-p-a', 'Pemain');
  await a.join(code);
  const b = new TClient('Pemain');
  await b.connect();
  await b.helloUid('uid-chess-p-b', 'Pemain');
  await b.join(code);
  await a.readyIt();
  await b.readyIt();
  await ref.waitGameStart();
  await ref.pauseIt();
  a.send('chess_move', { from: 'e2', to: 'e4' });
  await a.waitError('dijeda');
  await ref.resumeIt();
  // Ludo: ludo_roll hits the same guard.
  const ref2 = new TClient('Wasit');
  await ref2.connect();
  await ref2.helloUid('uid-ref-ludo-p', 'Wasit');
  const lobby2 = await ref2.createTournament({ title: 'Ludo Jeda', game: 'ludo' });
  const code2 = lobby2.code;
  const colors = ['red', 'green'];
  const players = [];
  for (let i = 0; i < 2; i++) {
    const p = new TClient('Pemain');
    await p.connect();
    await p.helloUid('uid-ludo-p-' + i, 'Pemain');
    await p.join(code2);
    p.send('set_ludo_color', { color: colors[i] });
    await p.waitFor((m) => m.type === 'lobby_update'
      && m.players.find((x) => x.id === p.playerId).zoneColor === colors[i]);
    players.push(p);
  }
  for (const p of players) await p.readyIt();
  await ref2.waitGameStart();
  await ref2.pauseIt();
  players[0].send('ludo_roll', {});
  await players[0].waitError('dijeda');
  await ref2.resumeIt();
});

test('live: timer stage Truth membeku + lanjut (spin 4 dtk)', async () => {
  const ref = new TClient('Wasit');
  await ref.connect();
  await ref.helloUid('uid-ref-truth-p', 'Wasit');
  const lobby = await ref.createTournament({ title: 'Truth Jeda', game: 'truth', totalQuestions: 8 });
  const code = lobby.code;
  const a = new TClient('Pemain');
  await a.connect();
  await a.helloUid('uid-truth-p-a', 'Pemain');
  await a.join(code);
  const b = new TClient('Pemain');
  await b.connect();
  await b.helloUid('uid-truth-p-b', 'Pemain');
  await b.join(code);
  await a.readyIt();
  await b.readyIt();
  const start = await ref.waitGameStart();
  assert.equal(start.truthStage, 'spin');
  await sleep(500); // ~3.5s of the 4s spin remain
  await ref.pauseIt();
  // The spin would have fired 3.5s after the pause if it were not
  // frozen — wait past that moment and the stage must still be spin.
  await sleep(4500);
  const still = ref.latest('game_state');
  assert.equal(still.truthStage, 'spin');
  assert.equal(still.paused, true);
  await ref.resumeIt();
  // The frozen ~3.5s runs out and the stage advances to ask.
  const ask = await ref.waitFor((m) => m.type === 'game_state' && m.truthStage === 'ask', 8000);
  assert.ok(ask);
});

test('live: AFK Ludo membeku saat pause, jalan lagi setelah resume', async () => {
  const ref = new TClient('Wasit');
  await ref.connect();
  await ref.helloUid('uid-ref-afk', 'Wasit');
  const lobby = await ref.createTournament({ title: 'Ludo AFK', game: 'ludo' });
  const code = lobby.code;
  const colors = ['red', 'green'];
  const players = [];
  for (let i = 0; i < 2; i++) {
    const p = new TClient('Pemain');
    await p.connect();
    await p.helloUid('uid-afk-' + i, 'Pemain');
    await p.join(code);
    p.send('set_ludo_color', { color: colors[i] });
    await p.waitFor((m) => m.type === 'lobby_update'
      && m.players.find((x) => x.id === p.playerId).zoneColor === colors[i]);
    players.push(p);
  }
  for (const p of players) await p.readyIt();
  const start = await ref.waitGameStart();
  const holderSeat = start.state.turn;
  const holder = players.find((p) => seatOf(start, p.playerId) === holderSeat);
  await ref.pauseIt();
  // AFK (3s) would have fired during this wait if it were not frozen.
  await sleep(4000);
  const still = ref.latest('game_state');
  const entry = still.players.find((p) => p.id === holder.playerId);
  assert.equal(entry.takenOver, false);
  await ref.resumeIt();
  // Fresh 3s AFK after the resume — the idle holder is taken over.
  const taken = await ref.waitFor((m) => m.type === 'game_state'
    && m.players.find((p) => p.id === holder.playerId).takenOver === true, 8000);
  assert.ok(taken);
});

test('live: penjaga pause — bukan wasit, di lobby, dobel, resume tanpa jeda', async () => {
  const { ref, players } = await startUnoTournament(2);
  // A player may not pause.
  players[0].send('ref_pause', {});
  await players[0].waitError('Hanya wasit');
  // Resume without a pause is an error.
  ref.send('ref_resume', {});
  await ref.waitError('tidak sedang dijeda');
  // Double pause is an error.
  await ref.pauseIt();
  ref.send('ref_pause', {});
  await ref.waitError('sudah dijeda');
  await ref.resumeIt();
  // Pause in the lobby is an error (fresh room, no game running).
  const ref2 = new TClient('Wasit');
  await ref2.connect();
  await ref2.helloUid('uid-ref-lobbyp', 'Wasit');
  await ref2.createTournament({ title: 'Lobby Jeda', game: 'uno' });
  ref2.send('ref_pause', {});
  await ref2.waitError('tidak sedang berjalan');
});

test('live: game berakhir saat pause — match berikutnya mulai tanpa jeda', async () => {
  const { ref, players } = await startUnoTournament(2);
  await ref.pauseIt();
  // Kick one player during the pause: the game ends (1 left).
  ref.send('ref_kick', { playerId: players[0].playerId });
  await players[0].waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  const over = await ref.waitFor((m) => m.type === 'game_over');
  assert.equal(over.result.reason, 'kicked');
  // Back in the lobby, the pause is gone (a pause attempt fails as
  // "not playing", not as "already paused").
  const back = await ref.waitFor((m) => m.type === 'lobby_update' && m.status === 'lobby');
  assert.ok(back);
  ref.send('ref_pause', {});
  await ref.waitError('tidak sedang berjalan');
  // A new match in the same room starts unpaused.
  const newcomer = new TClient('Pemain');
  await newcomer.connect();
  await newcomer.helloUid('uid-newcomer', 'Pemain');
  await newcomer.join(back.code);
  await players[1].readyIt();
  await newcomer.readyIt();
  // waitNext, not waitFor: the inbox still holds the FIRST match's
  // game_state — only a fresh state proves the new match is unpaused.
  const start = await ref.waitNext((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(start.paused, false);
  assert.equal(start.pauseEndsAt, null);
});

test('live: auto-resume saat cap habis (server B, cap 1200ms)', async () => {
  const { ref, players } = await startUnoTournament(2, PORT_B);
  await ref.pauseIt();
  // Nobody resumes by hand — the cap fires and the game continues.
  // waitNext, not waitFor: the inbox holds the game-start state
  // (paused=false), which would satisfy the predicate vacuously.
  const resumed = await ref.waitNext((m) => m.type === 'game_state' && m.paused === false, 6000);
  assert.ok(resumed);
  const notice = await ref.waitFor((m) => m.type === 'chat' && m.text.includes('Waktu jeda habis'));
  assert.ok(notice);
  // A move works after the auto-resume.
  const holder = players.find((p) => seatOf(resumed, p.playerId) === resumed.state.turn);
  holder.send('uno_draw', {});
  const after = await holder.waitNext((m) => m.type === 'game_state');
  assert.equal(after.status, 'playing');
});
