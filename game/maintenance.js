'use strict';
/**
 * maintenance.js — server maintenance mode (2026-11-07, Sensei).
 *
 * Before a production deploy ("gas"), the main server must stop
 * accepting players while staging/testing runs on it. The scheme:
 *  - a maintenance flag lives in RTDB (node `maintenance`), so the
 *    state SURVIVES a restart — a restart must never silently
 *    reopen the server;
 *  - the admin toggles it (or schedules it) from the hidden cPanel
 *    (POST /admin/maintenance); the schedule fires on a server tick;
 *  - a whitelist of test accounts may still enter while maintenance
 *    is active; everyone else is refused at hello/rejoin and cut off
 *    by the cutoff (server.js maintenanceCutoff);
 *  - the public view (GET /maintenance + the welcome payload) never
 *    carries the whitelist.
 *
 * Storage (RTDB, server-only — the deny-all client rules still apply):
 *  - `maintenance` — ONE small node, whole-node write on admin save
 *    (only the admin writes it, so a whole-node write is fine).
 *
 * The announcement is admin text rendered by the client: it is
 * HTML-escaped on the admin write path (validateAdminMaintenance,
 * same rule as inbox titles) and never re-escaped on the load path
 * (sanitizeMaintenance), so a stored value survives round-trips
 * without double-escaping.
 */
const { isValidUid } = require('./accounts');
const { escapeHtml } = require('./validate');

const MAINTENANCE_PATH = 'maintenance';
const DEFAULT_ANNOUNCEMENT = 'server will be maintenance';
const MAX_ANNOUNCEMENT_LEN = 200;
const MAX_WHITELIST = 50;

function defaultMaintenance() {
  return {
    enabled: false,
    scheduledAt: null,
    estimatedReturnAt: null,
    announcement: DEFAULT_ANNOUNCEMENT,
    whitelist: [],
  };
}

// A stored ms timestamp: a finite number > 0, floored; anything else
// (a string, a negative, NaN, a past schedule the timer has not
// flipped yet) is kept only when it is a usable future/past stamp —
// otherwise null. A past scheduledAt is NOT dropped: isActive treats
// it as active until the tick persists enabled=true.
function cleanMs(v) {
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : null;
}

// Normalise a stored whitelist: valid uids only, deduplicated,
// capped at 50. Corrupt entries are dropped, never a crash.
function cleanWhitelist(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  const seen = new Set();
  for (const uid of raw) {
    if (!isValidUid(uid) || seen.has(uid)) continue;
    seen.add(uid);
    out.push(uid);
    if (out.length >= MAX_WHITELIST) break;
  }
  return out;
}

// Normalise a stored state. Corrupt/missing data falls back to the
// default (never a crash, never a half-valid state that could lock
// the admin out or silently open the server).
function sanitizeMaintenance(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultMaintenance();
  return {
    enabled: raw.enabled === true,
    scheduledAt: cleanMs(raw.scheduledAt),
    estimatedReturnAt: cleanMs(raw.estimatedReturnAt),
    announcement: typeof raw.announcement === 'string' && raw.announcement.trim()
      ? raw.announcement.trim().slice(0, MAX_ANNOUNCEMENT_LEN)
      : DEFAULT_ANNOUNCEMENT,
    whitelist: cleanWhitelist(raw.whitelist),
  };
}

// Active now: explicitly enabled, or a schedule whose time has come.
function isActive(state, now) {
  if (!state || typeof state !== 'object') return false;
  const t = now instanceof Date ? now.getTime() : (now || Date.now());
  return state.enabled === true
    || (state.scheduledAt !== null && state.scheduledAt !== undefined && t >= state.scheduledAt);
}

// A uid may enter during maintenance only when it is on the list.
// Guests (uid null) are never whitelisted.
function isWhitelisted(state, uid) {
  if (!state || typeof uid !== 'string') return false;
  return Array.isArray(state.whitelist) && state.whitelist.includes(uid);
}

// The public view: everything the client needs for its maintenance
// screen and marquee — the whitelist NEVER leaves the server.
function publicMaintenance(state, now) {
  const s = sanitizeMaintenance(state);
  return {
    enabled: isActive(s, now),
    scheduledAt: s.scheduledAt,
    estimatedReturnAt: s.estimatedReturnAt,
    announcement: s.announcement,
  };
}

// Parse one admin-supplied timestamp: an ms number, an ISO string,
// or null (clear). A supplied value must be in the future.
function parseFutureTime(v, nowMs) {
  if (v === null) return { ok: true, value: null };
  const t = typeof v === 'number' ? v : Date.parse(v);
  if (!Number.isFinite(t) || t <= nowMs) return { ok: false };
  return { ok: true, value: Math.floor(t) };
}

// Validate an admin partial update. Only the fields present in the
// payload are returned (merge is the caller's job); an absent field
// is left untouched. Errors are Bahasa Indonesia, one field at a time.
function validateAdminMaintenance(body, now) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Data maintenance tidak valid' };
  }
  const nowMs = now instanceof Date ? now.getTime() : (now || Date.now());
  const data = {};
  if ('enabled' in body) {
    if (typeof body.enabled !== 'boolean') {
      return { ok: false, error: 'enabled harus true atau false' };
    }
    data.enabled = body.enabled;
  }
  for (const key of ['scheduledAt', 'estimatedReturnAt']) {
    if (!(key in body)) continue;
    const parsed = parseFutureTime(body[key], nowMs);
    if (!parsed.ok) {
      return { ok: false, error: `${key} harus di masa depan atau null` };
    }
    data[key] = parsed.value;
  }
  if ('announcement' in body) {
    const a = body.announcement;
    if (a === null || (typeof a === 'string' && !a.trim())) {
      // Empty / null resets to the default announcement.
      data.announcement = DEFAULT_ANNOUNCEMENT;
    } else if (typeof a !== 'string' || a.trim().length > MAX_ANNOUNCEMENT_LEN) {
      return { ok: false, error: `Pengumuman harus 1-${MAX_ANNOUNCEMENT_LEN} karakter` };
    } else {
      data.announcement = escapeHtml(a.trim());
    }
  }
  if ('whitelist' in body) {
    const w = body.whitelist;
    if (!Array.isArray(w)) {
      return { ok: false, error: 'Whitelist harus berupa daftar akun' };
    }
    if (w.length > MAX_WHITELIST) {
      return { ok: false, error: `Whitelist maksimal ${MAX_WHITELIST} akun` };
    }
    const clean = [];
    const seen = new Set();
    for (const uid of w) {
      if (!isValidUid(uid)) {
        return { ok: false, error: 'Whitelist berisi akun tidak valid' };
      }
      if (seen.has(uid)) continue;
      seen.add(uid);
      clean.push(uid);
    }
    data.whitelist = clean;
  }
  return { ok: true, data };
}

// Read the current state (missing/corrupt -> default).
async function loadMaintenance(rtdb) {
  const raw = await rtdb.read(MAINTENANCE_PATH);
  return sanitizeMaintenance(raw);
}

// Persist a state (sanitized first; whole-node write — the node is
// tiny and only the admin writes it).
async function saveMaintenance(rtdb, state) {
  const clean = sanitizeMaintenance(state);
  await rtdb.write(MAINTENANCE_PATH, clean);
  return clean;
}

module.exports = {
  MAINTENANCE_PATH,
  DEFAULT_ANNOUNCEMENT,
  MAX_ANNOUNCEMENT_LEN,
  MAX_WHITELIST,
  defaultMaintenance,
  sanitizeMaintenance,
  isActive,
  isWhitelisted,
  publicMaintenance,
  validateAdminMaintenance,
  loadMaintenance,
  saveMaintenance,
};
