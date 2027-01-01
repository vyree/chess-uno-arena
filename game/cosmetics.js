'use strict';
/**
 * cosmetics.js — avatar + frame catalog (2026-11-07, Sensei).
 * Loads the asset manifests once at startup and resolves an avatar/frame
 * id to the payload the snapshots carry. Unknown ids resolve to null
 * (never a crash, never a forged path): the client only ever renders
 * what the server resolved from the manifests.
 * Missing/unreadable manifests -> empty catalogs (safe fallback).
 * Fase 4 (2026-11-07): the catalog is also the AUTHORITATIVE price
 * list. resolveAvatar/resolveFrame carry the manifest price and
 * itemPrice(kind, id) is the single price source for purchases — a
 * price sent by the client is never read, so a forged cheap price
 * can never buy anything below the manifest price. An entry whose
 * manifest price is missing/invalid has price null and is NOT
 * purchasable (never silently free).
 * v39 (2026-11-07, Sensei): the pre-v25 free ANIMAL avatars (emoji +
 * gradient, no file) are back as tier 'free' — always owned, never
 * sold (itemPrice returns null for them, so buying one can never
 * trigger the first-buy achievement). Frames carry a per-frame fit
 * (scale + dy) measured from their ring radius, so every ring hugs
 * the avatar circle instead of floating inside it.
 * Available flag (2026-11-07, Sensei): a manifest avatar entry with
 * available:false is an ASSET ONLY — it resolves for rendering, but
 * validAvatarId is false for it and itemPrice is null, so it cannot
 * be bought until the flag is flipped. (Wearing is ownership-based:
 * an available:false avatar that was gifted can be worn — see
 * accounts.clampOwnedCosmetics / applyProfile.) That is how the 12
 * premium avatars (m7-m12, f7-f12) waited for their shop debut;
 * Sensei released them 2026-12-17.
 * Buyable / passwordLocked (2026-12-17, Sensei): available:true with
 * buyable:false is RELEASED but never sold — it shows in the shop as
 * an exclusive, itemPrice is null so a direct buy_item is refused
 * server-side, and only a gift can grant it (Vivian f13, kept for
 * Kak Ocu). passwordLocked:true (Rin f7, Noir m18) may be bought
 * only with that item's own password Sensei set — the flag is
 * public, the value never is; the check lives in game/shop.js
 * (per-item scrypt hash, server-side only). Noir (2026-12-23) is
 * the first SUPREME avatar: the highest tier, above glory, priced
 * 18999 and listed first in the manifest so the shop shows it as
 * the top item.
 * Sale price (2026-11-08, Sensei — Furr Pack Edition): a manifest
 * entry may carry salePrice (whole coins) + pack (e.g. 'Furr Pack').
 * itemPrice charges the sale price when it is valid and strictly
 * below the list price; the list price stays as the struck-through
 * original in the shop. A salePrice >= price is ignored (never
 * charges more than the list price).
 */
const fs = require('fs');
const path = require('path');

// Free frames gifted when a Google account is linked (plan §1, 0 coin).
const FREE_FRAME_IDS = ['free-1', 'free-2'];

function loadManifest(relPath) {
  try {
    const raw = fs.readFileSync(path.join(__dirname, '..', relPath), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// A manifest price is only trusted when it is a whole number of coins
// >= 0; anything else becomes null (unbuyable, never free by accident).
function validPrice(p) {
  return Number.isInteger(p) && p >= 0 ? p : null;
}

// A frame fit scale is only trusted when it is a finite number in a
// sane range; anything else becomes 1 (no scaling). dy (vertical
// shift, % of the frame image height) must be a finite number in a
// sane range, else 0.
function validScale(s) {
  return typeof s === 'number' && Number.isFinite(s) && s > 0 && s <= 2 ? s : 1;
}
function validDy(d) {
  return typeof d === 'number' && Number.isFinite(d) && d >= -20 && d <= 20 ? d : 0;
}

const avatarData = loadManifest('public/assets/avatars/avatars.json');
const frameData = loadManifest('public/assets/frames/frames.json');
const cardData = loadManifest('public/assets/cards/cards.json');

const AVATARS = new Map();
const ANIMAL_AVATAR_IDS = [];
for (const a of (avatarData && avatarData.avatars) || []) {
  if (!a || typeof a.id !== 'string') continue;
  if (typeof a.file === 'string') {
    AVATARS.set(a.id, { id: a.id, file: 'assets/avatars/' + a.file, tier: a.tier || 'standard', price: validPrice(a.price), salePrice: validPrice(a.salePrice), pack: typeof a.pack === 'string' ? a.pack : null, available: a.available !== false, buyable: a.buyable !== false, passwordLocked: a.passwordLocked === true });
  } else if (typeof a.emoji === 'string' && typeof a.bg === 'string' && a.bg.startsWith('linear-gradient(')) {
    // Free animal avatar (v39): emoji + gradient, no file, never sold.
    AVATARS.set(a.id, { id: a.id, file: null, tier: 'free', price: 0, emoji: a.emoji, bg: a.bg, available: true });
    ANIMAL_AVATAR_IDS.push(a.id);
  }
}
const FRAMES = new Map();
for (const f of (frameData && frameData.frames) || []) {
  if (f && typeof f.id === 'string' && typeof f.file === 'string') {
    FRAMES.set(f.id, { id: f.id, file: 'assets/frames/' + f.file, tier: f.tier || 'basic', price: validPrice(f.price), salePrice: validPrice(f.salePrice), pack: typeof f.pack === 'string' ? f.pack : null, scale: validScale(f.scale), dy: validDy(f.dy), buyable: f.buyable !== false, passwordLocked: f.passwordLocked === true });
  }
}

// True for avatars that are always allowed to wear (free, no purchase
// needed): the free animal avatars (emoji entries) AND the free
// guest-default avatars (g1/g2, Sensei 2026-11-08). The name is kept
// for the accounts.js clamp call site; the guest defaults ride along
// because the server must let a new account wear its starter.
function isAnimalAvatar(id) {
  return typeof id === 'string'
    && (ANIMAL_AVATAR_IDS.includes(id) || GUEST_AVATAR_IDS.includes(id));
}

// Free guest-default avatars (Sensei, 2026-11-08): Mira (g1, female)
// and Raka (g2, male) — chibi school-uniform avatars, free for
// everyone, always owned like the animals. A new guest/account gets
// one of the two at random (50/50), never Kaito (m1 — a paid item).
const GUEST_AVATAR_IDS = ['g1', 'g2'];

// Starter avatar for NEW accounts (Sensei, 2026-11-08): a deterministic
// random guest-default avatar (g1/g2), so fresh accounts don't all look
// like Kaito (m1 — a paid item, Sensei's own avatar). FNV-1a over the
// uid, stable across restarts and devices for the same uid; different
// uids spread 50/50 over the two. Returns null when the catalog has no
// guest avatars (the caller falls back to the starter m1).
function starterGuestAvatar(uid) {
  if (typeof uid !== 'string' || !uid || !GUEST_AVATAR_IDS.length) return null;
  let h = 0x811c9dc5;
  for (let i = 0; i < uid.length; i++) {
    h ^= uid.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return GUEST_AVATAR_IDS[h % GUEST_AVATAR_IDS.length];
}

// Kept name for the accounts.js call site: before 2026-11-08 this
// picked a deterministic random free animal; since then it picks a
// guest-default avatar (starterGuestAvatar above).
function starterAnimalAvatar(uid) {
  return starterGuestAvatar(uid);
}

function validAvatarId(id) {
  // An id is only usable when it exists AND is available: an
  // available:false asset (waiting for its shop debut) can neither
  // be worn (hello), owned, nor kept by the clamp.
  const a = typeof id === 'string' ? AVATARS.get(id) : undefined;
  return !!a && a.available !== false;
}
function validFrameId(id) {
  return typeof id === 'string' && FRAMES.has(id);
}

// Profile cards (Sensei 2026-12-27): banner artwork for the profile
// menu, sold in the shop as kind 'card' (Chibi Tidur pack, 2999).
const CARDS = new Map();
for (const c of (cardData && cardData.cards) || []) {
  if (c && typeof c.id === 'string' && typeof c.file === 'string') {
    CARDS.set(c.id, { id: c.id, file: 'assets/cards/' + c.file, tier: c.tier || 'standard', price: validPrice(c.price), salePrice: validPrice(c.salePrice), pack: typeof c.pack === 'string' ? c.pack : null, buyable: c.buyable !== false, passwordLocked: c.passwordLocked === true });
  }
}
function validCardId(id) {
  return typeof id === 'string' && CARDS.has(id);
}
function resolveCard(id) {
  const c = typeof id === 'string' ? CARDS.get(id) : undefined;
  if (!c) return null;
  const out = { id: c.id, file: c.file, tier: c.tier, price: c.price, buyable: c.buyable !== false, passwordLocked: c.passwordLocked === true };
  if (c.salePrice !== null && c.salePrice !== undefined) out.salePrice = c.salePrice;
  if (c.pack) out.pack = c.pack;
  return out;
}
function catalogEntry(kind, id) {
  if (typeof id !== 'string') return undefined;
  return kind === 'avatar' ? AVATARS.get(id)
    : kind === 'frame' ? FRAMES.get(id)
    : kind === 'card' ? CARDS.get(id) : undefined;
}

// Snapshot payload for one avatar id (null = no avatar). A shallow copy
// so callers can never mutate the catalog. The price rides along (public
// catalog data) so any server surface can quote it; purchases NEVER
// read a price from the client — see itemPrice below. Animal avatars
// carry emoji + bg (no file) so the client renders the emoji instead
// of an <img>. Frames carry scale + dy (v39 fit) so every client
// render hugs the avatar circle the same way.
function resolveAvatar(id) {
  const a = typeof id === 'string' ? AVATARS.get(id) : undefined;
  if (!a) return null;
  const out = { id: a.id, file: a.file, tier: a.tier, price: a.price, available: a.available, buyable: a.buyable !== false, passwordLocked: a.passwordLocked === true };
  if (a.salePrice !== null && a.salePrice !== undefined) out.salePrice = a.salePrice;
  if (a.pack) out.pack = a.pack;
  if (a.emoji) { out.emoji = a.emoji; out.bg = a.bg; }
  return out;
}
function resolveFrame(id) {
  const f = typeof id === 'string' ? FRAMES.get(id) : undefined;
  if (!f) return null;
  const out = { id: f.id, file: f.file, tier: f.tier, price: f.price, scale: f.scale, dy: f.dy, buyable: f.buyable !== false, passwordLocked: f.passwordLocked === true };
  if (f.salePrice !== null && f.salePrice !== undefined) out.salePrice = f.salePrice;
  if (f.pack) out.pack = f.pack;
  return out;
}

// Authoritative price (coin) for a catalog item, or null when the
// kind/id is unknown or the manifest price is invalid. The shop
// charges exactly this number; a client-sent price is ignored
// entirely (the buy_item validator does not even accept one).
// Animal avatars are free for everyone and NOT shop items, so their
// price is null here — buying one is rejected (never a free
// first-buy achievement).
function itemPrice(kind, id) {
  const entry = catalogEntry(kind, id);
  if (!entry || entry.price === null || entry.emoji || entry.available === false || entry.buyable === false) return null;
  // Free avatars (guest defaults) are NOT shop items — like the
  // animals, they can never be bought (a 0-coin "purchase" must not
  // trigger the first-buy achievement). Free frames keep price 0.
  if (kind === 'avatar' && entry.tier === 'free') return null;
  // Furr Pack (2026-11-08, Sensei): a valid salePrice strictly below
  // the list price is what the shop charges; otherwise the list price.
  if (entry.salePrice !== null && entry.salePrice !== undefined && entry.salePrice < entry.price) return entry.salePrice;
  return entry.price;
}

// True when the catalog entry exists but is never sold (buyable:false,
// e.g. Vivian f13 — released as an exclusive, gift-only). Distinct
// from an unknown id so the shop can refuse with an honest message
// instead of "item tidak dikenal".
function itemExclusive(kind, id) {
  const entry = catalogEntry(kind, id);
  return !!entry && entry.buyable === false;
}

// True when buying this item requires the password Sensei set
// (passwordLocked:true in the manifest — Rin f7, Noir m18). The flag is public
// catalog data; the password value/hash never leaves game/shop.js.
function itemPasswordLocked(kind, id) {
  const entry = catalogEntry(kind, id);
  return !!entry && entry.passwordLocked === true;
}

module.exports = { validAvatarId, validFrameId, validCardId, resolveAvatar, resolveFrame, resolveCard, itemPrice, itemExclusive, itemPasswordLocked, FREE_FRAME_IDS, isAnimalAvatar, ANIMAL_AVATAR_IDS, starterAnimalAvatar, GUEST_AVATAR_IDS, starterGuestAvatar };
