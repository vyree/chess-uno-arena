'use strict';
/**
 * Ludo cards (Jahat mode only) — server-owned deck, hands and prompts.
 * The client never decides which card was drawn, held or used: every
 * handler re-validates against this state. Card faces are never logged
 * or broadcast; only generic log lines and hand counts leave the server.
 */

// Deck composition (Sensei 2026-11-11, Booster x2 -> 16, locked):
// 48 defense + 24 booster = 72.
const CARD_COUNTS = {
  'anti-bakar': 8, 'anti-beku': 8, 'anti-racun': 8, 'anti-petir': 8,
  'absolute-defense': 4, 'anti-step': 12,
  'booster-x2': 16, shield: 8,
};
const CARD_IDS = Object.keys(CARD_COUNTS);
const CARD_NAMES = {
  'anti-bakar': 'Anti-Bakar', 'anti-beku': 'Anti-Beku',
  'anti-racun': 'Anti-Racun', 'anti-petir': 'Anti-Petir',
  'absolute-defense': 'Absolute Defense', 'anti-step': 'Anti-Step',
  'booster-x2': 'Booster ×2', shield: 'Shield',
};
const DEFENSE_CARDS = ['anti-bakar', 'anti-beku', 'anti-racun', 'anti-petir',
  'absolute-defense', 'anti-step'];
const BOOSTER_CARDS = ['booster-x2', 'shield'];
// Which defense card negates which attack ('step' = normal-move capture).
const ATTACK_CARD = {
  fire: 'anti-bakar', ice: 'anti-beku', poison: 'anti-racun',
  bolt: 'anti-petir', step: 'anti-step',
};
const MAX_HAND = 3;
const SHIELD_MOVES = 3;
const DEFENSE_TIMEOUT_MS = 7000;
// Purple draw blocks: absolute main-track squares (never safe squares).
const PURPLE_BLOCKS = [5, 18, 31, 44];

function buildDeck(rand) {
  const r = rand || Math.random;
  const deck = [];
  for (const id of CARD_IDS) {
    for (let i = 0; i < CARD_COUNTS[id]; i++) deck.push(id);
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
  }
  return deck;
}

function newCards() {
  return {
    deck: buildDeck(),
    hands: [[], [], [], []],
    pendingDraw: null,
    pendingReveal: null,
    pendingDefense: null,
    boosterArmed: null,
    shuffleSeq: 0,
  };
}

// Fisher-Yates over the live deck; every recycle shuffles, so the deck
// order is never predictable from the outside.
function shuffle(c) {
  for (let i = c.deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = c.deck[i]; c.deck[i] = c.deck[j]; c.deck[j] = tmp;
  }
  c.shuffleSeq += 1;
}

// Every used / expired / returned / discarded card goes back to the
// deck + shuffle, so deck + hands always totals 72 and the deck never
// runs out. Defensive rebuild if the deck is somehow empty.
function recycle(c, card) {
  if (!CARD_IDS.includes(card)) return;
  if (!c.deck.length) {
    c.deck = buildDeck();
    for (const hand of c.hands) {
      for (const held of hand) {
        const i = c.deck.indexOf(held);
        if (i >= 0) c.deck.splice(i, 1);
      }
    }
    // The card being recycled is not in any hand (callers remove it
    // first), so the fresh deck already contains one copy of it —
    // take that copy out so the push below does not duplicate it.
    const i = c.deck.indexOf(card);
    if (i >= 0) c.deck.splice(i, 1);
  }
  c.deck.push(card);
  shuffle(c);
}

function drawCard(c) {
  if (!c.deck.length) recycle(c, CARD_IDS[0]);
  return c.deck.pop();
}

function isDefense(card) { return DEFENSE_CARDS.includes(card); }

// Defense options for a victim seat: the matching card first, then
// Absolute Defense (both are offered when held together).
function defenseOptions(c, attack, seat) {
  const hand = c.hands[seat] || [];
  const out = [];
  const specific = ATTACK_CARD[attack];
  if (specific && hand.includes(specific)) out.push(specific);
  if (hand.includes('absolute-defense')) out.push('absolute-defense');
  return out;
}

// Bot / timeout policy (single deterministic policy, Sensei §4.7):
// use the specific card if held, else Absolute, else let it land.
function botDefenseChoice(c, attack, seat) {
  const options = defenseOptions(c, attack, seat);
  if (!options.length) return null;
  return options[0];
}

// Booster doubling: poison halves first (round up), then x2. The
// doubled value never grants an extra roll — the server enforces that
// separately by remembering the roll was doubled.
function doubledRoll(real, poisoned) {
  const effective = poisoned ? Math.ceil(real / 2) : real;
  return effective * 2;
}

// Shield lives in the engine (st.shield[seat][token] = moves left).
// Grant: the token that landed on purple gets 3 moves. Tick: after
// each move OF THAT TOKEN. Expiry returns the card to the deck.
function grantShield(st, seat, token) {
  if (!st.shield) return;
  st.shield[seat][token] = SHIELD_MOVES;
}
function tickShield(st, seat, token) {
  if (!st.shield || st.shield[seat][token] <= 0) return false;
  st.shield[seat][token] -= 1;
  return st.shield[seat][token] === 0;
}

function clearDefenseTimer(c) {
  if (c.pendingDefense && c.pendingDefense.timer) {
    clearTimeout(c.pendingDefense.timer);
    c.pendingDefense.timer = null;
  }
}

// Per-seat snapshot (§5.2): my hand only, public hand counts, the
// draw state only for the seat that landed on purple, the reveal only
// for the revealing seat, and defense options only for the victim.
// Spectators (and other seats) get empty hands and null options.
function toClient(c, seat, spectator) {
  const mine = !spectator && Number.isInteger(seat) && seat >= 0 && seat < 4;
  const pd = c.pendingDefense;
  return {
    hand: mine ? c.hands[seat].slice() : [],
    handCounts: c.hands.map((h) => h.length),
    deckReady: !!(mine && c.pendingDraw && c.pendingDraw.seat === seat),
    drawBlock: (mine && c.pendingDraw && c.pendingDraw.seat === seat)
      ? c.pendingDraw.abs : null,
    pendingReveal: (mine && c.pendingReveal && c.pendingReveal.seat === seat)
      ? { card: c.pendingReveal.card } : null,
    pendingDefense: pd ? {
      attack: pd.attack,
      victims: Object.fromEntries(Object.entries(pd.victims).map(([s, v]) => [
        s, { options: (mine && Number(s) === seat) ? v.options.slice() : null },
      ])),
      timeoutMs: DEFENSE_TIMEOUT_MS,
    } : null,
    shuffleSeq: c.shuffleSeq,
  };
}

module.exports = {
  CARD_COUNTS, CARD_IDS, CARD_NAMES, DEFENSE_CARDS, BOOSTER_CARDS,
  ATTACK_CARD, MAX_HAND, SHIELD_MOVES, DEFENSE_TIMEOUT_MS, PURPLE_BLOCKS,
  buildDeck, newCards, shuffle, recycle, drawCard, isDefense,
  defenseOptions, botDefenseChoice, doubledRoll,
  grantShield, tickShield, clearDefenseTimer, toClient,
};
