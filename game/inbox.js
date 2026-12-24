'use strict';
/**
 * inbox.js — Inbox (2026-11-07, Sensei): developer broadcasts + free gifts.
 *
 * A developer (Sensei) writes messages from the admin page / admin
 * endpoint; every player sees them in the header inbox. Two types:
 *  - 'broadcast': read-only announcement (marked read when opened).
 *  - 'gift': a free reward (coins and/or an avatar/frame) the player
 *    claims once with the "Klaim" button.
 *
 * Storage (RTDB, server-only — the deny-all client rules still apply):
 *  - `inboxMessages` — ONE node, a map id -> message (a single-node
 *    read returns the whole list, which also works in the stub store
 *    used by tests; per-message paths are never read).
 *  - `users/{uid}/inbox` — per-user state, part of the account model
 *    (accounts.sanitizeInboxState): { [msgId]: { read, claimed,
 *    claimedAt } }.
 *
 * All rewards are server-side: the gift is defined by the admin, the
 * claim re-reads the account fresh under the per-uid mutex, and the
 * coins + owned items + claimed flag land in ONE multi-path PATCH
 * (same discipline as game/shop.js), so a concurrent double claim
 * can never pay twice. Guests see NOTHING (Sensei 2026-11-08) —
 * not even broadcasts — and can never claim, exactly like
 * claim_daily / buy_item.
 */
const accounts = require('./accounts');
const { resolveAvatar, resolveFrame } = require('./cosmetics');
const { escapeHtml } = require('./validate');

const INBOX_MESSAGES_PATH = 'inboxMessages';
const MSG_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TITLE_LEN = 80;
const MAX_BODY_LEN = 1000;
const MAX_GIFT_COINS = 100000; // sanity cap for one gift (admin typo guard)

function isMsgId(id) {
  return typeof id === 'string' && MSG_ID_RE.test(id);
}

// Normalise one stored message. Unknown/corrupt fields fall back to
// null (the message is dropped, never a crash, never a forged gift):
// a gift must carry a valid reward, a broadcast carries gift: null.
function sanitizeInboxMessage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isMsgId(raw.id)) return null;
  if (raw.type !== 'gift' && raw.type !== 'broadcast') return null;
  if (typeof raw.title !== 'string' || !raw.title.trim()
    || raw.title.trim().length > MAX_TITLE_LEN) return null;
  if (typeof raw.body !== 'string' || !raw.body.trim()
    || raw.body.trim().length > MAX_BODY_LEN) return null;
  const createdAt = Number.isFinite(raw.createdAt) && raw.createdAt > 0
    ? Math.floor(raw.createdAt) : 0;
  const expiresAt = Number.isFinite(raw.expiresAt) && raw.expiresAt > 0
    ? Math.floor(raw.expiresAt) : null;
  // Personal message (Sensei 2026-11-08): recipientUid null =
  // broadcast (every eligible account); otherwise only that uid.
  // An invalid uid is dropped to null (broadcast) rather than
  // crashing — the admin path validates it before writing.
  const recipientUid = typeof raw.recipientUid === 'string'
    && accounts.isValidUid(raw.recipientUid) ? raw.recipientUid : null;
  let gift = null;
  if (raw.type === 'gift') {
    gift = sanitizeGift(raw.gift);
    if (!gift) return null;
  } else if (raw.gift !== null && raw.gift !== undefined) {
    // A broadcast carrying a gift payload is inconsistent data
    // (the admin path never writes one) — drop the message.
    return null;
  }
  return {
    id: raw.id,
    type: raw.type,
    title: raw.title.trim(),
    body: raw.body.trim(),
    gift,
    createdAt,
    expiresAt,
    recipientUid,
  };
}

// Normalise a gift payload: coins (0..cap, whole) and/or a catalog
// avatar/frame id. At least one reward must be present; an unknown
// item id voids the whole gift (never a half-valid reward).
// Unreleased items (Sensei 2026-11-08): `available` locks the SHOP
// only — a gift only checks that the item EXISTS in the catalog
// (resolveAvatar/resolveFrame), so the 12 premium avatars + Vivian
// can be gifted before their shop debut.
function sanitizeGift(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const coins = Number.isInteger(raw.coins) && raw.coins >= 0
    && raw.coins <= MAX_GIFT_COINS ? raw.coins : null;
  if (coins === null) return null;
  const avatarId = raw.avatarId === null || raw.avatarId === undefined
    || raw.avatarId === '' ? null : raw.avatarId;
  const frameId = raw.frameId === null || raw.frameId === undefined
    || raw.frameId === '' ? null : raw.frameId;
  if (avatarId !== null && !resolveAvatar(avatarId)) return null;
  if (frameId !== null && !resolveFrame(frameId)) return null;
  if (coins === 0 && avatarId === null && frameId === null) return null;
  return { coins, avatarId, frameId };
}

// The stored message map (raw RTDB node) -> sorted, unexpired list
// (newest first). Expired messages are hidden, never deleted here
// (the admin removes them when they are no longer wanted).
function messagesFromMap(rawMap, now) {
  const list = [];
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return list;
  const nowMs = now instanceof Date ? now.getTime() : (now || Date.now());
  for (const raw of Object.values(rawMap)) {
    const m = sanitizeInboxMessage(raw);
    if (!m) continue;
    if (m.expiresAt !== null && m.expiresAt <= nowMs) continue;
    list.push(m);
  }
  list.sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? -1 : 1));
  return list;
}

// Read the current (unexpired) message list, newest first.
async function listMessages(rtdb, now) {
  const rawMap = await rtdb.read(INBOX_MESSAGES_PATH);
  return messagesFromMap(rawMap, now);
}

// Viewer-filtered list (Sensei 2026-11-08): a message is visible
// only to accounts that already existed when it was sent
// (account.createdAt <= message.createdAt), and a personal message
// only to its recipient. Guests (viewer null) see NOTHING — not
// even broadcasts. Fail-closed: an account without a sane createdAt
// only sees messages sent after now (none of the existing ones).
async function visibleMessages(rtdb, now, viewer) {
  if (!viewer || typeof viewer.uid !== 'string' || !viewer.uid) return [];
  const nowMs = now instanceof Date ? now.getTime() : (now || Date.now());
  const joinedAt = Number.isFinite(viewer.createdAt) && viewer.createdAt > 0
    ? viewer.createdAt : nowMs;
  const all = await listMessages(rtdb, now);
  return all.filter((m) => m.createdAt >= joinedAt
    && (!m.recipientUid || m.recipientUid === viewer.uid));
}

// Claim one gift (pure). The message must be a gift, unexpired and
// not yet claimed by this account; the reward is applied to the
// sanitized in-memory account and persisted by the caller in the
// same PATCH as the claimed flag. Returns { ok, gift } or
// { ok: false, error }.
function applyClaim(account, message, now) {
  if (!message || message.type !== 'gift') {
    return { ok: false, error: 'Pesan ini bukan hadiah' };
  }
  const nowMs = now instanceof Date ? now.getTime() : (now || Date.now());
  if (message.expiresAt !== null && message.expiresAt <= nowMs) {
    return { ok: false, error: 'Hadiah ini sudah kedaluwarsa' };
  }
  const state = (account.inbox || {})[message.id];
  if (state && state.claimed) {
    return { ok: false, error: 'Hadiah ini sudah diklaim' };
  }
  const gift = sanitizeGift(message.gift);
  if (!gift) return { ok: false, error: 'Hadiah tidak valid' };
  account.coins = Math.max(0, (account.coins || 0) + gift.coins);
  if (gift.avatarId) account.owned.avatars[gift.avatarId] = true;
  if (gift.frameId) account.owned.frames[gift.frameId] = true;
  if (!account.inbox) account.inbox = {};
  account.inbox[message.id] = { read: true, claimed: true, claimedAt: nowMs };
  return { ok: true, gift };
}

// Claim one gift for one uid. The message + account are re-read fresh
// inside the per-uid mutex, so two concurrent claims serialise and
// only the first pays (the second sees claimed=true). Never invents
// an account (hello owns account creation).
async function claimGift(rtdb, uid, msgId, now) {
  if (!accounts.isValidUid(uid)) return { ok: false, error: 'Akun tidak valid' };
  if (!isMsgId(msgId)) return { ok: false, error: 'Pesan tidak dikenal' };
  return rtdb.runLocked(uid, async () => {
    const account = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(uid)));
    if (!account) return { ok: false, error: 'Akun tidak ditemukan — masuk ulang ya' };
    const messages = await visibleMessages(rtdb, now, { uid, createdAt: account.profile.createdAt });
    const message = messages.find((m) => m.id === msgId);
    if (!message) return { ok: false, error: 'Pesan tidak ditemukan' };
    const r = applyClaim(account, message, now);
    if (!r.ok) return r;
    await rtdb.patch(accounts.accountPath(uid), {
      coins: account.coins,
      owned: account.owned,
      inbox: account.inbox,
    });
    return {
      ok: true, gift: r.gift,
      account: accounts.publicAccount(account, now), full: account,
    };
  });
}

// Mark messages as read for one uid. Only ids that are real,
// currently-listed messages are stored (a forged id is ignored, not
// persisted). Returns { ok, changed }.
async function markRead(rtdb, uid, msgIds, now) {
  if (!accounts.isValidUid(uid)) return { ok: false, error: 'Akun tidak valid' };
  const ids = Array.isArray(msgIds) ? msgIds.filter(isMsgId) : [];
  if (!ids.length) return { ok: true, changed: false };
  return rtdb.runLocked(uid, async () => {
    const account = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(uid)));
    if (!account) return { ok: false, error: 'Akun tidak ditemukan — masuk ulang ya' };
    const messages = await visibleMessages(rtdb, now, { uid, createdAt: account.profile.createdAt });
    const real = new Set(messages.map((m) => m.id));
    if (!account.inbox) account.inbox = {};
    let changed = false;
    for (const id of ids) {
      if (!real.has(id)) continue;
      const prev = account.inbox[id];
      if (!prev || !prev.read) {
        account.inbox[id] = {
          read: true,
          claimed: !!(prev && prev.claimed),
          claimedAt: prev && prev.claimedAt ? prev.claimedAt : null,
        };
        changed = true;
      }
    }
    if (changed) {
      await rtdb.patch(accounts.accountPath(uid), { inbox: account.inbox });
    }
    return { ok: true, changed };
  });
}

// ---- Admin (developer sends / deletes messages) ----

// Validate an admin-sent message payload (HTTP, not WS). Title/body
// are HTML-escaped before storage (same rule as nickname/chat — the
// client renders them with innerHTML). expiresAt may be null (no
// expiry) or an ISO date / ms timestamp in the future.
function validateAdminMessage(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    return { ok: false, error: 'Pesan tidak valid' };
  }
  if (m.type !== 'gift' && m.type !== 'broadcast') {
    return { ok: false, error: 'Tipe harus gift atau broadcast' };
  }
  if (typeof m.title !== 'string' || !m.title.trim()
    || m.title.trim().length > MAX_TITLE_LEN) {
    return { ok: false, error: `Judul harus 1-${MAX_TITLE_LEN} karakter` };
  }
  if (typeof m.body !== 'string' || !m.body.trim()
    || m.body.trim().length > MAX_BODY_LEN) {
    return { ok: false, error: `Isi harus 1-${MAX_BODY_LEN} karakter` };
  }
  let expiresAt = null;
  if (m.expiresAt !== null && m.expiresAt !== undefined && m.expiresAt !== '') {
    const t = typeof m.expiresAt === 'number'
      ? m.expiresAt
      : Date.parse(m.expiresAt);
    if (!Number.isFinite(t) || t <= Date.now()) {
      return { ok: false, error: 'Tanggal kedaluwarsa harus di masa depan' };
    }
    expiresAt = Math.floor(t);
  }
  // Personal message (Sensei 2026-11-08): recipientUid null/empty =
  // broadcast (every eligible account); otherwise the message goes
  // to that uid only. The uid must be a well-formed account id —
  // the admin picks it from the account list, never types it free.
  let recipientUid = null;
  if (m.recipientUid !== undefined && m.recipientUid !== null && m.recipientUid !== '') {
    if (typeof m.recipientUid !== 'string' || !accounts.isValidUid(m.recipientUid)) {
      return { ok: false, error: 'Penerima tidak valid' };
    }
    recipientUid = m.recipientUid;
  }
  let gift = null;
  if (m.type === 'gift') {
    gift = sanitizeGift(m.gift || {});
    if (!gift) {
      return { ok: false, error: 'Hadiah tidak valid (isi Coin dan/atau pilih avatar/bingkai dari katalog)' };
    }
  }
  return {
    ok: true,
    data: {
      type: m.type,
      title: escapeHtml(m.title.trim()),
      body: escapeHtml(m.body.trim()),
      gift,
      expiresAt,
      recipientUid,
    },
  };
}

// Store a validated admin message under a fresh id. The write is a
// PATCH on the messages node (merge, never a whole-node overwrite),
// so a concurrent admin send cannot clobber another message.
async function sendMessage(rtdb, data) {
  const id = 'm' + Date.now().toString(36)
    + Math.random().toString(36).slice(2, 6);
  const message = { id, createdAt: Date.now(), ...data };
  await rtdb.patch(INBOX_MESSAGES_PATH, { [id]: message });
  return { ok: true, message };
}

// Delete one message (PATCH with null removes that child in both
// live RTDB and the stub store). Returns ok:false when it never existed.
async function deleteMessage(rtdb, msgId) {
  if (!isMsgId(msgId)) return { ok: false, error: 'Pesan tidak dikenal' };
  const rawMap = await rtdb.read(INBOX_MESSAGES_PATH);
  if (!rawMap || typeof rawMap !== 'object' || !rawMap[msgId]) {
    return { ok: false, error: 'Pesan tidak ditemukan' };
  }
  await rtdb.patch(INBOX_MESSAGES_PATH, { [msgId]: null });
  return { ok: true };
}

module.exports = {
  INBOX_MESSAGES_PATH,
  MSG_ID_RE,
  MAX_TITLE_LEN,
  MAX_BODY_LEN,
  MAX_GIFT_COINS,
  isMsgId,
  sanitizeInboxMessage,
  sanitizeGift,
  messagesFromMap,
  listMessages,
  visibleMessages,
  applyClaim,
  claimGift,
  markRead,
  validateAdminMessage,
  sendMessage,
  deleteMessage,
};
