'use strict';
/**
 * Chess skill for the Arona agent (Sensei, P2, 2026-11-06).
 * Tracks the game with the real engine (chess.newGame + applyMove from
 * the public lastMove), so castling / en passant / history stay exact.
 * On desync (e.g. moves missed while disconnected) it rebuilds from the
 * client view with castling disabled — every move it picks is still
 * legal in the real game. Plays at Hell level via chessbot 'claude'
 * (depth 3, zero blunder) for the "unbeatable" decision quality.
 */
const chess = require('../game/chess');
const chessbot = require('../game/chessbot');

function createTracker() {
  return { st: chess.newGame(), lastApplied: null };
}

function moveKey(lm) {
  return lm ? lm.from + lm.to + (lm.promo || '') : null;
}

function reconstruct(cs) {
  const board = (cs.board || []).map((s) => (s ? { c: s[0], t: s[1] } : null));
  while (board.length < 64) board.push(null);
  return {
    board, turn: cs.turn, castling: { K: false, Q: false, k: false, q: false },
    ep: null, half: 0, full: cs.fullmove || 1, history: [], lastMove: null, over: null,
  };
}

// Apply the public lastMove to the tracker. Returns true when the
// tracker is in sync with the client view afterwards.
function syncTracker(tracker, cs) {
  const key = moveKey(cs.lastMove);
  if (!key || key === tracker.lastApplied) return true;
  const from = chess.parseSq(cs.lastMove.from);
  const to = chess.parseSq(cs.lastMove.to);
  if (from === null || to === null) return false;
  const r = chess.applyMove(tracker.st, from, to, cs.lastMove.promo || null);
  if (!r.ok) return false;
  tracker.lastApplied = key;
  return true;
}

function chooseMove(cs, myColor, tracker, rand) {
  if (!cs || cs.turn !== myColor || cs.over) return null;
  let st = tracker.st;
  if (!syncTracker(tracker, cs)) {
    // desync: rebuild from the public view (no castling — safe)
    st = reconstruct(cs);
    tracker.st = st;
    tracker.lastApplied = moveKey(cs.lastMove);
  }
  const mv = chessbot.chooseMove(st, 'claude', rand || Math.random);
  if (!mv) return null;
  return { from: chess.sqName(mv.from), to: chess.sqName(mv.to), promotion: mv.promo || null };
}

module.exports = { createTracker, syncTracker, reconstruct, chooseMove };
