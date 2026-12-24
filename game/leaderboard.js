'use strict';
/**
 * leaderboard.js — Fase 5 (2026-11-07): weekly leaderboard (Top 10).
 *
 * The server aggregates: it reads the whole `users` node via the
 * service account (the client NEVER reads RTDB directly) and ranks
 * by XP earned this week (Monday–Sunday WIB; the week id is the
 * Monday date, see accounts.weekIdFor). The result is cached for
 * 5 minutes per week so a refresh storm never re-scans the database.
 *
 * Privacy: a row carries ONLY nickname + level + weekly XP — the
 * in-game nickname the player chose themselves, already public in
 * rooms. Never email, real name, or photo. Guests may view the board
 * (public ranking) but have no rank of their own.
 */
const accounts = require('./accounts');

const LEADERBOARD_SIZE = 10;
const LEADERBOARD_CACHE_MS = 5 * 60 * 1000; // recompute at most every 5 minutes

let cache = { weekId: null, at: 0, rows: [] };

// Test seam: drop the cached ranking (unit tests run many weeks).
function resetLeaderboardCache() {
  cache = { weekId: null, at: 0, rows: [] };
}

// Full sorted ranking for one week, from the raw `users` node.
// Players with 0 weekly XP are not ranked. Ties on XP sort by
// nickname so the order is deterministic.
function computeRows(users, weekId) {
  const rows = [];
  if (!users || typeof users !== 'object' || Array.isArray(users)) return rows;
  for (const raw of Object.values(users)) {
    const account = accounts.sanitizeAccount(raw);
    if (!account) continue;
    const weeklyXp = account.weekly && account.weekly.weekId === weekId
      ? account.weekly.xp : 0;
    if (weeklyXp <= 0) continue;
    rows.push({
      nickname: account.profile.nickname,
      level: account.level,
      weeklyXp,
    });
  }
  rows.sort((a, b) => b.weeklyXp - a.weeklyXp
    || (a.nickname < b.nickname ? -1 : a.nickname > b.nickname ? 1 : 0));
  return rows;
}

// The board for one caller. `uid` null = guest: the rows are still
// returned (public), but myRank stays null. The caller's own weekly
// XP is always read fresh (never from the 5-minute cache) so the
// "peringkatmu" line never lags behind their last game; the rank is
// 1 + the cached players strictly ahead (ties share the rank).
async function getLeaderboard(rtdb, uid, now) {
  const weekId = accounts.weekIdFor(now);
  if (cache.weekId !== weekId || Date.now() - cache.at > LEADERBOARD_CACHE_MS) {
    const users = await rtdb.read('users');
    cache = { weekId, at: Date.now(), rows: computeRows(users, weekId) };
  }
  let myRank = null;
  let myWeeklyXp = 0;
  if (uid && accounts.isValidUid(uid)) {
    const account = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(uid)));
    if (account) {
      myWeeklyXp = account.weekly && account.weekly.weekId === weekId
        ? account.weekly.xp : 0;
      if (myWeeklyXp > 0) {
        myRank = 1 + cache.rows.filter((r) => r.weeklyXp > myWeeklyXp).length;
      }
    }
  }
  return { weekId, rows: cache.rows.slice(0, LEADERBOARD_SIZE), myRank, myWeeklyXp };
}

module.exports = {
  LEADERBOARD_SIZE,
  LEADERBOARD_CACHE_MS,
  computeRows,
  getLeaderboard,
  resetLeaderboardCache,
};
