'use strict';
/**
 * Rocket & Black Holes engine tests (Sensei 2026-12-27).
 * Locked design: 6x40=240 boustrophedon tower, 12 rockets, 12 black
 * holes, 2-8 players, TWO dice summed (2-12), extra turn ONLY on
 * double six (6+6, chains allowed, finisher gets none), exact-240
 * finish with bounce-back, complete ranking, bump back 3 (min 1),
 * no chaining. Plus the server-side 25% portal guidance: each roll
 * has a fixed 25% chance to be directed onto a reachable rocket /
 * black-hole entrance; no guidance flag may leak to client state,
 * animation events, roll results, or logs.
 *
 * RNG contract under test (exactly 3 draws per roll): draw 1 is the
 * guidance draw (< 0.25 directs, when a target is reachable), draws
 * 2-3 are target pick + face-pair pick (guided) or the two fair
 * dice (otherwise).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const rocket = require('../game/rocket.js');

// RNG seams. face(n): a draw that rolls die face n. seq([...]): a
// scripted draw sequence that fails loudly if over-consumed.
const face = (n) => (n - 0.5) / 6;
function seq(values) {
  let i = 0;
  const rand = () => {
    if (i >= values.length) throw new Error('rand sequence habis');
    return values[i++];
  };
  rand.used = () => i;
  return rand;
}
// Fair (unguided) roll of faces a+b: guidance draw 0.5 >= 0.25.
const fair = (a, b) => seq([0.5, face(a), face(b)]);
// Guided roll: guidance draw g (< 0.25), then target + pair picks.
const guided = (targetPick, pairPick, g = 0.1) => seq([g, targetPick, pairPick]);
// Deterministic PRNG for the statistical tests.
function mulberry32(a) {
  return function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('rocket: pasangan terkunci persis desain Sensei', () => {
  assert.deepEqual(rocket.ROCKETS, [
    { id: 'R1', from: 3, to: 31 }, { id: 'R2', from: 18, to: 46 },
    { id: 'R3', from: 37, to: 66 }, { id: 'R4', from: 55, to: 84 },
    { id: 'R5', from: 74, to: 103 }, { id: 'R6', from: 93, to: 122 },
    { id: 'R7', from: 112, to: 141 }, { id: 'R8', from: 131, to: 160 },
    { id: 'R9', from: 150, to: 179 }, { id: 'R10', from: 169, to: 198 },
    { id: 'R11', from: 188, to: 217 }, { id: 'R12', from: 207, to: 233 },
  ]);
  assert.deepEqual(rocket.BLACK_HOLES, [
    { id: 'B1', from: 26, to: 9 }, { id: 'B2', from: 45, to: 24 },
    { id: 'B3', from: 64, to: 43 }, { id: 'B4', from: 83, to: 60 },
    { id: 'B5', from: 102, to: 81 }, { id: 'B6', from: 121, to: 98 },
    { id: 'B7', from: 140, to: 119 }, { id: 'B8', from: 159, to: 136 },
    { id: 'B9', from: 178, to: 157 }, { id: 'B10', from: 197, to: 174 },
    { id: 'B11', from: 216, to: 195 }, { id: 'B12', from: 232, to: 205 },
  ]);
  // Locked lift/drop ranges: rockets +26..29, black holes -17..27.
  for (const r of rocket.ROCKETS) {
    assert.ok(r.to - r.from >= 26 && r.to - r.from <= 29, `${r.id} naik ${r.to - r.from}`);
  }
  for (const b of rocket.BLACK_HOLES) {
    assert.ok(b.from - b.to >= 17 && b.from - b.to <= 27, `${b.id} turun ${b.from - b.to}`);
  }
});

test('rocket: tidak ada tujuan portal yang juga pintu masuk (tidak berantai)', () => {
  const entrances = new Set([
    ...rocket.ROCKETS.map((r) => r.from),
    ...rocket.BLACK_HOLES.map((b) => b.from),
  ]);
  for (const p of [...rocket.ROCKETS, ...rocket.BLACK_HOLES]) {
    assert.ok(!entrances.has(p.to), `${p.id} tujuan ${p.to} adalah pintu masuk`);
    assert.ok(p.from >= 1 && p.from <= 240 && p.to >= 1 && p.to <= 240);
  }
  // Rockets always go up, black holes always go down.
  for (const r of rocket.ROCKETS) assert.ok(r.to > r.from, r.id);
  for (const b of rocket.BLACK_HOLES) assert.ok(b.to < b.from, b.id);
});

test('rocket: geometri boustrophedon 6x40', () => {
  assert.equal(rocket.COLS, 6);
  assert.equal(rocket.ROWS, 40);
  assert.equal(rocket.TILES, 240);
  assert.equal(rocket.FINISH_TILE, 240);
  assert.deepEqual(rocket.tileToRowCol(1), { row: 0, col: 0 });
  assert.deepEqual(rocket.tileToRowCol(6), { row: 0, col: 5 });
  assert.deepEqual(rocket.tileToRowCol(7), { row: 1, col: 5 });
  assert.deepEqual(rocket.tileToRowCol(12), { row: 1, col: 0 });
  assert.deepEqual(rocket.tileToRowCol(13), { row: 2, col: 0 });
  assert.deepEqual(rocket.tileToRowCol(240), { row: 39, col: 0 });
  assert.deepEqual(rocket.tileToRowCol(235), { row: 39, col: 5 });
  for (let t = 1; t <= 240; t++) {
    const { row, col } = rocket.tileToRowCol(t);
    assert.equal(rocket.rowColToTile(row, col), t, `tile ${t}`);
  }
  assert.equal(rocket.tileToRowCol(0), null);
  assert.equal(rocket.tileToRowCol(241), null);
  assert.equal(rocket.rowColToTile(40, 0), null);
});

test('rocket: 2-8 pemain, 8 warna seat, mulai di kotak 1, dadu kosong', () => {
  for (const n of [2, 3, 4, 5, 6, 7, 8]) {
    const st = rocket.newGame(n);
    assert.equal(st.players.length, n);
    assert.ok(st.players.every((p) => p.position === 1 && !p.finished && p.rank === null));
    assert.equal(new Set(st.players.map((p) => p.color)).size, n, 'warna unik per seat');
    assert.equal(st.dice, null);
    assert.equal(st.lastRoll, null);
    assert.deepEqual(st.playerRolls, new Array(n).fill(null));
  }
  assert.equal(rocket.PLAYER_COLORS.length, 8);
  assert.throws(() => rocket.newGame(1), RangeError);
  assert.throws(() => rocket.newGame(9), RangeError);
  assert.throws(() => rocket.newGame(2.5), RangeError);
});

test('rocket: dua dadu dijumlahkan, state + event roll sesuai kontrak client', () => {
  const st = rocket.newGame(2);
  const rand = fair(2, 2); // total 4: 1 -> 5
  const r = rocket.roll(st, rand);
  assert.equal(rand.used(), 3, 'tepat 3 draw RNG per lemparan');
  assert.equal(r.ok, true);
  assert.deepEqual(r.dice, [2, 2]);
  assert.equal(r.roll, 4);
  assert.deepEqual(r.path, [2, 3, 4, 5]);
  assert.equal(r.from, 1);
  assert.equal(r.landed, 5);
  assert.equal(r.to, 5);
  assert.equal(st.players[0].position, 5);
  assert.equal(st.turn, 1);
  // Client contract: st.dice = [a, b], st.lastRoll = total,
  // st.playerRolls[seat] = total.
  assert.deepEqual(st.dice, [2, 2]);
  assert.equal(st.lastRoll, 4);
  assert.equal(st.lastRollSeat, 0);
  assert.deepEqual(st.playerRolls, [4, null]);
  const kinds = st.animEvents.map((e) => e.kind);
  assert.deepEqual(kinds, ['roll', 'move', 'turn']);
  // Anim contract: { kind:'roll', seat, dice:[a,b], value:total }.
  assert.deepEqual(st.animEvents[0],
    { id: 1, kind: 'roll', seat: 0, dice: [2, 2], value: 4 });
  const mv = st.animEvents.find((e) => e.kind === 'move');
  assert.deepEqual(mv.path, [2, 3, 4, 5]);
  assert.equal(mv.seat, 0);
  const ids = st.animEvents.map((e) => e.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
});

test('rocket: mendarat di rocket naik ke pasangannya', () => {
  const st = rocket.newGame(2);
  const r = rocket.roll(st, fair(1, 1)); // total 2: 1 -> 3 = R1 -> 31
  assert.deepEqual(r.path, [2, 3]);
  assert.deepEqual(r.rocket, { id: 'R1', from: 3, to: 31 });
  assert.equal(r.blackhole, null);
  assert.equal(st.players[0].position, 31);
  const ev = st.animEvents.find((e) => e.kind === 'rocket');
  assert.deepEqual(
    { seat: ev.seat, from: ev.from, to: ev.to },
    { seat: 0, from: 3, to: 31 },
  );
  assert.equal(st.animEvents[2], ev); // sequenced after roll + move
});

test('rocket: mendarat di black hole turun ke pasangannya', () => {
  const st = rocket.newGame(2);
  st.players[0].position = 23;
  const r = rocket.roll(st, fair(1, 2)); // total 3: 23 -> 26 = B1 -> 9
  assert.deepEqual(r.blackhole, { id: 'B1', from: 26, to: 9 });
  assert.equal(st.players[0].position, 9);
  assert.ok(st.animEvents.some((e) => e.kind === 'blackhole' && e.from === 26 && e.to === 9));
});

test('rocket: melewati pintu masuk tidak memicu portal', () => {
  const st = rocket.newGame(2);
  const r = rocket.roll(st, fair(1, 2)); // total 3: 1 -> 4, passes 3 (R1)
  assert.equal(r.rocket, null);
  assert.equal(st.players[0].position, 4);
});

test('rocket: double enam 6+6 = giliran ekstra, berantai boleh', () => {
  const st = rocket.newGame(3);
  st.players[0].position = 13;
  let r = rocket.roll(st, fair(6, 6)); // total 12: 13 -> 25
  assert.equal(r.roll, 12);
  assert.equal(r.extraTurn, true);
  assert.equal(st.turn, 0, 'giliran tetap seat 0');
  assert.ok(st.animEvents.some((e) => e.kind === 'extraTurn' && e.seat === 0));
  r = rocket.roll(st, fair(6, 6)); // 25 -> 37 = R3 -> 66, still extra
  assert.equal(r.extraTurn, true);
  assert.deepEqual(r.rocket, { id: 'R3', from: 37, to: 66 });
  assert.equal(st.turn, 0);
  r = rocket.roll(st, fair(1, 2)); // total 3: 66 -> 69, turn passes
  assert.equal(r.extraTurn, false);
  assert.equal(st.turn, 1);
});

test('rocket: bukan double enam tidak pernah ekstra (termasuk total besar)', () => {
  // Face-based predicate: only [6, 6]. With faces 1-6 a total of 12
  // can only be 6+6 in game, but the rule checks faces, not the sum.
  assert.equal(rocket.isDoubleSix([6, 6]), true);
  assert.equal(rocket.isDoubleSix([6, 5]), false);
  assert.equal(rocket.isDoubleSix([5, 6]), false);
  assert.equal(rocket.isDoubleSix([7, 5]), false, 'total 12 bukan dari muka = bukan ekstra');
  assert.equal(rocket.isDoubleSix([1, 1]), false);
  assert.equal(rocket.isDoubleSix(null), false);
  for (const [a, b] of [[6, 5], [5, 6], [6, 1], [5, 5], [1, 1]]) {
    const st = rocket.newGame(2);
    const r = rocket.roll(st, fair(a, b));
    assert.equal(r.extraTurn, false, `${a}+${b} tidak ekstra`);
    assert.equal(st.turn, 1, `${a}+${b} giliran pindah`);
    assert.ok(!st.animEvents.some((e) => e.kind === 'extraTurn'));
  }
});

test('rocket: finish tepat 240 memakai total, kelebihan memantul mundur', () => {
  const st = rocket.newGame(3);
  st.players[0].position = 238;
  let r = rocket.roll(st, fair(2, 2)); // total 4: 238->239->240->239->238
  assert.deepEqual(r.path, [239, 240, 239, 238]);
  assert.equal(r.landed, 238);
  assert.equal(r.finish, null);
  assert.equal(st.players[0].position, 238);
  st.turn = 0;
  r = rocket.roll(st, fair(1, 1)); // total 2: 238 -> 240 exact
  assert.deepEqual(r.path, [239, 240]);
  assert.deepEqual(r.finish, { seat: 0, rank: 1 });
  assert.equal(st.players[0].finished, true);
  assert.equal(st.over, false, '2 pemain tersisa, game lanjut');
  assert.equal(st.turn, 1, 'finisher keluar dari giliran');
});

test('rocket: finisher double enam tidak dapat giliran ekstra', () => {
  const st = rocket.newGame(3);
  st.players[0].position = 228;
  const r = rocket.roll(st, fair(6, 6)); // total 12: 228 -> 240
  assert.deepEqual(r.finish, { seat: 0, rank: 1 });
  assert.equal(r.extraTurn, false);
  assert.equal(st.turn, 1);
});

test('rocket: peringkat lengkap, pemain terakhir otomatis terakhir', () => {
  const st = rocket.newGame(4);
  const finishSeat = (seat) => {
    st.turn = seat;
    st.players[seat].position = 238;
    return rocket.roll(st, fair(1, 1)); // total 2 -> 240
  };
  assert.deepEqual(finishSeat(2).finish, { seat: 2, rank: 1 });
  assert.equal(st.over, false);
  assert.deepEqual(finishSeat(0).finish, { seat: 0, rank: 2 });
  const r = finishSeat(3);
  assert.deepEqual(r.finish, { seat: 3, rank: 3 });
  assert.deepEqual(r.autoFinish, { seat: 1, rank: 4 });
  assert.equal(r.over, true);
  assert.equal(st.over, true);
  assert.equal(st.winner, 2);
  assert.deepEqual(st.ranking, [2, 0, 3, 1]);
  assert.deepEqual(st.players.map((p) => p.rank), [2, 4, 1, 3]);
  assert.ok(st.animEvents.some((e) => e.kind === 'finish' && e.seat === 1 && e.auto === true));
  assert.equal(rocket.roll(st, fair(1, 1)).ok, false);
});

test('rocket: 8 pemain peringkat 1-8 lengkap', () => {
  const st = rocket.newGame(8);
  for (let seat = 0; seat < 7; seat++) {
    st.turn = seat;
    st.players[seat].position = 238;
    const r = rocket.roll(st, fair(1, 1));
    assert.deepEqual(r.finish, { seat, rank: seat + 1 });
  }
  assert.equal(st.over, true);
  assert.deepEqual(st.ranking, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(st.players[7].rank, 8);
});

test('rocket: giliran melewati finisher', () => {
  const st = rocket.newGame(3);
  st.players[1].finished = true;
  st.players[1].rank = 1;
  st.ranking = [1];
  st.players[0].position = 10;
  st.turn = 0;
  rocket.roll(st, fair(1, 1)); // seat 0 -> next unfinished is seat 2
  assert.equal(st.turn, 2);
});

test('rocket: tabrakan lawan mundur 3', () => {
  const st = rocket.newGame(3);
  st.players[0].position = 10;
  st.players[1].position = 13;
  st.players[2].position = 50;
  const r = rocket.roll(st, fair(1, 2)); // total 3: 10 -> 13, bump 13 -> 10
  assert.deepEqual(r.bumps, [{ seat: 1, from: 13, to: 10 }]);
  assert.equal(st.players[1].position, 10);
  assert.equal(st.players[0].position, 13);
  const ev = st.animEvents.find((e) => e.kind === 'bump');
  assert.deepEqual({ seat: ev.seat, by: ev.by, from: ev.from, to: ev.to },
    { seat: 1, by: 0, from: 13, to: 10 });
});

test('rocket: tabrakan mundur min kotak 1', () => {
  const st = rocket.newGame(2);
  st.players[0].position = 2;
  st.players[1].position = 4;
  const r = rocket.roll(st, fair(1, 1)); // 2 -> 4, bump 4 -> 1 (kotak min)
  assert.deepEqual(r.bumps, [{ seat: 1, from: 4, to: 1 }]);
  assert.equal(st.players[1].position, 1);
});

test('rocket: bump ke kotak portal tidak memicu portal', () => {
  const st = rocket.newGame(2);
  st.players[0].position = 27;
  st.players[1].position = 29;
  const r = rocket.roll(st, fair(1, 1)); // 27 -> 29, bump 29 -> 26 (B1!)
  assert.deepEqual(r.bumps, [{ seat: 1, from: 29, to: 26 }]);
  assert.equal(st.players[1].position, 26, 'tetap di 26, black hole tidak terpicu');
});

test('rocket: bump setelah portal (tujuan rocket ada lawan)', () => {
  const st = rocket.newGame(2);
  st.players[1].position = 31; // R1 destination
  const r = rocket.roll(st, fair(1, 1)); // 1 -> 3 =R1-> 31, bump -> 28
  assert.deepEqual(r.rocket, { id: 'R1', from: 3, to: 31 });
  assert.deepEqual(r.bumps, [{ seat: 1, from: 31, to: 28 }]);
  const kinds = st.animEvents.map((e) => e.kind);
  assert.deepEqual(kinds, ['roll', 'move', 'rocket', 'bump', 'turn']);
});

test('rocket: pemain finished tidak bisa ditabrak', () => {
  const st = rocket.newGame(3);
  st.players[1].position = 240;
  st.players[1].finished = true;
  st.players[1].rank = 1;
  st.ranking = [1];
  st.players[0].position = 30;
  st.players[2].position = 33;
  const r = rocket.roll(st, fair(1, 2)); // bump seat 2 only
  assert.deepEqual(r.bumps, [{ seat: 2, from: 33, to: 30 }]);
  assert.equal(st.players[1].position, 240);
});

test('rocket: beberapa lawan di kotak sama semua mundur', () => {
  const st = rocket.newGame(4);
  st.players[0].position = 10;
  st.players[1].position = 12;
  st.players[2].position = 12;
  st.players[3].position = 12;
  const r = rocket.roll(st, fair(1, 1));
  assert.equal(r.bumps.length, 3);
  assert.ok([1, 2, 3].every((s) => st.players[s].position === 9));
});

test('rocket: toClient aman, dice [a,b], tanpa state internal bocor', () => {
  const st = rocket.newGame(4);
  rocket.roll(st, fair(1, 1));
  const snap = rocket.toClient(st, 0);
  assert.equal(snap.players.length, 4);
  assert.deepEqual(Object.keys(snap.players[0]).sort(),
    ['color', 'finished', 'position', 'rank', 'seat']);
  assert.deepEqual(snap.dice, [1, 1]);
  assert.equal(snap.lastRoll, 2);
  assert.deepEqual(snap.playerRolls, [2, null, null, null]);
  assert.equal(snap.board.cols, 6);
  assert.equal(snap.board.rows, 40);
  assert.equal(snap.board.tiles, 240);
  assert.equal(snap.board.finishTile, 240);
  assert.equal(snap.board.rockets.length, 12);
  assert.equal(snap.board.blackHoles.length, 12);
  assert.equal(snap.myPhase, 'waiting'); // turn moved to seat 1
  assert.equal(rocket.toClient(st, 1).myPhase, 'roll');
  // Mutating the snapshot must not touch engine state.
  snap.players[0].position = 999;
  snap.dice[0] = 9;
  snap.playerRolls[0] = 9;
  snap.animEvents[0].dice[0] = 9;
  snap.animEvents[1].path.push(999);
  snap.board.rockets[0].to = 999;
  assert.notEqual(st.players[0].position, 999);
  assert.deepEqual(st.dice, [1, 1]);
  assert.equal(st.playerRolls[0], 2);
  assert.deepEqual(st.animEvents[0].dice, [1, 1]);
  assert.ok(!st.animEvents[1].path.includes(999));
  assert.equal(rocket.ROCKETS[0].to, 31);
});

// ---- 25% portal guidance (manipulasi, server-side) ----

test('guidance: terpicu tepat saat draw < 0.25 dan target ada, tidak pada >= 0.25', () => {
  // From tile 1 the only reachable entrance is R1 (3) with total 2.
  assert.deepEqual(rocket.reachablePortalTargets(1),
    [{ tile: 3, total: 2, id: 'R1', kind: 'rocket' }]);
  for (const g of [0, 0.1, 0.249999]) {
    const st = rocket.newGame(2);
    const rand = guided(0, 0, g);
    const r = rocket.roll(st, rand);
    assert.equal(rand.used(), 3);
    assert.deepEqual(r.dice, [1, 1], `g=${g} diarahkan ke total 2`);
    assert.deepEqual(r.rocket, { id: 'R1', from: 3, to: 31 });
    assert.equal(st.players[0].position, 31);
  }
  for (const g of [0.25, 0.5, 0.999999]) {
    const st = rocket.newGame(2);
    const r = rocket.roll(st, seq([g, face(2), face(3)])); // fair 2+3
    assert.deepEqual(r.dice, [2, 3], `g=${g} lemparan normal`);
    assert.equal(r.rocket, null);
    assert.equal(st.players[0].position, 6);
  }
});

test('guidance: target terjangkau dari posisi 14 persis dua pintu', () => {
  assert.deepEqual(rocket.reachablePortalTargets(14), [
    { tile: 18, total: 4, id: 'R2', kind: 'rocket' },
    { tile: 26, total: 12, id: 'B1', kind: 'blackhole' },
  ]);
  // Target pick is uniform over the list (halves of the draw).
  const cases = [
    { pick: 0, pair: 0, dice: [1, 3], landed: 18, to: 46, extra: false },
    { pick: 0.49, pair: 0.5, dice: [2, 2], landed: 18, to: 46, extra: false },
    { pick: 0.5, pair: 0, dice: [6, 6], landed: 26, to: 9, extra: true },
    { pick: 0.99, pair: 0.99, dice: [6, 6], landed: 26, to: 9, extra: true },
  ];
  for (const c of cases) {
    const st = rocket.newGame(2);
    st.players[0].position = 14;
    const r = rocket.roll(st, guided(c.pick, c.pair));
    assert.deepEqual(r.dice, c.dice, `pick=${c.pick}`);
    assert.equal(r.roll, c.dice[0] + c.dice[1]);
    assert.equal(r.landed, c.landed);
    assert.equal(st.players[0].position, c.to);
    assert.equal(r.extraTurn, c.extra, 'ekstra hanya pada 6+6 hasil guidance pun');
  }
});

test('guidance: muka dadu acak merata dari pasangan valid total target', () => {
  // From 19 the only reachable entrance is B1 (26) at total 7.
  assert.deepEqual(rocket.reachablePortalTargets(19).map((t) => t.tile), [26]);
  const pairs7 = [[1, 6], [2, 5], [3, 4], [4, 3], [5, 2], [6, 1]];
  pairs7.forEach((pair, i) => {
    const st = rocket.newGame(2);
    st.players[0].position = 19;
    const r = rocket.roll(st, guided(0, (i + 0.5) / 6));
    assert.deepEqual(r.dice, pair, `pasangan ke-${i} dari total 7`);
    assert.equal(r.landed, 26);
    assert.deepEqual(r.blackhole, { id: 'B1', from: 26, to: 9 });
  });
});

test('guidance: tidak ada target terjangkau -> lemparan normal walau draw < 0.25', () => {
  assert.deepEqual(rocket.reachablePortalTargets(218), []);
  const st = rocket.newGame(2);
  st.players[0].position = 218;
  const rand = seq([0.1, face(3), face(4)]); // guidance draw, then fair dice
  const r = rocket.roll(st, rand);
  assert.equal(rand.used(), 3);
  assert.deepEqual(r.dice, [3, 4]);
  assert.equal(r.rocket, null);
  assert.equal(r.blackhole, null);
  assert.equal(st.players[0].position, 225);
});

test('guidance: target lewat pantulan finish (236 -> total 12 -> B12)', () => {
  // pathFor(236, 12) bounces off 240 and lands exactly on 232 (B12,
  // the summit guard).
  assert.deepEqual(rocket.reachablePortalTargets(236),
    [{ tile: 232, total: 12, id: 'B12', kind: 'blackhole' }]);
  const st = rocket.newGame(2);
  st.players[0].position = 236;
  const r = rocket.roll(st, guided(0, 0));
  assert.deepEqual(r.dice, [6, 6], 'total 12 hanya bisa 6+6');
  assert.equal(r.path.length, 12);
  assert.equal(r.landed, 232);
  assert.deepEqual(r.blackhole, { id: 'B12', from: 232, to: 205 });
  assert.equal(r.extraTurn, true, 'double enam tetap ekstra');
  assert.equal(st.turn, 0);
});

test('guidance: semua posisi — target selalu terjangkau, muka selalu valid, tanpa flag bocor', () => {
  const entrances = new Map([
    ...rocket.ROCKETS.map((p) => [p.from, p]),
    ...rocket.BLACK_HOLES.map((p) => [p.from, p]),
  ]);
  for (let pos = 1; pos <= 239; pos++) {
    // Independent expectation: totals 2-12 whose path lands on an entrance.
    const expected = [];
    const seen = new Set();
    for (let total = 2; total <= 12; total++) {
      const path = rocket.pathFor(pos, total);
      const landed = path[path.length - 1];
      if (entrances.has(landed) && !seen.has(landed)) {
        seen.add(landed);
        expected.push({ tile: landed, total });
      }
    }
    assert.deepEqual(
      rocket.reachablePortalTargets(pos).map(({ tile, total }) => ({ tile, total })),
      expected, `target dari posisi ${pos}`);
    for (const pick of [0, 0.37, 0.99]) {
      const st = rocket.newGame(2);
      st.players[0].position = pos;
      const r = rocket.roll(st, guided(pick, 0.42));
      assert.equal(r.ok, true);
      assert.ok(r.dice.every((d) => Number.isInteger(d) && d >= 1 && d <= 6),
        `muka valid dari ${pos}: ${r.dice}`);
      assert.equal(r.dice[0] + r.dice[1], r.roll);
      assert.ok(r.roll >= 2 && r.roll <= 12);
      assert.equal(r.path.length, r.roll);
      assert.equal(r.path[r.path.length - 1], r.landed);
      if (expected.length > 0) {
        assert.ok(expected.some((t) => t.tile === r.landed && t.total === r.roll),
          `guided dari ${pos} mendarat di pintu terjangkau, dapat ${r.landed}`);
        assert.ok(r.rocket || r.blackhole, 'portal terpicu');
      } else {
        assert.equal(r.rocket, null);
        assert.equal(r.blackhole, null);
      }
      // No guidance flag anywhere the client or a log could see it.
      assert.ok(!Object.keys(r).some((k) => /guid|manip/i.test(k)));
      assert.ok(!/guid|manip/i.test(JSON.stringify(rocket.toClient(st, 0))));
      assert.ok(!/guid|manip/i.test(JSON.stringify(st.animEvents)));
    }
  }
});

test('guidance: statistik ~25% dari 20000 lemparan di posisi bertarget', () => {
  // Position 14 has 2 targets (totals 4/12). A fair roll hits one
  // with p = (3+1)/36 = 4/36, so the portal-landing rate must be
  // 0.25 + 0.75 * 4/36 = 0.3333, and the implied guidance share
  // (rate - 4/36) / (1 - 4/36) must be ~0.25. Per-target rates
  // check the uniform target pick: 0.25/2 + 0.75 * p(total).
  const rand = mulberry32(424242 + 14);
  const st = rocket.newGame(2);
  const N = 20000;
  let portal = 0;
  const byTile = { 18: 0, 26: 0 };
  for (let i = 0; i < N; i++) {
    st.players[0].position = 14;
    st.players[0].finished = false;
    st.players[0].rank = null;
    st.players[1].position = 1;
    st.turn = 0;
    st.over = false;
    st.phase = 'roll';
    st.ranking = [];
    st.winner = null;
    const r = rocket.roll(st, rand);
    assert.ok(r.dice[0] + r.dice[1] === r.roll && r.roll >= 2 && r.roll <= 12);
    const hit = r.rocket || r.blackhole;
    if (hit) { portal++; byTile[hit.from]++; }
  }
  const rate = portal / N;
  const expected = 0.25 + 0.75 * (4 / 36);
  assert.ok(Math.abs(rate - expected) < 0.02,
    `rate portal ${rate.toFixed(4)} vs teori ${expected.toFixed(4)}`);
  const implied = (rate - 4 / 36) / (1 - 4 / 36);
  assert.ok(Math.abs(implied - 0.25) < 0.03,
    `porsi guidance tersirat ${implied.toFixed(4)} vs 0.25`);
  const expectedTile = { 18: 0.25 / 2 + 0.75 * 3 / 36, 26: 0.25 / 2 + 0.75 / 36 };
  for (const tile of [18, 26]) {
    const tileRate = byTile[tile] / N;
    assert.ok(Math.abs(tileRate - expectedTile[tile]) < 0.015,
      `target ${tile}: ${tileRate.toFixed(4)} vs ${expectedTile[tile].toFixed(4)}`);
  }
});

test('rocket: simulasi penuh selalu selesai dengan peringkat lengkap', () => {
  const rand = mulberry32(123456789);
  for (const n of [2, 4, 8]) {
    const st = rocket.newGame(n);
    let rolls = 0;
    while (!st.over && rolls < 10000) {
      const r = rocket.roll(st, rand);
      assert.equal(r.ok, true);
      assert.ok(r.roll >= 2 && r.roll <= 12, `total ${r.roll}`);
      assert.deepEqual(st.dice, r.dice);
      assert.equal(r.dice[0] + r.dice[1], r.roll);
      assert.ok(r.dice.every((d) => d >= 1 && d <= 6));
      assert.equal(r.path.length, r.roll);
      assert.equal(st.lastRoll, r.roll);
      assert.equal(st.playerRolls[r.seat], r.roll);
      if (r.extraTurn) assert.deepEqual(r.dice, [6, 6], 'ekstra hanya 6+6');
      if (r.dice[0] === 6 && r.dice[1] === 6 && !r.finish && !r.over) {
        assert.equal(r.extraTurn, true, '6+6 bukan finisher = ekstra');
      }
      rolls++;
    }
    assert.equal(st.over, true, `${n} pemain selesai dalam ${rolls} roll`);
    assert.equal(st.ranking.length, n);
    assert.deepEqual([...st.ranking].sort((a, b) => a - b),
      Array.from({ length: n }, (_, i) => i));
    assert.ok(st.players.every((p) => p.rank >= 1 && p.rank <= n));
  }
});
