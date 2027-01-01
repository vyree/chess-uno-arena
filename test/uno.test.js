'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../game/uno.js');

// deterministic RNG for tests
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('deck berisi 108 kartu (4 warna, tanpa ungu) untuk normal', () => {
  const d = U.buildDeck();
  assert.equal(d.length, 108);
  const wilds = d.filter((c) => c.kind === 'wild').length;
  const wild4s = d.filter((c) => c.kind === 'wild4').length;
  assert.equal(wilds, 4);
  assert.equal(wild4s, 4);
  const purple = d.filter((c) => c.color === 'purple');
  assert.equal(purple.length, 0);
  const colors = new Set(d.map((c) => c.color).filter(Boolean));
  assert.deepEqual([...colors].sort(), ['blue', 'green', 'red', 'yellow']);
  const ids = new Set(d.map((c) => c.id));
  assert.equal(ids.size, 108);
});

test('newGame: 7 kartu per pemain, starter kartu angka', () => {
  const st = U.newGame(4, rng(42));
  assert.equal(st.hands.length, 4);
  for (const h of st.hands) assert.equal(h.length, 7);
  assert.equal(st.deck.length, 108 - 28 - 1);
  assert.equal(U.topCard(st).kind, 'number');
  assert.equal(st.turn, 0);
});

test('newGame menolak jumlah pemain di luar 2-8', () => {
  assert.throws(() => U.newGame(1), /2-8/);
  assert.throws(() => U.newGame(9), /2-8/);
});

test('canPlay: cocok warna / angka / simbol / wild', () => {
  const st = U.newGame(2, rng(7));
  // paksa top card: red 5
  st.discard = [{ id: 't', color: 'red', kind: 'number', value: 5 }];
  st.currentColor = 'red';
  st.hands[0] = [
    { id: 'a', color: 'red', kind: 'number', value: 9 },    // warna cocok
    { id: 'b', color: 'blue', kind: 'number', value: 5 },   // angka cocok
    { id: 'c', color: 'green', kind: 'number', value: 3 },  // tidak cocok
    { id: 'd', color: null, kind: 'wild', value: null },   // wild selalu bisa
  ];
  assert.equal(U.canPlay(st, 0, st.hands[0][0]), true);
  assert.equal(U.canPlay(st, 0, st.hands[0][1]), true);
  assert.equal(U.canPlay(st, 0, st.hands[0][2]), false);
  assert.equal(U.canPlay(st, 0, st.hands[0][3]), true);
  assert.equal(U.canPlay(st, 1, st.hands[0][0]), false, 'bukan giliran');
});

test('warna ungu: cocok warna, bisa dipilih dari wild (mode chaos)', () => {
  const st = U.newGame(2, { rand: rng(7), mode: 'chaos' });
  st.discard = [{ id: 't', color: 'purple', kind: 'number', value: 5 }];
  st.currentColor = 'purple';
  const purple9 = { id: 'p', color: 'purple', kind: 'number', value: 9 };
  const blue3 = { id: 'b', color: 'blue', kind: 'number', value: 3 };
  const wild = { id: 'w', color: null, kind: 'wild', value: null };
  st.hands[0] = [purple9, blue3, wild];
  assert.equal(U.canPlay(st, 0, purple9), true);
  assert.equal(U.canPlay(st, 0, blue3), false);
  const r = U.playCard(st, 0, 'w', { saidUno: true, wildColor: 'purple' });
  assert.equal(r.ok, true);
  assert.equal(st.currentColor, 'purple');
});

test('kartu aksi cocok berdasarkan simbol', () => {
  const st = U.newGame(2, rng(7));
  st.discard = [{ id: 't', color: 'red', kind: 'skip', value: null }];
  st.currentColor = 'red';
  const blueSkip = { id: 's', color: 'blue', kind: 'skip', value: null };
  st.hands[0] = [blueSkip];
  assert.equal(U.canPlay(st, 0, blueSkip), true);
});

test('skip melewati 1 pemain', () => {
  const st = U.newGame(3, rng(7));
  st.discard = [{ id: 't', color: 'red', kind: 'number', value: 5 }];
  st.currentColor = 'red';
  st.hands[0] = [
    { id: 's', color: 'red', kind: 'skip', value: null },
    { id: 'x', color: 'red', kind: 'number', value: 1 },
    { id: 'y', color: 'blue', kind: 'number', value: 2 },
  ];
  const r = U.playCard(st, 0, 's', { saidUno: true });
  assert.equal(r.ok, true);
  assert.equal(st.turn, 2, 'pemain 1 ter-skip, giliran ke pemain 2');
});

test('reverse membalik arah; di 2 pemain = skip', () => {
  const st = U.newGame(2, rng(7));
  st.discard = [{ id: 't', color: 'red', kind: 'number', value: 5 }];
  st.currentColor = 'red';
  st.hands[0] = [
    { id: 'r', color: 'red', kind: 'reverse', value: null },
    { id: 'x', color: 'red', kind: 'number', value: 1 },
    { id: 'y', color: 'blue', kind: 'number', value: 2 },
  ];
  const r = U.playCard(st, 0, 'r', { saidUno: true });
  assert.equal(r.ok, true);
  assert.equal(st.dir, -1);
  assert.equal(st.turn, 0, '2 pemain: reverse = skip, giliran kembali');

  const st3 = U.newGame(3, rng(7));
  st3.discard = [{ id: 't', color: 'blue', kind: 'number', value: 5 }];
  st3.currentColor = 'blue';
  st3.hands[0] = [
    { id: 'r', color: 'blue', kind: 'reverse', value: null },
    { id: 'x', color: 'blue', kind: 'number', value: 1 },
    { id: 'y', color: 'red', kind: 'number', value: 2 },
  ];
  U.playCard(st3, 0, 'r', { saidUno: true });
  assert.equal(st3.dir, -1);
  assert.equal(st3.turn, 2, '3 pemain: arah balik ke pemain 2');
});

test('+2: pemain berikutnya ambil 2 & kehilangan giliran', () => {
  const st = U.newGame(2, rng(7));
  st.discard = [{ id: 't', color: 'red', kind: 'number', value: 5 }];
  st.currentColor = 'red';
  st.hands[0] = [
    { id: 'p', color: 'red', kind: 'draw2', value: null },
    { id: 'x', color: 'red', kind: 'number', value: 1 },
    { id: 'y', color: 'blue', kind: 'number', value: 2 },
  ];
  const before = st.hands[1].length;
  U.playCard(st, 0, 'p', { saidUno: true });
  assert.equal(st.pendingDraw, 2);
  assert.equal(st.turn, 1);
  const r = U.drawCard(st, 1);
  assert.equal(r.ok, true);
  assert.equal(r.drew, 2);
  assert.equal(r.lostTurn, true);
  assert.equal(st.hands[1].length, before + 2);
  assert.equal(st.turn, 0);
});

test('wild wajib pilih warna', () => {
  const st = U.newGame(2, rng(7));
  st.hands[0] = [
    { id: 'w', color: null, kind: 'wild', value: null },
    { id: 'x', color: 'red', kind: 'number', value: 1 },
    { id: 'y', color: 'blue', kind: 'number', value: 2 },
  ];
  assert.equal(U.playCard(st, 0, 'w', {}).ok, false, 'tanpa warna ditolak');
  const r = U.playCard(st, 0, 'w', { wildColor: 'green', saidUno: true });
  assert.equal(r.ok, true);
  assert.equal(st.currentColor, 'green');
});

test('lupa bilang UNO = penalti ambil 2', () => {
  const st = U.newGame(2, rng(7));
  st.discard = [{ id: 't', color: 'red', kind: 'number', value: 5 }];
  st.currentColor = 'red';
  st.hands[0] = [
    { id: 'p', color: 'red', kind: 'number', value: 9 },
    { id: 'x', color: 'red', kind: 'number', value: 1 },
  ];
  const r = U.playCard(st, 0, 'p', { saidUno: false });
  assert.equal(r.ok, true);
  assert.equal(r.penalty, 2);
  assert.equal(st.hands[0].length, 3, '1 sisa + 2 penalti');
});

test('bilang UNO tepat waktu = tanpa penalti; menang saat kartu habis', () => {
  const st = U.newGame(2, rng(7));
  st.discard = [{ id: 't', color: 'red', kind: 'number', value: 5 }];
  st.currentColor = 'red';
  st.hands[0] = [{ id: 'p', color: 'red', kind: 'number', value: 9 }];
  st.hands[1] = [
    { id: 'a', color: 'blue', kind: 'number', value: 3 },
    { id: 'b', color: null, kind: 'wild', value: null },
  ];
  const r = U.playCard(st, 0, 'p', { saidUno: true });
  assert.equal(r.ok, true);
  assert.equal(r.won, true);
  assert.equal(st.over.winner, 0);
  // Skor baru (2026-11-01, Sensei): semua pemain dapat nilai.
  // seat1 pegang [angka 3, wild] = 3 + 40 = 43 -> vmax 43.
  // Pemenang: 43 + bonus rank1 (150) = 193; seat1: 43 - 43 = 0.
  const { scores, ranking } = U.scoreRound(st);
  assert.deepEqual(scores, [193, 0]);
  assert.equal(ranking.length, 2);
  assert.deepEqual(
    ranking.map((r) => [r.player, r.rank, r.score, r.finished]),
    [[0, 1, 193, true], [1, 2, 0, false]],
  );
});

test('draw lalu pass; draw lalu mainkan kartu yang diambil', () => {
  const st = U.newGame(2, rng(7));
  st.discard = [{ id: 't', color: 'red', kind: 'number', value: 5 }];
  st.currentColor = 'red';
  st.hands[0] = [{ id: 'x', color: 'blue', kind: 'number', value: 1 }];
  // paksa deck: kartu atas tidak cocok
  st.deck = [{ id: 'z', color: 'green', kind: 'number', value: 7 }];
  const d = U.drawCard(st, 0);
  assert.equal(d.ok, true);
  assert.equal(d.playable, false);
  assert.equal(U.passTurn(st, 0).ok, true);
  assert.equal(st.turn, 1);

  // ronde baru: kartu yang diambil cocok
  const st2 = U.newGame(2, rng(7));
  st2.discard = [{ id: 't', color: 'red', kind: 'number', value: 5 }];
  st2.currentColor = 'red';
  st2.hands[0] = [{ id: 'x', color: 'blue', kind: 'number', value: 1 }];
  st2.deck = [{ id: 'z', color: 'red', kind: 'number', value: 7 }];
  U.drawCard(st2, 0);
  const r = U.playDrawnCard(st2, 0, 'z', { saidUno: true });
  assert.equal(r.ok, true);
  assert.equal(U.topCard(st2).id, 'z');
});

test('toClient menyembunyikan kartu lawan', () => {
  const st = U.newGame(3, rng(7));
  const snap = U.toClient(st, 1);
  assert.equal(snap.hands[1].length, 7, 'kartu sendiri terlihat');
  assert.equal(snap.hands[0], 7, 'lawan hanya jumlah');
  assert.equal(snap.hands[2], 7);
  assert.doesNotThrow(() => JSON.stringify(snap));
});

test('deck habis + semua kartu di tangan -> seri, skor kartu tersedikit (bug Sensei 6 Nov)', () => {
  const st = U.newGame(3, rng(7));
  // Force the deadlock: empty deck, discard holds only the top card,
  // every other card is in a hand. Hands: P0=2, P1=5, P2=3 cards.
  st.deck = [];
  st.discard = [st.discard[st.discard.length - 1]];
  st.hands[0] = st.hands[0].slice(0, 2);
  st.hands[1] = st.hands[1].slice(0, 5);
  st.hands[2] = st.hands[2].slice(0, 3);
  st.turn = 0;
  st.drewThisTurn = false;
  const r = U.drawCard(st, 0);
  assert.equal(r.ok, true, 'draw berakhir sebagai game over, bukan error');
  assert.equal(r.gameOver, true);
  assert.equal(r.draw, true);
  assert.equal(st.over.reason, 'deck_habis');
  assert.equal(st.over.winner, null, 'seri: tidak ada pemenang tunggal');
  // Score: fewest cards first (P0 2 kartu -> rank 1).
  const scoring = U.scoreRound(st);
  assert.deepEqual(scoring.ranking.map((e) => e.player), [0, 2, 1], 'ranking = kartu tersedikit dulu');
  assert.equal(scoring.ranking[0].rank, 1);
  assert.equal(scoring.ranking[0].score > scoring.ranking[1].score, true, 'rank 1 skor tertinggi');
});

test('deck habis tapi discard masih bisa di-reshuffle -> game jalan terus', () => {
  const st = U.newGame(2, rng(7));
  // Empty deck, but the discard pile has spare cards to reshuffle.
  st.deck = [];
  const spare = st.hands[0].slice(0, 3);
  st.discard = [...spare, st.discard[st.discard.length - 1]];
  st.turn = 0;
  st.drewThisTurn = false;
  const before = st.hands[0].length;
  const r = U.drawCard(st, 0);
  assert.equal(r.ok, true, 'draw berhasil setelah reshuffle');
  assert.equal(st.over, null, 'game tidak berakhir');
  assert.equal(st.hands[0].length, before + 1, '1 kartu diambil');
});
