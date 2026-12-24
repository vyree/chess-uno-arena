'use strict';
// Ludo Jahat interaction matrix (Sensei 2026-11-09, Part 4, §8):
// how effects combine — fire/ice on frozen tokens, poison + stun
// together, illegal targets, bolt vs caster, poisoned dice in play.
const test = require('node:test');
const assert = require('node:assert');
const ludo = require('../game/ludo');

function jahat() { return ludo.newGame(undefined, 'jahat'); }
function setTrack(st, player, token, progress) {
  st.players[player].tokens[token].progress = progress;
}

test('api ke bidak beku: pulang + beku hilang', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  st.frozen[1][0] = 3;
  ludo.enterAttack(st, 'fire', 0, 4, { ok: true });
  assert.equal(ludo.resolveAttack(st, { player: 1, token: 0 }).ok, true);
  assert.equal(st.players[1].tokens[0].progress, -1);
  assert.equal(st.frozen[1][0], 0);
});

test('es ke bidak beku: refresh ke 4, bidak tetap di tempat', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  st.frozen[1][0] = 1;
  ludo.enterAttack(st, 'ice', 0, 43, { ok: true });
  ludo.resolveAttack(st, { player: 1, token: 0 });
  assert.equal(st.frozen[1][0], 4);
  assert.equal(st.players[1].tokens[0].progress, 10);
});

test('racun + petir bisa bersamaan (ikon ditumpuk)', () => {
  const st = jahat();
  ludo.enterAttack(st, 'poison', 0, 17, { ok: true });
  ludo.resolveAttack(st, { player: 2 });
  ludo.applyBolt(st, 0);
  assert.equal(st.poisoned[2], 3);
  assert.equal(st.stunned[2], 2);
  assert.equal(st.stunned[0], 0); // caster kebal
});

test('api/es TIDAK bisa ke aman/base/home/rumah', () => {
  const st = jahat();
  setTrack(st, 1, 0, 0); // hijau progress 0 = abs 13 (start = aman)
  setTrack(st, 2, 0, 52 - 26); // kuning progress 26 = abs 0 (aman)
  setTrack(st, 3, 0, 51); // biru jalur home
  const t = ludo.attackTargets(st, 'fire', 0);
  assert.deepEqual(t, []);
});

test('petir tidak mengenai caster; racun tidak bisa ke warna sendiri', () => {
  const st = jahat();
  const victims = ludo.applyBolt(st, 1);
  assert.deepEqual(victims, [0, 2, 3]);
  assert.equal(st.stunned[1], false);
  const poison = ludo.attackTargets(st, 'poison', 1);
  assert.ok(!poison.some((x) => x.player === 1));
});

test('bidak di block merah BISA dimakan dan BISA diserang', () => {
  const st = jahat();
  // Biru berdiri di block api (abs 4): progress (4-39+52)%52 = 17.
  setTrack(st, 3, 0, 17);
  assert.equal(ludo.absOf(3, 17), 4);
  const t = ludo.attackTargets(st, 'fire', 0);
  assert.equal(t.length, 1);
  // ...dan bisa dimakan: merah mendarat di abs 4 (progress 4).
  setTrack(st, 0, 0, 3);
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.captured.length, 1);
  assert.equal(st.players[3].tokens[0].progress, -1);
});

test('dadu racun di permainan: 6 asli tidak keluar base, tidak kocok lagi', () => {
  // Simulasi aturan server: real 6 -> efektif 3 -> legalMoves pakai 3.
  const st = jahat();
  st.turn = 0;
  st.poisoned[0] = 2;
  const real = 6;
  const effective = ludo.poisonedRoll(real);
  assert.equal(effective, 3);
  const moves = ludo.legalMoves(st, 0, effective, effective);
  assert.ok(!moves.some((m) => m.kind === 'exit'), 'efektif 3 tidak boleh keluar base');
  // sixCount tidak naik (server hanya menaikkan bila st.dice === 6).
  assert.notEqual(effective, 6);
});

test('beku tidak pernah memblokir giliran: dadu tetap dikocok', () => {
  const st = jahat();
  // Semua bidak hijau beku di papan + 1 di base: kocok tetap jalan,
  // dan 6 bisa mengeluarkan bidak base.
  setTrack(st, 1, 0, 10); setTrack(st, 1, 1, 12);
  st.frozen[1][0] = 3; st.frozen[1][1] = 3;
  const moves = ludo.legalMoves(st, 1, 6, 6);
  assert.deepEqual(moves.map((m) => m.token).sort(), [2, 3]);
});

test('clearAttack: konteks + pendingMove dibersihkan (pass)', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  ludo.enterAttack(st, 'fire', 0, 4, { ok: true, move: {} });
  ludo.clearAttack(st);
  assert.equal(st.attack, null);
  assert.equal(st.pendingMove, null);
  assert.equal(st.phase, 'attack'); // fase dikembalikan pemanggil
});
