'use strict';
/**
 * skins.js — Fase 6 (2026-11-07): name colors, titles, UNO card backs
 * and Ludo board accents.
 *
 * SECURITY (Sensei, 7 Nov 12:25): anything other players SEE (name
 * color + title) lives in the account profile and is validated
 * server-side against fixed allowlists — NEVER free text, NEVER a
 * client-sent hex/class. A forged color id or a title the account
 * has not unlocked is rejected, never silently applied. The client
 * renders only ids from its own mirrored manifest (see public/app.js).
 *
 * Name colors and titles are FREE (not shop items in this phase) but
 * gated: colors by level, titles by level / achievements the server
 * itself granted. Unlocks are monotonic (level and achievements only
 * grow), so a stored value that passes sanitize() stays valid.
 *
 * UNO backs + Ludo accents are LOCAL-ONLY (visible to the player
 * alone, stored in localStorage): the UNO deck is shared, so a
 * per-player back would fight over one deck, and the Ludo board is
 * one shared board. No server state, no snapshot change — reported
 * as a deliberate choice in the Fase 6 report.
 */
// NOTE (Fase 6): accounts is required LAZILY inside setSkins, not at
// the top: accounts.js requires this module, and accounts.js replaces
// its module.exports object — a top-level require here would capture
// the stale pre-replacement object (classic circular-require trap)
// and accounts.isValidUid would be undefined at call time.

// ---- Name colors (level-gated, free) ----
// hex is the LIGHT-mode color; the client maps the id to a CSS class
// (dark mode gets a lighter variant from theme.css, never a raw hex
// from the server — the id is the only thing that crosses the wire).
const NAME_COLORS = [
  { id: 'default', label: 'Default', hex: '#2b2b33', minLevel: 1 },
  { id: 'merah', label: 'Merah', hex: '#c43c2a', minLevel: 1 },
  { id: 'biru', label: 'Biru', hex: '#4177b5', minLevel: 1 },
  { id: 'hijau', label: 'Hijau', hex: '#3d7a26', minLevel: 3 },
  { id: 'ungu', label: 'Ungu', hex: '#9b59b6', minLevel: 3 },
  { id: 'emas', label: 'Emas', hex: '#b8860b', minLevel: 5 },
];

// ---- Titles (level / achievement-gated, free) ----
// `achievement` names an id from game/achievements.js; `minLevel`
// names a level. A title with both needs both. 'pemula' is open to
// everyone (level 1, no achievement).
const TITLES = [
  { id: 'pemula', label: 'Pemula', icon: '🌱', minLevel: 1 },
  { id: 'juara', label: 'Juara', icon: '🏆', achievement: 'first-win' },
  { id: 'veteran', label: 'Veteran', icon: '🎮', achievement: 'games-10' },
  { id: 'legenda', label: 'Legenda', icon: '⭐', minLevel: 5 },
  { id: 'sultan', label: 'Sultan', icon: '🛍️', achievement: 'first-buy' },
  { id: 'rajin', label: 'Rajin', icon: '🔥', achievement: 'streak-7' },
];

// ---- Local-only skins (client localStorage, never sent to server) ----
const UNO_BACKS = [
  { id: 'klasik', label: 'Klasik' },
  { id: 'bintang', label: 'Bintang' },
  { id: 'pelangi', label: 'Pelangi' },
];
const LUDO_ACCENTS = [
  { id: 'klasik', label: 'Klasik' },
  { id: 'pink', label: 'Pink' },
  { id: 'laut', label: 'Laut' },
];

function nameColorById(id) {
  return NAME_COLORS.find((c) => c.id === id) || null;
}
function titleById(id) {
  return TITLES.find((t) => t.id === id) || null;
}
function validNameColorId(id) {
  return typeof id === 'string' && !!nameColorById(id);
}
function validTitleId(id) {
  return typeof id === 'string' && !!titleById(id);
}

// A color is unlocked when the account's level reaches its gate.
function nameColorUnlocked(level, id) {
  const def = nameColorById(id);
  if (!def) return false;
  const lv = Number.isFinite(level) && level >= 1 ? Math.floor(level) : 1;
  return lv >= def.minLevel;
}

// A title is unlocked when its level gate AND its achievement gate
// (when present) both pass. The achievement check reads the
// server-granted achievements map — the client never claims one.
function titleUnlocked(account, id) {
  const def = titleById(id);
  if (!def || !account) return false;
  if (def.minLevel && account.level < def.minLevel) return false;
  if (def.achievement && !(account.achievements && account.achievements[def.achievement])) {
    return false;
  }
  return true;
}

// Sanitize a stored display value: unknown ids and locked values
// fall back to the safe default (never a crash, never a forged
// value surviving a reload). `level` is the account's server level.
function sanitizeNameColor(value, level) {
  if (!validNameColorId(value)) return 'default';
  return nameColorUnlocked(level, value) ? value : 'default';
}
function sanitizeTitle(value, account) {
  if (value === null || value === undefined || value === '') return null;
  if (!validTitleId(value)) return null;
  return titleUnlocked(account, value) ? value : null;
}

// Pure apply: validate a requested display change against the
// account's own level + achievements. Returns { ok } or
// { ok:false, error } — the caller persists on success only.
// `undefined` means "not sent, keep the current value".
function applySkins(account, nameColor, title) {
  if (nameColor !== undefined) {
    if (!validNameColorId(nameColor)) return { ok: false, error: 'Warna nama tidak dikenal' };
    if (!nameColorUnlocked(account.level, nameColor)) {
      return { ok: false, error: 'Warna nama itu belum terbuka — naik level dulu ya' };
    }
    account.profile.nameColor = nameColor;
  }
  if (title !== undefined) {
    if (title !== null && !validTitleId(title)) return { ok: false, error: 'Gelar tidak dikenal' };
    if (title !== null && !titleUnlocked(account, title)) {
      return { ok: false, error: 'Gelar itu belum terbuka — raih dulu ya' };
    }
    account.profile.title = title;
  }
  return { ok: true };
}

// Persist a display change for one uid: fresh-read + sanitize +
// apply under the per-uid mutex (same discipline as shop.js —
// never call loadOrCreate from inside another lock). One PATCH
// writes the whole profile display block, so a half-applied change
// is impossible. Returns { ok, account, full } or { ok:false, error }.
async function setSkins(rtdb, uid, nameColor, title) {
  const accounts = require('./accounts'); // lazy: see note at the top
  if (!accounts.isValidUid(uid)) return { ok: false, error: 'Akun tidak valid' };
  return rtdb.runLocked(uid, async () => {
    const account = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(uid)));
    if (!account) return { ok: false, error: 'Akun tidak ditemukan — masuk ulang ya' };
    const r = applySkins(account, nameColor, title);
    if (!r.ok) return r;
    await rtdb.patch(accounts.accountPath(uid), {
      profile: {
        nickname: account.profile.nickname,
        avatar: account.profile.avatar,
        frame: account.profile.frame,
        createdAt: account.profile.createdAt,
        lastSeenAt: account.profile.lastSeenAt,
        nameColor: account.profile.nameColor,
        title: account.profile.title,
      },
    });
    return { ok: true, account: accounts.publicAccount(account), full: account };
  });
}

module.exports = {
  NAME_COLORS,
  TITLES,
  UNO_BACKS,
  LUDO_ACCENTS,
  nameColorById,
  titleById,
  validNameColorId,
  validTitleId,
  nameColorUnlocked,
  titleUnlocked,
  sanitizeNameColor,
  sanitizeTitle,
  applySkins,
  setSkins,
};
