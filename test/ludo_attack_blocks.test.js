'use strict';
// Ludo Jahat engine tests (Sensei 2026-11-09, Part 4): mode Jahat,
// attack blocks, freeze / poison / stun effects, bot attack choice.
// Mode Normal must behave exactly like classic Ludo (no attack state).
const test = require('node:test');
const assert = require('node:assert');
const ludo = require('../game/ludo');

function jahat() { return ludo.newGame(undefined, 'jahat'); }
function setTrack(st, player, token, progress) {
  st.players[player].tokens[token].progress = progress;
}
// Put the turn holder's token on an absolute track square: progress =
// (abs - startOffset + 52) % 52.
function setAbs(st, player, token, abs) {
  const start = ludo.START_OFFSETS[player];
  setTrack(st, player, token, (abs - start + 52) % 52);
}

// ---------- mode ----------
test('mode: default normal, jahat disimpan, mode asing jadi normal', () => {
  assert.equal(ludo.newGame().mode, 'normal');
  assert.equal(jahat().mode, 'jahat');
  assert.equal(ludo.newGame(undefined, 'hell').mode, 'normal');
  assert.equal(ludo.newGame(['red', 'blue'], 'jahat').mode, 'jahat');
});

test('block: 4 api, 17 racun, 30 petir, 43 es; petak lain null', () => {
  assert.equal(ludo.attackKindAtAbs(4), 'fire');
  assert.equal(ludo.attackKindAtAbs(17), 'poison');
  assert.equal(ludo.attackKindAtAbs(30), 'bolt');
  assert.equal(ludo.attackKindAtAbs(43), 'ice');
  assert.equal(ludo.attackKindAtAbs(0), null);
  assert.equal(ludo.attackKindAtAbs(5), null);
  assert.equal(ludo.attackKindAtAbs(50), null);
  assert.equal(ludo.attackKindAtAbs(null), null);
  // No block is a safe square (Sensei: block bisa dimakan/diserang).
  for (const abs of [4, 17, 30, 43]) {
    assert.ok(!ludo.SAFE_SQUARES.includes(abs), `block ${abs} bukan petak aman`);
  }
});

// ---------- targets ----------
test('target api/es: musuh di jalur utama saja (bukan aman/base/home/diri)', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10); // hijau, abs 23 — legal
  setAbs(st, 2, 0, 8); // kuning di petak aman — ilegal
  setAbs(st, 3, 0, 4); // biru di block api (abs 4, bukan aman) — legal
  setTrack(st, 0, 0, 20); // merah (caster) — ilegal (diri sendiri)
  setTrack(st, 1, 1, 51); // hijau di jalur home — ilegal
  setTrack(st, 2, 1, 56); // kuning di rumah — ilegal
  const t = ludo.attackTargets(st, 'fire', 0);
  assert.deepEqual(
    t.map((x) => [x.player, x.token]).sort(),
    [[1, 0], [3, 0]],
  );
});

test('target api/es: bidak beku tetap bisa ditarget', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  st.frozen[1][0] = 2;
  const t = ludo.attackTargets(st, 'ice', 0);
  assert.equal(t.length, 1);
  assert.equal(t[0].player, 1);
});

test('target racun: semua warna lawan yang aktif (bukan diri)', () => {
  const st = ludo.newGame(['red', 'green'], 'jahat');
  const t = ludo.attackTargets(st, 'poison', 0);
  assert.deepEqual(t.map((x) => x.player), [1]);
});

test('mode normal: attackTargets selalu kosong', () => {
  const st = ludo.newGame();
  setTrack(st, 1, 0, 10);
  assert.deepEqual(ludo.attackTargets(st, 'fire', 0), []);
  assert.deepEqual(ludo.attackTargets(st, 'poison', 0), []);
});

// ---------- enter / resolve ----------
test('enterAttack: fase attack + konteks + pendingMove disimpan', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  const mv = { ok: true, move: { token: 0, from: -1, to: 0, kind: 'exit' }, captured: [] };
  ludo.enterAttack(st, 'fire', 0, 4, mv);
  assert.equal(st.phase, 'attack');
  assert.equal(st.attack.kind, 'fire');
  assert.equal(st.attack.caster, 0);
  assert.equal(st.attack.block, 4);
  assert.equal(st.attack.targets.length, 1);
  assert.equal(st.pendingMove, mv);
  assert.equal(st.attackSeq, 1);
});

test('api: korban pulang ke base + beku hilang + event cast/hit', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  st.frozen[1][0] = 2;
  ludo.enterAttack(st, 'fire', 0, 4, { ok: true });
  const r = ludo.resolveAttack(st, { player: 1, token: 0 });
  assert.equal(r.ok, true);
  assert.equal(st.players[1].tokens[0].progress, -1);
  assert.equal(st.frozen[1][0], 0);
  const kinds = st.animEvents.map((e) => `${e.kind}:${e.attack}`);
  assert.ok(kinds.includes('attack_cast:fire'));
  assert.ok(kinds.includes('attack_hit:fire'));
  const cast = st.animEvents.find((e) => e.kind === 'attack_cast');
  assert.equal(cast.fromTrack, 4);
  assert.equal(cast.toPlayer, 1);
});

test('api: target palsu (bukan dari daftar server) ditolak', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  ludo.enterAttack(st, 'fire', 0, 4, { ok: true });
  const r = ludo.resolveAttack(st, { player: 2, token: 0 });
  assert.equal(r.ok, false);
  assert.equal(st.players[1].tokens[0].progress, 10);
});

test('es: beku 4 turn; es kedua refresh ke 4 (tidak menumpuk)', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  ludo.enterAttack(st, 'ice', 0, 43, { ok: true });
  assert.equal(ludo.resolveAttack(st, { player: 1, token: 0 }).ok, true);
  assert.equal(st.frozen[1][0], 4);
  st.frozen[1][0] = 2; // sudah berjalan 2 turn
  ludo.enterAttack(st, 'ice', 0, 43, { ok: true });
  ludo.resolveAttack(st, { player: 1, token: 0 });
  assert.equal(st.frozen[1][0], 4);
});

test('racun: poisoned 3 turn + target bagi 2; racun kedua refresh ke 3', () => {
  const st = jahat();
  ludo.enterAttack(st, 'poison', 0, 17, { ok: true });
  assert.equal(ludo.resolveAttack(st, { player: 2 }).ok, true);
  // Rework (Sensei 2026-11-10): the picked color gets halved dice AND
  // the -20% debuff; every OTHER active seat except the caster gets
  // the -20% debuff too; the caster is exempt.
  assert.deepEqual(st.poisoned, [0, 3, 3, 3]);
  assert.deepEqual(st.poisonHalved, [0, 0, 3, 0]);
  st.poisoned[2] = 1;
  st.poisonHalved[2] = 1;
  ludo.enterAttack(st, 'poison', 0, 17, { ok: true });
  ludo.resolveAttack(st, { player: 2 });
  assert.equal(st.poisoned[2], 3);
  assert.equal(st.poisonHalved[2], 3);
});

test('petir: semua lawan aktif kena stun, caster kebal, kursi mati tidak', () => {
  const st = ludo.newGame(['red', 'green', 'yellow'], 'jahat');
  const victims = ludo.applyBolt(st, 0);
  assert.deepEqual(victims, [1, 2]);
  assert.deepEqual(st.stunned, [0, 2, 2, 0]);
  assert.deepEqual(st.boltLuck, [2, 0, 0, 0]);
  const kinds = st.animEvents.map((e) => `${e.kind}:${e.attack}`);
  assert.ok(kinds.includes('attack_cast:bolt'));
  assert.ok(kinds.includes('attack_hit:bolt'));
});

// ---------- poison dice ----------
test('dadu racun: 6->3, 5->3, 4->2, 3->2, 2->1, 1->1', () => {
  assert.deepEqual([6, 5, 4, 3, 2, 1].map((d) => ludo.poisonedRoll(d)), [3, 3, 2, 2, 1, 1]);
});

// ---------- freeze + legalMoves ----------
test('beku: legalMoves mengecualikan bidak beku; keluar base tetap bisa', () => {
  const st = jahat();
  setTrack(st, 0, 0, 10);
  st.frozen[0][0] = 3;
  const moves = ludo.legalMoves(st, 0, 6, 6);
  assert.ok(!moves.some((m) => m.token === 0), 'bidak beku tidak boleh jalan');
  assert.ok(moves.some((m) => m.token === 1 && m.kind === 'exit'), 'bidak base tetap bisa keluar');
});

test('beku: dimakan -> pulang bersih (beku hilang)', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10); // hijau abs 23
  st.frozen[1][0] = 2;
  setTrack(st, 0, 0, 22); // merah abs 22, selangkah sebelum hijau
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.ok, true);
  assert.equal(r.captured.length, 1);
  assert.equal(st.players[1].tokens[0].progress, -1);
  assert.equal(st.frozen[1][0], 0);
});

test('beku: 4 giliran pemilik penuh, bisa jalan lagi di giliran ke-5', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  st.frozen[1][0] = 4;
  st.turn = 0; // giliran merah; korban hijau menunggu
  // Giliran hijau ke-1: beku (4), berakhir -> 3
  ludo.endTurn(st); // merah -> hijau
  assert.equal(st.turn, 1);
  assert.equal(ludo.legalMoves(st, 1, 3, 3).some((m) => m.token === 0), false);
  ludo.endTurn(st); // hijau -> kuning: 4 -> 3
  assert.equal(st.frozen[1][0], 3);
  ludo.endTurn(st); // kuning -> biru
  ludo.endTurn(st); // biru -> merah
  ludo.endTurn(st); // merah -> hijau (giliran ke-2): masih beku (3)
  assert.equal(st.turn, 1);
  assert.equal(st.frozen[1][0], 3);
  assert.equal(ludo.legalMoves(st, 1, 3, 3).some((m) => m.token === 0), false);
  ludo.endTurn(st); // hijau ke-2 berakhir: 3 -> 2
  ludo.endTurn(st); ludo.endTurn(st); ludo.endTurn(st); // kembali ke hijau (ke-3)
  assert.equal(st.turn, 1);
  assert.equal(st.frozen[1][0], 2);
  assert.equal(ludo.legalMoves(st, 1, 3, 3).some((m) => m.token === 0), false);
  ludo.endTurn(st); // hijau ke-3 berakhir: 2 -> 1
  ludo.endTurn(st); ludo.endTurn(st); ludo.endTurn(st); // kembali ke hijau (ke-4)
  assert.equal(st.turn, 1);
  assert.equal(st.frozen[1][0], 1);
  assert.equal(ludo.legalMoves(st, 1, 3, 3).some((m) => m.token === 0), false);
  ludo.endTurn(st); // hijau ke-4 berakhir: 1 -> 0
  assert.equal(st.frozen[1][0], 0);
  ludo.endTurn(st); ludo.endTurn(st); ludo.endTurn(st); // kembali ke hijau (ke-5)
  assert.equal(st.turn, 1);
  assert.equal(ludo.legalMoves(st, 1, 3, 3).some((m) => m.token === 0), true);
});

// ---------- poison + stun turn flow ----------
test('racun: 3 kocokan lalu habis (berkurang di akhir giliran korban)', () => {
  const st = jahat();
  st.poisoned[1] = 3;
  st.turn = 0;
  ludo.endTurn(st); // merah -> hijau (korban belum jalan)
  assert.equal(st.poisoned[1], 3);
  ludo.endTurn(st); // hijau berakhir: 3 -> 2
  assert.equal(st.poisoned[1], 2);
  ludo.endTurn(st); ludo.endTurn(st); ludo.endTurn(st); // kembali ke hijau
  ludo.endTurn(st); // hijau berakhir: 2 -> 1
  assert.equal(st.poisoned[1], 1);
  ludo.endTurn(st); ludo.endTurn(st); ludo.endTurn(st); // kembali ke hijau
  ludo.endTurn(st); // hijau berakhir: 1 -> 0
  assert.equal(st.poisoned[1], 0);
});

test('stun: giliran korban jadi fase stun 2x; passTurn stun bisa; stun habis', () => {
  const st = jahat();
  st.stunned[1] = 2;
  st.turn = 0;
  ludo.endTurn(st); // merah -> hijau (stun ke-1)
  assert.equal(st.turn, 1);
  assert.equal(st.phase, 'stun');
  assert.equal(st.stunSeq, 1);
  assert.equal(ludo.passTurn(st), true); // Next setelah Confirm
  assert.equal(st.stunned[1], 1);
  assert.equal(st.turn, 2);
  assert.equal(st.phase, 'roll');
  ludo.endTurn(st); ludo.endTurn(st); ludo.endTurn(st); // kembali ke hijau (stun ke-2)
  assert.equal(st.turn, 1);
  assert.equal(st.phase, 'stun');
  assert.equal(st.stunSeq, 2);
  assert.equal(ludo.passTurn(st), true);
  assert.equal(st.stunned[1], 0);
  assert.equal(st.turn, 2);
  assert.equal(st.phase, 'roll');
});

test('stun menghabiskan 1 turn racun (refresh rule)', () => {
  const st = jahat();
  st.stunned[1] = 1;
  st.poisoned[1] = 2;
  st.turn = 0;
  ludo.endTurn(st); // -> hijau, fase stun
  assert.equal(st.phase, 'stun');
  ludo.passTurn(st); // giliran stun berakhir tanpa kocok
  assert.equal(st.poisoned[1], 1);
});

// ---------- bot choice ----------
test('bot api/es: pilih bidak musuh progress tertinggi', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  setTrack(st, 2, 0, 30);
  setTrack(st, 3, 0, 5);
  const targets = ludo.attackTargets(st, 'fire', 0);
  const pick = ludo.botChooseAttack(st, 'fire', 0, targets);
  assert.deepEqual([pick.player, pick.token], [2, 0]);
});

test('bot racun: pilih warna lawan total progress tertinggi', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10); setTrack(st, 1, 1, 10); // total 20
  setTrack(st, 2, 0, 30); // total 30
  const targets = ludo.attackTargets(st, 'poison', 0);
  const pick = ludo.botChooseAttack(st, 'poison', 0, targets);
  assert.equal(pick.player, 2);
});

test('bot: tanpa target -> null (pass)', () => {
  const st = jahat();
  assert.equal(ludo.botChooseAttack(st, 'fire', 0, []), null);
});

// ---------- toClient ----------
test('toClient: mode + attack + effects terkirim; normal tanpa efek', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  st.poisoned[2] = 3;
  ludo.enterAttack(st, 'fire', 0, 4, { ok: true });
  const snap = ludo.toClient(st, 0);
  assert.equal(snap.mode, 'jahat');
  assert.equal(snap.attack.kind, 'fire');
  assert.equal(snap.attack.targets.length, 1);
  assert.equal(snap.myPhase, 'attack');
  assert.equal(snap.effects.poisoned[2], 3);
  assert.deepEqual(snap.effects.boltLuck, [0, 0, 0, 0]);
  assert.deepEqual(snap.effects.frozen[0], [0, 0, 0, 0]);
  // Pemain lain melihat waiting, bukan attack.
  assert.equal(ludo.toClient(st, 1).myPhase, 'waiting');
  // Mode normal: attack null, efek kosong.
  const n = ludo.toClient(ludo.newGame(), 0);
  assert.equal(n.mode, 'normal');
  assert.equal(n.attack, null);
  assert.deepEqual(n.effects.poisoned, [0, 0, 0, 0]);
});

// ---------- balancing (Sensei 2026-11-10): racun 3 turn, es 4, petir 2 + hoki ----------
// Racun mengikat GILIRAN, bukan dadu: dalam satu giliran yang diracun,
// korban bisa kocok berkali-kali (bonus roll dari injek / masuk home / 6)
// dan SETIAP kocokan tetap dibagi 2; counter racun hanya berkurang di
// akhir giliran (endTurn). Server punya satu jalur kocok (doLudoRoll),
// jadi tes engine ini mengunci komposisi rollDice + poisonedRoll +
// afterMoveFlow yang menjamin aturan itu.
test('racun: mengikat giliran — bonus roll (injek) dalam giliran yang sama tetap diracun', () => {
  const st = jahat();
  setTrack(st, 0, 0, 18); // merah abs 18
  setAbs(st, 1, 0, 20); // hijau abs 20 (bukan aman; hijau progress 7)
  st.poisoned[0] = 3;
  st.poisonHalved[0] = 3;
  st.turn = 0;
  // Kocokan 1: dadu asli 4 (rand 0.85; tier 3-base 60% - 20% debuff
  // = 40%: 4 di [0.76, 0.88)) -> racun jadi 2.
  const real1 = ludo.rollDice(st, () => 0.85);
  assert.equal(real1, 4);
  const eff1 = ludo.poisonedRoll(real1);
  assert.equal(eff1, 2);
  // Jalan 2 langkah -> injek hijau -> bonus roll (extra).
  st.dice = eff1; st.steps = eff1;
  const r = ludo.applyMove(st, 0, 0, eff1, eff1);
  assert.equal(r.ok, true);
  assert.equal(r.captured.length, 1);
  assert.equal(ludo.afterMoveFlow(st, r).extra, true);
  // Kocokan bonus: dadu asli 6 (rand 0.0) -> racun TETAP jadi 3, bukan 6.
  const real2 = ludo.rollDice(st, () => 0.0);
  assert.equal(real2, 6);
  assert.equal(ludo.poisonedRoll(real2), 3);
  // Racun tidak berkurang karena kocokan — hanya akhir giliran yang mengurangi.
  assert.equal(st.poisoned[0], 3);
});

test('petir: stun 2 giliran + hoki +10 poin di atas tier caster; batas distribusi deterministik', () => {
  const st = ludo.newGame(['red', 'green', 'yellow'], 'jahat');
  const victims = ludo.applyBolt(st, 0);
  assert.deepEqual(victims, [1, 2]);
  assert.deepEqual(st.stunned, [0, 2, 2, 0]);
  assert.deepEqual(st.boltLuck, [2, 0, 0, 0]);
  st.turn = 0;
  // Caster merah: 4 di sangkar -> tier 75% + 10 = 85% enam; sisa 15%
  // dibagi rata ke 1-5 (3% tiap angka): 1:[0.85,0.88), 5:[0.97,1).
  assert.equal(ludo.rollDice(st, () => 0.79), 6);
  assert.equal(ludo.rollDice(st, () => 0.84), 6);
  assert.equal(ludo.rollDice(st, () => 0.85), 1);
  assert.equal(ludo.rollDice(st, () => 0.87), 1);
  assert.equal(ludo.rollDice(st, () => 0.88), 2);
  assert.equal(ludo.rollDice(st, () => 0.96), 4);
  assert.equal(ludo.rollDice(st, () => 0.97), 5);
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
  // Cap 6: sixCount 3 -> tidak dapat 6 walau hoki aktif.
  st.sixCount = 3;
  assert.equal(ludo.rollDice(st, () => 0.0), 1);
});

test('petir: hoki habis setelah 2 giliran caster', () => {
  const st = jahat();
  ludo.applyBolt(st, 0);
  assert.equal(st.boltLuck[0], 2);
  st.turn = 0;
  ludo.endTurn(st); // merah berakhir: 2 -> 1
  assert.equal(st.boltLuck[0], 1);
  ludo.endTurn(st); ludo.endTurn(st); ludo.endTurn(st); // kembali ke merah
  assert.equal(st.turn, 0);
  ludo.endTurn(st); // merah berakhir: 1 -> 0
  assert.equal(st.boltLuck[0], 0);
});

test('petir: hoki + racun — dadu asli 6 tetap dibagi 2 (target)', () => {
  const st = jahat();
  st.boltLuck[0] = 2;
  st.poisoned[0] = 3;
  st.poisonHalved[0] = 3;
  st.turn = 0;
  // Stacking (Sensei 2026-11-10): tier 75% + 10 (hoki) - 20 (racun)
  // = 65% enam; rand 0.0 -> 6, lalu racun membagi 2 jadi 3.
  const real = ludo.rollDice(st, () => 0.0);
  assert.equal(real, 6); // hoki memberi 6 asli...
  assert.equal(ludo.poisonedRoll(real), 3); // ...tapi racun tetap membagi 2
});
