'use strict';
/**
 * achievements.js — Fase 5 (2026-11-07): server-granted achievements.
 *
 * The server is the ONLY granter: an achievement is awarded when the
 * server itself observes the event (a finished game, a successful
 * purchase, a daily claim). The client never claims achievements and
 * never sends progress — it only displays the list the server sends
 * in the account message. Each achievement pays +100 coin exactly
 * ONCE per account (the granted id is stored in achievements{} and
 * re-checked before every grant, so a re-broadcast or a second event
 * can never pay twice).
 *
 * The set (6, fixed):
 *   first-win  — win 1 game            (checked at game_over)
 *   win-5      — win 5 games           (checked at game_over)
 *   games-10   — play 10 games         (checked at game_over)
 *   first-buy  — buy 1 item in shop    (granted explicitly by shop.js)
 *   streak-7   — 7-day login streak    (checked at daily claim)
 *   level-5    — reach Level 5         (checked at game_over)
 */
const ACHIEVEMENT_COIN_REWARD = 100;

const ACHIEVEMENTS = [
  { id: 'first-win', name: 'Menang Pertama', desc: 'Menang 1 game', coins: ACHIEVEMENT_COIN_REWARD },
  { id: 'win-5', name: 'Lima Kemenangan', desc: 'Menang 5 game', coins: ACHIEVEMENT_COIN_REWARD },
  { id: 'games-10', name: 'Sepuluh Game', desc: 'Main 10 game', coins: ACHIEVEMENT_COIN_REWARD },
  { id: 'first-buy', name: 'Belanja Pertama', desc: 'Beli 1 item di toko', coins: ACHIEVEMENT_COIN_REWARD },
  { id: 'streak-7', name: 'Streak 7 Hari', desc: 'Login 7 hari berturut-turut', coins: ACHIEVEMENT_COIN_REWARD },
  { id: 'level-5', name: 'Level 5', desc: 'Capai Level 5', coins: ACHIEVEMENT_COIN_REWARD },
];

// Stat-based checks, evaluated from the server's own account after an
// event. 'first-buy' has no check — it is granted explicitly by the
// shop when a purchase succeeds (see grantAchievement). A draw never
// counts as a win: stats.won only grows on a non-draw rank 1.
const CHECKS = {
  'first-win': (a) => a.stats.won >= 1,
  'win-5': (a) => a.stats.won >= 5,
  'games-10': (a) => a.stats.played >= 10,
  'streak-7': (a) => a.daily.streak >= 7,
  'level-5': (a) => a.level >= 5,
};

// Grant one definition to a sanitized account in memory (pure).
// Returns the grant record { id, name, coins } for the toast.
function grantOne(account, def) {
  account.achievements[def.id] = true;
  account.coins = Math.max(0, (account.coins || 0) + def.coins);
  return { id: def.id, name: def.name, coins: def.coins };
}

// Grant one achievement by id (event-based, e.g. first purchase).
// Returns the grant record, or null when unknown / already granted.
function grantAchievement(account, id) {
  const def = ACHIEVEMENTS.find((x) => x.id === id);
  if (!def || !account || !account.achievements) return null;
  if (account.achievements[id]) return null;
  return grantOne(account, def);
}

// Grant every stat-based achievement whose check now passes and that
// the account does not have yet. Returns the new grants (possibly []).
// Callers persist account.achievements + account.coins when non-empty.
function checkAchievements(account) {
  const granted = [];
  if (!account || !account.achievements) return granted;
  for (const def of ACHIEVEMENTS) {
    if (account.achievements[def.id]) continue;
    const check = CHECKS[def.id];
    if (!check || !check(account)) continue;
    granted.push(grantOne(account, def));
  }
  return granted;
}

module.exports = {
  ACHIEVEMENT_COIN_REWARD,
  ACHIEVEMENTS,
  CHECKS,
  grantAchievement,
  checkAchievements,
};
