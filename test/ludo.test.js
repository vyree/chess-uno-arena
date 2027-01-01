'use strict';
// Ludo classic engine tests (rebuilt 2026-11-04, Sensei):
// no cards — classic rules + phase machine + animation events.
const test = require('node:test');
const assert = require('node:assert');
const ludo = require('../game/ludo');

function fresh() { return ludo.newGame(); }
function setTrack(st, player, token, progress) {
  st.players[player].tokens[token].progress = progress;
}

// ---------- classic rules ----------
test('dadu 6: jalan dulu, lalu giliran yang sama kocok lagi', () => {
  const st = fresh();
  st.dice = 6; st.sixCount = 1;
  setTrack(st, 0, 0, 10);
  const r = ludo.applyMove(st, 0, 0, 6, 6);
  assert.equal(r.ok, true);
  const f = ludo.afterMoveFlow(st, r);
  assert.equal(f.extra, true);
  assert.equal(st.turn, 0);
  assert.equal(st.phase, ludo.PHASE_ROLL);
});

test('cap 6 tersembunyi: kocokan ke-4 setelah 3x enam bukan 6', () => {
  const st = fresh();
  st.sixCount = 3;
  for (let i = 0; i < 50; i++) {
    const d = ludo.rollDice(st, () => 0.999);
    assert.ok(d >= 1 && d <= 5, `dadu harus 1-5, dapat ${d}`);
  }
});

// ---------- weighted "lucky" dice v3 (Sensei 2026-11-06, P1) ----------
// Tujuan: percepat game — bidak lebih cepat keluar dari sangkar.
// HANYA dadu yang diubah (animasi + timer + aturan tidak disentuh).
// Single random call, distribusi eksplisit.
test('dadu hoki v3: 4 di sangkar -> 6:75%, 1-5:5% each', () => {
  const st = fresh();
  st.turn = 0; // all 4 in base
  assert.equal(ludo.rollDice(st, () => 0.0), 6);   // <0.75 -> 6
  assert.equal(ludo.rollDice(st, () => 0.74), 6);  // <0.75 -> 6
  assert.equal(ludo.rollDice(st, () => 0.75), 1);  // 0.75-0.80 -> 1
  assert.equal(ludo.rollDice(st, () => 0.79), 1);
  assert.equal(ludo.rollDice(st, () => 0.80), 2);  // 0.80-0.85 -> 2
  assert.equal(ludo.rollDice(st, () => 0.84), 2);
  assert.equal(ludo.rollDice(st, () => 0.85), 3);  // 0.85-0.90 -> 3
  assert.equal(ludo.rollDice(st, () => 0.89), 3);
  assert.equal(ludo.rollDice(st, () => 0.90), 4);  // 0.90-0.95 -> 4
  assert.equal(ludo.rollDice(st, () => 0.94), 4);
  assert.equal(ludo.rollDice(st, () => 0.95), 5);  // 0.95-1.0 -> 5
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

test('dadu hoki v3: 3 di sangkar -> 6:60%, 1-5:8% each', () => {
  const st = fresh();
  st.turn = 0;
  setTrack(st, 0, 0, 10); // 1 out, 3 in base
  assert.equal(ludo.rollDice(st, () => 0.0), 6);   // <0.60 -> 6
  assert.equal(ludo.rollDice(st, () => 0.59), 6);
  assert.equal(ludo.rollDice(st, () => 0.60), 1);  // 0.60-0.68 -> 1
  assert.equal(ludo.rollDice(st, () => 0.67), 1);
  assert.equal(ludo.rollDice(st, () => 0.68), 2);  // 0.68-0.76 -> 2
  assert.equal(ludo.rollDice(st, () => 0.75), 2);
  assert.equal(ludo.rollDice(st, () => 0.76), 3);  // 0.76-0.84 -> 3
  assert.equal(ludo.rollDice(st, () => 0.83), 3);
  assert.equal(ludo.rollDice(st, () => 0.84), 4);  // 0.84-0.92 -> 4
  assert.equal(ludo.rollDice(st, () => 0.91), 4);
  assert.equal(ludo.rollDice(st, () => 0.92), 5);  // 0.92-1.0 -> 5
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

test('dadu hoki v3: 2 di sangkar -> 6:40%, 1-5:12% each', () => {
  const st = fresh();
  st.turn = 0;
  setTrack(st, 0, 0, 10);
  setTrack(st, 0, 1, 20); // 2 out, 2 in base
  assert.equal(ludo.rollDice(st, () => 0.0), 6);   // <0.40 -> 6
  assert.equal(ludo.rollDice(st, () => 0.39), 6);
  assert.equal(ludo.rollDice(st, () => 0.40), 1);  // 0.40-0.52 -> 1
  assert.equal(ludo.rollDice(st, () => 0.51), 1);
  assert.equal(ludo.rollDice(st, () => 0.52), 2);  // 0.52-0.64 -> 2
  assert.equal(ludo.rollDice(st, () => 0.63), 2);
  assert.equal(ludo.rollDice(st, () => 0.64), 3);  // 0.64-0.76 -> 3
  assert.equal(ludo.rollDice(st, () => 0.75), 3);
  assert.equal(ludo.rollDice(st, () => 0.76), 4);  // 0.76-0.88 -> 4
  assert.equal(ludo.rollDice(st, () => 0.87), 4);
  assert.equal(ludo.rollDice(st, () => 0.88), 5);  // 0.88-1.0 -> 5
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

test('dadu hoki v3: 1 di sangkar -> normal uniform (1/6 tiap angka)', () => {
  const st = fresh();
  st.turn = 0;
  setTrack(st, 0, 0, 10);
  setTrack(st, 0, 1, 20);
  setTrack(st, 0, 2, 30); // 3 out -> no weighting
  // Unified formula (Sensei 2026-11-10): the same 1/6 distribution,
  // only the rand->face mapping moved (6 first, then 1-5 in order).
  assert.equal(ludo.rollDice(st, () => 0.0), 6);
  assert.equal(ludo.rollDice(st, () => 0.16), 6);
  assert.equal(ludo.rollDice(st, () => 0.17), 1);
  assert.equal(ludo.rollDice(st, () => 0.33), 1);
  assert.equal(ludo.rollDice(st, () => 0.34), 2);
  assert.equal(ludo.rollDice(st, () => 0.5), 3);
  assert.equal(ludo.rollDice(st, () => 0.67), 4);
  assert.equal(ludo.rollDice(st, () => 0.84), 5);
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

test('dadu hoki v2: 6-cap tetap berlaku', () => {
  const st = fresh();
  st.turn = 0;
  st.sixCount = 3;
  for (let i = 0; i < 50; i++) {
    const d = ludo.rollDice(st, () => 0.0);
    assert.ok(d >= 1 && d <= 5, `6-cap: harus 1-5, dapat ${d}`);
  }
});

test('keluar base hanya dadu asli 6', () => {
  const st = fresh();
  assert.equal(ludo.legalMoves(st, 0, 5, 5).length, 0);
  const moves = ludo.legalMoves(st, 0, 6, 6);
  assert.equal(moves.length, 4);
  assert.ok(moves.every((m) => m.kind === 'exit' && m.from === -1 && m.to === 0));
});

test('makan: mendarat tepat di token lawan non-aman memulangkannya', () => {
  const st = fresh();
  setTrack(st, 0, 0, 8); // abs 8 -> +1 = abs 9
  setTrack(st, 1, 0, 48); // player 1 abs (13+48)%52 = 9
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.ok, true);
  assert.equal(r.captured.length, 1);
  assert.equal(st.players[1].tokens[0].progress, -1);
});

test('P5: capture dihitung per pemain (st.captures)', () => {
  const st = fresh();
  assert.deepEqual(st.captures, [0, 0, 0, 0], 'awal: belum ada yang makan');
  setTrack(st, 0, 0, 8); // abs 8 -> +1 = abs 9
  setTrack(st, 1, 0, 48); // player 1 abs (13+48)%52 = 9
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.captured.length, 1);
  assert.equal(st.captures[0], 1, 'pemakan tercatat 1×');
  assert.equal(st.captures[1], 0, 'korban tidak tercatat');
  // Petak aman: tidak ada yang dimakan, counter tidak naik.
  const st2 = fresh();
  setTrack(st2, 0, 0, 7); // abs 7 -> +1 = abs 8 (safe)
  setTrack(st2, 1, 0, 47); // player 1 abs (13+47)%52 = 8 (safe)
  const r2 = ludo.applyMove(st2, 0, 0, 1, 1);
  assert.equal(r2.captured.length, 0);
  assert.equal(st2.captures[0], 0, 'petak aman: counter tetap 0');
});

test('petak aman: token di petak aman tidak bisa dimakan', () => {
  const st = fresh();
  setTrack(st, 0, 0, 7); // abs 7 -> +1 = abs 8 (safe)
  setTrack(st, 1, 0, 47); // player 1 abs (13+47)%52 = 8 (safe)
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.ok, true);
  assert.equal(r.captured.length, 0);
  assert.equal(st.players[1].tokens[0].progress, 47);
});

test('masuk home butuh angka pas: overshoot ditolak', () => {
  const st = fresh();
  setTrack(st, 0, 0, 55);
  assert.equal(ludo.legalMoves(st, 0, 2, 2).filter((m) => m.token === 0).length, 0);
  const ok = ludo.legalMoves(st, 0, 1, 1).find((m) => m.token === 0);
  assert.equal(ok.kind, 'home');
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.enteredHome, true);
});

test('token di 56 sudah finish: tidak ada langkah legal (Sensei 2026-11-06)', () => {
  const st = fresh();
  setTrack(st, 0, 0, 56);
  assert.equal(ludo.homeCount(st, 0), 1);
  assert.equal(ludo.legalMoves(st, 0, 1, 1).filter((m) => m.token === 0).length, 0);
  assert.equal(ludo.legalMoves(st, 0, 6, 6).filter((m) => m.token === 0).length, 0);
});

test('extra turn saat makan', () => {
  const st = fresh();
  setTrack(st, 0, 0, 8);
  setTrack(st, 1, 0, 48);
  st.dice = 1;
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  const f = ludo.afterMoveFlow(st, r);
  assert.equal(f.extra, true);
  assert.equal(st.turn, 0);
});

test('extra turn saat masuk home', () => {
  const st = fresh();
  setTrack(st, 0, 0, 55);
  st.dice = 1;
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  const f = ludo.afterMoveFlow(st, r);
  assert.equal(f.extra, true);
});

test('giliran pindah kalau tidak ada extra (via Next manual)', () => {
  const st = fresh();
  setTrack(st, 0, 0, 10);
  st.dice = 3;
  const r = ludo.applyMove(st, 0, 0, 3, 3);
  assert.equal(r.captured.length, 0);
  const f = ludo.afterMoveFlow(st, r);
  assert.equal(f.extra, false);
  // Manual Next (Sensei 2026-11-04): turn TIDAK auto pindah
  assert.equal(st.phase, ludo.PHASE_NEXT);
  assert.equal(st.turn, 0);
  // Setelah klik Next -> pindah
  assert.equal(ludo.passTurn(st), true);
  assert.equal(st.turn, 1);
  assert.equal(st.phase, ludo.PHASE_ROLL);
});

test('pemenang: 4 token home → over', () => {
  const st = fresh();
  for (let t = 0; t < 3; t++) setTrack(st, 2, t, 56);
  setTrack(st, 2, 3, 55);
  st.dice = 1;
  const r = ludo.applyMove(st, 2, 3, 1, 1);
  const f = ludo.afterMoveFlow(st, r);
  assert.equal(f.over, true);
  assert.equal(st.winner, 2);
  assert.equal(st.phase, ludo.PHASE_OVER);
});

// ---------- phase machine ----------
test('phase: roll -> move -> next -> roll (manual)', () => {
  const st = fresh();
  assert.equal(st.phase, ludo.PHASE_ROLL);
  st.dice = 3; st.steps = 3; st.phase = ludo.PHASE_MOVE;
  setTrack(st, 0, 0, 10);
  const r = ludo.applyMove(st, 0, 0, 3, 3);
  ludo.afterMoveFlow(st, r);
  // Manual Next (Sensei 2026-11-04): move -> next, bukan langsung roll
  assert.equal(st.phase, ludo.PHASE_NEXT);
  assert.equal(st.turn, 0);
  ludo.passTurn(st);
  assert.equal(st.phase, ludo.PHASE_ROLL);
  assert.equal(st.turn, 1);
});

test('myPhase: pemegang giliran dapat phase, lainnya waiting', () => {
  const st = fresh();
  st.phase = ludo.PHASE_MOVE;
  assert.equal(ludo.toClient(st, 0).myPhase, ludo.PHASE_MOVE);
  assert.equal(ludo.toClient(st, 1).myPhase, ludo.PHASE_WAITING);
  assert.equal(ludo.toClient(st, 3).myPhase, ludo.PHASE_WAITING);
});

test('endTurn: giliran pindah + phase roll + sixCount reset', () => {
  const st = fresh();
  st.sixCount = 2; st.dice = 4; st.steps = 4;
  ludo.endTurn(st);
  assert.equal(st.turn, 1);
  assert.equal(st.phase, ludo.PHASE_ROLL);
  assert.equal(st.sixCount, 0);
  assert.equal(st.dice, null);
});

// ---------- animation events ----------
test('animEvents: id monotonik naik', () => {
  const st = fresh();
  ludo.pushAnim(st, { kind: 'dice', player: 0, value: 4 });
  ludo.pushAnim(st, { kind: 'move', player: 0, token: 1, from: 10, to: 14 });
  assert.equal(st.animEvents.length, 2);
  assert.ok(st.animEvents[1].id > st.animEvents[0].id);
});

test('animEvents: dibersihkan tiap transisi baru', () => {
  const st = fresh();
  ludo.pushAnim(st, { kind: 'dice', player: 0, value: 4 });
  ludo.clearAnim(st);
  assert.equal(st.animEvents.length, 0);
  ludo.pushAnim(st, { kind: 'dice', player: 1, value: 2 });
  assert.equal(st.animEvents.length, 1);
  assert.equal(st.animEvents[0].player, 1);
});

test('toClient membawa animEvents + playerRolls + log', () => {
  const st = fresh();
  st.playerRolls[0] = 5;
  ludo.pushAnim(st, { kind: 'dice', player: 0, value: 5 });
  ludo.pushLog(st, 'tes log');
  const c = ludo.toClient(st, 0);
  assert.equal(c.animEvents.length, 1);
  assert.equal(c.animEvents[0].kind, 'dice');
  assert.deepEqual(c.playerRolls, [5, null, null, null]);
  assert.deepEqual(c.log, ['tes log']);
});

test('log: maksimal 50 entri', () => {
  const st = fresh();
  for (let i = 0; i < 70; i++) ludo.pushLog(st, `e${i}`);
  assert.equal(st.log.length, 50);
  assert.equal(st.log[0], 'e20');
});

test('legalMoves hanya untuk pemegang giliran di phase move', () => {
  const st = fresh();
  st.phase = ludo.PHASE_MOVE; st.dice = 6; st.steps = 6;
  assert.ok(ludo.toClient(st, 0).legalMoves.length > 0);
  assert.equal(ludo.toClient(st, 1).legalMoves.length, 0);
  st.phase = ludo.PHASE_ROLL;
  assert.equal(ludo.toClient(st, 0).legalMoves.length, 0);
});

// ---------- bot ----------
test('bot: prioritas keluar base, lalu makan', () => {
  const st = fresh();
  const moves = ludo.legalMoves(st, 0, 6, 6);
  const mv = ludo.botChooseMove(st, 0, moves);
  assert.equal(mv.kind, 'exit');
  setTrack(st, 0, 0, 8);
  setTrack(st, 1, 0, 48);
  const mv2 = ludo.botChooseMove(st, 0, ludo.legalMoves(st, 0, 1, 1));
  assert.equal(mv2.token, 0); // makan
});

// ---------- active seats: game 2-3 pemain tanpa bot (bug Sensei 6 Nov) ----------
test('newGame 2 warna: hanya 2 kursi aktif, giliran bolak-balik 0<->1', () => {
  const st = ludo.newGame(['red', 'blue']);
  assert.deepEqual(st.players.map((p) => p.active), [true, false, false, true]);
  assert.deepEqual(st.players.map((p) => p.color), ['red', 'green', 'yellow', 'blue']);
  // Giliran: 0 -> 1 (blue) -> 0, tidak pernah ke kursi kosong 1/2.
  st.turn = 0;
  ludo.endTurn(st);
  assert.equal(st.turn, 3, 'dari red (0) langsung ke blue (3), skip green+yellow');
  ludo.endTurn(st);
  assert.equal(st.turn, 0, 'dari blue (3) kembali ke red (0)');
});

test('checkWinner: kursi kosong tidak bisa menang', () => {
  const st = ludo.newGame(['red', 'blue']);
  // Isi SEMUA bidak kursi kosong (green) ke home — tetap bukan pemenang.
  st.players[1].tokens.forEach((t) => { t.progress = 56; });
  assert.equal(ludo.checkWinner(st), null);
  // Pemenang sah: red 4 bidak home.
  st.players[0].tokens.forEach((t) => { t.progress = 56; });
  assert.equal(ludo.checkWinner(st), 0);
});
