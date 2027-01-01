'use strict';
/**
 * coinRules.js — Anti-exploit coin reward rules (Sensei, 2026-11-08).
 *
 * SINGLE SOURCE OF TRUTH for every number that gates game coin
 * rewards. To change a threshold or a reward, edit ONLY this file —
 * no magic numbers live anywhere else. game/gameover.js reads the
 * validator + chess rewards from here; game/accounts.js reads the
 * base position rewards from here.
 *
 * Locked decisions (Sensei 2026-11-08):
 * - Chess: only the winner is paid (200); loser / resign / timeout /
 *   forfeit = 0; a draw pays 100 to each player (split evenly).
 * - Every game: a finished game must pass BOTH a minimum turn count
 *   (primary) AND a minimum duration (secondary). Below either
 *   minimum the game pays 0 coins to EVERYONE (including the winner).
 * - Validator = turn count (primary) + duration (secondary), used
 *   together (AND). It is the most valid validator by log evidence:
 *   the proven farming pattern is "resign with 0 moves" (8x chess
 *   resign in ~66s, zero chess_move lines, ~1,200 Coin in ~2 min).
 */

// Base position rewards (all games except the chess special cases).
const GAME_COIN_REWARDS = { 1: 200, 2: 150, 3: 100 };
const GAME_COIN_DEFAULT = 50; // position 4 and below

// Chess-only rewards (Sensei 2026-11-08).
const CHESS_WIN_COINS = 200;
const CHESS_DRAW_COINS = 100; // each player on a draw (split evenly)
const CHESS_LOSE_COINS = 0; // loser / resign / timeout / forfeit

// Minimum turns per game (PRIMARY validator).
// chess: plies (1 ply = 1 langkah; room.chess.history.length - 1).
// uno: turnCount (engine). ludo: dice rolls (room.ludo.rolls).
// truth: rounds (room.truth.st.turnNumber). rocket: dice rolls
// (room.rocket.rolls) — and deliberately NO COIN_EVENTS entry for
// rocket (Sensei 2026-12-27). Rocket thresholds raised when the
// board doubled to 240 tiles (2026-12-27, from 20 rolls / 45s on
// the 120-tile board): simulation of the final 240-tile pairs
// (20,000 legit 2-player games, guidance included) puts the median
// at 65 rolls, mean 72, 5th percentile 33, 1st percentile 25 —
// the strong +26..29 rockets keep games shorter than the doubled
// board suggests (40 rolls would deny 11.6% of legit games), so
// 30 rolls / 60s sits just under legit play (2.8% below) while
// still gating farms.
const MIN_TURNS = { chess: 10, uno: 10, ludo: 40, truth: 8, rocket: 30, tower: 5 };
// Minimum duration per game in ms (SECONDARY validator).
const MIN_DURATION_MS = {
  chess: 60 * 1000,
  uno: 20 * 1000,
  ludo: 90 * 1000,
  truth: 240 * 1000,
  rocket: 60 * 1000,
  tower: 120 * 1000, // waves reached is the turn counter
};

// Coin events (Sensei 2026-12-27): limited-time reward multipliers.
// Ludo x4 and UNO x2 for 14 days, 27 Dec 2026 through 10 Jan 2027
// (WIB, end inclusive). The multiplier applies to the position
// reward only — validator, bot-held and surrender rules still zero
// the payout first, so an event never pays an invalid game.
const COIN_EVENTS = [
  { game: 'ludo', multiplier: 4, startMs: Date.parse('2026-12-27T00:00:00+07:00'), endMs: Date.parse('2027-01-10T23:59:59+07:00') },
  { game: 'uno', multiplier: 2, startMs: Date.parse('2026-12-27T00:00:00+07:00'), endMs: Date.parse('2027-01-10T23:59:59+07:00') },
];

function coinMultiplierFor(game, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const ev = COIN_EVENTS.find((e) => e.game === game && now >= e.startMs && now <= e.endMs);
  return ev ? ev.multiplier : 1;
}

function minTurnsFor(game) {
  return typeof MIN_TURNS[game] === 'number' ? MIN_TURNS[game] : 0;
}

function minDurationMsFor(game) {
  return typeof MIN_DURATION_MS[game] === 'number' ? MIN_DURATION_MS[game] : 0;
}

// Anti-exploit validator: turns AND duration must both reach the
// minimum for this game. Missing data fails CLOSED (an unverifiable
// game pays nothing) — the server never pays on a guess.
function passesValidator(game, turns, durationMs) {
  if (typeof turns !== 'number' || typeof durationMs !== 'number') return false;
  return turns >= minTurnsFor(game) && durationMs >= minDurationMsFor(game);
}

// Coins for one finished-game entry. A seat that is still bot-held
// at the end (voluntary exit / takeover) or surrendered forfeits its
// reward outright — checked FIRST, before the validator and before
// the chess draw branch (a bot-held seat in a drawn chess game pays
// nothing, not the 100-coin draw split). No re-ranking: the position
// stays as computed, only the coins are zeroed. A game that failed
// the validator pays 0 to everyone (validatorPass === false). Chess
// pays only the winner (200), a draw 100 each, everyone else 0.
// Other games pay by position (1: 200, 2: 150, 3: 100, 4+: 50).
function coinsForEntry(game, entry, validatorPass, nowMs) {
  if (!entry) return 0;
  if (entry.botHeld || entry.surrendered) return 0;
  if (!validatorPass) return 0;
  if (game === 'chess') {
    if (entry.drawn) return CHESS_DRAW_COINS;
    return entry.position === 1 ? CHESS_WIN_COINS : CHESS_LOSE_COINS;
  }
  if (!entry || !Number.isInteger(entry.position) || entry.position < 1) return 0;
  const base = GAME_COIN_REWARDS[entry.position] || GAME_COIN_DEFAULT;
  return base * coinMultiplierFor(game, nowMs);
}

module.exports = {
  GAME_COIN_REWARDS,
  GAME_COIN_DEFAULT,
  CHESS_WIN_COINS,
  CHESS_DRAW_COINS,
  CHESS_LOSE_COINS,
  MIN_TURNS,
  MIN_DURATION_MS,
  COIN_EVENTS,
  coinMultiplierFor,
  minTurnsFor,
  minDurationMsFor,
  passesValidator,
  coinsForEntry,
};
