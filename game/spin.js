'use strict';
/**
 * spin.js — Fase 5 (2026-11-07): free daily spin (1x/day, server-side).
 *
 * The client sends nothing but "spin". The prize is drawn server-side
 * from the weighted table below (Math.random — a game prize, not a
 * security decision), the WIB date gates it to once per day, and the
 * per-uid mutex serialises concurrent spins so a burst can never pay
 * twice. The client may animate, but the number it shows ALWAYS comes
 * from the server's reply.
 *
 * Weights (total 100): 20 coin 30%, 30 coin 25%, 50 coin 20%,
 * 100 coin 15%, 200 coin 10%.
 * Expected value: 20*.30 + 30*.25 + 50*.20 + 100*.15 + 200*.10
 * = 6 + 7.5 + 10 + 15 + 20 = 58.5 coin per spin.
 */
const accounts = require('./accounts');

const SPIN_PRIZES = [
  { coins: 20, weight: 30 },
  { coins: 30, weight: 25 },
  { coins: 50, weight: 20 },
  { coins: 100, weight: 15 },
  { coins: 200, weight: 10 },
];
const SPIN_TOTAL_WEIGHT = 100;
const SPIN_EXPECTED_VALUE = 58.5;

// Draw one prize from the weighted table. `rand` is an injectable
// () => [0, 1) for tests; live callers use Math.random.
function pickSpinPrize(rand) {
  const roll = (typeof rand === 'function' ? rand() : Math.random()) * SPIN_TOTAL_WEIGHT;
  let acc = 0;
  for (const p of SPIN_PRIZES) {
    acc += p.weight;
    if (roll < acc) return p.coins;
  }
  return SPIN_PRIZES[SPIN_PRIZES.length - 1].coins;
}

// Spin once (pure). Refuses without paying when today's spin was
// already used (daily.lastSpinDate is the WIB date). Returns
// { ok, prize } or { ok: false, error }.
function applySpin(account, now, randFn) {
  const today = accounts.todayWIB(now);
  if (account.daily.lastSpinDate === today) {
    return { ok: false, error: 'Spin gratis hari ini sudah dipakai' };
  }
  const prize = pickSpinPrize(randFn);
  account.daily.lastSpinDate = today;
  account.coins = Math.max(0, (account.coins || 0) + prize);
  return { ok: true, prize };
}

// Spin for one uid. Same mutex + fresh-read pattern as the daily
// claim: two concurrent spins serialise and only the first pays (the
// second sees lastSpinDate === today). Never invents an account.
async function spin(rtdb, uid, now, randFn) {
  if (!accounts.isValidUid(uid)) return { ok: false, error: 'Akun tidak valid' };
  return rtdb.runLocked(uid, async () => {
    const account = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(uid)));
    if (!account) return { ok: false, error: 'Akun tidak ditemukan — masuk ulang ya' };
    const r = applySpin(account, now, randFn);
    if (!r.ok) return r;
    await rtdb.patch(accounts.accountPath(uid), {
      coins: account.coins,
      daily: account.daily,
    });
    return {
      ok: true, prize: r.prize,
      account: accounts.publicAccount(account, now), full: account,
    };
  });
}

module.exports = {
  SPIN_PRIZES,
  SPIN_TOTAL_WEIGHT,
  SPIN_EXPECTED_VALUE,
  pickSpinPrize,
  applySpin,
  spin,
};
