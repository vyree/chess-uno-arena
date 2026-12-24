'use strict';
// Tournament Fase 1 (Sensei 2026-11-21): referee rooms — create +
// list + referee role (all UNO hands visible) + ref_kick per game +
// ref_destroy + leader_kick / mode locks in tournament rooms.
//
// Validators: create_tournament_room forwards EVERY field per game
// (the 2026-11-21 unlimited lesson: a dropped field silently
// disables a feature); bad game/title/settings are rejected.
// Rooms: createTournament shape, the member cap excludes the
// referee, list() hides tournaments, listTournaments shows them.
// Coins (unit): a kicked (surrendered) player earns 0 in a game
// that passes the validator; the winner is paid normally.
// Live WS (ports 3301 auth + 3302 guest): create/list, the game
// starts with only players Ready (the referee never Readies),
// referee-vs-player-vs-Ngintip hand visibility, kick per game
// (UNO cards back to deck, Ludo pawns emptied, chess opponent
// wins, truth points void), kick guards, mode locks, destroy,
// ref_join (same uid in, other uid out), referee leaves mid-game
// (the game continues), referee survives back-to-lobby.
//
// Verified logins use the same test-only seam as login_gate.test.js:
// FIREBASE_PROJECT_ID + TEST_AUTH_PUBKEY (server.js) + RS256 tokens
// minted here with the matching test keypair.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const { validateMessage } = require('../game/validate');
const { RoomManager } = require('../game/rooms');
const gameover = require('../game/gameover.js');
const accounts = require('../game/accounts.js');
const { createRtdb } = require('../game/rtdb.js');
const uno = require('../game/uno.js');

const PORT = 3301;
const PORT_GUEST = 3302;
const PROJECT = 'arena-test-project';
const AI_TOKEN = 'test-ai-token';
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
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

test('validator: create_tournament_room meneruskan SEMUA field per game', () => {
  const u = v('create_tournament_room', { title: 'Piala UNO', game: 'uno', mode: 'hell', unlimited: true, totalQuestions: 99, explicitMode: true, junk: 1 });
  assert.equal(u.ok, true);
  assert.deepEqual(u.data, { title: 'Piala UNO', game: 'uno', mode: 'hell', unlimited: true, totalQuestions: null, explicitMode: false });
  const l = v('create_tournament_room', { title: 'Ludo Cup', game: 'ludo', mode: 'jahat', unlimited: true });
  assert.equal(l.ok, true);
  assert.deepEqual(l.data, { title: 'Ludo Cup', game: 'ludo', mode: 'jahat', unlimited: false, totalQuestions: null, explicitMode: false });
  const t = v('create_tournament_room', { title: 'Truth Night', game: 'truth', totalQuestions: 12, explicitMode: true, mode: 'hell' });
  assert.equal(t.ok, true);
  assert.deepEqual(t.data, { title: 'Truth Night', game: 'truth', mode: 'normal', unlimited: false, totalQuestions: 12, explicitMode: true });
  const c = v('create_tournament_room', { title: 'Catur Cup', game: 'chess', mode: 'hell', unlimited: true });
  assert.equal(c.ok, true);
  assert.deepEqual(c.data, { title: 'Catur Cup', game: 'chess', mode: 'normal', unlimited: false, totalQuestions: null, explicitMode: false });
});

test('validator: create_tournament_room menolak input buruk', () => {
  assert.equal(v('create_tournament_room', { title: 'T', game: 'monopoli' }).ok, false);
  assert.equal(v('create_tournament_room', { title: '', game: 'uno' }).ok, false);
  assert.equal(v('create_tournament_room', { title: '   ', game: 'uno' }).ok, false);
  assert.equal(v('create_tournament_room', { title: 'x'.repeat(41), game: 'uno' }).ok, false);
  assert.equal(v('create_tournament_room', { title: 'T', game: 'truth', totalQuestions: 13 }).ok, false);
  assert.equal(v('create_tournament_room', { title: 'T', game: 'truth', totalQuestions: 7 }).ok, false);
  assert.equal(v('create_tournament_room', { game: 'uno' }).ok, false);
});

test('validator: judul turnamen di-escape + spasi diringkas', () => {
  const r = v('create_tournament_room', { title: '  Piala   <b>Arona</b>  ', game: 'uno' });
  assert.equal(r.ok, true);
  assert.equal(r.data.title, 'Piala &lt;b&gt;Arona&lt;/b&gt;');
});

test('validator: pesan wasit lain tervalidasi', () => {
  assert.equal(v('ref_kick', { playerId: 'abc' }).ok, true);
  assert.equal(v('ref_kick', {}).ok, false);
  assert.equal(v('ref_kick', { playerId: 'x'.repeat(65) }).ok, false);
  assert.equal(v('ref_join', { code: 'ABCDEF' }).ok, true);
  assert.equal(v('ref_join', { code: 'ABC12' }).ok, false);
  assert.equal(v('ref_destroy', {}).ok, true);
  assert.equal(v('list_tournament_rooms', {}).ok, true);
});

// ---------- rooms (no server) ----------

function fakePlayer(id, uid) {
  return { id, nickname: id, baseNickname: id, uid: uid || null, socket: null, roomCode: null };
}

test('rooms: createTournament — wasit jadi penonton, bukan pemain', () => {
  const rooms = new RoomManager();
  const ref = fakePlayer('ref-1', 'uid-ref-1');
  const r = rooms.createTournament('uno', ref, { title: 'Piala UNO' });
  assert.equal(r.ok, true);
  const room = r.room;
  assert.equal(room.isTournament, true);
  assert.equal(room.title, 'Piala UNO');
  assert.equal(room.refereeId, 'uid-ref-1');
  assert.equal(room.game, 'uno');
  assert.equal(room.status, 'lobby');
  assert.equal(room.players.length, 0);
  assert.equal(room.spectators.length, 1);
  assert.equal(room.spectators[0].id, 'ref-1');
  assert.equal(room.spectators[0].watchVia, 'referee');
  assert.equal(room.spectators[0].seat, -1);
  assert.equal(room.spectators[0].inSession, false);
  assert.equal(room.leaderId, null); // a referee is never the leader
  assert.equal(rooms.createTournament('monopoli', ref, {}).ok, false);
});

test('rooms: cap anggota TIDAK menghitung wasit (8 pemain + wasit muat)', () => {
  const rooms = new RoomManager();
  const ref = fakePlayer('ref-1', 'uid-ref-1');
  const room = rooms.createTournament('uno', ref, { title: 'Penuh' }).room;
  for (let i = 0; i < 8; i++) {
    const added = rooms.addPlayer(room, fakePlayer('p' + i, 'uid-p' + i));
    assert.equal(added.ok, true, `pemain ${i} harus muat`);
  }
  assert.equal(rooms.addPlayer(room, fakePlayer('p8', 'uid-p8')).ok, false);
});

test('rooms: list() menyembunyikan turnamen; listTournaments menampilkannya', () => {
  const rooms = new RoomManager();
  rooms.provisionPool();
  const ref = fakePlayer('ref-1', 'uid-ref-1');
  const room = rooms.createTournament('ludo', ref, { title: 'Ludo Cup' }).room;
  ref.connected = true;
  rooms.addPlayer(room, fakePlayer('p1', 'uid-p1'));
  assert.equal(rooms.list().some((r) => r.code === room.code), false);
  const listed = rooms.listTournaments();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].code, room.code);
  assert.equal(listed[0].title, 'Ludo Cup');
  assert.equal(listed[0].game, 'ludo');
  assert.equal(listed[0].status, 'lobby');
  assert.equal(listed[0].playerCount, 1);
  assert.equal(listed[0].seats, 4);
  assert.equal(listed[0].refereePresent, true);
  assert.equal('refereeId' in listed[0], false); // uid never leaks into the list
});

// ---------- coins (unit: kicked = 0) ----------

function coinPlayer(id, seat, extra) {
  return { id, nickname: id, seat, uid: `uid-${id}`, ...(extra || {}) };
}

test('coins: pemain yang di-kick dapat 0, pemenang dibayar normal (UNO)', async () => {
  const rtdb = createRtdb({});
  for (const id of ['a', 'b', 'c']) {
    const acc = accounts.newAccount('uid-' + id, id, new Date('2026-11-07T05:00:00Z'));
    acc.achievements = { 'first-win': true }; // suppress the +100 first-win bonus: measure the position prize only
    await rtdb.write(accounts.accountPath('uid-' + id), acc);
  }
  const st = uno.newGame(3, { mode: 'normal' });
  st.turnCount = 12; // > 10 (validator UNO)
  st.over = { winner: 0, reason: 'kicked' };
  const room = {
    game: 'uno',
    players: [coinPlayer('a', 0), coinPlayer('b', 1), coinPlayer('c', 2, { surrendered: true, kicked: true })],
    uno: { st, active: [true, true, false], startedAt: Date.now() - 60000 },
  };
  const out = await gameover.awardGameCoins(rtdb, room, st.over);
  const byId = new Map(out.map((a) => [a.player.id, a.earned.coins]));
  assert.equal(byId.get('a'), 200);
  assert.equal(byId.get('b'), 150);
  assert.equal(byId.get('c'), 0);
});

// ---------- live WS ----------

let server = null;
let guestServer = null;
function startServer(port, extraEnv) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID,
      COUNTDOWN_MS: '300', RECONNECT_GRACE_MS: '300', ...extraEnv,
    },
    stdio: 'ignore',
  });
}
async function waitHealthy(port, runId = RUN_ID) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (res.ok && (await res.text()).trim() === `ok ${runId}`) return;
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
    this.closed = false;
    this.playerId = null;
    this.code = null;
    liveClients.add(this);
  }
  async connect(port = PORT) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}`);
    this.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'welcome') this.playerId = m.playerId;
      if (m.type === 'lobby_update') this.code = m.code;
      if (m.type === 'game_state') this.code = m.code;
      this.inbox.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
    this.ws.on('close', () => { this.closed = true; });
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
  // Like waitFor, but ONLY future messages count (an old inbox hit must
  // not satisfy it — used to prove a fresh state arrived after an action).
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
  async helloGuest() {
    this.send('hello', { nickname: this.nickname });
    return this.waitFor((m) => m.type === 'welcome');
  }
  async waitError(match, timeout = 8000) {
    const m = await this.waitFor((x) => x.type === 'error' && (!match || x.message.includes(match)), timeout);
    return m.message;
  }
  async createTournament(data) {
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
  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

test.before(async () => {
  server = startServer(PORT, { FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem, AI_TOKEN });
  guestServer = startServer(PORT_GUEST, {});
  await waitHealthy(PORT);
  await waitHealthy(PORT_GUEST);
});
test.after(() => {
  if (server) server.kill('SIGKILL');
  if (guestServer) guestServer.kill('SIGKILL');
});
test.afterEach(() => {
  for (const c of liveClients) c.close();
  liveClients.clear();
});

// One fresh UNO tournament with `n` players ready + game started.
// Returns { ref, players, code, refState }.
async function startUnoTournament(n, opts) {
  const o = opts || {};
  const ref = new TClient('Wasit');
  await ref.connect();
  await ref.helloUid('uid-ref-' + (++seq), 'Wasit');
  const lobby = await ref.createTournament({
    title: 'Piala UNO ' + seq, game: 'uno', mode: o.mode || 'normal', unlimited: !!o.unlimited,
  });
  const code = lobby.code;
  const players = [];
  for (let i = 0; i < n; i++) {
    const p = new TClient('Pemain');
    await p.connect();
    await p.helloUid('uid-p-' + (++seq), 'Pemain');
    await p.join(code);
    players.push(p);
  }
  for (const p of players) await p.readyIt();
  const refState = await ref.waitGameStart();
  for (const p of players) await p.waitGameStart();
  return { ref, players, code, refState };
}

function seatOf(state, playerId) {
  const p = state.players.find((x) => x.id === playerId);
  return p ? p.seat : null;
}

test('live: buat room turnamen + daftar turnamen (room biasa menyembunyikannya)', async () => {
  const ref = new TClient('Wasit');
  await ref.connect();
  await ref.helloUid('uid-ref-list', 'Wasit');
  const lobby = await ref.createTournament({ title: 'Piala UNO', game: 'uno', mode: 'hell', unlimited: true });
  assert.equal(lobby.isTournament, true);
  assert.equal(lobby.tournamentTitle, 'Piala UNO');
  assert.equal(lobby.game, 'uno');
  assert.equal(lobby.unoMode, 'hell');
  assert.equal(lobby.unoUnlimited, true);
  assert.equal(lobby.refereePresent, true);
  assert.equal(lobby.isReferee, true, 'wasit sendiri membaca flag isReferee di lobby');
  const me = lobby.players.find((p) => p.id === ref.playerId);
  assert.ok(me, 'wasit ada di daftar lobby');
  assert.equal(me.spectating, true);
  assert.equal(me.isReferee, true);
  assert.equal(me.seat, -1);

  ref.send('list_tournament_rooms');
  const tlist = await ref.waitFor((m) => m.type === 'tournament_list');
  const mine = tlist.rooms.find((r) => r.code === lobby.code);
  assert.ok(mine, 'room muncul di daftar turnamen');
  assert.equal(mine.title, 'Piala UNO');
  assert.equal(mine.game, 'uno');
  assert.equal(mine.playerCount, 0);
  assert.equal(mine.refereePresent, true);

  ref.send('list_rooms');
  const rlist = await ref.waitFor((m) => m.type === 'room_list');
  assert.equal(rlist.rooms.some((r) => r.code === lobby.code), false);
});

test('live: game mulai walau wasit tidak pernah Ready', async () => {
  const { ref, players } = await startUnoTournament(2);
  assert.equal(ref.latest('game_state').status, 'playing');
  assert.equal(players[0].latest('game_state').status, 'playing');
  // The referee never sent ready — prove the lobby never waited on them.
  assert.equal(ref.latest('game_state').isTournament, true);
  assert.equal(ref.latest('game_state').tournamentTitle.startsWith('Piala UNO'), true);
  // Fase 3: the self-flag — referee true, player false.
  assert.equal(ref.latest('game_state').isReferee, true);
  assert.equal(players[0].latest('game_state').isReferee, false);
});

test('live: wasit melihat SEMUA tangan UNO; pemain hanya tangannya sendiri', async () => {
  const { ref, players } = await startUnoTournament(3);
  const refState = ref.latest('game_state');
  assert.equal(refState.state.hands.length, 3);
  for (const h of refState.state.hands) {
    assert.ok(Array.isArray(h), 'tangan wasit harus array kartu');
    assert.equal(h.length, 7);
    assert.ok(h.every((c) => c && typeof c.id === 'string'));
  }
  const p0 = players[0].latest('game_state');
  const mySeat = seatOf(p0, players[0].playerId);
  assert.ok(Array.isArray(p0.state.hands[mySeat]));
  assert.equal(p0.state.hands[mySeat].length, 7);
  for (let i = 0; i < 3; i++) {
    if (i !== mySeat) assert.equal(typeof p0.state.hands[i], 'number');
  }
});

test('live: penonton Ngintip biasa TETAP tidak melihat kartu lawan', async () => {
  // Control: a pool UNO room, 2 players, game starts, a spectator watches.
  const a = new TClient('Pemain');
  await a.connect();
  await a.helloUid('uid-ng-a', 'Pemain');
  a.send('list_rooms');
  const list = await a.waitFor((m) => m.type === 'room_list');
  const room = list.rooms.find((r) => r.game === 'uno' && r.status === 'lobby' && r.players.length === 0);
  assert.ok(room, 'tidak ada pool room UNO yang kosong');
  await a.join(room.code);
  const b = new TClient('Pemain');
  await b.connect();
  await b.helloUid('uid-ng-b', 'Pemain');
  await b.join(room.code);
  await a.readyIt();
  await b.readyIt();
  await a.waitGameStart();
  await b.waitGameStart();
  const s = new TClient('Nonton');
  await s.connect();
  await s.helloUid('uid-ng-s', 'Nonton');
  s.send('spectate', { code: room.code });
  const snap = await s.waitFor((m) => m.type === 'game_state');
  assert.equal(snap.spectating, true);
  assert.ok(snap.state.hands.every((h) => typeof h === 'number'), 'penonton hanya melihat jumlah kartu');
});

test('live: ref_kick UNO — kartu kembali ke deck, game lanjut', async () => {
  const { ref, players } = await startUnoTournament(3);
  const before = ref.latest('game_state');
  // Kick a non-turn player so the turn does not move (deterministic:
  // pick whoever is not holding the turn, instead of a fixed seat).
  const victim = players.find((p) => seatOf(before, p.playerId) !== before.state.turn);
  assert.ok(victim, 'ada pemain yang bukan pemegang giliran');
  const victimSeat = seatOf(before, victim.playerId);
  const deckBefore = before.state.deckCount;
  ref.send('ref_kick', { playerId: victim.playerId });
  const left = await victim.waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  assert.ok(left);
  const after = await ref.waitFor((m) => m.type === 'game_state'
    && Array.isArray(m.state.hands[victimSeat]) && m.state.hands[victimSeat].length === 0);
  assert.equal(after.status, 'playing');
  assert.equal(after.state.deckCount, deckBefore + 7);
  const entry = after.players.find((p) => p.id === victim.playerId);
  assert.ok(entry, 'kursi placeholder tetap di roster');
  assert.equal(entry.kicked, true);
  assert.equal(entry.surrendered, true);
  // Kicking the same (already gone) seat again is an error.
  ref.send('ref_kick', { playerId: victim.playerId });
  await ref.waitError('sudah keluar');
});

test('live: ref_kick UNO pemegang giliran — giliran lanjut ke kursi aktif', async () => {
  const { ref, players } = await startUnoTournament(3);
  const before = ref.latest('game_state');
  const turnSeat = before.state.turn;
  const holder = players.find((p) => seatOf(before, p.playerId) === turnSeat);
  assert.ok(holder);
  ref.send('ref_kick', { playerId: holder.playerId });
  await holder.waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  const after = await ref.waitFor((m) => m.type === 'game_state' && m.state.turn !== turnSeat);
  assert.equal(after.status, 'playing');
  assert.notEqual(after.state.turn, turnSeat);
});

test('live: ref_kick UNO sampai 1 pemain — pemain itu menang (alasan kicked)', async () => {
  const { ref, players } = await startUnoTournament(3);
  ref.send('ref_kick', { playerId: players[0].playerId });
  await players[0].waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  await ref.waitFor((m) => m.type === 'game_state'
    && m.players.find((p) => p.id === players[0].playerId).kicked === true);
  ref.send('ref_kick', { playerId: players[1].playerId });
  await players[1].waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  const over = await ref.waitFor((m) => m.type === 'game_over');
  assert.equal(over.result.reason, 'kicked');
  const winner = players[2];
  assert.equal(over.winnerSeat, seatOf(ref.latest('game_state'), winner.playerId));
  const winnerEntry = ref.latest('game_state').players.find((p) => p.id === winner.playerId);
  assert.equal(over.winnerNickname, winnerEntry.nickname);
  assert.ok(over.kickedIds.includes(players[0].playerId));
  assert.ok(over.kickedIds.includes(players[1].playerId));
  assert.ok(over.surrenderedIds.includes(players[0].playerId));
  // Fase 3: the scores entries carry the per-player kicked flag, so
  // the client tags them "di-kick wasit" (not "menyerah"). Scores
  // carry nicknames only (no ids) and the server sanitizes them, so
  // match by flags + winnerNickname (both server-side, consistent).
  assert.equal(over.scores.length, 3, 'pemain yang di-kick tetap tampil di hasil');
  const kickedScores = over.scores.filter((s) => s.kicked);
  assert.equal(kickedScores.length, 2);
  assert.ok(kickedScores.every((s) => s.points === 0 && s.surrendered === true));
  assert.equal(over.scores.find((s) => s.nickname === over.winnerNickname).kicked, false);
  // The winner gets the coins, the kicked get 0 — proven at unit level;
  // here the payload flags are the live proof the marking flowed through.
});

test('live: ref_kick Catur — lawan menang', async () => {
  const ref = new TClient('Wasit');
  await ref.connect();
  await ref.helloUid('uid-ref-chess', 'Wasit');
  const lobby = await ref.createTournament({ title: 'Catur Cup', game: 'chess' });
  const code = lobby.code;
  const a = new TClient('Pemain');
  await a.connect();
  await a.helloUid('uid-chess-a', 'Pemain');
  await a.join(code);
  const b = new TClient('Pemain');
  await b.connect();
  await b.helloUid('uid-chess-b', 'Pemain');
  await b.join(code);
  await a.readyIt();
  await b.readyIt();
  const start = await ref.waitGameStart();
  await a.waitGameStart();
  await b.waitGameStart();
  const bSeat = seatOf(start, b.playerId);
  const aSeat = seatOf(start, a.playerId);
  ref.send('ref_kick', { playerId: b.playerId });
  await b.waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  const over = await ref.waitFor((m) => m.type === 'game_over');
  assert.equal(over.result.reason, 'kicked');
  assert.equal(over.result.leaverId, b.playerId);
  assert.equal(over.result.winnerColor, aSeat === 0 ? 'w' : 'b');
  // Back to lobby: the referee is STILL a spectator (never a player).
  const back = await ref.waitFor((m) => m.type === 'lobby_update' && m.status === 'lobby'
    && m.players.some((p) => p.id === ref.playerId));
  const refEntry = back.players.find((p) => p.id === ref.playerId);
  assert.equal(refEntry.spectating, true);
  assert.equal(refEntry.isReferee, true);
  assert.equal(back.players.some((p) => p.id === b.playerId), false);
});

test('live: ref_kick Ludo — pion dikosongkan, game lanjut; sampai 1 menang', async () => {
  const ref = new TClient('Wasit');
  await ref.connect();
  await ref.helloUid('uid-ref-ludo', 'Wasit');
  const lobby = await ref.createTournament({ title: 'Ludo Cup', game: 'ludo', mode: 'normal' });
  const code = lobby.code;
  const colors = ['red', 'green', 'yellow'];
  const players = [];
  for (let i = 0; i < 3; i++) {
    const p = new TClient('Pemain');
    await p.connect();
    await p.helloUid('uid-ludo-' + i, 'Pemain');
    await p.join(code);
    p.send('set_ludo_color', { color: colors[i] });
    await p.waitFor((m) => m.type === 'lobby_update'
      && m.players.find((x) => x.id === p.playerId).zoneColor === colors[i]);
    players.push(p);
  }
  for (const p of players) await p.readyIt();
  const start = await ref.waitGameStart();
  for (const p of players) await p.waitGameStart();
  // Seats follow color order: red 0, green 1, yellow 2.
  assert.equal(seatOf(start, players[0].playerId), 0);
  assert.equal(seatOf(start, players[2].playerId), 2);
  ref.send('ref_kick', { playerId: players[2].playerId });
  await players[2].waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  const after = await ref.waitFor((m) => m.type === 'game_state'
    && m.state.players[2].active === false);
  assert.equal(after.status, 'playing');
  assert.ok(after.state.players[2].tokens.every((t) => t.progress === -1));
  assert.equal(after.state.players[0].active, true);
  // Kick the second: the last one wins.
  ref.send('ref_kick', { playerId: players[1].playerId });
  await players[1].waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  const over = await ref.waitFor((m) => m.type === 'game_over');
  assert.equal(over.result.reason, 'ludo');
  assert.equal(over.winnerSeat, 0);
  assert.ok(over.kickedIds.includes(players[2].playerId));
  assert.ok(over.kickedIds.includes(players[1].playerId));
});

test('live: ref_kick Truth — poin hangus, keluar rotasi; semua di-kick = tanpa pemenang', async () => {
  const ref = new TClient('Wasit');
  await ref.connect();
  await ref.helloUid('uid-ref-truth', 'Wasit');
  const lobby = await ref.createTournament({ title: 'Truth Cup', game: 'truth', totalQuestions: 8 });
  assert.equal(lobby.truthSettings.totalQuestions, 8);
  const code = lobby.code;
  const a = new TClient('Pemain');
  await a.connect();
  await a.helloUid('uid-truth-a', 'Pemain');
  await a.join(code);
  const b = new TClient('Pemain');
  await b.connect();
  await b.helloUid('uid-truth-b', 'Pemain');
  await b.join(code);
  await a.readyIt();
  await b.readyIt();
  await ref.waitGameStart();
  await a.waitGameStart();
  await b.waitGameStart();
  ref.send('ref_kick', { playerId: a.playerId });
  await a.waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  const after = await ref.waitFor((m) => m.type === 'game_state'
    && !m.players.some((p) => p.id === a.playerId));
  assert.equal(after.status, 'playing');
  const ghost = after.state.players.find((p) => p.id === a.playerId);
  assert.ok(ghost, 'kursi engine tetap ada (ghost auto-pass)');
  assert.equal(ghost.points, 0);
  // Kick the last one: no winner (draw).
  ref.send('ref_kick', { playerId: b.playerId });
  await b.waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  const over = await ref.waitFor((m) => m.type === 'game_over');
  assert.equal(over.result.reason, 'kicked');
  assert.equal(over.awards, null);
});

test('live: penjaga kick — bukan wasit ditolak; kick di lobby jalan', async () => {
  const { ref, players, code } = await startUnoTournament(2);
  // A player may not kick.
  players[0].send('ref_kick', { playerId: players[1].playerId });
  await players[0].waitError('Hanya wasit');
  // A stranger (not in the room) may not kick either.
  const outsider = new TClient('Luar');
  await outsider.connect();
  await outsider.helloUid('uid-outsider', 'Luar');
  outsider.send('ref_kick', { playerId: players[1].playerId });
  await outsider.waitError('tidak di room mana pun');
  // Lobby kick: a fresh room, referee removes a lobby member.
  const ref2 = new TClient('Wasit');
  await ref2.connect();
  await ref2.helloUid('uid-ref-lobbykick', 'Wasit');
  const lobby = await ref2.createTournament({ title: 'Lobby Kick', game: 'uno' });
  const p = new TClient('Pemain');
  await p.connect();
  await p.helloUid('uid-lobbykick-p', 'Pemain');
  await p.join(lobby.code);
  ref2.send('ref_kick', { playerId: p.playerId });
  await p.waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  const after = await ref2.waitFor((m) => m.type === 'lobby_update'
    && !m.players.some((x) => x.id === p.playerId));
  assert.ok(after);
  assert.equal(code !== lobby.code, true);
});

test('live: kunci turnamen — leader_kick / set mode / undang Arona / Ready wasit ditolak', async () => {
  // Locks are asserted in the LOBBY, where these actions normally live
  // (mid-game, ready is already refused for everyone as 'Belum waktunya
  // Ready', so the referee-specific guard only shows in the lobby).
  const ref = new TClient('Wasit');
  await ref.connect();
  await ref.helloUid('uid-ref-locks', 'Wasit');
  const lobby = await ref.createTournament({ title: 'Kunci', game: 'uno' });
  const code = lobby.code;
  const leader = new TClient('Pemain');
  await leader.connect();
  await leader.helloUid('uid-locks-a', 'Pemain');
  await leader.join(code);
  const other = new TClient('Pemain');
  await other.connect();
  await other.helloUid('uid-locks-b', 'Pemain');
  await other.join(code);
  leader.send('leader_kick', { playerId: other.playerId });
  await leader.waitError('hanya wasit yang bisa kick');
  leader.send('set_uno_mode', { mode: 'hell', unlimited: true });
  await leader.waitError('terkunci');
  leader.send('set_bot_fill', { fill: true });
  await leader.waitError('hanya untuk pemain manusia');
  leader.send('invite_arona', {});
  await leader.waitError('hanya untuk pemain manusia');
  // The referee cannot Ready.
  ref.send('ready', { ready: true });
  await ref.waitError('Penonton tidak bisa Ready');
});

test('live: kunci Truth — set aturan ditolak di room turnamen', async () => {
  const ref = new TClient('Wasit');
  await ref.connect();
  await ref.helloUid('uid-ref-tlock', 'Wasit');
  const lobby = await ref.createTournament({ title: 'Truth Lock', game: 'truth', totalQuestions: 10 });
  const p = new TClient('Pemain');
  await p.connect();
  await p.helloUid('uid-tlock-p', 'Pemain');
  await p.join(lobby.code);
  p.send('truth_set_rules', { totalQuestions: 20 });
  await p.waitError('terkunci');
});

test('live: ref_destroy di lobby — semua keluar, room hilang dari daftar', async () => {
  const ref = new TClient('Wasit');
  await ref.connect();
  await ref.helloUid('uid-ref-destroy', 'Wasit');
  const lobby = await ref.createTournament({ title: 'Hancur', game: 'uno' });
  const code = lobby.code;
  const p = new TClient('Pemain');
  await p.connect();
  await p.helloUid('uid-destroy-p', 'Pemain');
  await p.join(code);
  ref.send('ref_destroy', {});
  await p.waitFor((m) => m.type === 'left_room' && m.reason === 'room_destroyed');
  await ref.waitFor((m) => m.type === 'left_room' && m.reason === 'room_destroyed');
  const watcher = new TClient('Lihat');
  await watcher.connect();
  await watcher.helloUid('uid-destroy-w', 'Lihat');
  watcher.send('list_tournament_rooms');
  const tlist = await watcher.waitFor((m) => m.type === 'tournament_list');
  assert.equal(tlist.rooms.some((r) => r.code === code), false);
});

test('live: ref_destroy mid-game ditolak; wasit keluar lalu masuk lagi (ref_join)', async () => {
  const { ref, players, code } = await startUnoTournament(2);
  ref.send('ref_destroy', {});
  await ref.waitError('hanya bisa dihancurkan di lobby');
  // The referee leaves (unspectate) and re-enters with the same uid.
  ref.send('unspectate', {});
  await ref.waitFor((m) => m.type === 'left_room' && m.reason === 'unspectate');
  // A different account cannot take the referee seat.
  const impostor = new TClient('Palsu');
  await impostor.connect();
  await impostor.helloUid('uid-impostor', 'Palsu');
  impostor.send('ref_join', { code });
  await impostor.waitError('Hanya wasit room ini');
  // The real referee re-enters and the powers come back.
  ref.send('ref_join', { code });
  const snap = await ref.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(snap.isTournament, true);
  assert.ok(snap.state.hands.every((h) => Array.isArray(h)), 'wasit kembali melihat semua tangan');
  ref.send('ref_kick', { playerId: players[0].playerId });
  await players[0].waitFor((m) => m.type === 'left_room' && m.reason === 'kicked_by_referee');
  // ref_join on a non-tournament room is rejected.
  const pool = new TClient('Pool');
  await pool.connect();
  await pool.helloUid('uid-pool-join', 'Pool');
  pool.send('list_rooms');
  const list = await pool.waitFor((m) => m.type === 'room_list');
  const poolRoom = list.rooms.find((r) => r.game === 'uno' && r.status === 'lobby');
  assert.ok(poolRoom);
  pool.send('ref_join', { code: poolRoom.code });
  await pool.waitError('bukan room turnamen');
});

test('live: wasit pergi mid-game — game jalan terus (tanpa auto-pause)', async () => {
  const { ref, players } = await startUnoTournament(2);
  ref.send('unspectate', {});
  await ref.waitFor((m) => m.type === 'left_room' && m.reason === 'unspectate');
  // The turn holder plays a card (or draws) — the game must respond
  // with a FRESH state. Read the holder's OWN view: only the holder
  // sees their hand as an array + playable computed for them.
  const state = players[0].latest('game_state');
  const turnSeat = state.state.turn;
  const holder = players.find((p) => seatOf(state, p.playerId) === turnSeat);
  const holderState = holder.latest('game_state');
  const hand = holderState.state.hands[turnSeat];
  const playableIdx = holderState.state.playable.findIndex((x) => x === true);
  if (playableIdx >= 0) {
    const card = hand[playableIdx];
    const data = { cardId: card.id, saidUno: false };
    if (card.kind === 'wild' || card.kind === 'wild4') data.wildColor = 'red';
    holder.send('uno_play', data);
  } else {
    holder.send('uno_draw', {});
  }
  // A draw keeps the turn + turnCount (the holder must pass or play
  // the drawn card), so wait for ANY fresh state, not a turn change.
  const after = await holder.waitNext((m) => m.type === 'game_state');
  assert.equal(after.status, 'playing');
});

test('live: buat turnamen butuh login (mode tamu ditolak)', async () => {
  const g = new TClient('Tamu');
  await g.connect(PORT_GUEST);
  await g.helloGuest();
  g.send('create_tournament_room', { title: 'Tamu Cup', game: 'uno' });
  await g.waitError('Login dengan Google dulu');
});
