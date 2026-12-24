'use strict';
/**
 * Ludo skill for the Arona agent (Sensei, P2, 2026-11-06).
 * Picks the best legal move from the server-computed toClient view.
 * No hidden info: only the public board + legalMoves, like a human.
 * Capture > finish > exit > safe square > progress; danger is penalised.
 */
const { START_OFFSETS, SAFE_SQUARES } = require('../game/ludo');

function absOf(player, progress) {
  return (START_OFFSETS[player] + progress) % 52;
}

function tokensAtAbs(state, seat, abs) {
  const out = [];
  state.players.forEach((pl, pi) => {
    if (pi === seat) return;
    pl.tokens.forEach((t, ti) => {
      if (t.progress >= 0 && t.progress <= 50 && absOf(pi, t.progress) === abs) {
        out.push({ player: pi, token: ti });
      }
    });
  });
  return out;
}

function dangerAfter(state, seat, progress) {
  if (progress < 0 || progress > 50) return false;
  const abs = absOf(seat, progress);
  if (SAFE_SQUARES.includes(abs)) return false;
  for (let pi = 0; pi < state.players.length; pi++) {
    if (pi === seat) continue;
    for (const t of state.players[pi].tokens) {
      if (t.progress < 0 || t.progress > 50) continue;
      const d = (abs - absOf(pi, t.progress) + 52) % 52;
      if (d >= 1 && d <= 6) return true;
    }
  }
  return false;
}

function scoreMove(state, seat, mv) {
  let s = 0;
  if (mv.kind === 'home') s += 60; // finish a token
  else if (mv.kind === 'exit') s += 40; // bring a token out
  else {
    s += mv.to - mv.from; // progress is always good
    if (mv.to > 50) s += 8; // home column: safe from capture
    if (mv.to <= 50) {
      const abs = absOf(seat, mv.to);
      const victims = tokensAtAbs(state, seat, abs);
      if (victims.length && !SAFE_SQUARES.includes(abs)) s += 70 * victims.length;
      if (SAFE_SQUARES.includes(abs)) s += 15; // safe square
      if (dangerAfter(state, seat, mv.to)) s -= 25; // exposed
    }
  }
  return s;
}

function chooseMove(state, seat, rand) {
  const moves = state.legalMoves || [];
  if (!moves.length) return null;
  const r = rand || Math.random;
  let best = null;
  let bestScore = -Infinity;
  for (const mv of moves) {
    const s = scoreMove(state, seat, mv) + r() * 0.5; // tiny jitter breaks ties
    if (s > bestScore) { bestScore = s; best = mv; }
  }
  return best;
}

// Ludo Jahat (Sensei 2026-11-09, Part 4): pick an attack target from
// the server-computed list — same rules as the bot (§9): fire/ice take
// the furthest enemy token, poison takes the most threatening color.
// Returns a target ({ player, token } or { player }) or null to pass.
function chooseAttack(state, seat) {
  const atk = state.attack;
  if (!atk || !atk.targets || !atk.targets.length) return null;
  if (atk.kind === 'fire' || atk.kind === 'ice') {
    return atk.targets.slice().sort((a, b) => b.progress - a.progress)[0];
  }
  if (atk.kind === 'poison') {
    const total = (pi) => state.players[pi].tokens
      .reduce((s, t) => s + Math.max(0, t.progress), 0);
    return atk.targets.slice().sort((a, b) => total(b.player) - total(a.player))[0];
  }
  return null;
}

module.exports = { chooseMove, scoreMove, chooseAttack };
