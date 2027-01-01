'use strict';
/**
 * gameover.js — Fase 2 (2026-11-07): server-side coin / XP / stats awards.
 *
 * The server is the ONLY source of coins. Nothing here trusts the
 * client: positions come from the engine result the server already
 * owns (winnerColor / scoreRound ranking / ludoRanking / Truth
 * scores), amounts come from game/accounts.js, and every write goes
 * through the per-uid mutex (rtdb.runLocked) against a freshly read
 * account — never from a number the client sent.
 *
 * Anti-double-award (the critical guard): awardGameCoins sets
 * room.coinsAwarded synchronously, BEFORE its first await, and
 * returns early when it is already set. gameOverPayload is the only
 * caller and can run several times for one game (re-broadcast); the
 * second call sees the flag in the same tick and awards nothing.
 * startSession clears the flag for the next game.
 */
const accounts = require('./accounts');
const achievements = require('./achievements');
const coinRules = require('./coinRules');
const daily = require('./daily');
const uno = require('./uno');
const ludo = require('./ludo');

// Reasons that end a game as a DRAW (no winner, no loser).
// Chess also draws via result '1/2-1/2' (see isDrawResult).
const DRAW_REASONS = new Set([
  'stalemate', 'fifty', 'repetition', // chess draws
  'deck_habis', // UNO: deck exhausted, nobody emptied their hand
  'semua_bot', // all-bot auto-end: no human left, game ends a draw
]);

function isDrawResult(room, result) {
  if (!result || typeof result !== 'object') return false;
  if (DRAW_REASONS.has(result.reason)) return true;
  if (room && room.game === 'chess' && result.result === '1/2-1/2') return true;
  return false;
}

// Chess seat -> color (mirrors server.js chessColor).
function chessColor(seat) { return seat === 0 ? 'w' : 'b'; }

// Competition ranking ("1224"): equal scores share one rank, the next
// rank skips the tied spots. Used for Truth scores.
function rankByScoreDesc(entries) {
  // entries: [{ key, points }] — returns Map key -> rank.
  const sorted = [...entries].sort((a, b) => b.points - a.points);
  const ranks = new Map();
  let rank = 0;
  let prevPoints = null;
  sorted.forEach((e, idx) => {
    if (e.points !== prevPoints) { rank = idx + 1; prevPoints = e.points; }
    ranks.set(e.key, rank);
  });
  return ranks;
}

function chessPositions(room, result, draw) {
  const winnerColor = result.winnerColor || null;
  const leaverId = result.leaverId || null;
  return room.players.map((p) => ({
    player: p,
    position: draw ? 1 : (winnerColor && chessColor(p.seat) === winnerColor ? 1 : 2),
    drawn: draw,
    forfeited: leaverId === p.id,
  }));
}

function unoPositions(room, result, draw) {
  const st = room.uno && room.uno.st;
  const roster = room.players;
  // A seat the engine marked inactive left mid-game: its hand was
  // returned to the deck, so its hand value is 0 — without this, the
  // engine ranking would put the leaver HIGH (fewest points) and pay
  // them for quitting. Forfeiters always rank last instead.
  const forfeitedSeats = new Set();
  if (room.uno && Array.isArray(room.uno.active)) {
    room.uno.active.forEach((a, i) => { if (a === false) forfeitedSeats.add(i); });
  }
  const scoring = (result && result.scoring)
    || (st ? uno.scoreRound(st) : null);
  const rankBySeat = new Map();
  if (scoring && Array.isArray(scoring.ranking)) {
    for (const e of scoring.ranking) rankBySeat.set(e.player, e.rank);
  }
  const honest = roster.filter((p) => !forfeitedSeats.has(p.seat));
  // Re-rank the honest players among themselves: the engine ranking
  // still lists the forfeiter (e.g. rank 2 on an empty hand), which
  // would push every honest player one rank down and underpay them.
  // The engine rank is only used for ORDERING here.
  const order = [...honest].sort((a, b) =>
    (rankBySeat.get(a.seat) ?? Infinity) - (rankBySeat.get(b.seat) ?? Infinity));
  const rankByPlayer = new Map(order.map((p, idx) => [p, idx + 1]));
  // No engine ranking at all (engine state gone): fall back to a
  // shared draw rather than guessing a rank that could overpay.
  const noScoring = !scoring;
  // Last place for a forfeiter: one past the last honest rank
  // (competition ranking — two forfeiters tie at the same last rank).
  const lastPos = honest.length === 0 ? roster.length : honest.length + 1;
  return roster.map((p) => {
    if (forfeitedSeats.has(p.seat)) {
      return { player: p, position: lastPos, drawn: draw, forfeited: true };
    }
    if (noScoring) return { player: p, position: 1, drawn: true, forfeited: false };
    return {
      player: p,
      position: rankByPlayer.get(p) || roster.length,
      drawn: draw,
      forfeited: false,
    };
  });
}

function ludoPositions(room, result, draw) {
  const st = room.ludo && room.ludo.st;
  // Engine seat index == room.players index (same assumption as the
  // server's ludoRanking); a missing engine seat ranks at the bottom.
  const rows = room.players.map((p, i) => {
    const tokens = (st && st.players[i] && st.players[i].tokens) || [];
    return {
      player: p,
      pawnsHome: st ? ludo.homeCount(st, i) : 0,
      progress: tokens.reduce((s, t) => s + Math.max(0, t.progress || 0), 0),
    };
  });
  const ranked = [...rows].sort((a, b) => b.pawnsHome - a.pawnsHome || b.progress - a.progress);
  const rankByPlayer = new Map();
  ranked.forEach((r, idx) => rankByPlayer.set(r.player, idx + 1));
  return rows.map((r) => ({
    player: r.player,
    position: draw ? 1 : rankByPlayer.get(r.player),
    drawn: draw,
    forfeited: false,
  }));
}

// Rocket & Black Holes (Sensei 2026-12-27): the engine ranking is
// authoritative — finish order, last player auto-ranked. An
// unfinished game (all-bot draw handled by the caller, or a missing
// engine) ranks the rest by board position, highest first, after
// every ranked seat. Seat index == room.players index.
function rocketPositions(room, result, draw) {
  const st = room.rocket && room.rocket.st;
  const rankBySeat = new Map();
  if (st && Array.isArray(st.ranking)) {
    st.ranking.forEach((seat, idx) => rankBySeat.set(seat, idx + 1));
  }
  const rows = room.players.map((p, i) => ({
    player: p,
    seat: i,
    rank: rankBySeat.get(i) || null,
    position: st && st.players[i] ? st.players[i].position : 0,
  }));
  const ranked = [...rows].sort((a, b) => {
    if (a.rank !== null && b.rank !== null) return a.rank - b.rank;
    if (a.rank !== null) return -1;
    if (b.rank !== null) return 1;
    return b.position - a.position;
  });
  const posByPlayer = new Map(ranked.map((r, idx) => [r.player, idx + 1]));
  return rows.map((r) => ({
    player: r.player,
    position: draw ? 1 : posByPlayer.get(r.player),
    drawn: draw,
    forfeited: false,
  }));
}

// Tower Defense co-op (Sensei 2026-12-28): one team, one result —
// a win ranks everyone 1st, a loss ranks everyone 2nd.
function towerPositions(room, result, draw) {
  const won = !!(room.tower && room.tower.st && room.tower.st.won);
  return room.players.map((p) => ({ player: p, position: won ? 1 : 2, drawn: false, forfeited: false }));
}

function truthPositions(room, result, draw) {
  const tplayers = (room.truth && room.truth.st && room.truth.st.players) || [];
  const pointsById = new Map(tplayers.map((p) => [p.id, p.points || 0]));
  // No scores at all (engine state gone): shared draw, never a guess.
  if (tplayers.length === 0) {
    return room.players.map((p) => ({ player: p, position: 1, drawn: true, forfeited: false }));
  }
  const ranks = rankByScoreDesc(
    room.players.map((p) => ({ key: p, points: pointsById.get(p.id) || 0 })),
  );
  return room.players.map((p) => ({
    player: p,
    position: draw ? 1 : ranks.get(p),
    drawn: draw,
    forfeited: false,
  }));
}

// Positions for every roster player: [{ player, position, drawn,
// forfeited, botHeld, surrendered }]. Position 1 = best. A draw
// shares rank 1 (chess draw, all-bot end, Truth with no scores); UNO
// deck_habis keeps the engine ranking for coins (fewest cards =
// rank 1) but marks every player drawn for stats. Forfeit (chess
// leaverId / UNO inactive seat) = last place; a Ludo/Truth leaver
// keeps their seat now (voluntary exit / surrender leaves the seat
// bot-held in the roster), so their uid is still here — but
// botHeld / surrendered zero their coins in coinsForEntry, never
// re-ranked.
function positionsForGame(room, result) {
  if (!room || !Array.isArray(room.players)) return [];
  const roster = room.players.filter((p) => p && !p.inactive);
  if (roster.length === 0) return [];
  const roomView = { ...room, players: roster };
  const draw = isDrawResult(room, result);
  let out;
  if (draw) {
    // A draw is a shared rank 1 for every game — except UNO
    // deck_habis, where the engine ranking still decides the coins
    // (plan §1: "posisi sesuai ranking") while stats count as drawn.
    if (room.game === 'uno' && result && result.reason === 'deck_habis') {
      out = unoPositions(roomView, result, true);
    } else {
      out = roster.map((p) => ({ player: p, position: 1, drawn: true, forfeited: false }));
    }
  } else if (room.game === 'chess') out = chessPositions(roomView, result, false);
  else if (room.game === 'uno') out = unoPositions(roomView, result, false);
  else if (room.game === 'ludo') out = ludoPositions(roomView, result, false);
  else if (room.game === 'rocket') out = rocketPositions(roomView, result, false);
  else if (room.game === 'tower') out = towerPositions(roomView, result, false);
  else if (room.game === 'truth') out = truthPositions(roomView, result, false);
  else out = roster.map((p) => ({ player: p, position: 1, drawn: true, forfeited: false }));
  // Seat state at game end: a seat still driven by a bot (a real bot
  // seat, or a human seat taken over after a voluntary exit) and a
  // surrendered seat both forfeit their reward (coinsForEntry).
  for (const e of out) {
    e.botHeld = !!e.player && (!!e.player.isBot || !!e.player.takenOver);
    e.surrendered = !!(e.player && e.player.surrendered);
  }
  return out;
}

// Game metrics for the anti-exploit validator + audit log
// (Sensei 2026-11-08). Duration = game-over time minus the
// server-owned start; turns = the game's own turn counter
// (chess: plies = history.length - 1; uno: turnCount; ludo: rolls;
// truth: turnNumber). Returns { durationMs, turns }; either is null
// when the data is missing — an unverifiable game, which the
// validator fails closed. Pure: reads room state, never the client.
function gameMetrics(room, nowMs) {
  const missing = { durationMs: null, turns: null };
  if (!room) return missing;
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  if (room.game === 'chess') {
    const st = room.chess;
    if (!st || typeof st.startedAt !== 'number') return missing;
    const turns = Array.isArray(st.history) ? st.history.length - 1 : null;
    return { durationMs: Math.max(0, now - st.startedAt), turns };
  }
  if (room.game === 'uno') {
    const u = room.uno;
    if (!u || typeof u.startedAt !== 'number' || !u.st) return missing;
    const turns = typeof u.st.turnCount === 'number' ? u.st.turnCount : null;
    return { durationMs: Math.max(0, now - u.startedAt), turns };
  }
  if (room.game === 'ludo') {
    const l = room.ludo;
    if (!l || typeof l.startedAt !== 'number') return missing;
    const turns = typeof l.rolls === 'number' ? l.rolls : null;
    return { durationMs: Math.max(0, now - l.startedAt), turns };
  }
  if (room.game === 'rocket') {
    const r = room.rocket;
    if (!r || typeof r.startedAt !== 'number') return missing;
    const turns = typeof r.rolls === 'number' ? r.rolls : null;
    return { durationMs: Math.max(0, now - r.startedAt), turns };
  }
  if (room.game === 'tower') {
    const t = room.tower;
    if (!t || typeof t.startedAt !== 'number' || !t.st) return missing;
    return { durationMs: Math.max(0, now - t.startedAt), turns: t.st.wave || 0 };
  }
  if (room.game === 'truth') {
    const t = room.truth;
    if (!t || typeof t.startedAt !== 'number' || !t.st) return missing;
    const turns = typeof t.st.turnNumber === 'number' ? t.st.turnNumber : null;
    return { durationMs: Math.max(0, now - t.startedAt), turns };
  }
  return missing;
}

// Weekly XP for the leaderboard (Fase 5): the week's XP accrues on
// the Monday–Sunday WIB week (accounts.weekIdFor). A new week resets
// the counter to this game's XP instead of carrying last week's
// total forward. `now` is the same test seam awardGameCoins takes.
function applyWeeklyXp(account, xpEarned, now) {
  const weekId = accounts.weekIdFor(now);
  if (!account.weekly || account.weekly.weekId !== weekId) {
    account.weekly = { weekId, xp: xpEarned };
  } else {
    account.weekly.xp = Math.max(0, (account.weekly.xp || 0) + xpEarned);
  }
}

// Apply one finished game to a sanitized account (pure: no I/O).
// XP from a game equals its coin reward (plan §1); a level-up pays
// +200 coin per level gained, once per level (never twice — the bonus
// is derived from the level jump, not from a stored flag). Fase 5:
// achievements whose check now passes (first win, 10 games, level 5,
// ...) each pay +100 coin exactly once — the grant is recorded in
// achievements{} so a later game can never pay for the same id again.
// `coinsOverride` is the game-aware reward computed by awardGameCoins
// (anti-exploit validator + chess winner-only/draw rules); when it is
// a number it replaces the plain position reward. Direct callers
// (tests) omit it and get the position reward as before.
// Returns { coins, xp, levelsGained, newLevel, newAchievements }
// (coins includes the level + achievement bonuses, so the client can
// show one "+N Coin" number).
function applyGameReward(account, entry, now, coinsOverride) {
  const coinsEarned = typeof coinsOverride === 'number'
    ? coinsOverride
    : accounts.gameCoinsForPosition(entry.position);
  const xpEarned = coinsEarned;
  const oldLevel = accounts.levelForXp(account.xp);
  account.coins = Math.max(0, (account.coins || 0) + coinsEarned);
  account.xp = Math.max(0, (account.xp || 0) + xpEarned);
  const newLevel = accounts.levelForXp(account.xp);
  const levelsGained = Math.max(0, newLevel - oldLevel);
  const levelBonus = levelsGained * accounts.LEVEL_UP_COIN_REWARD;
  account.coins += levelBonus;
  account.level = newLevel;
  account.stats.played += 1;
  if (entry.drawn) account.stats.drawn += 1;
  // A bot-held or surrendered seat never counts as a win — even when
  // the engine ranked it first (e.g. a surrendered Ludo seat ahead on
  // progress). It counts as a loss, like a forfeit.
  else if (entry.forfeited || entry.surrendered || entry.botHeld) account.stats.lost += 1;
  else if (entry.position === 1) account.stats.won += 1;
  else account.stats.lost += 1;
  applyWeeklyXp(account, xpEarned, now);
  const newAchievements = achievements.checkAchievements(account);
  // NOTE: checkAchievements already added each +100 bonus to
  // account.coins (grantOne) — do NOT add it again here; the sum
  // below is only the REPORTED total for the "+N Coin" toast.
  const achCoins = newAchievements.reduce((s, a) => s + a.coins, 0);
  return {
    coins: coinsEarned + levelBonus + achCoins,
    xp: xpEarned, levelsGained, newLevel, newAchievements,
  };
}

// Bank the game for every logged-in roster player. Guests and bots
// have no uid and are skipped silently; a uid with no account yet is
// skipped too (hello owns account creation — an award never invents
// one). Each uid runs under its own mutex and reads the account fresh
// inside it, so a concurrent purchase (Fase 4) can never clobber the
// reward. Returns [{ player, account (public), full, earned }].
// `now` is an optional test seam for the WIB date (mission progress);
// live callers omit it and the real clock is used.
async function awardGameCoins(rtdb, room, result, now) {
  if (!room || room.coinsAwarded) return [];
  // Set synchronously, BEFORE the first await: a second call in the
  // same tick (re-broadcast) sees the flag and awards nothing.
  room.coinsAwarded = true;
  // Anti-exploit validator (Sensei 2026-11-08): compute the game
  // metrics synchronously, BEFORE the first await, so a new game
  // starting mid-award can never change them. Turn count (primary)
  // + duration (secondary), both at/above the minimum (AND); below
  // either minimum the game pays 0 coins to EVERYONE (the validator
  // gates the per-game reward only — stats/missions still record
  // the game, and one-time level/achievement bonuses still derive
  // from XP, which is 0 here so no level-up can trigger).
  const nowMs = now instanceof Date ? now.getTime()
    : (typeof now === 'number' ? now : Date.now());
  const metrics = gameMetrics(room, nowMs);
  const validatorPass = coinRules.passesValidator(room.game, metrics.turns, metrics.durationMs);
  const entries = positionsForGame(room, result);
  const out = [];
  for (const entry of entries) {
    const p = entry.player;
    if (!p || typeof p.uid !== 'string' || !accounts.isValidUid(p.uid)) continue;
    const awarded = await rtdb.runLocked(p.uid, async () => {
      const raw = await rtdb.read(accounts.accountPath(p.uid));
      const account = accounts.sanitizeAccount(raw);
      if (!account) return null;
      const earned = applyGameReward(
        account, entry, now,
        coinRules.coinsForEntry(room.game, entry, validatorPass, nowMs),
      );
      // Fase 3: mission progress is a side effect of the finished
      // game (play / win / the day's rotate game) — computed here
      // from the server's own result, never from the client. The
      // mission set is persisted only when it actually changed
      // (reset to today's set, or a mission completed); claiming
      // still happens explicitly via claim_mission.
      // A bot-held / surrendered seat must not earn a 'win' mission
      // from an engine rank 1 it never played to — only 'play' /
      // 'rotate' still count (the player did play). Position 99 can
      // never satisfy the win rule (position === 1).
      const missionEntry = (entry.botHeld || entry.surrendered)
        ? { ...entry, position: 99 }
        : entry;
      const missionsChanged = daily.applyMissionProgress(account, room.game, missionEntry, now);
      const patch = {
        coins: account.coins,
        xp: account.xp,
        level: account.level,
        weekly: account.weekly,
        stats: account.stats,
      };
      if (missionsChanged) patch.missions = account.missions;
      if (earned.newAchievements.length) patch.achievements = account.achievements;
      await rtdb.patch(accounts.accountPath(p.uid), patch);
      return { full: account, earned };
    });
    if (!awarded) continue;
    out.push({
      player: p,
      account: accounts.publicAccount(awarded.full),
      full: awarded.full,
      earned: awarded.earned,
      newAchievements: awarded.earned.newAchievements,
    });
  }
  return out;
}

module.exports = {
  DRAW_REASONS,
  isDrawResult,
  positionsForGame,
  gameMetrics,
  applyGameReward,
  awardGameCoins,
};
