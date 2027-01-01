'use strict';
/**
 * Ludo engine — classic rules, pure server-side state, no DOM.
 * Rebuilt from scratch 2026-11-04 (Sensei): kartu dihapus, Ludo reguler
 * + phase machine eksplisit + one-shot animation events.
 *
 * Board model: progress per token:
 *   -1 = base, 0..50 = main track steps from own start,
 *   51..55 = home column, 56 = home (finished).
 * Absolute main-track square = (startOffset + progress) % 52.
 * Hidden rule (never sent to clients in text): the 6-cap below.
 *
 * Phase machine: 'roll' -> 'move' -> 'roll' (next turn or extra roll).
 * Every state carries myPhase per seat: the turn holder's phase,
 * everyone else is 'waiting'. Animation events (animEvents) are
 * one-shot, ordered, and id-sequenced; the client plays them strictly
 * one-by-one (no overlap) via its animation queue.
 *
 * Ludo Jahat (Sensei 2026-11-09, mode 'jahat'): 4 red attack blocks on
 * the main track (track 4 = fire, 17 = poison, 30 = bolt, 43 = ice).
 * Landing exactly on a block triggers an attack (fire/ice/poison need
 * a target choice in phase 'attack'; bolt strikes at once). Archetypes
 * (Sensei 2026-11-10, shown in game as "Name — Archetype"): Api =
 * knockback (victim token sent home), Es = petrified (frozen token,
 * 4 owner-turns), Racun = debuff (3 turns: every seat except the
 * caster -20% six; the picked target ALSO rolls halved dice),
 * Petir = disabler (stun 2 turns + caster +10% six on top of their
 * tier for 2 of their own turns). Mode 'normal' behaves exactly
 * like the classic game — every attack rule is gated on mode 'jahat'.
 */
// Clockwise seat order: red top-left, green top-right,
// yellow bottom-right, blue bottom-left.
const PLAYER_COLORS = ['red', 'green', 'yellow', 'blue'];
const START_OFFSETS = [0, 13, 26, 39];
const SAFE_SQUARES = [0, 8, 13, 21, 26, 34, 39, 47];
const MAX_SIXES_PER_TURN = 3;
const PHASE_ROLL = 'roll';
const PHASE_MOVE = 'move';
const PHASE_OVER = 'over';
const PHASE_WAITING = 'waiting';
// Manual turn pass (Sensei 2026-11-04): player clicks Next to pass the turn.
// Prevents next player from rolling before current player finishes.
const PHASE_NEXT = 'next';
// Ludo Jahat (Sensei 2026-11-09): attack target choice + stunned turn.
const PHASE_ATTACK = 'attack';
const PHASE_STUN = 'stun';
const MODE_NORMAL = 'normal';
const MODE_JAHAT = 'jahat';
// Attack blocks: main-track progress -> attack kind. Fixed per block
// (Sensei 2026-11-09: tematik warna, tetap — merah=api, hijau=racun,
// kuning=petir, biru=es). None of these is a safe square.
const ATTACK_BLOCKS = { 4: 'fire', 17: 'poison', 30: 'bolt', 43: 'ice' };
const POISON_TURNS = 3;
const FREEZE_TURNS = 4;
// Burning + Chill (Sensei 2026-11-11, Opsi A): fire sends the victim
// home AND burns it for 2 of its own turns (it cannot leave base);
// ice freezes the target for 4 AND chills the pawns on the two
// adjacent track squares for 2 (all colors, safe squares ignored).
const BURNING_TURNS = 2;
const CHILL_TURNS = 2;
// Ludo Jahat balancing (Sensei 2026-11-10): bolt stuns 2 turns and
// charges the caster with +10% six on top of their own tier for 2 of
// their own turns (was a flat 80% — too strong, Sensei 2026-11-10).
// Poison debuffs every other seat -20% six for 3 turns (see below).
// The 3-six cap per turn still applies (see rollDice).
const STUN_TURNS = 2;
const BOLT_LUCK_TURNS = 2;
const BOLT_LUCK_BONUS = 0.10; // +10 points on the caster's tier
const POISON_SIX_DEBUFF = 0.20; // -20 points on the six chance
const LOG_KEEP = 50;

function newGame(activeColors, mode) {
  // 2026-11-06 (Sensei, bug: Ludo tanpa bot 2 pemain tidak start):
  // activeColors = warna yang main (mis. ['red','blue']). Tanpa argumen
  // = semua 4 warna aktif (perilaku lama, dipakai solo vs bot + tes).
  // Kursi yang tidak aktif tetap ada di state (seat = color index,
  // supaya klien + server tetap konsisten) tapi tidak pernah dapat
  // giliran dan tidak bisa menang — nextPlayer + checkWinner skip.
  const colors = activeColors && activeColors.length ? activeColors : PLAYER_COLORS;
  return {
    players: [0, 1, 2, 3].map((p) => ({
      color: PLAYER_COLORS[p],
      active: colors.includes(PLAYER_COLORS[p]),
      tokens: [0, 1, 2, 3].map(() => ({ progress: -1 })),
    })),
    turn: Math.max(0, PLAYER_COLORS.findIndex((c) => colors.includes(c))),
    phase: PHASE_ROLL,
    dice: null,
    lastRoll: null, // preserved roll for the no-move animation beat
    steps: null,
    sixCount: 0,
    playerRolls: [null, null, null, null], // each player's last roll (yard dice)
    animSeq: 0, // monotonic id for animation events
    animEvents: [], // one-shot events from the last transition only
    winner: null,
    over: false,
    // 2026-11-06 (Sensei, P5): pawns eaten per player — drives the
    // per-rank detail (berapa kali memakan bidak musuh) in the results.
    captures: [0, 0, 0, 0],
    log: [],
    // Ludo Jahat (Sensei 2026-11-09): 'normal' = classic Ludo, 'jahat'
    // = 4 attack blocks + effects. Default 'normal' — old callers pass
    // nothing and get the classic game, untouched.
    mode: mode === MODE_JAHAT ? MODE_JAHAT : MODE_NORMAL,
    // Effect state (Jahat only, all server-side):
    // frozen[seat][token] = remaining OWNER turns (4 when frozen).
    frozen: [0, 1, 2, 3].map(() => [0, 0, 0, 0]),
    // Burning + Chill (Sensei 2026-11-11): burning[seat][token] =
    // remaining OWNER turns a base token cannot leave (2 when burned
    // by fire); chill[seat][token] = remaining OWNER turns a track
    // token cannot move (2 when splashed by ice). Both tick down at
    // the end of the owner's turn, like freeze.
    burning: [0, 1, 2, 3].map(() => [0, 0, 0, 0]),
    chill: [0, 1, 2, 3].map(() => [0, 0, 0, 0]),
    // poisoned[seat] = remaining turns of the -20% six debuff (3 when
    // poisoned; every seat except the caster). The picked target ALSO
    // rolls halved dice — see poisonHalved below.
    poisoned: [0, 0, 0, 0],
    // poisonHalved[seat] = remaining turns of halved dice (3 when
    // picked as the poison target). Ticks down with the debuff, at the
    // end of the owner's turn. Only the target ever has this set.
    poisonHalved: [0, 0, 0, 0],
    // stunned[seat] = remaining turns (2 when bolted; cannot roll/move).
    stunned: [0, 0, 0, 0],
    // boltLuck[seat] = remaining turns with +10% six on top of the
    // seat's tier (2 when the seat casts bolt). Ticks down at the end
    // of the owner's turn.
    boltLuck: [0, 0, 0, 0],
    // Ludo cards (Sensei 2026-11-10): shield[seat][token] = remaining
    // moves (3 when granted by drawing a shield card, 0 = none).
    // Tick: -1 after each move OF THAT TOKEN (applyMove); cleared
    // silently when the token is captured or enters home.
    shield: [0, 1, 2, 3].map(() => [0, 0, 0, 0]),
    // Monotonic counter: +1 every time a stun turn begins, so the
    // client can show the stun Confirm modal exactly once per stunned turn.
    stunSeq: 0,
    // Pending attack (Jahat only): { kind, caster, block, targets }.
    attack: null,
    attackSeq: 0, // +1 per attack, so the client dedupes its modals
    // The move result that triggered the attack — resumed after the
    // attack resolves or is passed (extra roll / Next decision).
    pendingMove: null,
    // Ludo cards (Sensei 2026-11-10): a parked capture choice — the
    // mover landed on several enemy pawns and must pick exactly one
    // victim before the move applies. { seat, token, victims, spare }.
    pendingCapture: null,
    // Real roll before poison halving (display only; st.dice is the
    // effective value the rules use).
    realDice: null,
  };
}

function absOf(player, progress) {
  if (progress < 0 || progress > 50) return null;
  return (START_OFFSETS[player] + progress) % 52;
}
function isSafeAbs(abs) { return abs !== null && SAFE_SQUARES.includes(abs); }
function tokensAtAbs(st, abs) {
  const out = [];
  st.players.forEach((pl, pi) => pl.tokens.forEach((t, ti) => {
    if (absOf(pi, t.progress) === abs) out.push({ player: pi, token: ti, progress: t.progress });
  }));
  return out;
}
function homeCount(st, player) {
  return st.players[player].tokens.filter((t) => t.progress === 56).length;
}
function nextPlayer(st) {
  // Skip kursi yang tidak aktif (game 2-3 pemain tanpa bot).
  for (let i = 1; i <= 4; i++) {
    const n = (st.turn + i) % 4;
    if (st.players[n].active) return n;
  }
  return (st.turn + 1) % 4;
}

function pushLog(st, text) {
  st.log.push(text);
  if (st.log.length > LOG_KEEP) st.log.splice(0, st.log.length - LOG_KEEP);
}
// One-shot animation event. Only the latest transition's events are
// kept; the client dedups by id so re-sends are harmless.
function pushAnim(st, ev) {
  st.animSeq += 1;
  st.animEvents.push({ id: st.animSeq, ...ev });
}
function clearAnim(st, keepKinds) {
  // Card announcements are notifications, not transition animation —
  // they survive a roll so a booster re-roll never eats the draw/use
  // banners pushed just before it (the client dedups by id, so a
  // re-sent banner never replays).
  if (!keepKinds) { st.animEvents = []; return; }
  st.animEvents = st.animEvents.filter((ev) => keepKinds.includes(ev.kind));
}

// Base six chance (Sensei 2026-11-06, hoki v3): the more pawns in the
// yard, the likelier a 6 — 4:75%, 3:60%, 2:40%, 1/0: fair (1/6).
// Endgame boost (Sensei 2026-11-10): exactly 1 pawn left in the yard
// AND exactly 3 finished (home) → 75%, so the last pawn comes out
// fast. Only this exact position; 1 in the yard without 3 finished
// stays fair.
function baseSixChance(st) {
  const tokens = st.players[st.turn].tokens;
  const inBase = tokens.filter((t) => t.progress === -1).length;
  const finished = tokens.filter((t) => t.progress === 56).length;
  if (inBase === 1 && finished === 3) return 0.75;
  if (inBase === 4) return 0.75;
  if (inBase === 3) return 0.60;
  if (inBase === 2) return 0.40;
  return 1 / 6;
}

function rollDice(st, rand) {
  const r = rand || Math.random;
  // 6-cap first (unchanged): after 3 sixes in a turn, no more sixes.
  if (st.sixCount >= MAX_SIXES_PER_TURN) return Math.floor(r() * 5) + 1;
  // Stacking order (Sensei 2026-11-10, MENGIKAT): base tier (endgame
  // boost included), then bolt-luck boost (+10 points), then poison
  // debuff (-20 points); clamped to [0, 1]. The remainder is split
  // evenly over faces 1-5 (explicit thresholds, like the old tiers —
  // the tier boundaries are unchanged, only the uniform case maps
  // 6 first, then 1-5 in order).
  let sixPct = baseSixChance(st);
  if (st.boltLuck && st.boltLuck[st.turn] > 0) sixPct += BOLT_LUCK_BONUS;
  if (st.poisoned && st.poisoned[st.turn] > 0) sixPct -= POISON_SIX_DEBUFF;
  sixPct = Math.max(0, Math.min(1, sixPct));
  // Round to 4 decimals: the tier/modifier math (1/6 base, +0.10,
  // -0.20) can land 1 ulp off a decimal boundary (e.g. 3 * 0.2 =
  // 0.6000000000000001), which would mis-bucket a roll landing exactly
  // on that boundary. 4 decimals keep every decimal tier exact
  // (0.2667 for the fair tier) and shift no probability by more than
  // 0.004 points.
  sixPct = Math.round(sixPct * 10000) / 10000;
  const roll = r();
  if (roll < sixPct) return 6;
  const step = (1 - sixPct) / 5;
  const th = (k) => Math.round((sixPct + k * step) * 10000) / 10000;
  if (roll < th(1)) return 1;
  if (roll < th(2)) return 2;
  if (roll < th(3)) return 3;
  if (roll < th(4)) return 4;
  return 5;
}

// Legal moves for a rolled step count. originalDice decides base exit.
// Ludo Jahat: a frozen or chilled token (counter > 0) cannot move —
// it is simply absent from the list. A burning token cannot leave
// base (a 6 gives it no exit step); other tokens move as usual.
// Base tokens are never frozen/chilled, so a 6 can still bring a
// fresh token out while another token is frozen.
function legalMoves(st, player, steps, originalDice) {
  const moves = [];
  const pl = st.players[player];
  pl.tokens.forEach((t, ti) => {
    if (t.progress === 56) return;
    if (st.frozen && st.frozen[player][ti] > 0) return;
    if (st.chill && st.chill[player][ti] > 0) return;
    if (t.progress === -1) {
      if (originalDice === 6 && !(st.burning && st.burning[player][ti] > 0)) {
        moves.push({ token: ti, from: -1, to: 0, kind: 'exit' });
      }
      return;
    }
    const to = t.progress + steps;
    if (to > 56) return;
    const kind = to === 56 ? 'home' : 'move';
    moves.push({ token: ti, from: t.progress, to, kind });
  });
  return moves;
}

function applyMove(st, player, tokenIdx, steps, originalDice, spare, captureOnly) {
  const moves = legalMoves(st, player, steps, originalDice);
  const mv = moves.find((m) => m.token === tokenIdx);
  if (!mv) return { ok: false, error: 'langkah tidak valid' };
  // Capture choice (Sensei 2026-11-10): landing on several enemy
  // pawns eats exactly ONE — the attacker picks which. Decide BEFORE
  // mutating anything, so a choice request leaves the board untouched.
  let cands = null;
  if (mv.kind === 'move' && mv.to <= 50) {
    cands = captureCandidates(st, player, mv.to, spare);
    if (!captureOnly && cands.victims.length > 1) {
      return { ok: false, error: 'pilih korban', needsChoice: true, victims: cands.victims };
    }
    if (captureOnly) {
      const found = cands.victims.find((v) => v.player === captureOnly.player
        && v.token === captureOnly.token);
      if (!found) return { ok: false, error: 'korban tidak valid' };
    }
  }
  const tok = st.players[player].tokens[tokenIdx];
  tok.progress = mv.to;
  const result = {
    ok: true, move: mv, captured: [], shieldBlocked: [],
    enteredHome: mv.kind === 'home', exited: mv.kind === 'exit',
  };
  // Ludo cards (Sensei 2026-11-10): a home-entering shielded token
  // loses its shield silently (no card return); any other move of a
  // shielded token ticks it down, and hitting 0 expires the shield —
  // the server recycles the card when it sees shieldExpired.
  if (st.shield) {
    if (mv.kind === 'home') {
      st.shield[player][tokenIdx] = 0;
    } else if (st.shield[player][tokenIdx] > 0) {
      st.shield[player][tokenIdx] -= 1;
      if (st.shield[player][tokenIdx] === 0) result.shieldExpired = true;
    }
  }
  if (mv.kind === 'move' && mv.to <= 50) {
    // A shielded victim blocks the capture outright: its shield is
    // consumed here (the server recycles the card) and the pawn stays
    // put — it is never sent home (Sensei 2026-11-10, fix 3).
    for (const v of cands.shielded) {
      st.shield[v.player][v.token] = 0;
      result.shieldBlocked.push(v);
    }
    // Exactly one victim is eaten: the chosen one, or the only one.
    const toEat = captureOnly
      ? cands.victims.filter((v) => v.player === captureOnly.player && v.token === captureOnly.token)
      : cands.victims.slice(0, 1);
    for (const v of toEat) {
      st.players[v.player].tokens[v.token].progress = -1;
      // Ludo Jahat: a eaten token goes home clean — its freeze ends.
      if (st.frozen) st.frozen[v.player][v.token] = 0;
      // Burning + Chill (Sensei 2026-11-11): same — a token sent
      // home by a capture loses its chill (a track effect), and a
      // burning counter never survives the trip either.
      if (st.chill) st.chill[v.player][v.token] = 0;
      if (st.burning) st.burning[v.player][v.token] = 0;
      result.captured.push(v);
    }
    // 2026-11-06 (Sensei, P5): count the meal for the eater.
    st.captures[player] += result.captured.length;
  }
  return result;
}

// Capture candidates at a landing square: enemy tokens on a non-safe
// square, excluding spared (defended) victims. Shielded victims are
// NOT candidates — their shield blocks the capture instead (fix 3);
// they are reported separately so the server can consume + recycle
// the shield card. `spare` = [{player, token}] defended this move.
function captureCandidates(st, player, to, spare) {
  if (to === null || to === undefined || to > 50) return { victims: [], shielded: [] };
  const abs = absOf(player, to);
  if (abs === null || isSafeAbs(abs)) return { victims: [], shielded: [] };
  const spared = new Set((spare || []).map((v) => `${v.player}:${v.token}`));
  const victims = [];
  const shielded = [];
  for (const v of tokensAtAbs(st, abs)) {
    if (v.player === player) continue;
    if (spared.has(`${v.player}:${v.token}`)) continue;
    if (st.shield && st.shield[v.player][v.token] > 0) shielded.push(v);
    else victims.push(v);
  }
  return { victims, shielded };
}

function checkWinner(st) {
  for (let p = 0; p < 4; p++) {
    if (!st.players[p].active) continue;
    if (homeCount(st, p) === 4) {
      st.winner = p; st.over = true; st.phase = PHASE_OVER;
      return p;
    }
  }
  return null;
}

function endTurn(st) {
  const from = st.turn;
  // Ludo Jahat: every effect ticks down at the END of its owner's turn.
  // Freeze: 4 owner-turns, then the token moves again on the 5th turn.
  // Burning / chill (Sensei 2026-11-11): 2 owner-turns each, same rule.
  // Poison: 3 turns of -20% six (all but caster); the picked target's
  // halved dice ticks down alongside it. Stun: 2 turns, spent one per
  // turn — a stunned turn also consumes one poison turn (refresh rule,
  // Sensei). Bolt luck ticks down the same way, on the caster's own turns.
  if (st.frozen) {
    for (let ti = 0; ti < 4; ti++) {
      if (st.frozen[from][ti] > 0) st.frozen[from][ti] -= 1;
    }
  }
  if (st.burning) {
    for (let ti = 0; ti < 4; ti++) {
      if (st.burning[from][ti] > 0) st.burning[from][ti] -= 1;
    }
  }
  if (st.chill) {
    for (let ti = 0; ti < 4; ti++) {
      if (st.chill[from][ti] > 0) st.chill[from][ti] -= 1;
    }
  }
  if (st.poisoned && st.poisoned[from] > 0) st.poisoned[from] -= 1;
  if (st.poisonHalved && st.poisonHalved[from] > 0) st.poisonHalved[from] -= 1;
  if (st.stunned && st.stunned[from] > 0) st.stunned[from] -= 1;
  if (st.boltLuck && st.boltLuck[from] > 0) st.boltLuck[from] -= 1;
  st.turn = nextPlayer(st);
  // A stunned player starts their turn in phase 'stun' (Confirm, then
  // Next) instead of 'roll' — they never get to roll that turn.
  if (st.stunned && st.stunned[st.turn] > 0) {
    st.phase = PHASE_STUN;
    st.stunSeq += 1;
  } else {
    st.phase = PHASE_ROLL;
  }
  st.dice = null;
  st.realDice = null;
  st.steps = null;
  st.sixCount = 0;
  pushAnim(st, { kind: 'turn', from, to: st.turn });
}

// Manual turn pass via Next button (Sensei 2026-11-04).
// Returns false if not in NEXT phase (button should be disabled).
// Ludo Jahat: a stunned turn is also passed with Next (after Confirm).
function passTurn(st) {
  if ((st.phase !== PHASE_NEXT && st.phase !== PHASE_STUN) || st.over) return false;
  endTurn(st);
  return true;
}

// Advance after a completed move: extra roll on 6/capture/home,
// otherwise pass the turn.
function afterMoveFlow(st, moveResult) {
  if (checkWinner(st) !== null) {
    pushAnim(st, { kind: 'win', player: st.winner });
    return { extra: false, over: true };
  }
  const extra = st.dice === 6 || moveResult.captured.length > 0 || moveResult.enteredHome;
  if (extra) {
    st.phase = PHASE_ROLL;
    st.dice = null;
    st.steps = null;
    return { extra: true, over: false };
  }
  // Manual Next (Sensei 2026-11-04): do NOT auto endTurn.
  // Player clicks Next button when ready.
  st.phase = PHASE_NEXT;
  return { extra: false, over: false };
}

// ---- Ludo Jahat: attack blocks (Sensei 2026-11-09) ----
// Blocks are keyed by ABSOLUTE main-track square (0..51), not by a
// player's progress: every pawn walks the full loop, so every player
// can land on all four blocks (red progress 4 == green progress 43
// == abs 4 == the fire block).
function isJahat(st) { return st.mode === MODE_JAHAT; }
function attackKindAtAbs(abs) {
  if (abs === null || abs === undefined) return null;
  return ATTACK_BLOCKS[abs] || null;
}
// Legal targets for a pending attack. Fire/ice: one enemy token on the
// main track, never on a safe square / base / home column / home —
// frozen tokens ARE legal (fire sends them home, ice refreshes them).
// Poison: one enemy seat (color). Bolt: no choice, strikes at once.
function attackTargets(st, kind, caster) {
  if (!isJahat(st)) return [];
  if (kind === 'fire' || kind === 'ice') {
    const out = [];
    st.players.forEach((pl, pi) => {
      if (pi === caster || !pl.active) return;
      pl.tokens.forEach((t, ti) => {
        if (t.progress < 0 || t.progress > 50) return;
        if (isSafeAbs(absOf(pi, t.progress))) return;
        out.push({ player: pi, token: ti, progress: t.progress });
      });
    });
    return out;
  }
  if (kind === 'poison') {
    return st.players
      .map((pl, pi) => ({ player: pi }))
      .filter((t) => t.player !== caster && st.players[t.player].active);
  }
  return [];
}
function enterAttack(st, kind, caster, block, moveResult) {
  st.attackSeq += 1;
  st.attack = {
    seq: st.attackSeq, kind, caster, block,
    targets: attackTargets(st, kind, caster),
  };
  st.phase = PHASE_ATTACK;
  st.pendingMove = moveResult;
}
function clearAttack(st) {
  st.attack = null;
  st.pendingMove = null;
}
// Chill splash (Sensei 2026-11-11, Opsi A): pawns standing on the two
// absolute track squares next to a token at `progress` — all colors,
// including the caster's own. Only track pawns (progress 0..50) can
// ever be there; base / home-column / home pawns have no absolute
// square and are never returned. Safe squares do NOT protect them.
function chillNeighbors(st, player, progress) {
  const abs = absOf(player, progress);
  if (abs === null) return [];
  const out = [];
  for (const d of [-1, 1]) {
    const nAbs = (abs + d + 52) % 52;
    for (const t of tokensAtAbs(st, nAbs)) out.push({ player: t.player, token: t.token });
  }
  return out;
}
// Apply a chosen attack (fire/ice/poison) + its animation events.
// The caller must have validated the target against st.attack.targets.
// Events carry track/token data; the client converts them to board
// cells (block cell = LUDO_PATH[block], token cell = its progress).
function resolveAttack(st, target) {
  const atk = st.attack;
  if (!atk) return { ok: false, error: 'tidak ada serangan aktif' };
  // Never trust the client's target: re-check it against the server's
  // own target list (which also carries the victim's progress for the
  // animation event).
  const canon = atk.targets.find((t) => t.player === target.player
    && (atk.kind === 'poison' || t.token === target.token));
  if (!canon) return { ok: false, error: 'target tidak valid' };
  const caster = atk.caster;
  if (atk.kind === 'fire' || atk.kind === 'ice') {
    const victim = st.players[canon.player].tokens[canon.token];
    if (atk.kind === 'fire') {
      victim.progress = -1;
      st.frozen[canon.player][canon.token] = 0;
      // Burning (Sensei 2026-11-11): the victim goes home burning —
      // it cannot leave base for BURNING_TURNS of its own turns.
      // A fresh burn refreshes the counter to 2, never stacks. The
      // token goes home clean otherwise: its chill ends too.
      if (st.chill) st.chill[canon.player][canon.token] = 0;
      if (st.burning) st.burning[canon.player][canon.token] = BURNING_TURNS;
      pushAnim(st, {
        kind: 'attack_cast', attack: 'fire', fromTrack: atk.block,
        toPlayer: canon.player, toToken: canon.token, toProgress: canon.progress,
      });
      pushAnim(st, {
        kind: 'attack_hit', attack: 'fire',
        toPlayer: canon.player, toToken: canon.token, toProgress: canon.progress,
      });
      // The log line (with nicknames) is the server's job — the engine
      // only knows colors. Return the victim so the server can log it.
      return { ok: true, victim: { player: canon.player, token: canon.token } };
    } else {
      // Ice refreshes (never stacks): a frozen token goes back to 4.
      st.frozen[canon.player][canon.token] = FREEZE_TURNS;
      // Chill (Sensei 2026-11-11, Opsi A): every pawn on the two
      // track squares next to the target is chilled for CHILL_TURNS.
      // Refreshes, never stacks; a chilled pawn gets NO defense
      // prompt of its own (only the target's defense can cancel the
      // whole attack — that already happened before this resolve).
      const chilled = chillNeighbors(st, canon.player, victim.progress);
      for (const c of chilled) st.chill[c.player][c.token] = CHILL_TURNS;
      pushAnim(st, {
        kind: 'attack_cast', attack: 'ice', fromTrack: atk.block,
        toPlayer: canon.player, toToken: canon.token, toProgress: canon.progress,
      });
      pushAnim(st, {
        kind: 'attack_hit', attack: 'ice',
        toPlayer: canon.player, toToken: canon.token, toProgress: canon.progress,
      });
      return { ok: true, victim: { player: canon.player, token: canon.token }, chilled };
    }
  }
  if (atk.kind === 'poison') {
    // Poison rework (Sensei 2026-11-10, Racun = debuff): the picked
    // color keeps the halved dice AND the -20% six debuff, and EVERY
    // other active seat except the caster gets the -20% debuff too.
    // All counters refresh to 3 (never stack); the caster is exempt.
    st.poisonHalved[canon.player] = POISON_TURNS;
    for (let pi = 0; pi < 4; pi++) {
      if (pi === atk.caster || !st.players[pi].active) continue;
      st.poisoned[pi] = POISON_TURNS;
    }
    pushAnim(st, {
      kind: 'attack_cast', attack: 'poison', fromTrack: atk.block, toSeat: canon.player,
    });
    pushAnim(st, { kind: 'attack_hit', attack: 'poison', toSeat: canon.player });
    return { ok: true, victimSeat: canon.player };
  }
  return { ok: false, error: 'serangan tidak dikenal' };
}
// Bolt strikes at once (no target choice, no attack phase): every other
// ACTIVE seat is stunned for STUN_TURNS turns. The caster is immune to
// their own bolt — and gains bolt luck: +10% six on top of their tier
// for BOLT_LUCK_TURNS of their own turns (Sensei 2026-11-10; the 3-six
// cap still applies). Luck refreshes, never stacks. Returns the stunned seats.
function applyBolt(st, caster) {
  const victims = [];
  st.players.forEach((pl, pi) => {
    if (pi === caster || !pl.active) return;
    st.stunned[pi] = STUN_TURNS;
    victims.push(pi);
  });
  if (st.boltLuck) st.boltLuck[caster] = BOLT_LUCK_TURNS;
  pushAnim(st, {
    kind: 'attack_cast', attack: 'bolt', fromTrack: 30, victims: victims.slice(),
  });
  pushAnim(st, { kind: 'attack_hit', attack: 'bolt', victims: victims.slice() });
  return victims;
}
// Poison dice: the real roll is halved, rounded UP (6->3, 5->3, 4->2,
// 3->2, 2->1, 1->1). The effective value rules EVERYTHING (no base
// exit on a poisoned 6, no extra roll, sixCount never rises).
function poisonedRoll(real) { return Math.ceil(real / 2); }
// Bot / Arona AI attack choice (Sensei, §9): fire/ice pick the enemy
// token furthest along; poison picks the enemy color with the highest
// total progress. Returns a target from the list, or null to pass.
function botChooseAttack(st, kind, caster, targets) {
  if (!targets || !targets.length) return null;
  if (kind === 'fire' || kind === 'ice') {
    return targets.slice().sort((a, b) => b.progress - a.progress)[0];
  }
  if (kind === 'poison') {
    const total = (pi) => st.players[pi].tokens
      .reduce((s, t) => s + Math.max(0, t.progress), 0);
    return targets.slice().sort((a, b) => total(b.player) - total(a.player))[0];
  }
  return null;
}

// ---- client snapshot (pure render data, no secrets) ----
function toClient(st, seat) {
  return {
    players: st.players.map((pl) => ({
      color: pl.color,
      active: pl.active !== false,
      tokens: pl.tokens.map((t) => ({ progress: t.progress })),
    })),
    turn: st.turn,
    phase: st.phase,
    // Explicit per-seat phase: turn holder's phase, others 'waiting'.
    myPhase: st.over ? PHASE_OVER : (seat === st.turn ? st.phase : PHASE_WAITING),
    dice: st.dice,
    realDice: st.realDice,
    lastRoll: st.lastRoll,
    steps: st.steps,
    playerRolls: st.playerRolls.slice(),
    sixCount: st.sixCount,
    winner: st.winner,
    over: st.over,
    safeSquares: SAFE_SQUARES.slice(),
    animEvents: st.animEvents.slice(),
    log: st.log.slice(),
    // Ludo Jahat: the mode + the pending attack (targets included) +
    // live effect state, so the client can render overlays, status
    // icons and the target picker. Mode 'normal' sends mode + empty
    // effects — the client hides everything attack-related.
    mode: st.mode,
    attack: st.attack ? {
      seq: st.attack.seq, kind: st.attack.kind, caster: st.attack.caster,
      block: st.attack.block, targets: st.attack.targets.map((t) => ({ ...t })),
    } : null,
    effects: {
      frozen: st.frozen.map((row) => row.slice()),
      burning: st.burning.map((row) => row.slice()),
      chill: st.chill.map((row) => row.slice()),
      poisoned: st.poisoned.slice(),
      // Halved-dice target (Sensei 2026-11-10): only the picked color
      // ever has this set; the client shows the ÷2 next to the debuff.
      poisonHalved: st.poisonHalved.slice(),
      stunned: st.stunned.slice(),
      boltLuck: st.boltLuck.slice(),
      shield: st.shield.map((row) => row.slice()),
    },
    stunSeq: st.stunSeq,
    // Pending capture choice (Sensei 2026-11-10, fix 2): the mover
    // must pick exactly one victim before the move applies.
    pendingCapture: st.pendingCapture ? {
      seat: st.pendingCapture.seat, token: st.pendingCapture.token,
      victims: st.pendingCapture.victims.map((v) => ({ player: v.player, token: v.token })),
    } : null,
    // Effect durations (Sensei 2026-11-10): the client renders stun /
    // poison / freeze / bolt-luck texts from these, never hardcoded
    // numbers — the remaining counts in effects above are the live
    // values, these are the full durations.
    effectTurns: {
      poison: POISON_TURNS, freeze: FREEZE_TURNS, stun: STUN_TURNS,
      boltLuck: BOLT_LUCK_TURNS,
      burning: BURNING_TURNS, chill: CHILL_TURNS,
      boltLuckBonusPct: Math.round(BOLT_LUCK_BONUS * 100),
    },
    // Legal moves are server-computed for the current player only;
    // the client never derives rules, it only renders this list.
    legalMoves: (st.phase === PHASE_MOVE && st.turn === seat && st.steps !== null)
      ? legalMoves(st, seat, st.steps, st.dice) : [],
  };
}

// ---- simple, honest bot: no hidden information, scores visible moves ----
function botChooseMove(st, player, moves) {
  function score(m) {
    let s = 0;
    if (m.kind === 'exit') s += 40;
    if (m.kind === 'home') s += 100;
    const tok = st.players[player].tokens[m.token];
    if (tok.progress >= 0 && tok.progress <= 50) {
      const abs = absOf(player, m.to);
      if (abs !== null && !isSafeAbs(abs)) {
        const victims = tokensAtAbs(st, abs).filter((v) => v.player !== player);
        if (victims.length) s += 60;
      }
      if (abs !== null && isSafeAbs(abs)) s += 20;
    }
    s += m.to;
    return s;
  }
  return moves.slice().sort((a, b) => score(b) - score(a))[0] || null;
}

module.exports = {
  PLAYER_COLORS, START_OFFSETS, SAFE_SQUARES,
  PHASE_ROLL, PHASE_MOVE, PHASE_OVER, PHASE_WAITING,
  PHASE_ATTACK, PHASE_STUN, PHASE_NEXT, MODE_NORMAL, MODE_JAHAT,
  ATTACK_BLOCKS, POISON_TURNS, FREEZE_TURNS, STUN_TURNS, BOLT_LUCK_TURNS, BOLT_LUCK_BONUS, POISON_SIX_DEBUFF,
  BURNING_TURNS, CHILL_TURNS,
  newGame, absOf, isSafeAbs, tokensAtAbs, homeCount, captureCandidates,
  pushLog, pushAnim, clearAnim,
  rollDice, legalMoves, applyMove,
  checkWinner, endTurn, afterMoveFlow,
  isJahat, attackKindAtAbs, attackTargets, enterAttack, clearAttack,
  resolveAttack, applyBolt, poisonedRoll, botChooseAttack, chillNeighbors,
  toClient, botChooseMove,
  passTurn,
};
