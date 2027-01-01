'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../game/uno.js');

// deterministic RNG for tests (same LCG as uno.test.js)
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const WILD_KINDS = new Set(['wild', 'wild4']);
const ACTION_KINDS = new Set(['skip', 'reverse', 'draw2']);
// card identity without the global sequence id (cardSeq keeps counting
// across newGame calls, so ids differ between two identical-seed games)
const sig = (c) => `${c.color}:${c.kind}:${c.value}`;

test('hard: tangan awal hanya angka + aksi, tanpa wild/wild4 (20 seed)', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const st = U.newGame(4, { rand: rng(seed), mode: 'hard' });
    for (const h of st.hands) {
      assert.equal(h.length, 7);
      for (const c of h) {
        assert.ok(!WILD_KINDS.has(c.kind), `seed ${seed}: tangan awal berisi ${c.kind}`);
        assert.ok(c.kind === 'number' || ACTION_KINDS.has(c.kind), `seed ${seed}: kind tak dikenal ${c.kind}`);
      }
    }
  }
});

test('hard: wild/+4 tetap ada di deck setelah deal (bisa di-draw nanti)', () => {
  const st = U.newGame(4, { rand: rng(42), mode: 'hard' });
  assert.equal(st.deck.filter((c) => c.kind === 'wild').length, 4);
  assert.equal(st.deck.filter((c) => c.kind === 'wild4').length, 4);
  assert.equal(st.deck.length, 108 - 28 - 1);
  assert.equal(U.topCard(st).kind, 'number');
});

test('hard: 8 pemain — 56 kartu terdeal, total tetap 108 & id unik', () => {
  const st = U.newGame(8, { rand: rng(7), mode: 'hard' });
  const all = [...st.hands.flat(), ...st.deck, ...st.discard];
  assert.equal(all.length, 108);
  assert.equal(new Set(all.map((c) => c.id)).size, 108);
  for (const h of st.hands) for (const c of h) assert.ok(!WILD_KINDS.has(c.kind));
});

test('hard: deal deterministik dengan seed yang sama', () => {
  const a = U.newGame(3, { rand: rng(99), mode: 'hard' });
  const b = U.newGame(3, { rand: rng(99), mode: 'hard' });
  assert.deepEqual(a.hands.map((h) => h.map(sig)), b.hands.map((h) => h.map(sig)));
  assert.deepEqual(a.deck.map(sig), b.deck.map(sig));
  assert.equal(U.topCard(a).kind, U.topCard(b).kind);
});

test('normal: wild masih bisa masuk tangan awal (filter hanya untuk hard)', () => {
  let sawWild = false;
  for (let seed = 1; seed <= 50 && !sawWild; seed++) {
    const st = U.newGame(4, { rand: rng(seed), mode: 'normal' });
    sawWild = st.hands.flat().some((c) => WILD_KINDS.has(c.kind));
  }
  assert.ok(sawWild, 'dalam 50 seed, normal tidak pernah membagikan wild — filter mungkin bocor ke normal');
});

test('chaos/hell: wild masih bisa masuk tangan awal', () => {
  for (const mode of ['chaos', 'hell']) {
    let sawWild = false;
    for (let seed = 1; seed <= 50 && !sawWild; seed++) {
      const st = U.newGame(4, { rand: rng(seed), mode });
      sawWild = st.hands.flat().some((c) => WILD_KINDS.has(c.kind));
    }
    assert.ok(sawWild, `${mode} tidak pernah membagikan wild dalam 50 seed`);
  }
});
