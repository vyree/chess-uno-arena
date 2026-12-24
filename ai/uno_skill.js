'use strict';
/**
 * UNO skill for the Arona agent (Sensei, P2, 2026-11-06).
 * Picks the best playable card from the server-computed toClient view
 * (playable[] is authoritative — the agent never derives legality).
 * Attacks (+2 / +4 / skip) when an opponent is about to win, otherwise
 * sheds high points first and holds wilds for the endgame.
 */

function scoreCard(c, minOpp) {
  const threat = minOpp <= 2;
  switch (c.kind) {
    case 'number': return 10 + (c.value || 0); // shed high points first
    case 'skip': return threat ? 60 : 30;
    case 'reverse': return threat ? 55 : 25;
    case 'draw2': return threat ? 70 : 35;
    case 'wild': return threat ? 40 : 15; // hold wilds unless threatened
    case 'wild4': return threat ? 80 : 10; // save +4 for the endgame
    default: return 20;
  }
}

function choosePlay(state, mySeat) {
  const hand = state.hands && state.hands[mySeat];
  if (!Array.isArray(hand)) return null;
  const playableIdx = [];
  (state.playable || []).forEach((ok, i) => { if (ok) playableIdx.push(i); });
  if (!playableIdx.length) return null;
  const oppSizes = state.hands
    .map((h, i) => (i === mySeat ? null : (typeof h === 'number' ? h : h.length)))
    .filter((n) => n !== null);
  const minOpp = oppSizes.length ? Math.min(...oppSizes) : 7;
  let best = null;
  let bestScore = -Infinity;
  for (const i of playableIdx) {
    const c = hand[i];
    const s = scoreCard(c, minOpp);
    if (s > bestScore) { bestScore = s; best = { index: i, card: c }; }
  }
  return best;
}

// Wild colour: the colour the agent holds most of (wilds excluded).
function chooseWildColor(hand) {
  const counts = {};
  for (const c of hand || []) {
    if (c.color && c.kind !== 'wild' && c.kind !== 'wild4') {
      counts[c.color] = (counts[c.color] || 0) + 1;
    }
  }
  let best = null;
  let n = -1;
  for (const [color, k] of Object.entries(counts)) {
    if (k > n) { n = k; best = color; }
  }
  return best || 'red';
}

module.exports = { choosePlay, chooseWildColor, scoreCard };
