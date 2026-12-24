'use strict';
/**
 * daily.js — Fase 3 (2026-11-07): daily login claim + daily missions.
 *
 * The server is the ONLY source of coins, streaks and mission
 * progress. The client sends nothing but "claim" (and a mission id
 * from a fixed allowlist) — the WIB date, the streak, the reward and
 * the progress all come from the account the server re-reads fresh
 * inside the per-uid mutex, so a double claim can never pay twice.
 *
 * Pure functions (applyDailyClaim / applyMissionProgress /
 * applyMissionClaim) mutate a sanitized account in memory; the
 * claim* wrappers below run them under rtdb.runLocked and persist
 * the result. gameover.js calls applyMissionProgress from its
 * award path — mission progress is a side effect of a finished
 * game, never of anything the client sent.
 */
const accounts = require('./accounts');
const achievements = require('./achievements');

const MISSION_IDS = accounts.MISSION_IDS;

// Replace a stale mission set with today's set (reset at 00:00 WIB,
// keyed on the stored date — no cron). Returns true when it reset.
function ensureMissionsToday(account, now) {
  const today = accounts.todayWIB(now);
  if (!account.missions || account.missions.date !== today) {
    account.missions = accounts.defaultMissions(today);
    return true;
  }
  return false;
}

// Daily login claim (pure). One claim per WIB day: a second claim the
// same day is refused without paying. Streak +1 only on a consecutive
// WIB day; a skipped day resets it to 1. The reward follows the
// weekday table (Mon–Fri 200, Sat–Sun 350) — there is deliberately
// NO day-7 bonus (plan §1, Sensei 7 Nov 12:40).
// Returns { ok, coins } or { ok: false, error }.
function applyDailyClaim(account, now) {
  const today = accounts.todayWIB(now);
  if (account.daily.lastClaimDate === today) {
    return { ok: false, error: 'Login harian hari ini sudah diklaim' };
  }
  const consecutive = account.daily.lastClaimDate === accounts.yesterdayWIB(today);
  account.daily.streak = consecutive ? account.daily.streak + 1 : 1;
  account.daily.lastClaimDate = today;
  const coins = accounts.dailyCoinsFor(today);
  account.coins = Math.max(0, (account.coins || 0) + coins);
  return { ok: true, coins };
}

// Mission progress from a finished game (pure). Called by
// gameover.js with the server's own result: 'play' counts any
// finished game, 'win' counts a rank-1 finish that is NOT a draw
// (a draw is position 1 but not a win), 'rotate' counts only the
// day's target game. Progress is only ever set, never taken from
// the client. Returns true when the stored set changed (reset or a
// mission completed) so the caller knows to persist it.
function applyMissionProgress(account, game, entry, now) {
  const reset = ensureMissionsToday(account, now);
  let changed = reset;
  for (const m of account.missions.list) {
    if (m.done) continue;
    let hit = false;
    if (m.type === 'play') hit = true;
    else if (m.type === 'win') hit = entry.position === 1 && !entry.drawn;
    else if (m.type === 'rotate') hit = game === m.game;
    if (hit) {
      m.progress = m.target;
      m.done = true;
      changed = true;
    }
  }
  return changed;
}

// Mission claim (pure). The player claims each finished mission
// explicitly from the Me screen; the server validates done +
// not-yet-claimed before paying. The +200 all-clear bonus is paid
// automatically with the THIRD claim (the moment all three are
// claimed) and tracked by missions.bonusClaimed, so it can only
// ever pay once per day's set. Total from missions: 500/day.
// Returns { ok, coins, bonus } or { ok: false, error }.
function applyMissionClaim(account, missionId, now) {
  ensureMissionsToday(account, now);
  const m = account.missions.list.find((x) => x.id === missionId);
  if (!m) return { ok: false, error: 'Misi tidak dikenal' };
  if (!m.done) return { ok: false, error: 'Misi ini belum selesai' };
  if (m.claimed) return { ok: false, error: 'Misi ini sudah diklaim' };
  m.claimed = true;
  let coins = accounts.MISSION_COIN_REWARD;
  let bonus = 0;
  if (account.missions.list.every((x) => x.claimed) && !account.missions.bonusClaimed) {
    account.missions.bonusClaimed = true;
    bonus = accounts.MISSION_ALL_CLEAR_BONUS;
  }
  coins += bonus;
  account.coins = Math.max(0, (account.coins || 0) + coins);
  return { ok: true, coins, bonus };
}

// Read an account fresh inside the per-uid mutex. Never invents one
// (hello owns account creation — a claim never creates an account)
// and never calls loadOrCreate from inside another lock (deadlock —
// see Fase 2 bug log). Returns null when there is no account.
async function readLocked(rtdb, uid) {
  const account = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(uid)));
  return account;
}

// Claim the daily login for one uid. The date check runs against the
// freshly read account inside the mutex, so two concurrent claims
// for the same day serialise and only the first pays. Fase 5: the
// streak-7 achievement is checked here (the streak only grows on a
// claim) and its +100 coin rides the same PATCH as the claim itself.
async function claimDaily(rtdb, uid, now) {
  if (!accounts.isValidUid(uid)) return { ok: false, error: 'Akun tidak valid' };
  return rtdb.runLocked(uid, async () => {
    const account = await readLocked(rtdb, uid);
    if (!account) return { ok: false, error: 'Akun tidak ditemukan — masuk ulang ya' };
    const r = applyDailyClaim(account, now);
    if (!r.ok) return r;
    const newAchievements = achievements.checkAchievements(account);
    // NOTE: checkAchievements already added each +100 bonus to
    // account.coins (grantOne) — do NOT add it again here; the sum
    // below is only the REPORTED total for the "+N Coin" toast.
    const achCoins = newAchievements.reduce((s, a) => s + a.coins, 0);
    const patch = { coins: account.coins, daily: account.daily };
    if (newAchievements.length) patch.achievements = account.achievements;
    await rtdb.patch(accounts.accountPath(uid), patch);
    return {
      ok: true, coins: r.coins + achCoins, newAchievements,
      account: accounts.publicAccount(account, now), full: account,
    };
  });
}

// Claim one finished mission for one uid. Same mutex + fresh-read
// pattern as claimDaily: a concurrent double claim serialises and
// only the first pays (the second sees claimed=true).
async function claimMission(rtdb, uid, missionId, now) {
  if (!accounts.isValidUid(uid)) return { ok: false, error: 'Akun tidak valid' };
  if (!MISSION_IDS.includes(missionId)) return { ok: false, error: 'Misi tidak dikenal' };
  return rtdb.runLocked(uid, async () => {
    const account = await readLocked(rtdb, uid);
    if (!account) return { ok: false, error: 'Akun tidak ditemukan — masuk ulang ya' };
    const r = applyMissionClaim(account, missionId, now);
    if (!r.ok) return r;
    await rtdb.patch(accounts.accountPath(uid), {
      coins: account.coins,
      missions: account.missions,
    });
    return {
      ok: true, coins: r.coins, bonus: r.bonus,
      account: accounts.publicAccount(account, now), full: account,
    };
  });
}

module.exports = {
  MISSION_IDS,
  ensureMissionsToday,
  applyDailyClaim,
  applyMissionProgress,
  applyMissionClaim,
  claimDaily,
  claimMission,
};
