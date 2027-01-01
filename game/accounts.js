'use strict';
/**
 * accounts.js — account model + load-or-create
 * (Fase 1, 2026-11-07; model data sesuai docs/login-shop-plan.md §2).
 *
 * The server is the ONLY writer of account data. Coins, XP, owned
 * items and streaks are never taken from the client: a new account
 * is built only from newAccount (never seeded from client data —
 * Sensei 2026-11-08), and profile changes go through setProfile.
 * All writes for one uid go through rtdb.runLocked (per-uid mutex).
 */
const { validAvatarId, validFrameId, validCardId, resolveAvatar, FREE_FRAME_IDS, isAnimalAvatar, starterAnimalAvatar } = require('./cosmetics');
const skins = require('./skins');

// XP per plan §1: level = floor(totalXP / 500) + 1. XP accrues from
// game earnings (Fase 2 wires it); the currency itself is COIN
// (Sensei, 7 Nov 12:40 — 1 coin = 1 rupiah; Score stays separate,
// for ranking only, and is never mixed with coins).
const XP_PER_LEVEL = 500;
function levelForXp(xp) {
  const safe = Number.isFinite(xp) && xp > 0 ? Math.floor(xp) : 0;
  return Math.floor(safe / XP_PER_LEVEL) + 1;
}

// ---- Ekonomi COIN (spesifikasi resmi Sensei, 7 Nov 12:40) ----
// Base position rewards live in game/coinRules.js (single source of
// truth, anti-exploit 2026-11-08); this module re-exports them so
// existing callers keep working. Nothing here is read from the
// client; the server applies these numbers when the event happens.
const { GAME_COIN_REWARDS, GAME_COIN_DEFAULT } = require('./coinRules');
const DAILY_COIN_WEEKDAY = 200; // Senin–Jumat (WIB)
const DAILY_COIN_WEEKEND = 350; // Sabtu–Minggu (WIB)
const MISSION_COIN_REWARD = 100; // per misi harian (3/hari)
const MISSION_ALL_CLEAR_BONUS = 200; // ketiganya clear (total 500/hari)
const LEVEL_UP_COIN_REWARD = 200; // tiap naik level (500 XP)
const SPIN_COIN_MIN = 20;
const SPIN_COIN_MAX = 200;

// Coins for a finished-game position (1-based rank from game_over).
// Position 4 and below all pay the same flat amount; an invalid
// position pays nothing (never a negative or guessed reward).
function gameCoinsForPosition(pos) {
  if (!Number.isInteger(pos) || pos < 1) return 0;
  return GAME_COIN_REWARDS[pos] || GAME_COIN_DEFAULT;
}

// Daily login coins for a WIB calendar date (YYYY-MM-DD): the reward
// follows the weekday table (no day-7 bonus — streak is tracked
// separately for progression/display only).
function dailyCoinsFor(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return 0;
  // Weekday of the calendar date itself (noon UTC pins the date, so
  // the server's local timezone can never shift the day).
  const day = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
  return day === 0 || day === 6 ? DAILY_COIN_WEEKEND : DAILY_COIN_WEEKDAY;
}

// WIB calendar date (YYYY-MM-DD). Daily claims/missions key on this.
function todayWIB(now) {
  const t = now instanceof Date ? now : new Date(now || Date.now());
  return new Date(t.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

// Monday (Senin) of the WIB week containing `now`, as YYYY-MM-DD.
// The weekly leaderboard (Fase 5) keys on this: a week runs
// Monday–Sunday WIB, so e.g. Sat 2026-11-07 and Mon 2026-11-09
// belong to different weeks (2026-11-02 vs 2026-11-09).
function weekIdFor(now) {
  const today = todayWIB(now);
  const d = new Date(`${today}T12:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7; // days since Monday (0 = Monday)
  return new Date(d.getTime() - back * 86400000).toISOString().slice(0, 10);
}

// The day before a WIB calendar date (YYYY-MM-DD). Streaks compare
// against this: a claim counts as consecutive only when the previous
// claim was exactly yesterday (a skipped day resets the streak to 1).
function yesterdayWIB(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const d = new Date(`${dateStr}T12:00:00Z`);
  return new Date(d.getTime() - 86400000).toISOString().slice(0, 10);
}

// Mission 3 rotation (Fase 3, deterministic — no server randomness to
// audit, no client input to trust): the target game rotates by the
// WIB day-of-year modulo 3, in the fixed order Ludo -> UNO -> Catur.
// E.g. 2026-11-07 is day 311 (311 % 3 = 2) -> Catur; 2026-11-08
// (312 % 3 = 0) -> Ludo; 2026-11-09 (313 % 3 = 1) -> UNO.
const ROTATE_GAMES = ['ludo', 'uno', 'chess'];
function rotateGameFor(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return ROTATE_GAMES[0];
  const d = new Date(`${dateStr}T12:00:00Z`);
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  const dayOfYear = Math.floor((d.getTime() - start) / 86400000) + 1;
  return ROTATE_GAMES[dayOfYear % ROTATE_GAMES.length];
}

function isValidUid(uid) {
  return typeof uid === 'string' && uid.length >= 1 && uid.length <= 128
    && !/[.#$\[\]/]/.test(uid);
}

// Inbox per-user state (2026-11-07, Sensei): { [msgId]: { read,
// claimed, claimedAt } }. Shape-checked only — the message ids
// themselves are validated by game/inbox.js against the real
// message list before anything is stored, so a forged id can never
// be persisted through this sanitizer alone. Unknown keys/values
// are dropped; a missing node defaults to {} (old accounts).
function sanitizeInboxState(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, st] of Object.entries(raw)) {
    if (typeof id !== 'string' || id.length < 1 || id.length > 64) continue;
    // A message id is also an RTDB child key: . # $ [ ] / would
    // nest the map instead of staying flat (and are rejected by
    // game/inbox.js isMsgId as well).
    if (/[.#$\[\]/]/.test(id)) continue;
    if (!st || typeof st !== 'object' || Array.isArray(st)) continue;
    out[id] = {
      read: st.read === true,
      claimed: st.claimed === true,
      claimedAt: Number.isFinite(st.claimedAt) && st.claimedAt > 0
        ? Math.floor(st.claimedAt) : null,
    };
  }
  return out;
}

// Strict nickname rule (Sensei 2026-11-08, baku untuk semua
// nickname BARU — akun baru + ganti nama): max 8 karakter, huruf +
// angka + spasi saja, tanpa karakter spesial. Unicode letters count
// as letters (\p{L}); '_' '-' '!' '@' etc. are rejected.
const NICKNAME_MAX_LEN = 8;
const NICKNAME_RE = /^[\p{L}\p{N} ]+$/u;

function validNickname(nickname) {
  if (typeof nickname !== 'string') return null;
  const t = nickname.trim();
  if (t.length < 1 || t.length > NICKNAME_MAX_LEN) return null;
  if (!NICKNAME_RE.test(t)) return null;
  return t;
}

// Specific error for a rejected NEW nickname (setProfile): length
// and charset are reported separately so the client can show the
// right message. Returns null when the nickname is valid.
function nicknameError(nickname) {
  if (typeof nickname !== 'string') return 'Nickname harus teks';
  const t = nickname.trim();
  if (t.length < 1 || t.length > NICKNAME_MAX_LEN) {
    return `Nickname harus 1-${NICKNAME_MAX_LEN} karakter`;
  }
  if (!NICKNAME_RE.test(t)) return 'Nickname hanya boleh huruf, angka, dan spasi';
  return null;
}

// Loose check for STORED nicknames only (Sensei 2026-11-08): old
// accounts keep their nickname as-is even when it breaks the new
// strict rule (>8 chars or special characters, e.g. 'Noir Aldika').
// Only an empty/non-string stored value falls back to the default.
// (Trimming only — the value is never re-validated.)
function storedNickname(nickname) {
  if (typeof nickname !== 'string') return null;
  const t = nickname.trim();
  return t.length >= 1 ? t : null;
}

// Strip every character the strict rule forbids (anything but a
// letter, digit or space), then cut to the max length.
function cleanNicknamePart(s) {
  if (typeof s !== 'string') return '';
  return s.replace(/[^\p{L}\p{N} ]/gu, '').trim().slice(0, NICKNAME_MAX_LEN);
}

// Nickname for a NEW account (Sensei 2026-11-08): the FIRST word of
// the verified Google display name, specials stripped, max 8 chars.
// Falls back to the email prefix, then 'Tamu'. The inputs come from
// the VERIFIED idToken only — never from the client.
function googleDisplayNickname(name, email) {
  const first = typeof name === 'string' ? name.trim().split(/\s+/)[0] || '' : '';
  const fromName = cleanNicknamePart(first);
  if (fromName) return fromName;
  const prefix = typeof email === 'string' ? email.split('@')[0] || '' : '';
  return cleanNicknamePart(prefix) || 'Tamu';
}

// Reverse of validate.js escapeHtml (only the four entities it
// produces, in the order that inverts it: &amp; last, so an escaped
// "&lt;" decodes back to "&lt;" instead of "<"). The route passes
// setProfile an already-escaped bio, so the 140-char check must run
// on the decoded text — otherwise a 140-char bio full of '&' would
// measure up to 700 and be wrongly rejected.
function unescapeBio(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

// The 3 daily missions (Fase 3 fills progress from server game results).
// The rotate mission carries its target game (deterministic per date,
// see rotateGameFor). bonusClaimed tracks the +200 all-clear bonus so
// it can only ever pay once per day's set.
function defaultMissions(dateStr) {
  const mk = (id, type, target) => ({ id, type, progress: 0, target, done: false, claimed: false });
  const rotate = mk('rotate-1', 'rotate', 1);
  rotate.game = rotateGameFor(dateStr);
  return {
    date: dateStr,
    list: [
      mk('play-1', 'play', 1),
      mk('win-1', 'win', 1),
      rotate,
    ],
    bonusClaimed: false,
  };
}

// Mission ids and their fixed types (single source of truth — the
// validator and the claim logic both check against this).
const MISSION_IDS = ['play-1', 'win-1', 'rotate-1'];
const MISSION_TYPES = { 'play-1': 'play', 'win-1': 'win', 'rotate-1': 'rotate' };

// Normalise one stored mission entry. progress drives done (a corrupt
// record can never claim "done" with 0 progress, nor hide progress
// behind done=false); claimed only survives on a done mission; a
// rotate mission without a valid game gets the deterministic one for
// its date (Fase 1/2 accounts were stored before `game` existed).
function sanitizeMission(raw, dateStr) {
  if (!raw || typeof raw !== 'object') return null;
  const type = MISSION_TYPES[raw.id];
  if (!type || raw.type !== type) return null;
  const progress = Math.max(0, Math.min(1, num(raw.progress, 0)));
  const done = progress >= 1;
  const entry = {
    id: raw.id,
    type,
    progress,
    target: 1,
    done,
    claimed: raw.claimed === true && done,
  };
  if (type === 'rotate') {
    entry.game = ROTATE_GAMES.includes(raw.game) ? raw.game : rotateGameFor(dateStr);
  }
  return entry;
}

// Normalise a stored missions object. A malformed list (wrong ids,
// wrong length, wrong types) is replaced wholesale with a fresh set
// for its date — never a crash, never a half-valid set a claim could
// exploit. The caller (daily.js) resets the set when the date is old.
function sanitizeMissions(raw) {
  const dateStr = raw && typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date)
    ? raw.date : todayWIB();
  if (!raw || !Array.isArray(raw.list) || raw.list.length !== MISSION_IDS.length) {
    return defaultMissions(dateStr);
  }
  const list = raw.list.map((m) => sanitizeMission(m, dateStr));
  if (list.some((m) => m === null)
    || MISSION_IDS.some((id, i) => list[i].id !== id)) {
    return defaultMissions(dateStr);
  }
  return { date: dateStr, list, bonusClaimed: raw.bonusClaimed === true };
}

function newAccount(uid, nickname, now) {
  const dateStr = todayWIB(now);
  const at = (now instanceof Date ? now : new Date(now || Date.now())).getTime();
  return {
    profile: {
      nickname: validNickname(nickname) || 'Tamu',
      // Starter avatar (Sensei, 2026-11-07): a new account gets a
      // deterministic random animal, NOT Kaito (m1) — Sensei's avatar
      // must stay unique to him. Kaito stays free and owned by
      // everyone (see clampOwnedCosmetics); only the DEFAULT changed.
      // A new account is never seeded from the client (Sensei
      // 2026-11-08), so nothing can push this back to Kaito.
      avatar: starterAnimalAvatar(uid) || STARTER_AVATAR_ID,
      frame: null,
      card: null, // profile card (Sensei 2026-12-27); null = default banner
      // Fase 6 (2026-11-07): display identity other players see.
      // nameColor/title are allowlist ids only (game/skins.js) —
      // never free text, never a client-sent hex.
      nameColor: 'default',
      title: null,
      // Profile sync (Tahap A/E, 2026-11-07): bio + UNO back + Ludo
      // accent are server-synced profile fields (were localStorage
      // only); updatedAt versions the profile for the client, and
      // the per-field cooldown stamps enforce the 1-hour change
      // cooldown per field (null = never changed yet, so the first
      // change of each field is free).
      bio: null,
      unoBack: 'klasik',
      ludoAccent: 'klasik',
      updatedAt: at,
      lastNicknameChangeAt: null,
      lastAvatarChangeAt: null,
      lastFrameChangeAt: null,
      lastCardChangeAt: null,
      lastBioChangeAt: null,
      lastUnoBackChangeAt: null,
      lastLudoAccentChangeAt: null,
      createdAt: at,
      lastSeenAt: at,
    },
    coins: 0,
    owned: { avatars: {}, frames: {}, cards: {} },
    daily: { lastClaimDate: null, streak: 0, lastSpinDate: null },
    missions: defaultMissions(dateStr),
    xp: 0,
    level: 1,
    // Weekly XP (Fase 5): XP earned in the current Monday–Sunday WIB
    // week, for the leaderboard. weekId null = no game played yet;
    // gameover.js resets it when the week rolls over.
    weekly: { weekId: null, xp: 0 },
    stats: { played: 0, won: 0, lost: 0, drawn: 0 },
    achievements: {},
    // Inbox (2026-11-07, Sensei): per-message read/claim state.
    inbox: {},
  };
}

function num(v, fallback) {
  return Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
}

// Normalise a raw RTDB record: corrupt fields fall back to defaults
// (never a crash, never a negative balance). Returns null when the
// record is not an object at all (caller then creates a fresh one).
function sanitizeAccount(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const fresh = newAccount('x', 'Tamu');
  const p = raw.profile && typeof raw.profile === 'object' ? raw.profile : {};
  const owned = raw.owned && typeof raw.owned === 'object' ? raw.owned : {};
  const daily = raw.daily && typeof raw.daily === 'object' ? raw.daily : {};
  const missions = raw.missions && typeof raw.missions === 'object' ? raw.missions : {};
  const stats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  const weekly = raw.weekly && typeof raw.weekly === 'object' ? raw.weekly : {};
  const cleanMap = (m) => {
    const out = {};
    if (m && typeof m === 'object') {
      for (const [k, v] of Object.entries(m)) {
        if (typeof k === 'string' && v === true) out[k] = true;
      }
    }
    return out;
  };
  const account = {
    profile: {
      nickname: storedNickname(p.nickname) || fresh.profile.nickname,
      // Unreleased items (Sensei 2026-11-08): `available` locks the
      // SHOP only — a stored avatar the account OWNS (e.g. gifted
      // before its shop debut) must survive sanitizing, so this
      // checks existence in the catalog, not availability.
      avatar: resolveAvatar(p.avatar) ? p.avatar : null,
      frame: validFrameId(p.frame) ? p.frame : null,
      card: validCardId(p.card) ? p.card : null,
      // Fase 6: display ids survive only when allowlisted AND
      // unlocked by this account's own level/achievements — a
      // forged or stale value falls back to the safe default.
      nameColor: skins.sanitizeNameColor(p.nameColor, levelForXp(num(raw.xp, 0))),
      title: null, // filled below (needs the achievements map)
      // Profile sync: bio survives as stored text; the cap is 700,
      // not 140 — the validator escapes before storing, so a 140-char
      // bio full of '&' can reach 5x its raw length once escaped.
      bio: typeof p.bio === 'string' && p.bio.length <= 700 ? p.bio : null,
      // unoBack/ludoAccent survive only when allowlisted, else null
      // (null = never set; the client renders null as the 'klasik'
      // default, and setProfile is the only writer).
      unoBack: skins.UNO_BACKS.some((x) => x.id === p.unoBack) ? p.unoBack : null,
      ludoAccent: skins.LUDO_ACCENTS.some((x) => x.id === p.ludoAccent) ? p.ludoAccent : null,
      updatedAt: num(p.updatedAt, num(p.createdAt, fresh.profile.updatedAt)),
      // Per-field cooldown stamps (see cooldownStamps above): an old
      // record's legacy shared stamp seeds every missing field stamp.
      ...cooldownStamps(p),
      createdAt: num(p.createdAt, fresh.profile.createdAt),
      lastSeenAt: num(p.lastSeenAt, fresh.profile.lastSeenAt),
    },
    // Legacy balance migration (plan §2): an old balance stored as
    // top-level `points` OR `stats.points` moves to `coins` once,
    // without disappearing. New records only ever carry `coins`.
    coins: num(raw.coins, num(raw.points, num(stats.points, 0))),
    owned: { avatars: cleanMap(owned.avatars), frames: cleanMap(owned.frames), cards: cleanMap(owned.cards) },
    daily: {
      lastClaimDate: typeof daily.lastClaimDate === 'string' ? daily.lastClaimDate : null,
      streak: num(daily.streak, 0),
      lastSpinDate: typeof daily.lastSpinDate === 'string' ? daily.lastSpinDate : null,
    },
    missions: sanitizeMissions(missions),
    xp: num(raw.xp, 0),
    level: num(raw.level, 1) || 1,
    weekly: {
      weekId: typeof weekly.weekId === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(weekly.weekId)
        ? weekly.weekId : null,
      xp: num(weekly.xp, 0),
    },
    stats: {
      played: num(stats.played, 0),
      won: num(stats.won, 0),
      lost: num(stats.lost, 0),
      drawn: num(stats.drawn, 0),
    },
    achievements: cleanMap(raw.achievements),
    // Inbox: read/claimed state survives a sanitize round-trip
    // (a claim PATCH writes the whole map — dropping it here would
    // let a gift be claimed twice).
    inbox: sanitizeInboxState(raw.inbox),
  };
  account.level = levelForXp(account.xp);
  // Title unlock needs the sanitized level + achievements, so it is
  // checked here (not in the profile literal above).
  account.profile.title = skins.sanitizeTitle(p.title, account);
  return account;
}

// Free frames (Fase 4, 2026-11-07): the link-a-Google-account gift
// (plan §1 — free-1 + free-2, 0 coin). Granted the first time an
// account is created AND backfilled on any later login that finds
// them missing (accounts created in Fase 1–3 predate the gift, and
// a free gift must never depend on which phase created the account).
// Only ids that exist in the server catalog are granted; never
// removes anything. Returns true when it added at least one frame.
function ensureFreeFrames(account) {
  let changed = false;
  for (const id of FREE_FRAME_IDS) {
    if (validFrameId(id) && !account.owned.frames[id]) {
      account.owned.frames[id] = true;
      changed = true;
    }
  }
  return changed;
}

// Starter avatar m1 (Kaito) is free for every player, logged in or
// not — the client has always treated it as the default owned avatar.
const STARTER_AVATAR_ID = 'm1';

// Clamp session cosmetics to what the account actually owns (Fase 4):
// a hello carrying a premium avatar/frame the account never bought
// (forged or stale localStorage) is stripped to null instead of being
// broadcast to the room. The starter avatar and the free animal
// avatars (v39) are always allowed; a null account (guest, or
// account load failed) passes through untouched — guests keep their
// local cosmetics exactly as before.
function clampOwnedCosmetics(account, avatar, frame) {
  if (!account) return { avatar, frame };
  const av = avatar === STARTER_AVATAR_ID || isAnimalAvatar(avatar)
    || (typeof avatar === 'string' && !!account.owned.avatars[avatar])
    ? avatar : null;
  const fr = typeof frame === 'string' && frame && !!account.owned.frames[frame]
    ? frame : null;
  return { avatar: av, frame: fr };
}

function accountPath(uid) {
  if (!isValidUid(uid)) throw new Error('uid tidak valid');
  return `users/${uid}`;
}

// Load the account, or create it when this uid logs in for the first
// time. A new account is built only from newAccount — never seeded
// from client data (Sensei 2026-11-08). Always runs under the
// per-uid mutex so two concurrent first-logins can never create it
// twice. The returned object is the server's copy; never hand the
// raw RTDB record to a client unfiltered (see publicAccount below).
async function loadOrCreate(rtdb, uid, nickname, now) {
  if (!isValidUid(uid)) throw new Error('uid tidak valid');
  const path = accountPath(uid);
  return rtdb.runLocked(uid, async () => {
    const raw = await rtdb.read(path);
    let account = sanitizeAccount(raw);
    const at = (now instanceof Date ? now : new Date(now || Date.now())).getTime();
    if (!account) {
      account = newAccount(uid, nickname, now);
      ensureFreeFrames(account);
      await rtdb.write(path, account);
      return account;
    }
    let changed = false;
    if (ensureFreeFrames(account)) changed = true;
    if (account.profile.lastSeenAt !== at) {
      account.profile.lastSeenAt = at;
      changed = true;
    }
    if (changed) await rtdb.write(path, account);
    return account;
  });
}

// Profile sync (Tahap A, 2026-11-07): one change per hour per
// account, enforced server-side — the client clock can never bypass
// it, and switching devices does not reset it either.
//
// Per-field cooldown (Sensei, 2026-11-08): EACH field has its own
// 1-hour cooldown — changing the avatar must never lock the
// nickname or the frame, and vice versa. Only the fields actually
// changed are checked and stamped (see setProfile).
const PROFILE_COOLDOWN_MS = 3_600_000;
// Cooldown per field (Sensei 2026-11-10): nickname stays 1 hour;
// every other profile field is 5 minutes.
const PROFILE_COOLDOWN_MS_BY_FIELD = {
  nickname: 3_600_000,
  avatar: 300_000,
  frame: 300_000,
  card: 300_000,
  bio: 300_000,
  unoBack: 300_000,
  ludoAccent: 300_000,
};
function cooldownMsFor(key) { return PROFILE_COOLDOWN_MS_BY_FIELD[key] || 300_000; }

// Stamp key per setProfile field. Kept in one map so the field list
// and the stamp names can never drift apart.
const PROFILE_COOLDOWN_FIELDS = {
  nickname: 'lastNicknameChangeAt',
  avatar: 'lastAvatarChangeAt',
  frame: 'lastFrameChangeAt',
  card: 'lastCardChangeAt',
  bio: 'lastBioChangeAt',
  unoBack: 'lastUnoBackChangeAt',
  ludoAccent: 'lastLudoAccentChangeAt',
};

// Read the per-field cooldown stamps off a raw stored profile. A
// stamp survives only when it is a positive number; otherwise the
// legacy shared lastProfileChangeAt (pre-2026-11-08 records) seeds
// it — the safest migration: for at most one hour after the
// release, all fields stay locked exactly as before, instead of
// opening a window where a just-changed field could be changed
// again right away.
function cooldownStamps(p) {
  const legacy = Number.isFinite(p.lastProfileChangeAt) && p.lastProfileChangeAt > 0
    ? Math.floor(p.lastProfileChangeAt) : null;
  const out = {};
  for (const stamp of Object.values(PROFILE_COOLDOWN_FIELDS)) {
    out[stamp] = Number.isFinite(p[stamp]) && p[stamp] > 0 ? Math.floor(p[stamp]) : legacy;
  }
  return out;
}

// Pure apply: validate a requested profile change against the fresh
// account. Shape was already checked by validate.js (the single
// choke point, which also HTML-escapes nickname/bio); this layer
// re-checks shape for direct callers and enforces ownership +
// the "Arona" reservation. `undefined` = not sent, keep the value.
// Returns { ok } or { ok:false, error } — the caller persists only
// on success. Gift claims never call this, so a gift can never
// write a cooldown stamp (see setProfile — only it stamps them).
function applyProfile(account, fields, isAI) {
  if (fields.nickname !== undefined) {
    const err = nicknameError(fields.nickname);
    if (err) return { ok: false, error: err };
    const name = validNickname(fields.nickname);
    if (!name) return { ok: false, error: 'Nickname tidak valid' };
    if (!isAI && name.toLowerCase() === 'arona') {
      return { ok: false, error: 'Nickname "Arona" dicadangkan untuk Arona AI' };
    }
    account.profile.nickname = name;
  }
  if (fields.avatar !== undefined) {
    // Existence only (Sensei 2026-11-08): an unreleased avatar the
    // account OWNS (gifted pre-debut) is wearable — `available`
    // locks the shop, not wearing. Ownership is enforced below.
    if (typeof fields.avatar !== 'string' || !resolveAvatar(fields.avatar)) {
      return { ok: false, error: 'Avatar tidak dikenal' };
    }
    const kept = clampOwnedCosmetics(account, fields.avatar, account.profile.frame);
    if (kept.avatar !== fields.avatar) {
      return { ok: false, error: 'Avatar itu belum kamu miliki' };
    }
    account.profile.avatar = fields.avatar;
  }
  if (fields.frame !== undefined) {
    const frame = fields.frame === '' ? null : fields.frame;
    if (frame !== null && (typeof frame !== 'string' || !validFrameId(frame))) {
      return { ok: false, error: 'Bingkai tidak dikenal' };
    }
    const kept = clampOwnedCosmetics(account, account.profile.avatar, frame);
    if (kept.frame !== frame) {
      return { ok: false, error: 'Bingkai itu belum kamu miliki' };
    }
    account.profile.frame = frame;
  }
  if (fields.card !== undefined) {
    const card = fields.card === '' ? null : fields.card;
    if (card !== null && (typeof card !== 'string' || !validCardId(card))) {
      return { ok: false, error: 'Card tidak dikenal' };
    }
    if (card !== null && !account.owned.cards[card]) {
      return { ok: false, error: 'Card itu belum kamu miliki' };
    }
    account.profile.card = card;
  }
  if (fields.bio !== undefined) {
    if (typeof fields.bio !== 'string') return { ok: false, error: 'Bio harus teks' };
    // Plan §3.2: bio maks 140 karakter (teks asli). The route passes
    // an already-escaped value, so the length is measured decoded —
    // validation and message are both 140, in both layers.
    if (unescapeBio(fields.bio).trim().length > 140) {
      return { ok: false, error: 'Bio maksimal 140 karakter' };
    }
    account.profile.bio = fields.bio.trim() || null;
  }
  if (fields.unoBack !== undefined) {
    if (typeof fields.unoBack !== 'string'
      || !skins.UNO_BACKS.some((x) => x.id === fields.unoBack)) {
      return { ok: false, error: 'Skin UNO tidak dikenal' };
    }
    account.profile.unoBack = fields.unoBack;
  }
  if (fields.ludoAccent !== undefined) {
    if (typeof fields.ludoAccent !== 'string'
      || !skins.LUDO_ACCENTS.some((x) => x.id === fields.ludoAccent)) {
      return { ok: false, error: 'Aksen Ludo tidak dikenal' };
    }
    account.profile.ludoAccent = fields.ludoAccent;
  }
  return { ok: true };
}

// Persist a profile change for one uid: fresh-read + sanitize +
// cooldown check + apply under the per-uid mutex (same discipline
// as skins.setSkins — never call loadOrCreate from inside another
// lock). One PATCH writes the whole profile, so a half-applied
// change is impossible. The cooldown is PER FIELD: only the fields
// actually changed are checked and stamped, so changing the avatar
// never locks the nickname. Returns { ok, account, full },
// { ok:false, error:'cooldown', field, retryAfterMs }, or
// { ok:false, error } for validation failures.
async function setProfile(rtdb, uid, fields, isAI) {
  if (!isValidUid(uid)) return { ok: false, error: 'Akun tidak valid' };
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return { ok: false, error: 'Tidak ada perubahan profil yang dikirim' };
  }
  const keys = ['nickname', 'avatar', 'frame', 'card', 'bio', 'unoBack', 'ludoAccent'];
  const changedKeys = keys.filter((k) => fields[k] !== undefined);
  if (!changedKeys.length) {
    return { ok: false, error: 'Tidak ada perubahan profil yang dikirim' };
  }
  return rtdb.runLocked(uid, async () => {
    const account = sanitizeAccount(await rtdb.read(accountPath(uid)));
    if (!account) return { ok: false, error: 'Akun tidak ditemukan — masuk ulang ya' };
    for (const key of changedKeys) {
      const last = account.profile[PROFILE_COOLDOWN_FIELDS[key]];
      if (last) {
        const retryAfterMs = cooldownMsFor(key) - (Date.now() - last);
        if (retryAfterMs > 0) return { ok: false, error: 'cooldown', field: key, retryAfterMs };
      }
    }
    const r = applyProfile(account, fields, isAI);
    if (!r.ok) return r;
    const now = Date.now();
    account.profile.updatedAt = now;
    for (const key of changedKeys) account.profile[PROFILE_COOLDOWN_FIELDS[key]] = now;
    await rtdb.patch(accountPath(uid), { profile: { ...account.profile } });
    return { ok: true, account: publicAccount(account), full: account };
  });
}

// What the server may send back to the OWNER of the account over their
// own socket: coins, level, owned ids, active cosmetics, daily login
// state (claimedToday + today's reward, both computed server-side from
// the WIB date — the client never computes dates or rewards itself)
// and the mission set. Never broadcast this to other players (their
// snapshots only carry the public nickname + resolved avatar/frame,
// as today). Fase 5 adds the achievement ids the account owns, the
// spin state for today, and this week's XP (0 when the stored week is
// stale — the client never computes the week itself).
function publicAccount(account, now) {
  if (!account) return null;
  const today = todayWIB(now);
  const missions = sanitizeMissions(account.missions);
  return {
    coins: account.coins,
    xp: account.xp,
    level: account.level,
    avatar: account.profile.avatar,
    frame: account.profile.frame,
    card: account.profile.card || null,
    // Fase 6: display identity (allowlist ids only — the client maps
    // them through its own manifest, never renders raw server text).
    nameColor: account.profile.nameColor || 'default',
    title: account.profile.title || null,
    // Profile sync (Tahap A): the owner needs its own stored profile
    // back to adopt it on every device — nickname + bio + skins +
    // the version/cooldown stamps. Only ever sent to the owner.
    nickname: account.profile.nickname,
    bio: account.profile.bio || null,
    unoBack: account.profile.unoBack || 'klasik',
    ludoAccent: account.profile.ludoAccent || 'klasik',
    updatedAt: account.profile.updatedAt || 0,
    // Account-switch detection (Cacat 2 Fix 1, 2026-11-07, Sensei):
    // createdAt never moves for the same account, so the client
    // uses it as the account-identity discriminator. A timestamp,
    // not an identifier like uid — safe to expose (SEC-06).
    createdAt: account.profile.createdAt || 0,
    // Per-field cooldown stamps (Sensei, 2026-11-08): the owner
    // sees when each field was last changed, so the client can show
    // the wait per field. Timestamps, not identifiers — safe to
    // expose (SEC-06), same as updatedAt/createdAt above.
    cooldowns: {
      nickname: account.profile.lastNicknameChangeAt || null,
      avatar: account.profile.lastAvatarChangeAt || null,
      frame: account.profile.lastFrameChangeAt || null,
      card: account.profile.lastCardChangeAt || null,
      bio: account.profile.lastBioChangeAt || null,
      unoBack: account.profile.lastUnoBackChangeAt || null,
      ludoAccent: account.profile.lastLudoAccentChangeAt || null,
    },
    ownedAvatars: Object.keys(account.owned.avatars),
    ownedFrames: Object.keys(account.owned.frames),
    ownedCards: Object.keys(account.owned.cards || {}),
    streak: account.daily.streak,
    stats: { ...account.stats },
    achievements: Object.keys(account.achievements || {}),
    spin: { usedToday: account.daily.lastSpinDate === today },
    weeklyXp: account.weekly && account.weekly.weekId === weekIdFor(now)
      ? account.weekly.xp : 0,
    daily: {
      lastClaimDate: account.daily.lastClaimDate,
      streak: account.daily.streak,
      claimedToday: account.daily.lastClaimDate === today,
      rewardToday: dailyCoinsFor(today),
    },
    missions: {
      date: missions.date,
      list: missions.list.map((m) => ({ ...m })),
      bonusClaimed: missions.bonusClaimed,
    },
    // Inbox: per-message read/claimed state (the message list itself
    // rides the welcome / 'inbox' WS message — this is only state).
    inbox: { ...(account.inbox || {}) },
  };
}

module.exports = {
  XP_PER_LEVEL,
  levelForXp,
  todayWIB,
  yesterdayWIB,
  weekIdFor,
  rotateGameFor,
  ROTATE_GAMES,
  MISSION_IDS,
  MISSION_TYPES,
  isValidUid,
  sanitizeInboxState,
  defaultMissions,
  sanitizeMissions,
  newAccount,
  sanitizeAccount,
  ensureFreeFrames,
  clampOwnedCosmetics,
  STARTER_AVATAR_ID,
  accountPath,
  loadOrCreate,
  publicAccount,
  googleDisplayNickname,
  nicknameError,
  PROFILE_COOLDOWN_MS,
  PROFILE_COOLDOWN_MS_BY_FIELD,
  cooldownMsFor,
  PROFILE_COOLDOWN_FIELDS,
  applyProfile,
  setProfile,
  // Ekonomi COIN (Sensei, 7 Nov 12:40) — single source of truth Fase 2/3/4.
  GAME_COIN_REWARDS,
  GAME_COIN_DEFAULT,
  DAILY_COIN_WEEKDAY,
  DAILY_COIN_WEEKEND,
  MISSION_COIN_REWARD,
  MISSION_ALL_CLEAR_BONUS,
  LEVEL_UP_COIN_REWARD,
  SPIN_COIN_MIN,
  SPIN_COIN_MAX,
  gameCoinsForPosition,
  dailyCoinsFor,
};
