'use strict';
// Ludo cards (Sensei 2026-11-10, staging only): pure unit tests for
// game/cards.js — deck composition, shuffle/draw/recycle invariants,
// booster doubling, shield grant/tick/expiry, defense-option
// computation, and the per-seat snapshot privacy rules (§5.2).
// Shield expiry inside the engine is checked here too (applyMove
// ticks the token's shield); the WS flows live in
// test/ludo_cards_server.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const cards = require('../game/cards');
const ludo = require('../game/ludo');

// Deterministic rand (LCG) so shuffle tests never depend on Math.random.
function seededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function countBy(deck) {
  const out = {};
  for (const id of deck) out[id] = (out[id] || 0) + 1;
  return out;
}

function totalInPlay(c) {
  return c.deck.length + c.hands.flat().length;
}

const FULL_COUNTS = {
  'anti-bakar': 8, 'anti-beku': 8, 'anti-racun': 8, 'anti-petir': 8,
  'absolute-defense': 4, 'anti-step': 12,
  'booster-x2': 16, shield: 8,
};

test('deck build: exact locked counts 8/8/8/8/4/12/16/8 = 72', () => {
  assert.deepEqual(cards.CARD_COUNTS, FULL_COUNTS);
  assert.equal(cards.CARD_IDS.length, 8);
  const deck = cards.buildDeck(seededRand(1));
  assert.equal(deck.length, 72);
  assert.deepEqual(countBy(deck), FULL_COUNTS);
  assert.equal(Object.values(cards.CARD_COUNTS).reduce((a, b) => a + b, 0), 72);
  // 48 defense + 24 booster, as locked in the spec.
  assert.equal(cards.DEFENSE_CARDS.length, 6);
  assert.equal(cards.BOOSTER_CARDS.length, 2);
  assert.equal(cards.MAX_HAND, 3);
  assert.equal(cards.SHIELD_MOVES, 3);
  assert.equal(cards.DEFENSE_TIMEOUT_MS, 7000);
  assert.deepEqual(cards.PURPLE_BLOCKS, [5, 18, 31, 44]);
});

test('buildDeck: seeded rand is deterministic, and it shuffles', () => {
  const a = cards.buildDeck(seededRand(42));
  const b = cards.buildDeck(seededRand(42));
  assert.deepEqual(a, b, 'same seed -> same order');
  const c = cards.buildDeck(seededRand(43));
  assert.notDeepEqual(a, c, 'different seed -> different order');
  const canonical = [];
  for (const id of cards.CARD_IDS) {
    for (let i = 0; i < cards.CARD_COUNTS[id]; i++) canonical.push(id);
  }
  assert.notDeepEqual(a, canonical, 'shuffled deck is not the build order');
});

test('newCards: fresh state (72 deck, 4 empty hands, no pendings)', () => {
  const c = cards.newCards();
  assert.equal(c.deck.length, 72);
  assert.deepEqual(countBy(c.deck), FULL_COUNTS);
  assert.deepEqual(c.hands, [[], [], [], []]);
  assert.equal(c.pendingDraw, null);
  assert.equal(c.pendingReveal, null);
  assert.equal(c.pendingDefense, null);
  assert.equal(c.boosterArmed, null);
  assert.equal(c.shuffleSeq, 0);
});

test('shuffle: preserves the multiset and bumps shuffleSeq', () => {
  const c = cards.newCards();
  const before = countBy(c.deck);
  cards.shuffle(c);
  assert.deepEqual(countBy(c.deck), before, 'shuffle never adds or loses a card');
  assert.equal(c.shuffleSeq, 1);
  cards.shuffle(c);
  assert.equal(c.shuffleSeq, 2);
  assert.deepEqual(countBy(c.deck), before);
});

test('drawCard: pops the deck top and shrinks the deck', () => {
  const c = cards.newCards();
  const top = c.deck[c.deck.length - 1];
  const drawn = cards.drawCard(c);
  assert.equal(drawn, top, 'top = deck[deck.length - 1]');
  assert.equal(c.deck.length, 71);
  assert.equal(totalInPlay(c), 71, 'drawn card is out of the deck until recycled');
});

test('drawCard on an empty deck rebuilds instead of returning undefined', () => {
  const c = cards.newCards();
  const drawn = [];
  for (let i = 0; i < 72; i++) drawn.push(cards.drawCard(c));
  assert.equal(c.deck.length, 0);
  assert.deepEqual(countBy(drawn), FULL_COUNTS, 'all 72 cards drawn exactly once');
  const extra = cards.drawCard(c);
  assert.ok(cards.CARD_IDS.includes(extra), 'rebuild still draws a real card');
  assert.equal(c.deck.length, 71, 'fresh 72-card deck minus the drawn one');
  assert.equal(totalInPlay(c), 71);
});

test('recycle: used card returns to the deck + reshuffles, total stays 72', () => {
  const c = cards.newCards();
  const seq0 = c.shuffleSeq;
  const card = cards.drawCard(c);
  assert.equal(totalInPlay(c), 71);
  cards.recycle(c, card);
  assert.equal(c.deck.length, 72);
  assert.equal(totalInPlay(c), 72);
  assert.ok(c.shuffleSeq > seq0, 'recycle shuffles (shuffleSeq bumps)');
  assert.ok(c.deck.includes(card), 'recycled card is back in the deck');
});

test('recycle: unknown card ids are ignored, no shuffle', () => {
  const c = cards.newCards();
  const deckBefore = c.deck.slice();
  cards.recycle(c, 'kartu-palsu');
  assert.deepEqual(c.deck, deckBefore);
  assert.equal(c.shuffleSeq, 0);
});

test('recycle keeps deck+hands = 72 across use/return cycles', () => {
  const c = cards.newCards();
  const rand = seededRand(7);
  const ids = cards.CARD_IDS;
  for (let i = 0; i < 200; i++) {
    const op = Math.floor(rand() * 3);
    const seat = Math.floor(rand() * 4);
    if (op === 0) {
      // Draw then save if there is room, else return to the deck.
      const card = cards.drawCard(c);
      if (c.hands[seat].length < cards.MAX_HAND) c.hands[seat].push(card);
      else cards.recycle(c, card);
    } else if (op === 1 && c.hands[seat].length) {
      // Use a held card: it goes back to the deck.
      const card = c.hands[seat].pop();
      cards.recycle(c, card);
    } else if (op === 2) {
      // Return a random held card to the deck.
      const s2 = Math.floor(rand() * 4);
      if (c.hands[s2].length) {
        const card = c.hands[s2].splice(Math.floor(rand() * c.hands[s2].length), 1)[0];
        cards.recycle(c, card);
      }
    }
    assert.equal(totalInPlay(c), 72, `invariant broken at step ${i}`);
    for (const hand of c.hands) assert.ok(hand.length <= cards.MAX_HAND, 'hand never exceeds 3');
  }
  assert.deepEqual(countBy([...c.deck, ...c.hands.flat()]), FULL_COUNTS);
});

test('isDefense: the 6 white cards defend, boosters do not', () => {
  for (const id of ['anti-bakar', 'anti-beku', 'anti-racun', 'anti-petir', 'absolute-defense', 'anti-step']) {
    assert.equal(cards.isDefense(id), true, id);
  }
  assert.equal(cards.isDefense('booster-x2'), false);
  assert.equal(cards.isDefense('shield'), false);
});

test('doubledRoll: poison halves first (round up), then x2', () => {
  assert.equal(cards.doubledRoll(6, false), 12);
  assert.equal(cards.doubledRoll(1, false), 2);
  assert.equal(cards.doubledRoll(5, false), 10);
  assert.equal(cards.doubledRoll(6, true), 6, 'poisoned 6 -> 3 -> x2 = 6');
  assert.equal(cards.doubledRoll(5, true), 6, 'poisoned 5 -> 3 (ceil) -> x2 = 6');
  assert.equal(cards.doubledRoll(4, true), 4, 'poisoned 4 -> 2 -> x2 = 4');
  assert.equal(cards.doubledRoll(1, true), 2, 'poisoned 1 -> 1 (ceil) -> x2 = 2');
});

test('shield: grant sets 3 moves, tick counts down, expiry reports once', () => {
  const st = { shield: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] };
  cards.grantShield(st, 1, 2);
  assert.equal(st.shield[1][2], 3);
  assert.equal(st.shield[1][1], 0, 'other tokens untouched');
  assert.equal(cards.tickShield(st, 1, 2), false);
  assert.equal(st.shield[1][2], 2);
  assert.equal(cards.tickShield(st, 1, 2), false);
  assert.equal(cards.tickShield(st, 1, 2), true, 'third tick expires the shield');
  assert.equal(st.shield[1][2], 0);
  assert.equal(cards.tickShield(st, 1, 2), false, 'ticking an expired shield is a no-op');
  assert.equal(cards.tickShield(st, 0, 0), false, 'ticking a shieldless token is a no-op');
});

test('shield: grant is a no-op without engine shield state', () => {
  assert.doesNotThrow(() => cards.grantShield({}, 0, 0));
  assert.doesNotThrow(() => cards.tickShield({}, 0, 0));
});

test('engine: applyMove ticks a shielded token and reports expiry', () => {
  const st = ludo.newGame(undefined, 'jahat');
  st.players[0].tokens[0].progress = 0;
  st.shield[0][0] = 1;
  const r = ludo.applyMove(st, 0, 0, 3, 3);
  assert.equal(r.ok, true);
  assert.equal(r.shieldExpired, true);
  assert.equal(st.shield[0][0], 0);
  st.players[0].tokens[1].progress = 0;
  st.shield[0][1] = 3;
  const r2 = ludo.applyMove(st, 0, 1, 3, 3);
  assert.equal(r2.ok, true);
  assert.equal(r2.shieldExpired, undefined, '3-move shield survives one move');
  assert.equal(st.shield[0][1], 2);
});

test('engine: a home-entering token loses its shield silently (no expiry)', () => {
  const st = ludo.newGame(undefined, 'jahat');
  st.players[0].tokens[0].progress = 55;
  st.shield[0][0] = 3;
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.ok, true);
  assert.equal(r.enteredHome, true);
  assert.equal(st.shield[0][0], 0);
  assert.equal(r.shieldExpired, undefined, 'home entry clears without recycling');
});

test('defenseOptions: specific card first, then Absolute, none when lacking both', () => {
  const c = cards.newCards();
  c.hands[0] = ['anti-bakar', 'absolute-defense'];
  assert.deepEqual(cards.defenseOptions(c, 'fire', 0), ['anti-bakar', 'absolute-defense']);
  c.hands[1] = ['absolute-defense'];
  assert.deepEqual(cards.defenseOptions(c, 'ice', 1), ['absolute-defense']);
  c.hands[2] = ['anti-beku'];
  assert.deepEqual(cards.defenseOptions(c, 'fire', 2), [], 'wrong specific card offers nothing');
  assert.deepEqual(cards.defenseOptions(c, 'ice', 2), ['anti-beku']);
  assert.deepEqual(cards.defenseOptions(c, 'bolt', 2), [], 'no anti-petir, no Absolute');
  c.hands[3] = ['anti-petir'];
  assert.deepEqual(cards.defenseOptions(c, 'bolt', 3), ['anti-petir']);
  assert.deepEqual(cards.defenseOptions(c, 'step', 3), [], 'anti-petir does not block a step');
  c.hands[3] = ['anti-step'];
  assert.deepEqual(cards.defenseOptions(c, 'step', 3), ['anti-step']);
  assert.deepEqual(cards.defenseOptions(c, 'fire', 3), [], 'anti-step does not block fire');
  const empty = cards.newCards();
  for (const atk of ['fire', 'ice', 'poison', 'bolt', 'step']) {
    assert.deepEqual(cards.defenseOptions(empty, atk, 0), [], `empty hand vs ${atk}`);
  }
});

test('botDefenseChoice: specific beats Absolute, else let it land', () => {
  const c = cards.newCards();
  c.hands[0] = ['anti-bakar', 'absolute-defense'];
  assert.equal(cards.botDefenseChoice(c, 'fire', 0), 'anti-bakar');
  c.hands[1] = ['absolute-defense'];
  assert.equal(cards.botDefenseChoice(c, 'ice', 1), 'absolute-defense');
  c.hands[2] = ['anti-racun'];
  assert.equal(cards.botDefenseChoice(c, 'poison', 2), 'anti-racun');
  assert.equal(cards.botDefenseChoice(c, 'fire', 2), null);
  assert.equal(cards.botDefenseChoice(c, 'fire', 3), null, 'empty hand -> null (let it land)');
});

test('toClient: my hand only, my draw/reveal only, options only for the victim', () => {
  const c = cards.newCards();
  c.hands[0] = ['anti-bakar'];
  c.hands[1] = ['shield'];
  c.pendingDraw = { seat: 0, abs: 5, moveResult: {} };
  c.pendingReveal = { seat: 0, card: 'anti-bakar' };
  c.pendingDefense = {
    attack: 'fire',
    victims: { 1: { options: ['anti-bakar'] } },
    timer: null, deadlineMs: 0,
  };
  c.shuffleSeq = 4;

  const mine = cards.toClient(c, 0, false);
  assert.deepEqual(mine.hand, ['anti-bakar']);
  assert.deepEqual(mine.handCounts, [1, 1, 0, 0]);
  assert.equal(mine.deckReady, true);
  assert.equal(mine.drawBlock, 5);
  assert.deepEqual(mine.pendingReveal, { card: 'anti-bakar' });
  assert.equal(mine.pendingDefense.attack, 'fire');
  assert.equal(mine.pendingDefense.timeoutMs, 7000);
  assert.equal(mine.pendingDefense.victims[1].options, null, 'victim options hidden from others');
  assert.equal(mine.shuffleSeq, 4);

  const victim = cards.toClient(c, 1, false);
  assert.deepEqual(victim.hand, ['shield']);
  assert.equal(victim.deckReady, false, 'the draw belongs to seat 0, not me');
  assert.equal(victim.drawBlock, null);
  assert.equal(victim.pendingReveal, null, 'the face is never in another seat snapshot');
  assert.deepEqual(victim.pendingDefense.victims[1].options, ['anti-bakar'], 'victim sees its own options');

  const other = cards.toClient(c, 2, false);
  assert.deepEqual(other.hand, []);
  assert.equal(other.deckReady, false);
  assert.equal(other.pendingReveal, null);
  assert.equal(other.pendingDefense.victims[1].options, null);

  const spectator = cards.toClient(c, 0, true);
  assert.deepEqual(spectator.hand, [], 'spectators never see a hand');
  assert.equal(spectator.deckReady, false);
  assert.equal(spectator.drawBlock, null);
  assert.equal(spectator.pendingReveal, null);
  assert.equal(spectator.pendingDefense.victims[1].options, null);
  assert.deepEqual(spectator.handCounts, [1, 1, 0, 0], 'counts are public');
});

test('toClient: no pending state -> clean snapshot', () => {
  const c = cards.newCards();
  const snap = cards.toClient(c, 0, false);
  assert.deepEqual(snap.hand, []);
  assert.deepEqual(snap.handCounts, [0, 0, 0, 0]);
  assert.equal(snap.deckReady, false);
  assert.equal(snap.drawBlock, null);
  assert.equal(snap.pendingReveal, null);
  assert.equal(snap.pendingDefense, null);
  assert.equal(snap.shuffleSeq, 0);
});

test('clearDefenseTimer: clears a live timer, tolerates none', () => {
  const c = cards.newCards();
  assert.doesNotThrow(() => cards.clearDefenseTimer(c));
  c.pendingDefense = { attack: 'fire', victims: {}, timer: setTimeout(() => {}, 60000), deadlineMs: 0 };
  cards.clearDefenseTimer(c);
  assert.equal(c.pendingDefense.timer, null);
});
