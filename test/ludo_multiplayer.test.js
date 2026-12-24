'use strict';
// Ludo multiplayer (Sensei, 2026-11-04): regression test untuk bug
// "game harus chess, uno, atau truth" — validator create_room harus
// menerima 'ludo' agar tombol Multiplayer bisa membuat lobby room.
//
// Opsi B (Sensei, 2026-11-05): create_room dihapus — room multiplayer
// disediakan server (pool), jadi validatornya sekarang menolak pesan
// itu; yang diuji di sini adalah validator pesan baru Opsi B.
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateMessage } = require('../game/validate.js');

test('create_room: sudah dihapus di Opsi B (ditolak sebagai perintah tak dikenal)', () => {
  const r = validateMessage(JSON.stringify({ type: 'create_room', data: { game: 'ludo' } }));
  assert.equal(r.ok, false);
  assert.match(r.error, /tidak dikenal/);
});

test('ready: boolean diterima, bukan boolean ditolak', () => {
  const ok = validateMessage(JSON.stringify({ type: 'ready', data: { ready: true } }));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.data, { ready: true });
  const bad = validateMessage(JSON.stringify({ type: 'ready', data: { ready: 'ya' } }));
  assert.equal(bad.ok, false);
});

test('leader_kick: playerId valid diterima, kosong ditolak', () => {
  const ok = validateMessage(JSON.stringify({ type: 'leader_kick', data: { playerId: 'p-1' } }));
  assert.equal(ok.ok, true);
  const bad = validateMessage(JSON.stringify({ type: 'leader_kick', data: { playerId: '' } }));
  assert.equal(bad.ok, false);
});

test('leader_takeover + response: validator menerima pesan yang benar', () => {
  const t = validateMessage(JSON.stringify({ type: 'leader_takeover', data: {} }));
  assert.equal(t.ok, true);
  const yes = validateMessage(JSON.stringify({ type: 'leader_takeover_response', data: { accept: true } }));
  assert.equal(yes.ok, true);
  assert.deepEqual(yes.data, { accept: true });
  const bad = validateMessage(JSON.stringify({ type: 'leader_takeover_response', data: { accept: 'ok' } }));
  assert.equal(bad.ok, false);
});

test('set_uno_mode: mode valid diterima, mode asing jadi normal', () => {
  const ok = validateMessage(JSON.stringify({ type: 'set_uno_mode', data: { mode: 'chaos', unlimited: true } }));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.data, { mode: 'chaos', unlimited: true });
  const fallback = validateMessage(JSON.stringify({ type: 'set_uno_mode', data: { mode: 'aneh' } }));
  assert.equal(fallback.ok, true);
  assert.equal(fallback.data.mode, 'normal');
});

test('start_game: sudah dihapus di Opsi B (ditolak sebagai perintah tak dikenal)', () => {
  const r = validateMessage(JSON.stringify({ type: 'start_game', data: {} }));
  assert.equal(r.ok, false);
  assert.match(r.error, /tidak dikenal/);
});

test('ludo_emote: id allowlist lolos, id asing ditolak', () => {
  const ok = validateMessage(JSON.stringify({ type: 'ludo_emote', data: { emote: 'cry' } }));
  assert.equal(ok.ok, true);
  const bad = validateMessage(JSON.stringify({ type: 'ludo_emote', data: { emote: 'x' } }));
  assert.equal(bad.ok, false);
});

// Manual Next button (Sensei, 2026-11-04): validator + phase flow.
// AFK reclaim (Sensei, 2026-11-05): validator menerima pesan kosong.
test('ludo_reclaim: validator menerima pesan kosong', () => {
  const r = validateMessage(JSON.stringify({ type: 'ludo_reclaim', data: {} }));
  assert.equal(r.ok, true);
  assert.equal(r.type, 'ludo_reclaim');
});

test('ludo_next: validator menerima pesan kosong', () => {
  const r = validateMessage(JSON.stringify({ type: 'ludo_next', data: {} }));
  assert.equal(r.ok, true);
  assert.equal(r.type, 'ludo_next');
});

test('ludo_next: passTurn hanya dari PHASE_NEXT', () => {
  const ludo = require('../game/ludo.js');
  const st = ludo.newGame();
  // Bukan phase NEXT -> tolak
  assert.equal(ludo.passTurn(st), false);
  assert.equal(st.phase, ludo.PHASE_ROLL);
  // Set ke NEXT -> terima dan ganti giliran
  st.phase = ludo.PHASE_NEXT;
  const turnBefore = st.turn;
  assert.equal(ludo.passTurn(st), true);
  assert.notEqual(st.turn, turnBefore);
  assert.equal(st.phase, ludo.PHASE_ROLL);
});

test('ludo: afterMoveFlow tanpa extra -> PHASE_NEXT (bukan auto endTurn)', () => {
  const ludo = require('../game/ludo.js');
  const st = ludo.newGame();
  st.phase = ludo.PHASE_MOVE;
  st.dice = 3; st.steps = 3;
  const turnBefore = st.turn;
  const flow = ludo.afterMoveFlow(st, { captured: [], enteredHome: false });
  assert.equal(flow.extra, false);
  assert.equal(flow.over, false);
  assert.equal(st.phase, ludo.PHASE_NEXT);
  assert.equal(st.turn, turnBefore); // giliran BELUM pindah
});
