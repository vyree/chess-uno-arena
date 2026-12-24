'use strict';
// Turnamen v2 Fase 1 (Sensei 2026-11-25): pendaftaran + pencatatan
// hasil + arsip.
//
// Validators: create_tournament_v2 forwards EVERY field per game
// (the 2026-11-21 unlimited lesson: a dropped field silently
// disables a feature); bad game/slot/duration/title are rejected;
// the six id-only messages reject RTDB path characters.
// Rooms: createTournament forwards tournamentId; v2MatchRecorded
// defaults false.
// Module (stub rtdb): create -> register (peserta + waitlist) ->
// cancel + promosi FIFO -> close -> start validation ->
// recordMatchResult per game (UNO ranking, Ludo ranking, Truth
// scores, chess winner + chess draw) -> finalize (standings +
// index + history + cap 50) -> boot-cancel.
// Live WS (port 3321): full chess flow — create, register, close,
// start, join guard (waitlisted player refused), Ready, game,
// chess_resign -> game_over -> archive + history, uid never leaks
// into any v2 message.
//
// Verified logins use the same test-only seam as
// tournament.test.js: FIREBASE_PROJECT_ID + TEST_AUTH_PUBKEY
// (server.js) + RS256 tokens minted here with the matching test
// keypair.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const { validateMessage } = require('../game/validate');
const { RoomManager } = require('../game/rooms');
const tournaments = require('../game/tournaments.js');
const { createRtdb } = require('../game/rtdb.js');

const PORT = 3321;
const PROJECT = 'arena-test-project';
const AI_TOKEN = 'test-ai-token';
const RUN_ID = 'v2t' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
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

test('validator: create_tournament_v2 meneruskan SEMUA field per game', () => {
  const u = v('create_tournament_v2', { title: 'Piala UNO', game: 'uno', mode: 'hell', unlimited: true, totalQuestions: 99, explicitMode: true, maxSlots: 8, registrationMinutes: 60, junk: 1 });
  assert.equal(u.ok, true);
  assert.deepEqual(u.data, { title: 'Piala UNO', game: 'uno', mode: 'hell', unlimited: true, totalQuestions: null, explicitMode: false, maxSlots: 8, registrationMinutes: 60 });
  const l = v('create_tournament_v2', { title: 'Ludo Cup', game: 'ludo', mode: 'jahat', unlimited: true, maxSlots: 4, registrationMinutes: null });
  assert.equal(l.ok, true);
  assert.deepEqual(l.data, { title: 'Ludo Cup', game: 'ludo', mode: 'jahat', unlimited: false, totalQuestions: null, explicitMode: false, maxSlots: 4, registrationMinutes: null });
  const t = v('create_tournament_v2', { title: 'Truth Night', game: 'truth', totalQuestions: 12, explicitMode: true, mode: 'hell', maxSlots: 2, registrationMinutes: 1440 });
  assert.equal(t.ok, true);
  assert.deepEqual(t.data, { title: 'Truth Night', game: 'truth', mode: 'normal', unlimited: false, totalQuestions: 12, explicitMode: true, maxSlots: 2, registrationMinutes: 1440 });
  const c = v('create_tournament_v2', { title: 'Catur Cup', game: 'chess', mode: 'hell', unlimited: true, maxSlots: 2 });
  assert.equal(c.ok, true);
  assert.deepEqual(c.data, { title: 'Catur Cup', game: 'chess', mode: 'normal', unlimited: false, totalQuestions: null, explicitMode: false, maxSlots: 2, registrationMinutes: null });
});

test('validator: create_tournament_v2 menolak input buruk', () => {
  assert.equal(v('create_tournament_v2', { title: 'T', game: 'monopoli', maxSlots: 2 }).ok, false);
  assert.equal(v('create_tournament_v2', { title: '', game: 'uno', maxSlots: 2 }).ok, false);
  assert.equal(v('create_tournament_v2', { title: '   ', game: 'uno', maxSlots: 2 }).ok, false);
  assert.equal(v('create_tournament_v2', { title: 'x'.repeat(41), game: 'uno', maxSlots: 2 }).ok, false);
  assert.equal(v('create_tournament_v2', { title: 'T', game: 'uno' }).ok, false); // maxSlots wajib
  assert.equal(v('create_tournament_v2', { title: 'T', game: 'chess', maxSlots: 4 }).ok, false); // chess hanya [2]
  assert.equal(v('create_tournament_v2', { title: 'T', game: 'ludo', maxSlots: 8 }).ok, false); // ludo [2,4]
  assert.equal(v('create_tournament_v2', { title: 'T', game: 'uno', maxSlots: 16 }).ok, false); // uno [2,4,8]
  assert.equal(v('create_tournament_v2', { title: 'T', game: 'uno', maxSlots: 2, registrationMinutes: 45 }).ok, false);
  assert.equal(v('create_tournament_v2', { title: 'T', game: 'uno', maxSlots: 2, registrationMinutes: 0 }).ok, false);
  assert.equal(v('create_tournament_v2', { title: 'T', game: 'truth', maxSlots: 2, totalQuestions: 13 }).ok, false);
  assert.equal(v('create_tournament_v2', { title: 'T', game: 'truth', maxSlots: 2, totalQuestions: 7 }).ok, false);
  assert.equal(v('create_tournament_v2', { title: 'T', game: 'uno', maxSlots: 2, registrationMinutes: 30 }).ok, true);
  assert.equal(v('create_tournament_v2', { title: 'T', game: 'uno', maxSlots: 2, registrationMinutes: 720 }).ok, true);
});

test('validator: judul turnamen v2 di-escape + spasi diringkas', () => {
  const r = v('create_tournament_v2', { title: '  Piala   <b>Arona</b>  ', game: 'uno', maxSlots: 2 });
  assert.equal(r.ok, true);
  assert.equal(r.data.title, 'Piala &lt;b&gt;Arona&lt;/b&gt;');
});

test('validator: pesan id-only meneruskan tournamentId + menolak karakter path RTDB', () => {
  for (const type of ['get_tournament_v2', 'register_tournament', 'cancel_registration', 'close_tournament_registration', 'start_tournament_v2', 'cancel_tournament_v2']) {
    const ok = v(type, { tournamentId: 'tAbc123-_x' });
    assert.equal(ok.ok, true, type);
    assert.deepEqual(ok.data, { tournamentId: 'tAbc123-_x' });
    assert.equal(v(type, {}).ok, false, type);
    for (const bad of ['a/b', 'a.b', 'a#b', 'a$b', 'a[b', 'a]b', 'x'.repeat(65), 123, null]) {
      assert.equal(v(type, { tournamentId: bad }).ok, false, `${type} ${bad}`);
    }
  }
  assert.equal(v('list_tournaments_v2', {}).ok, true);
  assert.equal(v('list_tournament_archive', {}).ok, true);
  assert.equal(v('my_tournament_history', {}).ok, true);
});

// ---------- rooms (no server) ----------

function fakePlayer(id, uid) {
  return { id, nickname: id, baseNickname: id, uid: uid || null, socket: null, roomCode: null };
}

test('rooms: createTournament meneruskan tournamentId; v2MatchRecorded default false', () => {
  const rooms = new RoomManager();
  const ref = fakePlayer('ref-1', 'uid-ref-1');
  const r = rooms.createTournament('chess', ref, { title: 'Piala', tournamentId: 't123' });
  assert.equal(r.ok, true);
  assert.equal(r.room.tournamentId, 't123');
  assert.equal(r.room.v2MatchRecorded, false);
  assert.equal(r.room.isTournament, true);
  const plain = rooms.createTournament('uno', fakePlayer('ref-2', 'uid-ref-2'), { title: 'V1' });
  assert.equal(plain.room.tournamentId, null); // v1 rooms unaffected
  assert.equal(plain.room.v2MatchRecorded, false);
});

// ---------- module (stub rtdb, no server) ----------

async function makeTournament(rtdb, opts) {
  const o = opts || {};
  const r = await tournaments.createTournament(rtdb, {
    hostUid: o.hostUid || 'uid-host', hostNickname: o.hostNickname || 'Wasit',
    title: o.title || 'Piala Tes', game: o.game || 'chess', mode: o.mode || 'normal',
    unlimited: !!o.unlimited, totalQuestions: o.totalQuestions || null,
    explicitMode: !!o.explicitMode, maxSlots: o.maxSlots || 2,
    registrationMinutes: o.registrationMinutes === undefined ? null : o.registrationMinutes,
  }, o.now || 1000000);
  assert.equal(r.ok, true, r.error || '');
  return r.record;
}

async function startedTournament(rtdb, game, players, now) {
  const rec = await makeTournament(rtdb, { game, maxSlots: players.length, now });
  for (let i = 0; i < players.length; i++) {
    const reg = await tournaments.register(rtdb, rec.id, players[i].uid, players[i].nickname, now + (i + 1) * 1000);
    assert.equal(reg.ok, true, reg.error || '');
    assert.equal(reg.status, 'terdaftar');
  }
  const s = await tournaments.start(rtdb, rec.id, 'uid-host', 'ABCDEF', now + 9000);
  assert.equal(s.ok, true, s.error || '');
  return s.record;
}

// Fake room + engine state shaped like the real server's (gameMetrics
// reads startedAt + the per-game turn counter from it).
function fakeRoom(game, players) {
  return {
    game, code: 'ABCDEF', tournamentId: null,
    players: players.map((p, i) => ({ id: 'p' + i, nickname: p.nickname, uid: p.uid, seat: i, connected: true, socket: null })),
    chess: game === 'chess' ? { startedAt: 100000, history: ['s', 'e2e4', 'e7e5'] } : null,
    uno: game === 'uno' ? { startedAt: 100000, st: { turnCount: 15 } } : null,
    ludo: game === 'ludo' ? { startedAt: 100000, rolls: 45 } : null,
    truth: game === 'truth' ? { startedAt: 100000, st: { turnNumber: 9 } } : null,
  };
}

test('modul: create -> register (peserta + waitlist) -> cancel + promosi FIFO -> close', async () => {
  const rtdb = createRtdb({});
  const rec = await makeTournament(rtdb, { game: 'uno', maxSlots: 2, now: 1000000 });
  assert.equal(rec.meta.status, 'pendaftaran');
  assert.equal(rec.meta.format, 'single');
  const idx = await rtdb.read('tournamentIndex');
  assert.equal(idx[rec.id].status, 'pendaftaran');
  assert.equal(idx[rec.id].registeredCount, 0);
  // Host cannot register in their own tournament.
  assert.equal((await tournaments.register(rtdb, rec.id, 'uid-host', 'Wasit', 1001000)).ok, false);
  const r1 = await tournaments.register(rtdb, rec.id, 'uid-a', 'Ana', 1001000);
  assert.equal(r1.ok, true);
  assert.equal(r1.status, 'terdaftar');
  const r2 = await tournaments.register(rtdb, rec.id, 'uid-b', 'Budi', 1002000);
  assert.equal(r2.status, 'terdaftar');
  // Full roster -> waitlist (FIFO order: c then d).
  const r3 = await tournaments.register(rtdb, rec.id, 'uid-c', 'Cici', 1003000);
  assert.equal(r3.status, 'waitlist');
  const r4 = await tournaments.register(rtdb, rec.id, 'uid-d', 'Dedi', 1004000);
  assert.equal(r4.status, 'waitlist');
  // Duplicate register rejected.
  assert.equal((await tournaments.register(rtdb, rec.id, 'uid-a', 'Ana', 1005000)).ok, false);
  // Waitlist cancel: just removed, no promotion.
  const cx = await tournaments.cancelRegistration(rtdb, rec.id, 'uid-d', 1005000);
  assert.equal(cx.ok, true);
  assert.equal(cx.promotedUid, null);
  // Registered cancel: FIFO top (c) promoted.
  const cx2 = await tournaments.cancelRegistration(rtdb, rec.id, 'uid-a', 1006000);
  assert.equal(cx2.ok, true);
  assert.equal(cx2.promotedUid, 'uid-c');
  const after = await tournaments.loadTournament(rtdb, rec.id);
  assert.equal(after.registrants['uid-c'].status, 'terdaftar');
  assert.equal(after.registrants['uid-c'].promotedAt, 1006000);
  assert.equal(after.registrants['uid-a'].status, 'batal');
  assert.equal(tournaments.registeredCount(after), 2);
  // Close: non-host rejected, host ok.
  assert.equal((await tournaments.closeRegistration(rtdb, rec.id, 'uid-b', 1007000)).ok, false);
  const cl = await tournaments.closeRegistration(rtdb, rec.id, 'uid-host', 1007000);
  assert.equal(cl.ok, true);
  assert.equal(cl.record.meta.registrationClosed, true);
  assert.equal((await tournaments.register(rtdb, rec.id, 'uid-e', 'Eka', 1008000)).ok, false);
  // Cancel registration of someone never registered.
  assert.equal((await tournaments.cancelRegistration(rtdb, rec.id, 'uid-z', 1009000)).ok, false);
});

test('modul: deadline pendaftaran dicek malas saat daftar', async () => {
  const rtdb = createRtdb({});
  const rec = await makeTournament(rtdb, { game: 'chess', maxSlots: 2, registrationMinutes: 30, now: 2000000 });
  assert.equal(rec.meta.registrationClosesAt, 2000000 + 30 * 60000);
  const ok = await tournaments.register(rtdb, rec.id, 'uid-a', 'Ana', 2000000 + 29 * 60000);
  assert.equal(ok.ok, true);
  const late = await tournaments.register(rtdb, rec.id, 'uid-b', 'Budi', 2000000 + 31 * 60000);
  assert.equal(late.ok, false);
});

test('modul: start — validasi host/status/jumlah + skeleton match', async () => {
  const rtdb = createRtdb({});
  const rec = await makeTournament(rtdb, { game: 'chess', maxSlots: 2, now: 3000000 });
  await tournaments.register(rtdb, rec.id, 'uid-a', 'Ana', 3001000);
  // <2 peserta terdaftar.
  assert.equal((await tournaments.start(rtdb, rec.id, 'uid-host', 'ABCDEF', 3002000)).ok, false);
  await tournaments.register(rtdb, rec.id, 'uid-b', 'Budi', 3002000);
  // Bukan host.
  assert.equal((await tournaments.start(rtdb, rec.id, 'uid-a', 'ABCDEF', 3003000)).ok, false);
  const s = await tournaments.start(rtdb, rec.id, 'uid-host', 'ABCDEF', 3003000);
  assert.equal(s.ok, true);
  assert.equal(s.record.meta.status, 'berjalan');
  assert.equal(s.record.meta.registrationClosed, true);
  assert.equal(s.matchId, 'm1');
  const m = s.record.rounds[1].matches.m1;
  assert.equal(m.roomCode, 'ABCDEF');
  assert.deepEqual(m.players, ['uid-a', 'uid-b']);
  assert.equal(m.status, 'berjalan');
  assert.equal(m.result, null);
  // Start twice rejected.
  assert.equal((await tournaments.start(rtdb, rec.id, 'uid-host', 'GHIJKL', 3004000)).ok, false);
  // Register after start rejected.
  assert.equal((await tournaments.register(rtdb, rec.id, 'uid-c', 'Cici', 3005000)).ok, false);
});

test('modul: recordMatchResult catur — pemenang + standings + index + history', async () => {
  const rtdb = createRtdb({});
  const players = [{ uid: 'uid-a', nickname: 'Ana' }, { uid: 'uid-b', nickname: 'Budi' }];
  const rec = await startedTournament(rtdb, 'chess', players, 4000000);
  const room = fakeRoom('chess', players);
  room.tournamentId = rec.id;
  const payload = { type: 'game_over', game: 'chess', result: { result: '0-1', reason: 'resign', winnerColor: 'b' }, winnerNickname: 'Budi' };
  const r = await tournaments.recordMatchResult(rtdb, room, payload, 4010000);
  assert.equal(r.ok, true);
  assert.equal(r.record.meta.status, 'selesai');
  assert.deepEqual(r.record.standings, [
    { uid: 'uid-b', nickname: 'Budi', place: 1 },
    { uid: 'uid-a', nickname: 'Ana', place: 2 },
  ]);
  const m = r.record.rounds[1].matches.m1;
  assert.equal(m.status, 'selesai');
  assert.equal(m.result.winnerUid, 'uid-b');
  assert.equal(m.result.winnerNickname, 'Budi');
  assert.equal(m.result.reason, 'resign');
  assert.equal(m.result.durationMs, 4010000 - 100000);
  assert.equal(m.result.turns, 2);
  const idx = await rtdb.read('tournamentIndex');
  assert.equal(idx[rec.id].status, 'selesai');
  assert.equal(idx[rec.id].winnerNickname, 'Budi');
  const hA = await tournaments.getMyHistory(rtdb, 'uid-a');
  assert.equal(hA.length, 1);
  assert.deepEqual(hA[0], { tournamentId: rec.id, title: 'Piala Tes', game: 'chess', place: 2, fieldSize: 2, finishedAt: 4010000 });
  const hB = await tournaments.getMyHistory(rtdb, 'uid-b');
  assert.equal(hB[0].place, 1);
  // A second recording is a no-op (idempotent).
  const r2 = await tournaments.recordMatchResult(rtdb, room, payload, 4011000);
  assert.equal(r2.ok, false);
  assert.equal(r2.skipped, true);
});

test('modul: recordMatchResult catur seri — kedua pemain place 1, winnerUid null', async () => {
  const rtdb = createRtdb({});
  const players = [{ uid: 'uid-a', nickname: 'Ana' }, { uid: 'uid-b', nickname: 'Budi' }];
  const rec = await startedTournament(rtdb, 'chess', players, 4100000);
  const room = fakeRoom('chess', players);
  room.tournamentId = rec.id;
  // No winnerNickname key at all — gameOverPayload only sets it when
  // result.winnerColor exists (a draw has none).
  const payload = { type: 'game_over', game: 'chess', result: { result: '1/2-1/2', reason: 'stalemate' } };
  const r = await tournaments.recordMatchResult(rtdb, room, payload, 4110000);
  assert.equal(r.ok, true);
  assert.deepEqual(r.record.standings, [
    { uid: 'uid-a', nickname: 'Ana', place: 1 },
    { uid: 'uid-b', nickname: 'Budi', place: 1 },
  ]);
  assert.equal(r.record.rounds[1].matches.m1.result.winnerUid, null);
  assert.equal(r.record.rounds[1].matches.m1.result.winnerNickname, null);
  const idx = await rtdb.read('tournamentIndex');
  assert.equal(idx[rec.id].winnerNickname, null); // a draw has no single winner
});

test('modul: recordMatchResult UNO — placements dari ranking', async () => {
  const rtdb = createRtdb({});
  const players = [
    { uid: 'uid-a', nickname: 'Ana' }, { uid: 'uid-b', nickname: 'Budi' },
    { uid: 'uid-c', nickname: 'Cici' }, { uid: 'uid-d', nickname: 'Dedi' },
  ];
  const rec = await startedTournament(rtdb, 'uno', players, 5000000);
  const room = fakeRoom('uno', players);
  room.tournamentId = rec.id;
  const payload = {
    type: 'game_over', game: 'uno', result: { reason: 'habis', winner: 1 },
    ranking: [
      { nickname: 'Budi', rank: 1, points: 120 }, { nickname: 'Ana', rank: 2, points: 80 },
      { nickname: 'Dedi', rank: 3, points: 40 }, { nickname: 'Cici', rank: 4, points: 10 },
    ],
    winnerNickname: 'Budi',
  };
  const r = await tournaments.recordMatchResult(rtdb, room, payload, 5010000);
  assert.equal(r.ok, true);
  assert.deepEqual(r.record.standings, [
    { uid: 'uid-b', nickname: 'Budi', place: 1 },
    { uid: 'uid-a', nickname: 'Ana', place: 2 },
    { uid: 'uid-d', nickname: 'Dedi', place: 3 },
    { uid: 'uid-c', nickname: 'Cici', place: 4 },
  ]);
  assert.equal(r.record.rounds[1].matches.m1.result.turns, 15);
});

test('modul: recordMatchResult Ludo — placements dari ranking + snapshot nickname', async () => {
  const rtdb = createRtdb({});
  const reg = [{ uid: 'uid-a', nickname: 'Ana' }, { uid: 'uid-b', nickname: 'Budi' }];
  const rec = await startedTournament(rtdb, 'ludo', reg, 6000000);
  // In the room, Ana's name got a dedupe suffix ('Ana 2') — the
  // mapping still works, but the archive keeps the snapshot ('Ana').
  const roomPlayers = [{ uid: 'uid-a', nickname: 'Ana 2' }, { uid: 'uid-b', nickname: 'Budi' }];
  const room = fakeRoom('ludo', roomPlayers);
  room.tournamentId = rec.id;
  const payload = {
    type: 'game_over', game: 'ludo', result: { reason: 'habis', winner: 0 },
    ranking: [{ nickname: 'Ana 2', rank: 1 }, { nickname: 'Budi', rank: 2 }],
    winnerNickname: 'Ana 2',
  };
  const r = await tournaments.recordMatchResult(rtdb, room, payload, 6010000);
  assert.equal(r.ok, true);
  assert.deepEqual(r.record.standings, [
    { uid: 'uid-a', nickname: 'Ana', place: 1 },
    { uid: 'uid-b', nickname: 'Budi', place: 2 },
  ]);
  assert.equal(r.record.rounds[1].matches.m1.result.winnerNickname, 'Ana');
  assert.equal(r.record.rounds[1].matches.m1.result.turns, 45);
});

test('modul: recordMatchResult Truth — placements dari scores urut poin', async () => {
  const rtdb = createRtdb({});
  const players = [
    { uid: 'uid-a', nickname: 'Ana' }, { uid: 'uid-b', nickname: 'Budi' },
    { uid: 'uid-c', nickname: 'Cici' }, { uid: 'uid-d', nickname: 'Dedi' },
  ];
  const rec = await startedTournament(rtdb, 'truth', players, 7000000);
  const room = fakeRoom('truth', players);
  room.tournamentId = rec.id;
  const payload = {
    type: 'game_over', game: 'truth', result: { reason: 'habis' },
    scores: [
      { playerId: 'p0', nickname: 'Ana', points: 5 },
      { playerId: 'p1', nickname: 'Budi', points: 12 },
      { playerId: 'p2', nickname: 'Cici', points: 8 },
      { playerId: 'p3', nickname: 'Dedi', points: 3 },
    ],
  };
  const r = await tournaments.recordMatchResult(rtdb, room, payload, 7010000);
  assert.equal(r.ok, true);
  assert.deepEqual(r.record.standings, [
    { uid: 'uid-b', nickname: 'Budi', place: 1 },
    { uid: 'uid-c', nickname: 'Cici', place: 2 },
    { uid: 'uid-a', nickname: 'Ana', place: 3 },
    { uid: 'uid-d', nickname: 'Dedi', place: 4 },
  ]);
  assert.equal(r.record.rounds[1].matches.m1.result.turns, 9);
});

test('modul: recordMatchResult mengabaikan room tanpa tournamentId + room code tak cocok', async () => {
  const rtdb = createRtdb({});
  const players = [{ uid: 'uid-a', nickname: 'Ana' }, { uid: 'uid-b', nickname: 'Budi' }];
  const payload = { game: 'chess', result: { result: '1-0', reason: 'resign', winnerColor: 'w' }, winnerNickname: 'Ana' };
  const plain = fakeRoom('chess', players);
  const r = await tournaments.recordMatchResult(rtdb, plain, payload, 8000000);
  assert.equal(r.skipped, true);
  const rec = await startedTournament(rtdb, 'chess', players, 8000000);
  const wrongCode = fakeRoom('chess', players);
  wrongCode.tournamentId = rec.id;
  wrongCode.code = 'ZZZZZZ';
  const r2 = await tournaments.recordMatchResult(rtdb, wrongCode, payload, 8001000);
  assert.equal(r2.skipped, true);
  const after = await tournaments.loadTournament(rtdb, rec.id);
  assert.equal(after.meta.status, 'berjalan');
});

test('modul: cancel_tournament — host-only, dari pendaftaran/berjalan, masuk arsip', async () => {
  const rtdb = createRtdb({});
  const rec = await makeTournament(rtdb, { game: 'chess', maxSlots: 2, now: 9000000 });
  assert.equal((await tournaments.cancelTournament(rtdb, rec.id, 'uid-a', 9001000)).ok, false);
  const c = await tournaments.cancelTournament(rtdb, rec.id, 'uid-host', 9001000);
  assert.equal(c.ok, true);
  assert.equal(c.record.meta.status, 'dibatalkan');
  assert.equal(c.record.meta.finishedAt, 9001000);
  assert.equal(c.record.meta.cancelledAt, 9001000);
  assert.equal((await tournaments.cancelTournament(rtdb, rec.id, 'uid-host', 9002000)).ok, false);
  const arch = await tournaments.listArchive(rtdb);
  assert.equal(arch.length, 1);
  assert.equal(arch[0].id, rec.id);
  assert.equal(arch[0].status, 'dibatalkan');
  assert.equal((await tournaments.listOpen(rtdb)).length, 0);
  // A running tournament can be cancelled too (its match is marked).
  const running = await startedTournament(rtdb, 'chess', [
    { uid: 'uid-a', nickname: 'Ana' }, { uid: 'uid-b', nickname: 'Budi' },
  ], 9010000);
  const c2 = await tournaments.cancelTournament(rtdb, running.id, 'uid-host', 9011000);
  assert.equal(c2.ok, true);
  assert.equal(c2.record.rounds[1].matches.m1.status, 'dibatalkan');
});

// ---- gerbang satu-turnamen (Sensei 2026-11-25, keputusan no. 11) ----

test('modul: gerbang satu-turnamen — buat kedua saat pendaftaran dibuka ditolak', async () => {
  const rtdb = createRtdb({});
  await makeTournament(rtdb, { game: 'chess', maxSlots: 2, now: 14000000 });
  const r2 = await tournaments.createTournament(rtdb, {
    hostUid: 'uid-host', hostNickname: 'Wasit', title: 'Kedua',
    game: 'chess', mode: 'normal', maxSlots: 2, registrationMinutes: null,
  }, 1401000);
  assert.equal(r2.ok, false);
  assert.match(r2.error, /Masih ada turnamen yang berjalan/);
  // The message must NOT route into the join-code box: the client
  // error router sends /room|kode/ messages there instead of toasting.
  assert.ok(!/room|kode/i.test(r2.error), r2.error);
  // A running (berjalan) tournament blocks too.
  const players = [{ uid: 'uid-a', nickname: 'Ana' }, { uid: 'uid-b', nickname: 'Budi' }];
  const rtdb2 = createRtdb({});
  await startedTournament(rtdb2, 'chess', players, 14020000);
  const r3 = await tournaments.createTournament(rtdb2, {
    hostUid: 'uid-host', hostNickname: 'Wasit', title: 'Ketiga',
    game: 'uno', mode: 'normal', maxSlots: 2, registrationMinutes: null,
  }, 14030000);
  assert.equal(r3.ok, false);
  assert.match(r3.error, /Masih ada turnamen yang berjalan/);
});

test('modul: gerbang satu-turnamen — setelah dibatalkan / selesai, buat baru berhasil', async () => {
  const rtdb = createRtdb({});
  const first = await makeTournament(rtdb, { game: 'chess', maxSlots: 2, now: 14100000 });
  await tournaments.cancelTournament(rtdb, first.id, 'uid-host', 14101000);
  const players = [{ uid: 'uid-a', nickname: 'Ana' }, { uid: 'uid-b', nickname: 'Budi' }];
  const second = await startedTournament(rtdb, 'chess', players, 14110000);
  const room = fakeRoom('chess', players);
  room.tournamentId = second.id;
  await tournaments.recordMatchResult(rtdb, room, { game: 'chess', result: { result: '1-0', reason: 'resign', winnerColor: 'w' }, winnerNickname: 'Ana' }, 14120000);
  assert.equal((await tournaments.loadTournament(rtdb, second.id)).meta.status, 'selesai');
  const third = await makeTournament(rtdb, { game: 'uno', maxSlots: 2, now: 14130000 });
  assert.equal(third.meta.status, 'pendaftaran');
});

test('modul: gerbang satu-turnamen — dua create bersamaan, hanya satu yang lolos', async () => {
  const rtdb = createRtdb({});
  const mk = (title) => tournaments.createTournament(rtdb, {
    hostUid: 'uid-host', hostNickname: 'Wasit', title,
    game: 'chess', mode: 'normal', maxSlots: 2, registrationMinutes: null,
  }, 14200000);
  const [a, b] = await Promise.all([mk('Race 1'), mk('Race 2')]);
  assert.equal((a.ok ? 1 : 0) + (b.ok ? 1 : 0), 1);
  const loser = a.ok ? b : a;
  assert.match(loser.error, /Masih ada turnamen yang berjalan/);
});

test('modul: listOpen — hanya pendaftaran/berjalan, createdAt desc, limit 20', async () => {
  const rtdb = createRtdb({});
  // Seeded straight into the index: the one-tournament gate forbids
  // three open tournaments through createTournament, and listOpen
  // reads the index only.
  const entries = {};
  for (let i = 0; i < 3; i++) {
    entries['T' + i] = { title: 'T' + i, game: 'chess', status: 'pendaftaran',
      hostNickname: 'Wasit', maxSlots: 2, registeredCount: 0,
      registrationClosesAt: null, createdAt: 13000000 + i * 1000,
      finishedAt: 0, winnerNickname: null };
  }
  await rtdb.patch('tournamentIndex', entries);
  const open = await tournaments.listOpen(rtdb);
  assert.equal(open.length, 3);
  assert.equal(open[0].title, 'T2'); // newest first
  assert.equal(open[2].title, 'T0');
});

test('modul: cap arsip 50 — yang terlama dihapus (record + index), history tetap', async () => {
  const rtdb = createRtdb({});
  // One finished tournament with history (the oldest) + 50 cancelled.
  const players = [{ uid: 'uid-a', nickname: 'Ana' }, { uid: 'uid-b', nickname: 'Budi' }];
  const first = await startedTournament(rtdb, 'chess', players, 10000000);
  const room = fakeRoom('chess', players);
  room.tournamentId = first.id;
  await tournaments.recordMatchResult(rtdb, room, { game: 'chess', result: { result: '1-0', reason: 'resign', winnerColor: 'w' }, winnerNickname: 'Ana' }, 10001000);
  assert.equal((await tournaments.getMyHistory(rtdb, 'uid-a')).length, 1);
  for (let i = 0; i < 50; i++) {
    const rec = await makeTournament(rtdb, { game: 'chess', maxSlots: 2, now: 10100000 + i * 1000 });
    const c = await tournaments.cancelTournament(rtdb, rec.id, 'uid-host', 10200000 + i * 1000);
    assert.equal(c.ok, true);
  }
  const arch = await tournaments.listArchive(rtdb);
  assert.equal(arch.length, 20); // list limit
  const idx = await rtdb.read('tournamentIndex');
  const terminal = Object.values(idx).filter((e) => e.status === 'selesai' || e.status === 'dibatalkan');
  assert.equal(terminal.length, 50);
  // The oldest (the finished one) was evicted: record + index gone...
  assert.equal(await tournaments.loadTournament(rtdb, first.id), null);
  assert.equal(idx[first.id], undefined);
  // ...but the players' history snapshot survives.
  assert.equal((await tournaments.getMyHistory(rtdb, 'uid-a')).length, 1);
  assert.equal((await tournaments.getMyHistory(rtdb, 'uid-b')).length, 1);
});

test('modul: boot-cancel — pendaftaran + berjalan dibatalkan, selesai TIDAK berubah', async () => {
  const rtdb = createRtdb({});
  // Seeded straight into the stub: the one-tournament gate forbids
  // several open tournaments through createTournament, but
  // boot-cancel must still handle the abandoned/legacy state.
  const seed = async (id, status, now) => {
    const rec = { id,
      meta: { title: 'T-' + id, game: 'chess', mode: 'normal', status,
        hostUid: 'uid-host', hostNickname: 'Wasit', maxSlots: 2,
        createdAt: now, registrationClosesAt: null,
        registrationClosed: false,
        startedAt: status === 'berjalan' || status === 'selesai' ? now : null,
        finishedAt: status === 'selesai' ? now + 1000 : null, cancelledAt: null },
      registrants: {}, rounds: {}, standings: [], audit: {} };
    await rtdb.write(`tournaments/${id}`, rec);
    await rtdb.patch('tournamentIndex', { [id]: tournaments.indexEntryFor(rec) });
    return rec;
  };
  const open = await seed('boot-open', 'pendaftaran', 11000000);
  const running = await seed('boot-run', 'berjalan', 11010000);
  const done = await seed('boot-done', 'selesai', 11020000);
  const n = await tournaments.cancelAbandonedOnBoot(rtdb);
  assert.equal(n, 2);
  assert.equal((await tournaments.loadTournament(rtdb, open.id)).meta.status, 'dibatalkan');
  assert.equal((await tournaments.loadTournament(rtdb, running.id)).meta.status, 'dibatalkan');
  assert.equal((await tournaments.loadTournament(rtdb, done.id)).meta.status, 'selesai');
  // A second boot-cancel is a no-op.
  assert.equal(await tournaments.cancelAbandonedOnBoot(rtdb), 0);
});

test('modul: public view TIDAK mengandung uid / audit / hostUid', async () => {
  const rtdb = createRtdb({});
  const players = [{ uid: 'uid-a', nickname: 'Ana' }, { uid: 'uid-b', nickname: 'Budi' }];
  const rec = await startedTournament(rtdb, 'chess', players, 12000000);
  const room = fakeRoom('chess', players);
  room.tournamentId = rec.id;
  await tournaments.recordMatchResult(rtdb, room, { game: 'chess', result: { result: '1-0', reason: 'resign', winnerColor: 'w' }, winnerNickname: 'Ana' }, 12010000);
  const full = await tournaments.loadTournament(rtdb, rec.id);
  const pub = tournaments.publicTournament(full);
  const json = JSON.stringify(pub);
  assert.ok(!json.includes('uid-a') && !json.includes('uid-b') && !json.includes('uid-host'), json);
  assert.ok(!('audit' in pub));
  assert.ok(!('hostUid' in pub.meta));
  assert.equal(pub.meta.hostNickname, 'Wasit');
  assert.deepEqual(pub.standings, [{ nickname: 'Ana', place: 1 }, { nickname: 'Budi', place: 2 }]);
  const idxJson = JSON.stringify(await tournaments.listArchive(rtdb));
  assert.ok(!idxJson.includes('uid-'));
  const histJson = JSON.stringify(await tournaments.getMyHistory(rtdb, 'uid-a'));
  assert.ok(!histJson.includes('uid-'));
});

// ---------- live WS ----------

let server = null;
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
  async helloUid(uid, name) {
    this.send('hello', { nickname: this.nickname, idToken: makeToken(uid, undefined, name || this.nickname) });
    return this.waitFor((m) => m.type === 'welcome');
  }
  async waitError(match, timeout = 8000) {
    const m = await this.waitFor((x) => x.type === 'error' && (!match || x.message.includes(match)), timeout);
    return m.message;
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

// The match record is written fire-and-forget after game_over, so the
// archive is polled until the finished entry appears (or the timeout).
async function waitArchiveEntry(client, tid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    client.send('list_tournament_archive', {});
    const list = await client.waitNext((m) => m.type === 'tournament_archive_list', 3000);
    const entry = (list.tournaments || []).find((t) => t.id === tid);
    if (entry && entry.status === 'selesai') return entry;
    if (Date.now() > deadline) throw new Error('timeout menunggu arsip turnamen ' + tid);
    await sleep(200);
  }
}

test.before(async () => {
  server = startServer(PORT, { FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem, AI_TOKEN });
  await waitHealthy(PORT);
});
test.after(() => {
  if (server) server.kill('SIGKILL');
});
test.afterEach(() => {
  for (const c of liveClients) c.close();
  liveClients.clear();
});

test('live: alur penuh catur — buat, daftar, tutup, mulai, join guard, main, resign, arsip + history', async () => {
  const host = new TClient('Wasit');
  await host.connect();
  await host.helloUid('uid-v2-host', 'Wasit');
  host.send('create_tournament_v2', { title: 'Piala Catur V2', game: 'chess', maxSlots: 2, registrationMinutes: null });
  const created = await host.waitFor((m) => m.type === 'tournament_v2_created');
  const tid = created.tournament.id;
  assert.equal(created.tournament.meta.status, 'pendaftaran');
  assert.equal(created.tournament.meta.game, 'chess');
  assert.equal(created.tournament.meta.maxSlots, 2);

  const p1 = new TClient('Ana');
  await p1.connect();
  await p1.helloUid('uid-v2-ana', 'Ana');
  const p2 = new TClient('Budi');
  await p2.connect();
  await p2.helloUid('uid-v2-budi', 'Budi');
  const p3 = new TClient('Cici');
  await p3.connect();
  await p3.helloUid('uid-v2-cici', 'Cici');

  p1.send('register_tournament', { tournamentId: tid });
  const reg1 = await p1.waitFor((m) => m.type === 'tournament_v2_registered');
  assert.equal(reg1.status, 'terdaftar');
  p2.send('register_tournament', { tournamentId: tid });
  const reg2 = await p2.waitFor((m) => m.type === 'tournament_v2_registered');
  assert.equal(reg2.status, 'terdaftar');
  // Slot penuh -> waitlist.
  p3.send('register_tournament', { tournamentId: tid });
  const reg3 = await p3.waitFor((m) => m.type === 'tournament_v2_registered');
  assert.equal(reg3.status, 'waitlist');
  // Host cannot register.
  host.send('register_tournament', { tournamentId: tid });
  await host.waitError('Wasit tidak bisa mendaftar');

  // The open list shows the tournament.
  p1.send('list_tournaments_v2', {});
  const list = await p1.waitFor((m) => m.type === 'tournament_v2_list');
  assert.ok(list.tournaments.some((t) => t.id === tid));

  // Close registration (non-host rejected first).
  p1.send('close_tournament_registration', { tournamentId: tid });
  await p1.waitError('Hanya wasit');
  host.send('close_tournament_registration', { tournamentId: tid });
  const closed = await host.waitNext((m) => m.type === 'tournament_v2_detail');
  assert.equal(closed.tournament.meta.registrationClosed, true);

  // Start — the host enters the room as referee.
  host.send('start_tournament_v2', { tournamentId: tid });
  const started = await host.waitFor((m) => m.type === 'tournament_v2_started');
  assert.equal(started.tournamentId, tid);
  const code = started.roomCode;
  assert.ok(code);

  // Join guard: the waitlisted player is refused.
  p3.send('join_room', { code });
  await p3.waitError('hanya untuk peserta');

  // Registered players join + Ready; the game starts.
  await p1.join(code);
  await p2.join(code);
  await p1.readyIt();
  await p2.readyIt();
  await p1.waitGameStart();

  // p1 resigns -> p2 wins (chess_resign triggers game_over via
  // gameOverPayload, verified in server.js).
  p1.send('chess_resign', {});
  const over = await p1.waitFor((m) => m.type === 'game_over');
  assert.equal(over.winnerNickname, 'Budi');

  // Archive: the tournament is finished with the right winner.
  const entry = await waitArchiveEntry(host, tid, 10000);
  assert.equal(entry.status, 'selesai');
  assert.equal(entry.winnerNickname, 'Budi');

  // Detail: standings + result.
  host.send('get_tournament_v2', { tournamentId: tid });
  const detail = await host.waitNext((m) => m.type === 'tournament_v2_detail');
  assert.equal(detail.tournament.meta.status, 'selesai');
  assert.deepEqual(detail.tournament.standings, [
    { nickname: 'Budi', place: 1 }, { nickname: 'Ana', place: 2 },
  ]);

  // History for both players.
  p1.send('my_tournament_history', {});
  const h1 = await p1.waitFor((m) => m.type === 'tournament_my_history');
  assert.equal(h1.history.length, 1);
  assert.equal(h1.history[0].place, 2);
  assert.equal(h1.history[0].fieldSize, 2);
  p2.send('my_tournament_history', {});
  const h2 = await p2.waitFor((m) => m.type === 'tournament_my_history');
  assert.equal(h2.history.length, 1);
  assert.equal(h2.history[0].place, 1);

  // UID LEAK CHECK: no uid in any v2 message received by any client.
  const uids = ['uid-v2-host', 'uid-v2-ana', 'uid-v2-budi', 'uid-v2-cici'];
  for (const c of [host, p1, p2, p3]) {
    for (const m of c.inbox) {
      if (m.type.startsWith('tournament')) {
        const json = JSON.stringify(m);
        for (const u of uids) assert.ok(!json.includes(u), `${m.type} bocor ${u}: ${json}`);
      }
    }
  }
});

test('live: batalkan turnamen via WS — masuk arsip sebagai dibatalkan', async () => {
  const host = new TClient('Wasit');
  await host.connect();
  await host.helloUid('uid-v2-h2', 'Wasit');
  host.send('create_tournament_v2', { title: 'Batal Cup', game: 'uno', mode: 'normal', unlimited: false, maxSlots: 4, registrationMinutes: 60 });
  const created = await host.waitFor((m) => m.type === 'tournament_v2_created');
  const tid = created.tournament.id;
  assert.equal(created.tournament.meta.registrationClosesAt !== null, true);
  const p1 = new TClient('Ana');
  await p1.connect();
  await p1.helloUid('uid-v2-a2', 'Ana');
  p1.send('cancel_tournament_v2', { tournamentId: tid });
  await p1.waitError('Hanya wasit');
  host.send('cancel_tournament_v2', { tournamentId: tid });
  const detail = await host.waitNext((m) => m.type === 'tournament_v2_detail');
  assert.equal(detail.tournament.meta.status, 'dibatalkan');
  host.send('list_tournament_archive', {});
  const list = await host.waitNext((m) => m.type === 'tournament_archive_list');
  const entry = list.tournaments.find((t) => t.id === tid);
  assert.ok(entry);
  assert.equal(entry.status, 'dibatalkan');
});

test('live: gerbang satu-turnamen — buat kedua ditolak, setelah batal buat baru berhasil', async () => {
  // The two live tests above left their tournaments terminal
  // (selesai / dibatalkan), so the gate is open at the start here.
  const host = new TClient('Wasit');
  await host.connect();
  await host.helloUid('uid-v2-h3', 'Wasit');
  host.send('create_tournament_v2', { title: 'Gerbang Cup', game: 'chess', maxSlots: 2, registrationMinutes: null });
  const created = await host.waitFor((m) => m.type === 'tournament_v2_created');
  const tid = created.tournament.id;
  // Second create while the first is still open -> gate error.
  host.send('create_tournament_v2', { title: 'Kedua Cup', game: 'uno', mode: 'normal', unlimited: false, maxSlots: 4, registrationMinutes: null });
  await host.waitError('Masih ada turnamen yang berjalan');
  // After cancelling the first, creating again succeeds.
  host.send('cancel_tournament_v2', { tournamentId: tid });
  const detail = await host.waitNext((m) => m.type === 'tournament_v2_detail');
  assert.equal(detail.tournament.meta.status, 'dibatalkan');
  host.send('create_tournament_v2', { title: 'Ketiga Cup', game: 'uno', mode: 'normal', unlimited: false, maxSlots: 4, registrationMinutes: null });
  const created2 = await host.waitNext((m) => m.type === 'tournament_v2_created');
  assert.equal(created2.tournament.meta.title, 'Ketiga Cup');
  // Leave the shared server clean: cancel the new tournament too.
  host.send('cancel_tournament_v2', { tournamentId: created2.tournament.id });
  const detail2 = await host.waitNext((m) => m.type === 'tournament_v2_detail');
  assert.equal(detail2.tournament.meta.status, 'dibatalkan');
});
