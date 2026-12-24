'use strict';
/**
 * tournaments.js — Turnamen v2 Fase 1 (Sensei 2026-11-25): pendaftaran +
 * pencatatan hasil + arsip.
 *
 * Fase 1 = Format C (satu game penentu, format 'single'): host membuat
 * turnamen, pemain mendaftar (slot penuh -> waitlist FIFO), host
 * menutup pendaftaran dan menekan "Mulai" -> server membuat SATU room
 * turnamen v1 dan menautkannya via room.tournamentId. Hasil game
 * dicatat otomatis di gerbang gameOverPayload (server.js) — satu
 * sumber kebenaran yang sama dengan pembayaran Coin/XP.
 *
 * Fase 2 (liga poin + check-in) builds on this model WITHOUT a
 * rewrite: check-in only adds fields to the registrant entries
 * (checkedIn / checkedInAt) and new statuses ('check-in' tournament
 * status, 'hadir' registrant status); rounds already support many
 * matches per round and many rounds.
 *
 * Storage (RTDB, server-only — the deny-all client rules still apply;
 * the inbox pattern: ONE map node + PATCH merge, never a parent read
 * from a child path — the stub store does not support that):
 *  - `tournaments/{id}` — the full record (read-whole -> mutate in
 *    memory -> write-whole, under the per-tournament mutex below).
 *  - `tournamentIndex` — ONE map id -> small entry, written via PATCH
 *    (lists + archive + boot-cancel read this node, never a scan of
 *    `tournaments/`).
 *  - `tournamentHistory/{uid}` — per-uid map, written via PATCH under
 *    rtdb.runLocked(uid), trimmed to the 20 newest.
 *
 * Privacy (SEC-02/SEC-06): uid NEVER leaves the server. Public views
 * (publicTournament, index entries, history) carry nicknames only.
 * The audit trail is stored on the record but never sent to clients
 * in Fase 1 (no UI for it).
 */
const crypto = require('crypto');
const accounts = require('./accounts');
const gameover = require('./gameover');

const TOURNAMENTS_PATH = 'tournaments';
const TOURNAMENT_INDEX_PATH = 'tournamentIndex';
const TOURNAMENT_HISTORY_PATH = 'tournamentHistory';
const ARCHIVE_CAP = 50; // Sensei: 50 turnamen terakhir
const HISTORY_CAP = 20; // riwayat per pemain: 20 terakhir
const LIST_LIMIT = 20; // explicit limit on every list (Sensei)
// Fase 1 = Format C (SATU game): kursi = batas yang mengikat.
// 16 kembali di Fase 2 dengan banyak heat.
const SLOT_OPTIONS = { chess: [2], ludo: [2, 4], uno: [2, 4, 8], truth: [2, 4, 8] };
const REGISTRATION_MINUTES = [30, 60, 180, 720, 1440];
const TOURNAMENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TOURNAMENT_STATUSES = ['pendaftaran', 'berjalan', 'selesai', 'dibatalkan'];
const REGISTRANT_STATUSES = ['terdaftar', 'waitlist', 'batal'];
const GAMES = ['chess', 'uno', 'ludo', 'truth'];

function isTournamentId(id) {
  return typeof id === 'string' && TOURNAMENT_ID_RE.test(id);
}

function genTournamentId() {
  return 't' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

function nowMsOf(now) {
  return typeof now === 'number' && Number.isFinite(now) ? Math.floor(now) : Date.now();
}

function numOr(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

// Per-tournament mutex (promise chain per id — the same discipline
// as rtdb.runLocked; a rejection never jams the chain). Every
// read-modify-write of one record runs inside it, so two concurrent
// registers / a register racing a start can never interleave.
const locks = new Map();
function runLockedTournament(id, fn) {
  const prev = locks.get(id) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(id, next);
  const cleanup = () => { if (locks.get(id) === next) locks.delete(id); };
  next.then(cleanup, cleanup);
  return next;
}

// Global create lock (one-tournament gate, Sensei 2026-11-25): the
// gate check + record write must be atomic, or two concurrent creates
// could both pass while the index still shows no open tournament.
let createChain = Promise.resolve();
function runLockedCreate(fn) {
  const next = createChain.then(fn, fn);
  createChain = next;
  return next;
}

// One-tournament gate (Sensei 2026-11-25, keputusan no. 11): only one
// tournament may run at a time. Reads the small index map, never a
// tournaments/ scan; terminal tournaments (selesai/dibatalkan) do not
// block. Boot-cancel already turns abandoned open tournaments
// terminal on restart, so the gate reopens on its own after a restart.
async function hasOpenTournament(rtdb) {
  return (await listOpen(rtdb)).length > 0;
}

function normalizeMode(game, mode) {
  if (game === 'uno' && ['normal', 'hard', 'chaos', 'hell'].includes(mode)) return mode;
  if (game === 'ludo' && (mode === 'normal' || mode === 'jahat')) return mode;
  return 'normal';
}

// ---- sanitize (defense in depth: only the server writes, but a
// corrupt record must never crash a read or forge a result) ----

function sanitizeRegistrants(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [uid, r] of Object.entries(raw)) {
    if (!accounts.isValidUid(uid)) continue;
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
    if (typeof r.nickname !== 'string' || !r.nickname) continue;
    if (!REGISTRANT_STATUSES.includes(r.status)) continue;
    out[uid] = {
      nickname: r.nickname,
      registeredAt: numOr(r.registeredAt, 0),
      status: r.status,
      ...(Number.isFinite(r.promotedAt) ? { promotedAt: r.promotedAt } : {}),
    };
  }
  return out;
}

function sanitizeResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Array.isArray(raw.placements)) return null;
  const placements = [];
  for (const p of raw.placements) {
    if (!p || typeof p !== 'object') continue;
    if (!accounts.isValidUid(p.uid)) continue;
    if (typeof p.nickname !== 'string' || !p.nickname) continue;
    if (!Number.isInteger(p.place) || p.place < 1) continue;
    placements.push({ uid: p.uid, nickname: p.nickname, place: p.place });
  }
  if (placements.length === 0) return null;
  return {
    placements,
    winnerUid: raw.winnerUid === null || accounts.isValidUid(raw.winnerUid) ? raw.winnerUid : null,
    winnerNickname: typeof raw.winnerNickname === 'string' ? raw.winnerNickname : null,
    durationMs: Number.isFinite(raw.durationMs) ? raw.durationMs : null,
    turns: Number.isInteger(raw.turns) ? raw.turns : null,
    reason: typeof raw.reason === 'string' ? raw.reason : null,
  };
}

function sanitizeMatch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Array.isArray(raw.players)) return null;
  for (const uid of raw.players) if (!accounts.isValidUid(uid)) return null;
  if (typeof raw.roomCode !== 'string' || !raw.roomCode) return null;
  if (!['berjalan', 'selesai', 'dibatalkan'].includes(raw.status)) return null;
  const result = raw.result === null || raw.result === undefined
    ? null : sanitizeResult(raw.result);
  if (raw.result !== null && raw.result !== undefined && !result) return null;
  return {
    players: [...raw.players],
    roomCode: raw.roomCode,
    status: raw.status,
    startedAt: Number.isFinite(raw.startedAt) ? raw.startedAt : null,
    finishedAt: Number.isFinite(raw.finishedAt) ? raw.finishedAt : null,
    result,
  };
}

function sanitizeRounds(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [no, round] of Object.entries(raw)) {
    if (!round || typeof round !== 'object' || !round.matches
      || typeof round.matches !== 'object') continue;
    const matches = {};
    for (const [mid, m] of Object.entries(round.matches)) {
      const sm = sanitizeMatch(m);
      if (sm) matches[mid] = sm;
    }
    out[no] = { matches };
  }
  return out;
}

function sanitizeStandings(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  for (const s of raw) {
    if (!s || typeof s !== 'object') continue;
    if (!accounts.isValidUid(s.uid)) continue;
    if (typeof s.nickname !== 'string' || !s.nickname) continue;
    if (!Number.isInteger(s.place) || s.place < 1) continue;
    out.push({ uid: s.uid, nickname: s.nickname, place: s.place });
  }
  return out;
}

function sanitizeAudit(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, a] of Object.entries(raw)) {
    if (!a || typeof a !== 'object' || Array.isArray(a)) continue;
    if (a.byUid !== null && !accounts.isValidUid(a.byUid)) continue;
    if (typeof a.action !== 'string' || !a.action) continue;
    out[id] = {
      byUid: a.byUid === null ? null : a.byUid,
      action: a.action,
      detail: typeof a.detail === 'string' ? a.detail : '',
      at: numOr(a.at, 0),
    };
  }
  return out;
}

function sanitizeTournament(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isTournamentId(raw.id)) return null;
  const m = raw.meta;
  if (!m || typeof m !== 'object') return null;
  if (typeof m.title !== 'string' || !m.title || m.title.length > 40) return null;
  if (!GAMES.includes(m.game)) return null;
  if (!TOURNAMENT_STATUSES.includes(m.status)) return null;
  if (!accounts.isValidUid(m.hostUid)) return null;
  if (typeof m.hostNickname !== 'string' || !m.hostNickname) return null;
  if (!SLOT_OPTIONS[m.game].includes(m.maxSlots)) return null;
  return {
    id: raw.id,
    meta: {
      title: m.title,
      game: m.game,
      mode: normalizeMode(m.game, m.mode),
      unlimited: m.unlimited === true,
      totalQuestions: Number.isInteger(m.totalQuestions) ? m.totalQuestions : null,
      explicitMode: m.explicitMode === true,
      format: 'single',
      hostUid: m.hostUid,
      hostNickname: m.hostNickname,
      status: m.status,
      maxSlots: m.maxSlots,
      createdAt: numOr(m.createdAt, 0),
      registrationClosesAt: Number.isFinite(m.registrationClosesAt)
        ? m.registrationClosesAt : null,
      registrationClosed: m.registrationClosed === true,
      startedAt: Number.isFinite(m.startedAt) ? m.startedAt : null,
      finishedAt: Number.isFinite(m.finishedAt) ? m.finishedAt : null,
      cancelledAt: Number.isFinite(m.cancelledAt) ? m.cancelledAt : null,
    },
    registrants: sanitizeRegistrants(raw.registrants),
    rounds: sanitizeRounds(raw.rounds),
    standings: sanitizeStandings(raw.standings),
    audit: sanitizeAudit(raw.audit),
  };
}

function sanitizeIndexEntry(id, raw) {
  if (!isTournamentId(id)) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.title !== 'string' || !raw.title) return null;
  if (!GAMES.includes(raw.game)) return null;
  if (!TOURNAMENT_STATUSES.includes(raw.status)) return null;
  if (typeof raw.hostNickname !== 'string' || !raw.hostNickname) return null;
  return {
    id,
    title: raw.title,
    game: raw.game,
    status: raw.status,
    hostNickname: raw.hostNickname,
    maxSlots: Number.isInteger(raw.maxSlots) ? raw.maxSlots : 0,
    registeredCount: Number.isInteger(raw.registeredCount) && raw.registeredCount >= 0
      ? raw.registeredCount : 0,
    registrationClosesAt: Number.isFinite(raw.registrationClosesAt)
      ? raw.registrationClosesAt : null,
    createdAt: numOr(raw.createdAt, 0),
    finishedAt: numOr(raw.finishedAt, 0),
    winnerNickname: typeof raw.winnerNickname === 'string' ? raw.winnerNickname : null,
  };
}

// ---- views (uid NEVER leaves the server) ----

function registeredCount(record) {
  return Object.values(record.registrants || {})
    .filter((r) => r.status === 'terdaftar').length;
}

function indexEntryFor(record) {
  const winners = (record.standings || []).filter((s) => s.place === 1);
  return {
    title: record.meta.title,
    game: record.meta.game,
    status: record.meta.status,
    hostNickname: record.meta.hostNickname,
    maxSlots: record.meta.maxSlots,
    registeredCount: registeredCount(record),
    registrationClosesAt: record.meta.registrationClosesAt,
    createdAt: record.meta.createdAt,
    finishedAt: record.meta.finishedAt,
    // A draw has two place-1 entries — no single winner to show.
    winnerNickname: record.meta.status === 'selesai' && winners.length === 1
      ? winners[0].nickname : null,
  };
}

// Full detail view: meta WITHOUT hostUid, registrants as a sorted
// nickname list, match results with nicknames only, standings with
// nicknames only. The audit trail is NEVER included (Fase 1: no UI).
function publicTournament(record) {
  if (!record) return null;
  const meta = { ...record.meta };
  delete meta.hostUid;
  const registrants = Object.values(record.registrants || {})
    .map((r) => ({ nickname: r.nickname, status: r.status, registeredAt: r.registeredAt }))
    .sort((a, b) => a.registeredAt - b.registeredAt);
  const rounds = {};
  for (const [no, round] of Object.entries(record.rounds || {})) {
    const matches = {};
    for (const [mid, m] of Object.entries((round && round.matches) || {})) {
      matches[mid] = {
        roomCode: m.roomCode,
        status: m.status,
        startedAt: m.startedAt,
        finishedAt: m.finishedAt,
        result: m.result ? {
          placements: (m.result.placements || [])
            .map((p) => ({ nickname: p.nickname, place: p.place })),
          winnerNickname: m.result.winnerNickname,
          durationMs: m.result.durationMs,
          turns: m.result.turns,
          reason: m.result.reason,
        } : null,
      };
    }
    rounds[no] = { matches };
  }
  return {
    id: record.id,
    meta,
    registrants,
    rounds,
    standings: (record.standings || []).map((s) => ({ nickname: s.nickname, place: s.place })),
  };
}

// ---- persistence ----

async function loadTournament(rtdb, id) {
  if (!isTournamentId(id)) return null;
  return sanitizeTournament(await rtdb.read(`${TOURNAMENTS_PATH}/${id}`));
}

// Whole-record write + index PATCH (the index is the cheap list
// source — it is refreshed on every record change).
async function persistRecord(rtdb, record) {
  await rtdb.write(`${TOURNAMENTS_PATH}/${record.id}`, record);
  await rtdb.patch(TOURNAMENT_INDEX_PATH, { [record.id]: indexEntryFor(record) });
}

function appendAudit(record, byUid, action, detail, nowMs) {
  if (!record.audit || typeof record.audit !== 'object') record.audit = {};
  const id = 'a' + nowMs.toString(36) + crypto.randomBytes(3).toString('hex');
  record.audit[id] = { byUid: byUid || null, action, detail: detail || '', at: nowMs };
}

// Archive cap (Sensei: 50 turnamen terakhir). Terminal entries past
// the cap lose their record + index entry; per-player history is a
// snapshot and is NEVER deleted. Reads the index map (stub-safe),
// never a scan of tournaments/.
async function enforceArchiveCap(rtdb) {
  const rawMap = await rtdb.read(TOURNAMENT_INDEX_PATH);
  if (!rawMap || typeof rawMap !== 'object') return 0;
  const terminal = [];
  for (const [id, raw] of Object.entries(rawMap)) {
    const e = sanitizeIndexEntry(id, raw);
    if (e && (e.status === 'selesai' || e.status === 'dibatalkan')) terminal.push(e);
  }
  if (terminal.length <= ARCHIVE_CAP) return 0;
  terminal.sort((a, b) => (a.finishedAt - b.finishedAt)
    || (a.createdAt - b.createdAt) || (a.id < b.id ? -1 : 1));
  const evict = terminal.slice(0, terminal.length - ARCHIVE_CAP);
  const updates = {};
  for (const e of evict) {
    await rtdb.remove(`${TOURNAMENTS_PATH}/${e.id}`);
    updates[e.id] = null;
  }
  await rtdb.patch(TOURNAMENT_INDEX_PATH, updates);
  return evict.length;
}

// ---- create ----

async function createTournament(rtdb, input, now) {
  const nowMs = nowMsOf(now);
  if (!input || !accounts.isValidUid(input.hostUid)) {
    return { ok: false, error: 'Akun tidak valid' };
  }
  if (!GAMES.includes(input.game)) return { ok: false, error: 'game tidak dikenal' };
  if (!SLOT_OPTIONS[input.game].includes(input.maxSlots)) {
    return { ok: false, error: 'jumlah slot tidak valid untuk game ini' };
  }
  if (input.registrationMinutes !== null && input.registrationMinutes !== undefined
    && !REGISTRATION_MINUTES.includes(input.registrationMinutes)) {
    return { ok: false, error: 'durasi pendaftaran tidak valid' };
  }
  // The title arrives HTML-escaped from the validator — re-check the
  // length only here, never escape twice.
  if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 40) {
    return { ok: false, error: 'judul tidak valid' };
  }
  if (typeof input.hostNickname !== 'string' || !input.hostNickname.trim()) {
    return { ok: false, error: 'nickname wasit tidak valid' };
  }
  return runLockedCreate(async () => {
    if (await hasOpenTournament(rtdb)) {
      return { ok: false, error: 'Masih ada turnamen yang berjalan — selesaikan dulu sebelum membuat turnamen baru' };
    }
    const id = genTournamentId();
    const record = {
      id,
      meta: {
        title: input.title.trim(),
        game: input.game,
        mode: normalizeMode(input.game, input.mode),
        unlimited: input.game === 'uno' && input.unlimited === true,
        totalQuestions: input.game === 'truth' && Number.isInteger(input.totalQuestions)
          ? input.totalQuestions : null,
        explicitMode: input.game === 'truth' && input.explicitMode === true,
        format: 'single',
        hostUid: input.hostUid,
        hostNickname: input.hostNickname.trim(),
        status: 'pendaftaran',
        maxSlots: input.maxSlots,
        createdAt: nowMs,
        registrationClosesAt: input.registrationMinutes
          ? nowMs + input.registrationMinutes * 60000 : null,
        registrationClosed: false,
        startedAt: null,
        finishedAt: null,
        cancelledAt: null,
      },
      registrants: {},
      rounds: {},
      standings: [],
      audit: {},
    };
    appendAudit(record, input.hostUid, 'buat', input.game, nowMs);
    await rtdb.write(`${TOURNAMENTS_PATH}/${id}`, record);
    await rtdb.patch(TOURNAMENT_INDEX_PATH, { [id]: indexEntryFor(record) });
    return { ok: true, record };
  });
}

// ---- registration ----

async function register(rtdb, tournamentId, uid, nickname, now) {
  const nowMs = nowMsOf(now);
  if (!isTournamentId(tournamentId)) return { ok: false, error: 'Turnamen tidak ditemukan' };
  if (!accounts.isValidUid(uid)) return { ok: false, error: 'Akun tidak valid' };
  const nick = typeof nickname === 'string' && nickname.trim() ? nickname.trim() : null;
  if (!nick) return { ok: false, error: 'Nickname tidak valid' };
  return runLockedTournament(tournamentId, async () => {
    const record = await loadTournament(rtdb, tournamentId);
    if (!record) return { ok: false, error: 'Turnamen tidak ditemukan' };
    if (record.meta.status !== 'pendaftaran') {
      return { ok: false, error: 'Turnamen ini tidak lagi membuka pendaftaran' };
    }
    if (record.meta.registrationClosed) {
      return { ok: false, error: 'Pendaftaran sudah ditutup' };
    }
    // Lazy deadline check (no server timer): only a register attempt
    // notices the deadline has passed.
    if (record.meta.registrationClosesAt && nowMs > record.meta.registrationClosesAt) {
      return { ok: false, error: 'Batas waktu pendaftaran sudah lewat' };
    }
    if (record.meta.hostUid === uid) {
      return { ok: false, error: 'Wasit tidak bisa mendaftar di turnamennya sendiri' };
    }
    const existing = record.registrants[uid];
    if (existing && (existing.status === 'terdaftar' || existing.status === 'waitlist')) {
      return { ok: false, error: 'Kamu sudah terdaftar di turnamen ini' };
    }
    // A full roster does NOT close registration — the next registrant
    // joins the waitlist; only the host's button or the deadline
    // closes it.
    const status = registeredCount(record) < record.meta.maxSlots ? 'terdaftar' : 'waitlist';
    record.registrants[uid] = { nickname: nick, registeredAt: nowMs, status };
    appendAudit(record, uid, 'daftar', status, nowMs);
    await persistRecord(rtdb, record);
    return { ok: true, status, record };
  });
}

function promoteNextWaitlist(record, nowMs) {
  const waitlist = Object.entries(record.registrants)
    .filter(([, r]) => r.status === 'waitlist')
    .sort((a, b) => (a[1].registeredAt - b[1].registeredAt) || (a[0] < b[0] ? -1 : 1));
  if (waitlist.length === 0) return null;
  const [uid, reg] = waitlist[0];
  record.registrants[uid] = { ...reg, status: 'terdaftar', promotedAt: nowMs };
  return uid;
}

async function cancelRegistration(rtdb, tournamentId, uid, now) {
  const nowMs = nowMsOf(now);
  if (!isTournamentId(tournamentId)) return { ok: false, error: 'Turnamen tidak ditemukan' };
  if (!accounts.isValidUid(uid)) return { ok: false, error: 'Akun tidak valid' };
  return runLockedTournament(tournamentId, async () => {
    const record = await loadTournament(rtdb, tournamentId);
    if (!record) return { ok: false, error: 'Turnamen tidak ditemukan' };
    if (record.meta.status !== 'pendaftaran') {
      return { ok: false, error: 'Turnamen sudah berjalan — pendaftaran tidak bisa dibatalkan' };
    }
    const existing = record.registrants[uid];
    if (!existing || (existing.status !== 'terdaftar' && existing.status !== 'waitlist')) {
      return { ok: false, error: 'Kamu tidak terdaftar di turnamen ini' };
    }
    let promotedUid = null;
    if (existing.status === 'waitlist') {
      delete record.registrants[uid];
    } else {
      record.registrants[uid] = { ...existing, status: 'batal' };
      promotedUid = promoteNextWaitlist(record, nowMs);
    }
    appendAudit(record, uid, 'batal_daftar', existing.status, nowMs);
    await persistRecord(rtdb, record);
    return { ok: true, promotedUid, record };
  });
}

async function closeRegistration(rtdb, tournamentId, uid, now) {
  const nowMs = nowMsOf(now);
  if (!isTournamentId(tournamentId)) return { ok: false, error: 'Turnamen tidak ditemukan' };
  if (!accounts.isValidUid(uid)) return { ok: false, error: 'Akun tidak valid' };
  return runLockedTournament(tournamentId, async () => {
    const record = await loadTournament(rtdb, tournamentId);
    if (!record) return { ok: false, error: 'Turnamen tidak ditemukan' };
    if (record.meta.hostUid !== uid) {
      return { ok: false, error: 'Hanya wasit yang bisa menutup pendaftaran' };
    }
    if (record.meta.status !== 'pendaftaran') {
      return { ok: false, error: 'Turnamen ini tidak lagi membuka pendaftaran' };
    }
    if (record.meta.registrationClosed) {
      return { ok: false, error: 'Pendaftaran sudah ditutup' };
    }
    record.meta.registrationClosed = true;
    appendAudit(record, uid, 'tutup_pendaftaran', '', nowMs);
    await persistRecord(rtdb, record);
    return { ok: true, record };
  });
}

// ---- start / cancel ----

// Pure pre-check, shared by the server handler (before it creates
// the room) and start() (re-checked under the mutex).
function validateStart(record, hostUid) {
  if (!record) return { ok: false, error: 'Turnamen tidak ditemukan' };
  if (record.meta.hostUid !== hostUid) {
    return { ok: false, error: 'Hanya wasit yang bisa memulai turnamen ini' };
  }
  if (record.meta.status !== 'pendaftaran') {
    return { ok: false, error: 'Turnamen ini sudah dimulai atau sudah selesai' };
  }
  if (registeredCount(record) < 2) {
    return { ok: false, error: 'Butuh minimal 2 peserta terdaftar untuk memulai' };
  }
  return { ok: true };
}

async function start(rtdb, tournamentId, hostUid, roomCode, now) {
  const nowMs = nowMsOf(now);
  if (!isTournamentId(tournamentId)) return { ok: false, error: 'Turnamen tidak ditemukan' };
  if (typeof roomCode !== 'string' || !roomCode) {
    return { ok: false, error: 'Kode room tidak valid' };
  }
  return runLockedTournament(tournamentId, async () => {
    const record = await loadTournament(rtdb, tournamentId);
    const check = validateStart(record, hostUid);
    if (!check.ok) return check;
    const players = Object.entries(record.registrants)
      .filter(([, r]) => r.status === 'terdaftar')
      .sort((a, b) => a[1].registeredAt - b[1].registeredAt)
      .map(([uid]) => uid);
    record.meta.status = 'berjalan';
    record.meta.startedAt = nowMs;
    // Starting locks the final roster — registration closes with it.
    record.meta.registrationClosed = true;
    record.rounds = {
      1: {
        matches: {
          m1: {
            players, roomCode, status: 'berjalan',
            startedAt: nowMs, finishedAt: null, result: null,
          },
        },
      },
    };
    appendAudit(record, hostUid, 'mulai', `room ${roomCode}`, nowMs);
    await persistRecord(rtdb, record);
    return { ok: true, record, matchId: 'm1' };
  });
}

function markCancelled(record, byUid, action, detail, nowMs) {
  record.meta.status = 'dibatalkan';
  // finishedAt is set on cancel too, so the archive cap sorts on one
  // field; cancelledAt keeps the distinction for the record itself.
  record.meta.finishedAt = nowMs;
  record.meta.cancelledAt = nowMs;
  for (const round of Object.values(record.rounds || {})) {
    for (const m of Object.values((round && round.matches) || {})) {
      if (m && m.status === 'berjalan') { m.status = 'dibatalkan'; m.finishedAt = nowMs; }
    }
  }
  appendAudit(record, byUid, action, detail, nowMs);
}

async function cancelTournament(rtdb, tournamentId, hostUid, now) {
  const nowMs = nowMsOf(now);
  if (!isTournamentId(tournamentId)) return { ok: false, error: 'Turnamen tidak ditemukan' };
  if (!accounts.isValidUid(hostUid)) return { ok: false, error: 'Akun tidak valid' };
  return runLockedTournament(tournamentId, async () => {
    const record = await loadTournament(rtdb, tournamentId);
    if (!record) return { ok: false, error: 'Turnamen tidak ditemukan' };
    if (record.meta.hostUid !== hostUid) {
      return { ok: false, error: 'Hanya wasit yang bisa membatalkan turnamen ini' };
    }
    if (record.meta.status !== 'pendaftaran' && record.meta.status !== 'berjalan') {
      return { ok: false, error: 'Turnamen sudah selesai atau sudah dibatalkan' };
    }
    markCancelled(record, hostUid, 'batalkan', '', nowMs);
    await persistRecord(rtdb, record);
    await enforceArchiveCap(rtdb);
    return { ok: true, record };
  });
}

// ---- match recording (the gameOverPayload hook) ----

// Display name exactly as server.js dispName computes it (a bot-held
// seat shows "<name> bot") — payload nicknames come from the same
// function, so the map must use the same rule to match.
function displayName(p) {
  if (!p) return null;
  return p.takenOver && !p.isAI ? `${p.nickname} bot` : p.nickname;
}

function nicknameToUid(room) {
  const map = new Map();
  for (const p of room.players || []) {
    if (p && p.uid) map.set(displayName(p), p.uid);
  }
  return map;
}

function chessPlacements(room, payload) {
  const seated = (room.players || []).filter((p) => p && p.uid);
  if (seated.length === 0) return null;
  const winnerNick = payload.winnerNickname || null;
  if (!winnerNick) {
    // Draw (no winnerColor in the payload): shared place 1, no winner.
    return {
      placements: seated.map((p) => ({ uid: p.uid, nickname: displayName(p), place: 1 })),
      drawn: true,
    };
  }
  let winnerUid = nicknameToUid(room).get(winnerNick) || null;
  if (!winnerUid && payload.result && payload.result.winnerColor) {
    // Fallback: seat mapping (winnerColor w = seat 0).
    const seat = payload.result.winnerColor === 'w' ? 0 : 1;
    const wp = seated.find((p) => p.seat === seat);
    winnerUid = wp ? wp.uid : null;
  }
  if (!winnerUid) return null;
  return {
    placements: seated.map((p) => ({
      uid: p.uid, nickname: displayName(p), place: p.uid === winnerUid ? 1 : 2,
    })),
    drawn: false,
  };
}

function placementsFromRanking(room, payload) {
  const byNick = nicknameToUid(room);
  const ranking = Array.isArray(payload.ranking) ? payload.ranking : [];
  const placements = [];
  for (const e of ranking) {
    if (!e || typeof e.nickname !== 'string') continue;
    const uid = byNick.get(e.nickname);
    if (!uid) continue;
    const place = Number.isInteger(e.rank) && e.rank >= 1 ? e.rank : placements.length + 1;
    placements.push({ uid, nickname: e.nickname, place });
  }
  return placements;
}

function placementsFromScores(room, payload) {
  const byNick = nicknameToUid(room);
  const byId = new Map((room.players || [])
    .filter((p) => p && p.uid).map((p) => [p.id, p.uid]));
  const scores = Array.isArray(payload.scores) ? [...payload.scores] : [];
  // Points desc; the sort is stable, so a tie keeps seat order.
  scores.sort((a, b) => (b.points || 0) - (a.points || 0));
  const placements = [];
  scores.forEach((s, i) => {
    if (!s || typeof s !== 'object') return;
    const uid = (s.playerId && byId.get(s.playerId)) || byNick.get(s.nickname);
    if (!uid || typeof s.nickname !== 'string') return;
    placements.push({ uid, nickname: s.nickname, place: i + 1 });
  });
  return placements;
}

// Placements from the game_over PAYLOAD (never from the engine):
// ranking for UNO/Ludo, scores sorted by points for Truth,
// winnerNickname for chess. Only players IN THE GAME are placed —
// a registrant who never played is not recorded. Returns
// { placements, drawn } or null when nothing mappable was found.
function derivePlacements(room, payload) {
  if (!room || !payload) return null;
  if (room.game === 'chess') return chessPlacements(room, payload);
  let placements = placementsFromRanking(room, payload);
  if (placements.length === 0) placements = placementsFromScores(room, payload);
  if (placements.length === 0) return null;
  placements.sort((a, b) => a.place - b.place);
  return { placements, drawn: false };
}

function findMatchByRoom(record, roomCode) {
  for (const round of Object.values(record.rounds || {})) {
    for (const m of Object.values((round && round.matches) || {})) {
      if (m && m.roomCode === roomCode) return m;
    }
  }
  return null;
}

// The archive keeps the nickname snapshot taken at registration — a
// later rename (or a room dedupe suffix) must not rewrite history.
function applySnapshotNicknames(record, placements) {
  for (const p of placements) {
    const reg = record.registrants && record.registrants[p.uid];
    if (reg && typeof reg.nickname === 'string' && reg.nickname) p.nickname = reg.nickname;
  }
}

async function writeHistory(rtdb, record, nowMs) {
  const fieldSize = record.standings.length;
  for (const s of record.standings) {
    const entry = {
      title: record.meta.title, game: record.meta.game,
      place: s.place, fieldSize, finishedAt: nowMs,
    };
    await rtdb.runLocked(s.uid, async () => {
      const path = `${TOURNAMENT_HISTORY_PATH}/${s.uid}`;
      const map = (await rtdb.read(path)) || {};
      const updates = { [record.id]: entry };
      const others = Object.entries(map)
        .filter(([k]) => k !== record.id)
        .map(([k, v]) => ({ id: k, at: v && Number.isFinite(v.finishedAt) ? v.finishedAt : 0 }));
      others.sort((a, b) => b.at - a.at);
      const keep = new Set(others.slice(0, HISTORY_CAP - 1).map((e) => e.id));
      for (const e of others) if (!keep.has(e.id)) updates[e.id] = null;
      await rtdb.patch(path, updates);
    });
  }
}

async function recordMatchResult(rtdb, room, payload, now) {
  const nowMs = nowMsOf(now);
  if (!room || !room.tournamentId) return { ok: false, skipped: true };
  if (!isTournamentId(room.tournamentId)) return { ok: false, skipped: true };
  return runLockedTournament(room.tournamentId, async () => {
    const record = await loadTournament(rtdb, room.tournamentId);
    if (!record || record.meta.status !== 'berjalan') return { ok: false, skipped: true };
    const match = findMatchByRoom(record, room.code);
    if (!match || match.result) return { ok: false, skipped: true };
    const derived = derivePlacements(room, payload);
    if (!derived || derived.placements.length === 0) return { ok: false, skipped: true };
    applySnapshotNicknames(record, derived.placements);
    const placements = [...derived.placements].sort((a, b) => a.place - b.place);
    const metrics = gameover.gameMetrics(room, nowMs);
    const winner = derived.drawn ? null : placements[0];
    match.result = {
      placements,
      winnerUid: winner ? winner.uid : null,
      winnerNickname: winner ? winner.nickname : null,
      durationMs: metrics.durationMs,
      turns: metrics.turns,
      reason: (payload.result && payload.result.reason) || null,
    };
    match.status = 'selesai';
    match.finishedAt = nowMs;
    record.standings = placements.map((p) => ({ uid: p.uid, nickname: p.nickname, place: p.place }));
    record.meta.status = 'selesai';
    record.meta.finishedAt = nowMs;
    appendAudit(record, null, 'selesai', winner ? `Juara: ${winner.nickname}` : 'Seri', nowMs);
    await persistRecord(rtdb, record);
    await writeHistory(rtdb, record, nowMs);
    await enforceArchiveCap(rtdb);
    return { ok: true, record };
  });
}

// ---- reads ----

async function isRegistered(rtdb, tournamentId, uid) {
  if (!isTournamentId(tournamentId) || !accounts.isValidUid(uid)) return false;
  const record = await loadTournament(rtdb, tournamentId);
  return !!record && !!record.registrants[uid] && record.registrants[uid].status === 'terdaftar';
}

async function listFromIndex(rtdb, statuses, sortKey) {
  const rawMap = await rtdb.read(TOURNAMENT_INDEX_PATH);
  const out = [];
  if (!rawMap || typeof rawMap !== 'object') return out;
  for (const [id, raw] of Object.entries(rawMap)) {
    const e = sanitizeIndexEntry(id, raw);
    if (e && statuses.includes(e.status)) out.push(e);
  }
  out.sort((a, b) => (b[sortKey] - a[sortKey]) || (a.id < b.id ? -1 : 1));
  return out.slice(0, LIST_LIMIT);
}

async function listOpen(rtdb) {
  return listFromIndex(rtdb, ['pendaftaran', 'berjalan'], 'createdAt');
}

async function listArchive(rtdb) {
  return listFromIndex(rtdb, ['selesai', 'dibatalkan'], 'finishedAt');
}

async function getMyHistory(rtdb, uid) {
  if (!accounts.isValidUid(uid)) return [];
  const rawMap = await rtdb.read(`${TOURNAMENT_HISTORY_PATH}/${uid}`);
  if (!rawMap || typeof rawMap !== 'object') return [];
  const out = [];
  for (const [tid, raw] of Object.entries(rawMap)) {
    if (!raw || typeof raw !== 'object') continue;
    if (typeof raw.title !== 'string' || !GAMES.includes(raw.game)) continue;
    if (!Number.isInteger(raw.place) || raw.place < 1) continue;
    out.push({
      tournamentId: tid,
      title: raw.title,
      game: raw.game,
      place: raw.place,
      fieldSize: Number.isInteger(raw.fieldSize) ? raw.fieldSize : null,
      finishedAt: Number.isFinite(raw.finishedAt) ? raw.finishedAt : 0,
    });
  }
  out.sort((a, b) => (b.finishedAt - a.finishedAt) || (a.tournamentId < b.tournamentId ? -1 : 1));
  return out.slice(0, LIST_LIMIT);
}

// ---- boot: restart abandons open tournaments (Sensei, Keputusan 9a).
// Rooms live in memory and are gone; recorded results stay in the
// archive. Reads the index map (stub-safe), never a tournaments/ scan.
async function cancelAbandonedOnBoot(rtdb) {
  const nowMs = Date.now();
  const rawMap = await rtdb.read(TOURNAMENT_INDEX_PATH);
  if (!rawMap || typeof rawMap !== 'object') return 0;
  let cancelled = 0;
  for (const [id, raw] of Object.entries(rawMap)) {
    const entry = sanitizeIndexEntry(id, raw);
    if (!entry || (entry.status !== 'pendaftaran' && entry.status !== 'berjalan')) continue;
    const done = await runLockedTournament(id, async () => {
      const record = await loadTournament(rtdb, id);
      if (!record || (record.meta.status !== 'pendaftaran' && record.meta.status !== 'berjalan')) {
        return false;
      }
      markCancelled(record, null, 'batal_otomatis', 'Server restart', nowMs);
      await persistRecord(rtdb, record);
      return true;
    });
    if (done) cancelled += 1;
  }
  if (cancelled > 0) await enforceArchiveCap(rtdb);
  return cancelled;
}

module.exports = {
  TOURNAMENTS_PATH,
  TOURNAMENT_INDEX_PATH,
  TOURNAMENT_HISTORY_PATH,
  ARCHIVE_CAP,
  HISTORY_CAP,
  LIST_LIMIT,
  SLOT_OPTIONS,
  REGISTRATION_MINUTES,
  isTournamentId,
  sanitizeTournament,
  sanitizeIndexEntry,
  publicTournament,
  indexEntryFor,
  registeredCount,
  loadTournament,
  createTournament,
  register,
  cancelRegistration,
  closeRegistration,
  validateStart,
  start,
  cancelTournament,
  derivePlacements,
  recordMatchResult,
  isRegistered,
  listOpen,
  listArchive,
  getMyHistory,
  enforceArchiveCap,
  cancelAbandonedOnBoot,
};
