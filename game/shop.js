'use strict';
/**
 * shop.js — Fase 4 (2026-11-07): atomic item purchase.
 *
 * The client sends ONLY { kind, id } — never a price. The price
 * always comes from the server catalog (cosmetics.itemPrice), the
 * balance is the server-side balance re-read fresh inside the
 * per-uid mutex, and the debit + ownership grant land in ONE
 * multi-path PATCH, so a purchase can never half-apply, never pay
 * twice for one item, and never drive the balance negative.
 *
 * Pure function (applyPurchase) mutates a sanitized account in
 * memory; buyItem runs it under rtdb.runLocked and persists it.
 * Mirrors the claim pattern in game/daily.js (same mutex +
 * fresh-read discipline; never calls loadOrCreate from inside
 * another lock — see Fase 2 bug log).
 *
 * Password-locked items (2026-12-17, Sensei — avatar Rin f7;
 * 2026-12-23 — avatar Noir m18, with a DIFFERENT password): the
 * manifest flags the item passwordLocked, but no password itself
 * ever appears in the manifest, the client, or this file — only a
 * per-item scrypt hash + random salt below. buyItem verifies the
 * password for that exact kind/id BEFORE any balance check or
 * debit, so a wrong/missing password
 * can never cost coins. Wrong guesses are rate-limited per account
 * (a short numeric password must not be brute-forceable). The gift
 * path (game/inbox.js) is deliberately NOT password-gated: Sensei
 * locked buying, not gifting.
 */
const crypto = require('crypto');
const accounts = require('./accounts');
const achievements = require('./achievements');
const { itemPrice, itemExclusive, itemPasswordLocked } = require('./cosmetics');

// Per-item scrypt hashes of the purchase passwords Sensei set
// (Rin 2026-12-17, Noir 2026-12-23 — different values, so one
// avatar's password can never open the other; frame noir-dark
// 2026-12-27 deliberately shares Noir's password per Sensei).
// Plaintext is never
// stored anywhere in the repo. Tests inject dummy credentials via
// buyItem opts instead of using these.
const PASSWORD_CREDS = {
  'avatar:f7': {
    salt: '61b59f7b290112f1f6deef0cf544b855',
    hash: '30b49412f6d476552d4bdf100545c4072dbba6feff126379487cffaa3f621a6f6f80793440de388aae765ed1fd61252a548696445ee6d5843caa7e8880fb1fcd',
  },
  'avatar:m18': {
    salt: '3e9f1d233af2803057a1331e321c2598',
    hash: '001198b90b37e7053ef546a01513610ed37fbce850f7ed4061580d39f3e111fb44fae4cade41447b13f72fd9caf162d55a4ce37e6b99edb78a6f3ae4959b2b9a',
  },
  'frame:noir-dark': {
    salt: '3e9f1d233af2803057a1331e321c2598',
    hash: '001198b90b37e7053ef546a01513610ed37fbce850f7ed4061580d39f3e111fb44fae4cade41447b13f72fd9caf162d55a4ce37e6b99edb78a6f3ae4959b2b9a',
  },
};

// Resolve the credential for one kind/id. Tests may inject either a
// single { salt, hash } credential (legacy Rin tests) or a map keyed
// by 'kind:id' (or bare id) to prove passwords do not cross items.
// A locked item with no configured credential fails closed (null).
function resolvePasswordCred(kind, id, override) {
  if (override && typeof override.salt === 'string' && typeof override.hash === 'string') {
    return override;
  }
  if (override && typeof override === 'object') {
    return override[kind + ':' + id] || override[id] || null;
  }
  return PASSWORD_CREDS[kind + ':' + id] || null;
}

// Constant-time password check against a { salt, hash } scrypt
// credential. Any malformed input is simply "wrong" — the caller
// answers with one generic error either way.
function verifyItemPassword(password, cred) {
  const c = cred;
  if (typeof password !== 'string' || password.length < 1 || password.length > 64) return false;
  if (!c || typeof c.salt !== 'string' || typeof c.hash !== 'string') return false;
  const expected = Buffer.from(c.hash, 'hex');
  if (!expected.length) return false;
  const actual = crypto.scryptSync(password, c.salt, expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// Per-account wrong-password throttle (in-memory; a server restart
// resets it, which is fine — the 1s buy throttle + this lock still
// make online guessing impractical). 5 wrong guesses lock further
// password-locked purchases for 5 minutes.
const PASSWORD_MAX_FAILS = 5;
const PASSWORD_LOCK_MS = 5 * 60 * 1000;
const passwordFails = new Map(); // uid -> { fails, lockedUntil }

function passwordGate(uid, password, cred, now) {
  const t = typeof now === 'number' ? now : Date.now();
  const rec = passwordFails.get(uid);
  if (rec && rec.lockedUntil > t) {
    return { ok: false, error: 'Terlalu banyak percobaan password — coba lagi beberapa menit lagi' };
  }
  if (typeof password !== 'string' || password.length === 0) {
    // No password sent (old client / forged message): refuse without
    // counting it as a guess, so a stale client cannot lock the
    // account out.
    return { ok: false, error: 'Avatar ini butuh password untuk dibeli' };
  }
  if (!verifyItemPassword(password, cred)) {
    const lockExpired = rec && rec.lockedUntil > 0 && rec.lockedUntil <= t;
    const fails = (lockExpired || !rec ? 0 : rec.fails) + 1;
    passwordFails.set(uid, {
      fails,
      lockedUntil: fails >= PASSWORD_MAX_FAILS ? t + PASSWORD_LOCK_MS : 0,
    });
    return { ok: false, error: 'Password salah — pembelian dibatalkan' };
  }
  passwordFails.delete(uid);
  return { ok: true };
}

// Purchase check + apply (pure). The price is the manifest price for
// this kind/id; an unknown id, an already-owned item, an unbuyable
// (mis-priced) entry or an insufficient balance all refuse WITHOUT
// touching the account. Returns { ok, price } or { ok:false, error }.
function applyPurchase(account, kind, id) {
  if (kind !== 'avatar' && kind !== 'frame' && kind !== 'card') {
    return { ok: false, error: 'Jenis item tidak dikenal' };
  }
  const price = itemPrice(kind, id);
  if (price === null) {
    // Released but never sold (buyable:false, e.g. Vivian f13): a
    // direct buy_item is refused here, server-side, whatever the
    // client shows.
    if (itemExclusive(kind, id)) return { ok: false, error: 'Item ini eksklusif — tidak dijual' };
    return { ok: false, error: 'Item tidak dikenal' };
  }
  const owned = kind === 'avatar' ? account.owned.avatars : kind === 'frame' ? account.owned.frames : account.owned.cards;
  if (owned[id]) return { ok: false, error: 'Item ini sudah kamu miliki' };
  if (!Number.isFinite(account.coins) || account.coins < price) {
    return { ok: false, error: 'Coin tidak cukup' };
  }
  account.coins -= price;
  owned[id] = true;
  return { ok: true, price };
}

// Buy one item for one uid. The balance + ownership checks run
// against the freshly read account inside the mutex, so two
// concurrent buys of the same item serialise and only the first
// pays (the second sees owned=true). One PATCH writes coins and
// owned together — no window where the coins are gone but the item
// is not granted (or vice versa). Fase 5: the first purchase also
// grants the 'first-buy' achievement (+100 coin, once) in the same
// PATCH, so the bonus can never land without the purchase.
// opts (tests / password gate): { password, passwordCred, now }.
// passwordCred overrides the built-in per-item credential (single
// credential or kind:id map) so tests can use dummy passwords;
// production callers pass only the typed password.
async function buyItem(rtdb, uid, kind, id, opts) {
  if (!accounts.isValidUid(uid)) return { ok: false, error: 'Akun tidak valid' };
  // Password gate first (Sensei 2026-12-17, Rin; 2026-12-23, Noir):
  // verify this item's own password before the balance check and
  // debit, so a wrong/missing/cross-item password or a locked
  // throttle never touches coins or ownership.
  if (itemPasswordLocked(kind, id)) {
    const cred = resolvePasswordCred(kind, id, opts && opts.passwordCred);
    const gate = passwordGate(uid, opts && opts.password, cred, opts && opts.now);
    if (!gate.ok) return gate;
  }
  return rtdb.runLocked(uid, async () => {
    const account = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(uid)));
    if (!account) return { ok: false, error: 'Akun tidak ditemukan — masuk ulang ya' };
    const r = applyPurchase(account, kind, id);
    if (!r.ok) return r;
    const granted = achievements.grantAchievement(account, 'first-buy');
    const newAchievements = granted ? [granted] : [];
    const patch = { coins: account.coins, owned: account.owned };
    if (newAchievements.length) patch.achievements = account.achievements;
    await rtdb.patch(accounts.accountPath(uid), patch);
    return {
      ok: true, price: r.price, kind, id, newAchievements,
      account: accounts.publicAccount(account), full: account,
    };
  });
}

module.exports = { applyPurchase, buyItem, verifyItemPassword, passwordGate, PASSWORD_MAX_FAILS, PASSWORD_LOCK_MS };
