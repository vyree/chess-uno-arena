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

function num(id, color, value) {
  return { id, color, kind: 'number', value };
}

function spec(id, kind, color) {
  return { id, color: color || null, kind, value: null };
}

// A fresh 2-player state with the lucky seat on 0, top card red 5,
// and a deck we fully control (last element = deck top, popped first).
function luckyState(deck, opts) {
  const st = U.newGame(2, Object.assign({ rand: rng(7), luckySeat: 0 }, opts));
  st.discard = [{ id: 't', color: 'red', kind: 'number', value: 5 }];
  st.currentColor = 'red';
  st.turn = 0;
  st.deck = deck;
  return st;
}

test('lucky draw: seat 0 mengambil wild4 meski kartu atas deck biasa saja', () => {
  const st = luckyState([
    spec('w4', 'wild4'),
    num('n1', 'blue', 3),
    num('n2', 'green', 7), // deck top: plain number
  ]);
  const r = U.drawCard(st, 0);
  assert.equal(r.ok, true);
  assert.equal(r.card.id, 'w4');
  assert.equal(st.deck.length, 2);
  assert.equal(st.deck.some((c) => c.id === 'w4'), false);
});

test('lucky draw tier 1: wild/wild4/draw2 dipilih acak di antara yang ada (Sensei 2026-12-15)', () => {
  const tier1 = ['w', 'w4', 'd2'];
  const picked = new Set();
  for (let i = 0; i < 90; i++) {
    const st = luckyState([
      spec('d2', 'draw2', 'yellow'),
      spec('w', 'wild'),
      spec('w4', 'wild4'),
      spec('sk', 'skip', 'green'),
      num('top', 'green', 7), // deck top: plain number
    ]);
    const r = U.drawCard(st, 0);
    assert.equal(r.ok, true);
    assert.ok(tier1.includes(r.card.id), `hasil harus tier 1, dapat ${r.card.id}`);
    assert.equal(st.deck.length, 4, 'deck berkurang tepat 1');
    picked.add(r.card.id);
  }
  assert.ok(picked.size >= 2, `pilihan harus acak, bukan selalu kartu yang sama (dapat: ${[...picked]})`);
});

test('lucky draw tier 2: hitam-putih hanya dipilih bila tidak ada tier 1', () => {
  // no tier-1 in deck -> black & white are picked (random among them)
  const tier2 = ['rb', 'nw'];
  const picked = new Set();
  for (let i = 0; i < 60; i++) {
    const st = luckyState([
      spec('rb', 'reverseBlack'),
      spec('nw', 'nullWhite'),
      spec('sk', 'skip', 'green'),
      num('top', 'green', 7),
    ]);
    const r = U.drawCard(st, 0);
    assert.ok(tier2.includes(r.card.id), `hasil harus hitam-putih, dapat ${r.card.id}`);
    picked.add(r.card.id);
  }
  assert.equal(picked.size, 2, 'kedua kartu hitam-putih harus bisa terpilih');

  // tier-1 present -> tier-2 never picked
  for (let i = 0; i < 30; i++) {
    const st = luckyState([
      spec('nw', 'nullWhite'),
      spec('rb', 'reverseBlack'),
      spec('d2', 'draw2', 'yellow'),
      num('top', 'green', 7),
    ]);
    const r = U.drawCard(st, 0);
    assert.equal(r.card.id, 'd2', 'tier 1 mengalahkan hitam-putih');
  }
});

test('lucky draw: hitam-putih terpilih di mode chaos dan hell', () => {
  for (const mode of ['chaos', 'hell']) {
    const st = luckyState([
      spec('rb', 'reverseBlack'),
      num('top', 'green', 7),
    ], { mode });
    assert.equal(st.mode, mode);
    const r = U.drawCard(st, 0);
    assert.equal(r.card.id, 'rb', `${mode}: reverseBlack harus terpilih`);
  }
});

test('lucky draw: skip/reverse/kartu playable TIDAK lagi dipilih — draw buta (Sensei 2026-12-15)', () => {
  const st = luckyState([
    spec('sk', 'skip', 'red'),
    spec('rev', 'reverse', 'red'),
    num('play', 'red', 9), // playable on red 5, but no longer picked
    num('top', 'green', 7), // deck top: not playable
  ]);
  const r = U.drawCard(st, 0);
  assert.equal(r.card.id, 'top', 'tanpa tier 1/2, ambil kartu atas apa adanya');
  assert.equal(r.playable, false);
  assert.equal(st.deck.some((c) => c.id === 'sk'), true, 'skip tetap di deck');
});

test('lucky draw: reset/negate (hell) tidak termasuk hitam-putih', () => {
  const st = luckyState([
    spec('rst', 'reset'),
    spec('neg', 'negate'),
    num('top', 'green', 7),
  ], { mode: 'hell' });
  const r = U.drawCard(st, 0);
  assert.equal(r.card.id, 'top', 'reset/negate tidak dicomot');
});

test('lucky draw: tanpa kartu tier 1/2 sama sekali, ambil kartu atas normal', () => {
  const st = luckyState([
    num('dead1', 'blue', 3),
    num('top', 'green', 7),
  ]);
  const r = U.drawCard(st, 0);
  assert.equal(r.card.id, 'top');
  assert.equal(r.playable, false);
});

test('kursi biasa: draw tetap buta, tidak kena lucky', () => {
  const st = luckyState([
    spec('w4', 'wild4'),
    num('n2', 'green', 7),
  ]);
  st.turn = 1;
  const r = U.drawCard(st, 1);
  assert.equal(r.card.id, 'n2', 'pemain biasa dapat kartu atas deck');
  assert.equal(st.deck.some((c) => c.id === 'w4'), true, 'wild4 tetap di deck');
});

test('lucky draw: tumpukan hukuman +2 tetap draw normal', () => {
  const st = luckyState([
    spec('w4', 'wild4'),
    num('p1', 'blue', 3),
    num('p2', 'green', 7),
  ]);
  st.pendingDraw = 2;
  st.pendingKind = 'draw2';
  const before = st.hands[0].length;
  const r = U.drawCard(st, 0);
  assert.equal(r.ok, true);
  assert.equal(r.drew, 2);
  assert.equal(r.lostTurn, true);
  assert.equal(st.hands[0].length, before + 2);
  assert.equal(st.deck.some((c) => c.id === 'w4'), true, 'wild4 tidak dicomot saat hukuman');
  assert.equal(st.hands[0].some((c) => c.id === 'w4'), false);
});

test('newGame tanpa luckySeat: tidak ada kursi lucky', () => {
  const st = U.newGame(2, rng(7));
  assert.equal(st.luckySeat, -1);
});
