'use strict';
/**
 * Rocket & Black Holes engine — pure server-side state, no DOM.
 * Design locked by Sensei 2026-12-27 (board enlarged the same day):
 * a 6x40 = 240-tile boustrophedon tower (tile 1 bottom-left, tile
 * 240 top), 12 pink rockets that lift the pawn up 26-29 tiles, 12
 * purple black holes that suck it down 17-27 tiles.
 *
 * Rules: 2-8 players start on tile 1, two dice (1-6 each, summed
 * 2-12; Sensei 2026-12-27). Only double six (6+6) grants an extra
 * turn (chains allowed, no cap; a finisher gets none). Finish is
 * exact on 240: overshoot bounces back (240 - (pos + roll - 240)).
 * A finisher locks their rank and leaves the turn order; play continues until
 * the ranking is complete — the last remaining player takes the last
 * rank automatically and the game is over. Landing on a rocket /
 * black-hole entrance moves the pawn to its pair exactly once (no
 * chaining: no destination tile is itself an entrance — asserted in
 * test/rocket.test.js). Landing on an opponent's tile (after every
 * portal move resolves) bumps that opponent back 3 tiles (min 1);
 * the bump never triggers a portal on the tile it lands on, and a
 * finished player can never be bumped.
 *
 * Animation events (animEvents) are one-shot, ordered, id-sequenced,
 * and only the latest roll's events are kept — same contract as
 * game/ludo.js. The client plays them strictly one-by-one.
 */
const COLS = 6;
const ROWS = 40;
const TILES = COLS * ROWS; // 240
const START_TILE = 1;
const FINISH_TILE = 240;
const BUMP_BACK = 3;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const PHASE_ROLL = 'roll';
const PHASE_OVER = 'over';
const PHASE_WAITING = 'waiting';
const LOG_KEEP = 50;
// Server-side portal guidance (Sensei 2026-12-27): every roll has a
// fixed 25% chance to be directed onto a reachable rocket / black
// hole entrance (see drawDicePair). Internal only: no flag is ever
// stored in state, sent to the client, or written to any log.
const PORTAL_GUIDANCE_CHANCE = 0.25;
// Seat colors (Sensei 2026-12-27, 2-8 players): one pawn color per
// seat, pastel-first to match the pink/purple board. The client may
// restyle them; the ids are the stable seat identity.
const PLAYER_COLORS = ['pink', 'purple', 'blue', 'mint', 'yellow', 'orange', 'red', 'teal'];

// Locked pairs (Sensei 2026-12-27 final mockup, 240-tile board).
// Ids are the board badges R1-R12 / B1-B12; from = entrance tile,
// to = destination tile. B12 guards the summit. No destination is
// itself an entrance (asserted in tests).
const ROCKETS = [
  { id: 'R1', from: 3, to: 31 },
  { id: 'R2', from: 18, to: 46 },
  { id: 'R3', from: 37, to: 66 },
  { id: 'R4', from: 55, to: 84 },
  { id: 'R5', from: 74, to: 103 },
  { id: 'R6', from: 93, to: 122 },
  { id: 'R7', from: 112, to: 141 },
  { id: 'R8', from: 131, to: 160 },
  { id: 'R9', from: 150, to: 179 },
  { id: 'R10', from: 169, to: 198 },
  { id: 'R11', from: 188, to: 217 },
  { id: 'R12', from: 207, to: 233 },
];
const BLACK_HOLES = [
  { id: 'B1', from: 26, to: 9 },
  { id: 'B2', from: 45, to: 24 },
  { id: 'B3', from: 64, to: 43 },
  { id: 'B4', from: 83, to: 60 },
  { id: 'B5', from: 102, to: 81 },
  { id: 'B6', from: 121, to: 98 },
  { id: 'B7', from: 140, to: 119 },
  { id: 'B8', from: 159, to: 136 },
  { id: 'B9', from: 178, to: 157 },
  { id: 'B10', from: 197, to: 174 },
  { id: 'B11', from: 216, to: 195 },
  { id: 'B12', from: 232, to: 205 },
];
const ROCKET_AT = new Map(ROCKETS.map((r) => [r.from, r]));
const BLACK_HOLE_AT = new Map(BLACK_HOLES.map((b) => [b.from, b]));

function newGame(playerCount) {
  if (!Number.isInteger(playerCount)
    || playerCount < MIN_PLAYERS || playerCount > MAX_PLAYERS) {
    throw new RangeError(`Rocket butuh ${MIN_PLAYERS}-${MAX_PLAYERS} pemain`);
  }
  return {
    players: Array.from({ length: playerCount }, (_, seat) => ({
      seat,
      color: PLAYER_COLORS[seat],
      position: START_TILE,
      finished: false,
      rank: null, // 1-based once finished (or auto-ranked last)
    })),
    turn: 0,
    phase: PHASE_ROLL,
    dice: null, // last rolled faces [a, b] (display), null before roll 1
    lastRoll: null, // last rolled total (a + b)
    lastRollSeat: null,
    playerRolls: new Array(playerCount).fill(null), // last total per seat
    animSeq: 0, // monotonic id for animation events
    animEvents: [], // one-shot events from the last roll only
    ranking: [], // seats in finish order; complete when over
    winner: null,
    over: false,
    log: [],
  };
}

// Boustrophedon geometry: row 0 is the BOTTOM row (tiles 1-6 left to
// right), row 1 runs right to left (7 at col 5 ... 12 at col 0), and
// so on up to row 39 (tile 240 at col 0). Exported for the client
// renderer and its tests — the server never needs it for rules.
function tileToRowCol(tile) {
  if (!Number.isInteger(tile) || tile < 1 || tile > TILES) return null;
  const row = Math.floor((tile - 1) / COLS);
  const within = (tile - 1) % COLS;
  const col = row % 2 === 0 ? within : COLS - 1 - within;
  return { row, col };
}
function rowColToTile(row, col) {
  if (!Number.isInteger(row) || !Number.isInteger(col)) return null;
  if (row < 0 || row >= ROWS || col < 0 || col >= COLS) return null;
  const within = row % 2 === 0 ? col : COLS - 1 - col;
  return row * COLS + within + 1;
}

function pushLog(st, text) {
  st.log.push(text);
  if (st.log.length > LOG_KEEP) st.log.splice(0, st.log.length - LOG_KEEP);
}
// One-shot animation event (same contract as ludo.pushAnim).
function pushAnim(st, ev) {
  st.animSeq += 1;
  st.animEvents.push({ id: st.animSeq, ...ev });
}

// RNG values are clamped into [0, 1) so a rand() returning exactly 1
// (or junk) can never roll a 7 or pick past the end of a list.
function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.min(0.999999, Math.max(0, v));
}
// Fair single die, RNG injectable for tests.
function rollDice(rand) {
  const r = typeof rand === 'function' ? rand : Math.random;
  return Math.floor(clamp01(r()) * 6) + 1;
}
function pickIndex(rand, length) {
  return Math.floor(clamp01(rand()) * length);
}
// Extra turn is face-based, never total-based: only 6+6 counts.
function isDoubleSix(dice) {
  return Array.isArray(dice) && dice[0] === 6 && dice[1] === 6;
}
// Every ordered face pair [a, b] (each 1-6) summing to `total`,
// a ascending. Total 12 has exactly one pair: [6, 6].
function pairsForTotal(total) {
  const pairs = [];
  for (let a = Math.max(1, total - 6); a <= Math.min(6, total - 1); a++) {
    pairs.push([a, total - a]);
  }
  return pairs;
}
// Portal entrances reachable from `position` with one two-dice
// total (2-12), finish bounce included: a total reaches an entrance
// when the last tile of pathFor(position, total) IS that entrance.
// One entry per entrance tile, totals ascending.
function reachablePortalTargets(position) {
  const targets = [];
  const seen = new Set();
  for (let total = 2; total <= 12; total++) {
    const path = pathFor(position, total);
    const landed = path[path.length - 1];
    if (seen.has(landed)) continue;
    const rocket = ROCKET_AT.get(landed);
    const hole = rocket ? null : BLACK_HOLE_AT.get(landed);
    const portal = rocket || hole;
    if (!portal) continue;
    seen.add(landed);
    targets.push({
      tile: landed, total, id: portal.id,
      kind: rocket ? 'rocket' : 'blackhole',
    });
  }
  return targets;
}
// Draw the two faces for one roll from `position` (Sensei
// 2026-12-27). RNG contract, exactly 3 draws per roll, in order:
//   1. guidance draw — always consumed; < 0.25 directs the roll
//      onto a reachable portal entrance when one exists;
//   2. either the target pick + face-pair pick (guided: target
//      uniform among reachable entrances, faces uniform among the
//      ordered pairs summing to that total), or the two fair dice
//      (not guided, or guided but nothing reachable).
// The result is indistinguishable from a fair roll: no guidance
// flag is returned, stored, sent, or logged anywhere.
function drawDicePair(position, rand) {
  const r = typeof rand === 'function' ? rand : Math.random;
  const guidance = clamp01(r());
  const targets = reachablePortalTargets(position);
  if (guidance < PORTAL_GUIDANCE_CHANCE && targets.length > 0) {
    const target = targets[pickIndex(r, targets.length)];
    const pairs = pairsForTotal(target.total);
    return pairs[pickIndex(r, pairs.length)].slice();
  }
  return [rollDice(r), rollDice(r)];
}

// Tile-by-tile path for one roll, bounce included: stepping past 240
// turns around (239, 240, 239, 238, ...). The path excludes the
// starting tile and has exactly `roll` entries; its last entry is
// the landing tile.
function pathFor(from, roll) {
  const path = [];
  let pos = from;
  let dir = 1;
  for (let i = 0; i < roll; i++) {
    if (pos + dir > FINISH_TILE) dir = -1;
    pos += dir;
    path.push(pos);
  }
  return path;
}

function unfinishedSeats(st) {
  return st.players.filter((p) => !p.finished).map((p) => p.seat);
}
function nextTurnSeat(st, fromSeat) {
  const n = st.players.length;
  for (let i = 1; i <= n; i++) {
    const seat = (fromSeat + i) % n;
    if (!st.players[seat].finished) return seat;
  }
  return fromSeat;
}

// Portal step: landing exactly on an entrance moves the pawn to the
// pair destination ONCE. Destinations are never entrances (locked
// design), so this can never chain — and the code never re-checks.
function applyPortal(st, seat, landed) {
  const rocket = ROCKET_AT.get(landed);
  if (rocket) {
    st.players[seat].position = rocket.to;
    pushAnim(st, { kind: 'rocket', portalId: rocket.id, seat, from: rocket.from, to: rocket.to });
    return { rocket: { id: rocket.id, from: rocket.from, to: rocket.to }, blackhole: null };
  }
  const hole = BLACK_HOLE_AT.get(landed);
  if (hole) {
    st.players[seat].position = hole.to;
    pushAnim(st, { kind: 'blackhole', portalId: hole.id, seat, from: hole.from, to: hole.to });
    return { rocket: null, blackhole: { id: hole.id, from: hole.from, to: hole.to } };
  }
  return { rocket: null, blackhole: null };
}

// Bump step: every unfinished opponent sharing the mover's final
// tile is pushed back BUMP_BACK tiles (min tile 1). The bump landing
// tile triggers nothing — no portal, no chain bump.
function applyBumps(st, seat) {
  const tile = st.players[seat].position;
  const bumps = [];
  for (const p of st.players) {
    if (p.seat === seat || p.finished || p.position !== tile) continue;
    const from = p.position;
    p.position = Math.max(START_TILE, from - BUMP_BACK);
    bumps.push({ seat: p.seat, from, to: p.position });
    pushAnim(st, { kind: 'bump', seat: p.seat, by: seat, from, to: p.position });
  }
  return bumps;
}

// Lock a finisher's rank. When one unfinished player remains they
// take the last rank automatically and the game ends.
function applyFinish(st, seat) {
  const p = st.players[seat];
  p.finished = true;
  p.rank = st.ranking.length + 1;
  st.ranking.push(seat);
  pushAnim(st, { kind: 'finish', seat, rank: p.rank });
  let autoFinish = null;
  const left = unfinishedSeats(st);
  if (left.length === 1) {
    const last = st.players[left[0]];
    last.finished = true;
    last.rank = st.ranking.length + 1;
    st.ranking.push(last.seat);
    autoFinish = { seat: last.seat, rank: last.rank };
    pushAnim(st, { kind: 'finish', seat: last.seat, rank: last.rank, auto: true });
  }
  if (unfinishedSeats(st).length === 0) {
    st.over = true;
    st.phase = PHASE_OVER;
    st.winner = st.ranking[0];
  }
  return { finish: { seat, rank: p.rank }, autoFinish };
}

// One full turn action: roll + move + portal + bump + finish/extra.
// The server calls this only for the turn holder (it checks the seat
// against st.turn first); the engine still refuses a roll once over.
function roll(st, rand) {
  if (st.over || st.phase !== PHASE_ROLL) {
    return { ok: false, error: 'game sudah selesai' };
  }
  const seat = st.turn;
  const me = st.players[seat];
  if (me.finished) return { ok: false, error: 'pemain sudah finis' };
  st.animEvents = [];
  const from = me.position;
  const dice = drawDicePair(from, rand);
  const value = dice[0] + dice[1];
  st.dice = dice.slice();
  st.lastRoll = value;
  st.lastRollSeat = seat;
  st.playerRolls[seat] = value;
  const path = pathFor(from, value);
  const landed = path[path.length - 1];
  me.position = landed;
  pushAnim(st, { kind: 'roll', seat, dice: dice.slice(), value });
  pushAnim(st, { kind: 'move', seat, from, to: landed, path: path.slice() });

  let portal = { rocket: null, blackhole: null };
  let bumps = [];
  let finish = null;
  let autoFinish = null;
  if (landed === FINISH_TILE) {
    ({ finish, autoFinish } = applyFinish(st, seat));
  } else {
    portal = applyPortal(st, seat, landed);
    bumps = applyBumps(st, seat);
  }

  // Extra turn only for double six (6+6) by a player still in the
  // game: a finisher has left the turn order, so theirs grants
  // nothing. No other total or pair counts.
  const extraTurn = isDoubleSix(dice) && !me.finished && !st.over;
  if (extraTurn) {
    pushAnim(st, { kind: 'extraTurn', seat });
  } else if (!st.over) {
    st.turn = nextTurnSeat(st, seat);
    pushAnim(st, { kind: 'turn', from: seat, to: st.turn });
  }
  return {
    ok: true,
    seat,
    dice: dice.slice(),
    roll: value,
    from,
    landed,
    to: me.position,
    path,
    rocket: portal.rocket,
    blackhole: portal.blackhole,
    bumps,
    finish,
    autoFinish,
    extraTurn,
    over: st.over,
    winner: st.winner,
    nextTurn: st.over ? null : st.turn,
  };
}

// ---- client snapshot (pure render data, no internal state) ----
function copyAnim(ev) {
  const out = { ...ev };
  if (Array.isArray(ev.path)) out.path = ev.path.slice();
  if (Array.isArray(ev.dice)) out.dice = ev.dice.slice();
  return out;
}
function toClient(st, seat) {
  return {
    players: st.players.map((p) => ({
      seat: p.seat,
      color: p.color,
      position: p.position,
      finished: p.finished,
      rank: p.rank,
    })),
    turn: st.turn,
    phase: st.phase,
    myPhase: st.over ? PHASE_OVER : (seat === st.turn ? st.phase : PHASE_WAITING),
    dice: Array.isArray(st.dice) ? st.dice.slice() : null,
    lastRoll: st.lastRoll,
    lastRollSeat: st.lastRollSeat,
    playerRolls: st.playerRolls.slice(),
    animEvents: st.animEvents.map(copyAnim),
    ranking: st.ranking.slice(),
    winner: st.winner,
    over: st.over,
    board: {
      cols: COLS,
      rows: ROWS,
      tiles: TILES,
      startTile: START_TILE,
      finishTile: FINISH_TILE,
      rockets: ROCKETS.map((r) => ({ ...r })),
      blackHoles: BLACK_HOLES.map((b) => ({ ...b })),
    },
    log: st.log.slice(),
  };
}

module.exports = {
  COLS, ROWS, TILES, START_TILE, FINISH_TILE, BUMP_BACK,
  MIN_PLAYERS, MAX_PLAYERS,
  PHASE_ROLL, PHASE_OVER, PHASE_WAITING, PLAYER_COLORS,
  ROCKETS, BLACK_HOLES,
  newGame, tileToRowCol, rowColToTile,
  pushLog, pushAnim, rollDice, isDoubleSix, reachablePortalTargets,
  pathFor, roll, toClient,
};
