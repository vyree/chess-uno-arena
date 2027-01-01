'use strict';
/**
 * Chess + UNO Arena — server.
 * HTTP static + WebSocket. Otoritatif: semua aturan divalidasi di sini.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const chess = require('./game/chess');
const ludo = require('./game/ludo');
const rocket = require('./game/rocket');
const tower = require('./game/tower');
const cards = require('./game/cards');
const uno = require('./game/uno');
const truth = require('./game/truth');
const questions = require('./game/questions');
const bot = require('./game/bot');
const chessbot = require('./game/chessbot');
const personachat = require('./game/personachat');
const { createVerifier } = require('./game/auth');
// 2026-11-07 (Sensei, Fase 1): server-side RTDB + accounts. The server
// is the ONLY writer of account data (service account, bypasses the
// deny-all client rules). Login wajib (Opsi A, 2026-11-19): every
// human player has an account.
const { createRtdbFromEnv } = require('./game/rtdb');
const accounts = require('./game/accounts');
// 2026-11-07 (Sensei, Fase 2): server-side coin/XP/stats awards at
// game over — the single gate is gameOverPayload below.
const gameover = require('./game/gameover');
const daily = require('./game/daily');
// 2026-11-07 (Sensei, Fase 4): atomic shop purchases — the client
// sends only { kind, id }; the server charges the manifest price.
const shop = require('./game/shop');
// 2026-11-07 (Sensei, Fase 5): free daily spin + weekly leaderboard.
// The spin prize is drawn server-side; the ranking is aggregated
// server-side from RTDB — the client sends no numbers for either.
const spin = require('./game/spin');
const leaderboard = require('./game/leaderboard');
// 2026-11-07 (Sensei, Fase 6): name colors + titles — allowlist ids
// only, gated by level / achievements, stored in the account profile.
const skins = require('./game/skins');
// 2026-11-07 (Sensei): inbox — developer broadcasts + free gifts.
// Messages live in RTDB (game/inbox.js); the client only ever reads
// them over WS, never from RTDB directly.
const inbox = require('./game/inbox');
// 2026-11-25 (Sensei, Turnamen v2 Fase 1): pendaftaran + pencatatan
// hasil + arsip. Records live in RTDB (game/tournaments.js); the
// client only ever reads them over WS, never from RTDB directly.
const tournaments = require('./game/tournaments');
// 2026-11-07 (Sensei): maintenance mode — flag + schedule + test
// whitelist in RTDB (game/maintenance.js). The admin toggles it from
// the hidden cPanel, the schedule fires on a server tick, and the
// hello/rejoin gate + cutoff keep players out while it is active.
const maintenance = require('./game/maintenance');
const { RoomManager, MAX_PLAYERS, SEATS } = require('./game/rooms');
const { validateMessage, ARONA_STICKER_IDS } = require('./game/validate');
// Voice chat (Sensei 2026-11-19, staging trial): WebRTC signaling
// helpers — the server only relays offer/answer/ICE between seated
// players of the same room. See game/voice.js for the feature flag.
const voice = require('./game/voice');
// 2026-11-07 (Sensei): avatar + frame cosmetics — id resolution for
// snapshots (unknown ids -> null, never a crash).
const { resolveAvatar, resolveFrame } = require('./game/cosmetics');
// 2026-11-06 (Sensei, Fase 1): structured game-event log — JSON lines
// to stdout + a per-room ring buffer served by GET /debug/logs.
const { createLogger } = require('./game/logger');
const logger = createLogger();
// Debug endpoint key: when DEBUG_KEY is set, /debug/logs needs
// ?key=<same value>. Unset = open (staging default); set it on
// production if the endpoint ever ships there.
const DEBUG_KEY = process.env.DEBUG_KEY || null;
// 2026-11-07 (Sensei): admin inbox token — the developer sends inbox
// messages (broadcasts + gifts) through POST /admin/inbox. The token
// lives in the ADMIN_TOKEN env var (Fly secret, staging); unset =
// the endpoint answers 403 and never accepts anything. The token is
// never logged and never sent to a browser.
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || null;
// 2026-12-11 (Sensei): lucky UNO draw — the verified Google account
// with this email always draws a good card (wild4 > wild > draw2 >
// skip > reverse > playable). Only the single-card draw is rigged;
// penalty piles (+2/+4) stay normal. Resolved to a seat at session
// start (seats are reshuffled every session), so the engine only
// ever sees a seat index, never an email.
const LUCKY_UNO_EMAIL = 'feiraalchemy@gmail.com';
// 2026-11-07 (Sensei): maintenance mode — the schedule tick interval.
// Env override exists only so tests can run fast.
const MAINTENANCE_TICK_MS = parseInt(process.env.MAINTENANCE_TICK_MS, 10) || 15 * 1000;
// 2026-11-07 (Sensei): the hidden cPanel path. The URL alone is NOT
// the defence — the ADMIN_TOKEN (a 256-bit secret, lockout-guarded)
// is; even if a scanner finds this path, without the token nothing
// opens (see SECURITY.md §1). Never link this path from any public
// page, and never write it in the public client.
const ADMIN_HIDDEN_PATH = '/panel-IcpKhY-97310iF98Q9BHqdVG';
// 2026-11-08 (Sensei): canonical production domain — a browser visit
// to the Fly host is redirected (301, permanent) to noirarchive.cyou.
// Only plain browser navigation (GET/HEAD) to the Fly host is
// redirected. WebSocket upgrades never reach the HTTP handler (the
// `ws` server owns the upgrade event), and the server endpoints
// (/healthz, /maintenance, /admin/*, /debug/logs, the hidden cPanel
// path) plus static subresources (/assets/*) are never redirected,
// so health checks, admin, API traffic and same-origin manifest
// fetches keep working on the Fly host. Other hosts (staging,
// localhost) are untouched.
const PROD_FLY_HOST = 'ayo-nge.fly.dev';
const CANONICAL_DOMAIN = 'https://noirarchive.cyou';

function requestHost(req) {
  // Fly terminates TLS and forwards the original host; prefer
  // X-Forwarded-Host when the proxy sets it, else the Host header.
  const forwarded = (req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const host = forwarded || req.headers.host || '';
  return host.split(':')[0].trim().toLowerCase();
}

function isServerEndpoint(pathname) {
  return pathname === '/healthz'
    || pathname === '/maintenance'
    || pathname === '/debug/logs'
    || pathname === ADMIN_HIDDEN_PATH
    || pathname.startsWith('/admin/');
}

function maybeRedirectToCanonical(req, res, url) {
  if (requestHost(req) !== PROD_FLY_HOST) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  // Defensive: a WebSocket upgrade must never be redirected.
  if ((req.headers.upgrade || '').toLowerCase() === 'websocket') return false;
  if (isServerEndpoint(url.pathname)) return false;
  // 2026-11-08 (Sensei): static subresources under /assets/ are never
  // redirected — the cPanel (served on the Fly host) fetches the
  // avatar/frame manifests same-origin; a 301 to noirarchive.cyou is
  // cross-origin and the browser blocks the response (CORS: Firebase
  // sends no Access-Control-Allow-Origin), so the gift dropdowns stay
  // empty. Page navigation (GET / etc.) still redirects.
  if (url.pathname.startsWith('/assets/')) return false;
  res.writeHead(301, { Location: CANONICAL_DOMAIN + url.pathname + url.search });
  res.end();
  return true;
}
// 2026-11-06 (Sensei, P2): Arona AI — shared secret between the game
// server and the agent process (ai/agent.js). Unset = no AI can connect
// (a hello carrying aiToken is refused); the secret is never logged
// and never sent to a browser.
const AI_TOKEN = process.env.AI_TOKEN || null;

const PORT = parseInt(process.env.PORT, 10) || 3000;
// Auth (Fase 1, 2026-11-07; login WAJIB Opsi A, Sensei 2026-11-19):
// the verifier is active whenever FIREBASE_PROJECT_ID is set, and
// verifier-on now MEANS auth-required: a human hello without a valid
// ID token is refused (see verifyRequiredToken). The Arona AI agent
// proves its own shared secret instead and is exempt.
// Without the env var there is nothing to verify against, so the
// server runs guest-only (local dev / the test suite) and refuses
// any token instead of trusting it blindly — staging + production
// always set the env var, so the gate is always on there.
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || null;
// TEST-ONLY seam (never set in staging/production): TEST_AUTH_PUBKEY
// is a PEM public key. When present, the verifier trusts tokens
// signed by the matching test keypair instead of fetching Google's
// certs — the RS256 signature + iss/aud/exp checks still run, only
// the trust root changes, so a forged or expired token is still
// rejected. This exists so WS tests can log in with a verified uid
// (game/auth.js was designed for injectable certs for exactly this);
// without the env var the behaviour is byte-identical to before.
const tokenVerifier = FIREBASE_PROJECT_ID ? createVerifier(FIREBASE_PROJECT_ID,
  process.env.TEST_AUTH_PUBKEY
    ? { fetchCerts: async () => ({ certs: { testkid: process.env.TEST_AUTH_PUBKEY }, maxAge: 3600 }) }
    : undefined) : null;
if (!tokenVerifier) {
  console.warn('[auth] verifikasi token MATI (tanpa FIREBASE_PROJECT_ID) — mode tamu saja (dev/tes; JANGAN dipakai di staging/produksi)');
}
// RTDB client (Fase 1): live with the service account key, stub
// (in-memory) without it. Stub mode is loudly labelled, never silent.
const rtdb = createRtdbFromEnv(process.env);
if (rtdb.mode === 'stub') {
  console.warn('[rtdb] mode STUB (tanpa service account) — data akun hanya di memori, hilang saat restart');
} else {
  console.warn('[rtdb] mode LIVE — akun tersimpan di RTDB project ' + rtdb.projectId);
}
const TURN_TIMEOUT_MS = 60 * 1000;
// Chess per-turn limit (Sensei 2026-12-27): 3 minutes per move;
// UNO/Ludo keep the 60s turn timer above.
const CHESS_TURN_TIMEOUT_MS = 3 * 60 * 1000;
function turnTimeoutMs(room) {
  return room && room.game === 'chess' ? CHESS_TURN_TIMEOUT_MS : TURN_TIMEOUT_MS;
}
// Tournament pause cap (Sensei 2026-11-21, keputusan no. 1): a
// referee pause lasts at most 5 minutes, then the game auto-resumes.
// The env override exists only so tests can use a short cap.
const PAUSE_MAX_MS = parseInt(process.env.PAUSE_MAX_MS, 10) || 5 * 60 * 1000;
// Truth timing follows the engine contract (game/truth.js). The env
// overrides exist only so the WS simulation can run fast; production
// always uses the spec defaults.
const TRUTH_TIMING = {
  spin: parseInt(process.env.TRUTH_SPIN_MS, 10) || truth.SPIN_MS,
  askWindow: parseInt(process.env.TRUTH_ASK_WINDOW_MS, 10) || truth.ASK_WINDOW_MS,
  askSubmit: parseInt(process.env.TRUTH_ASK_SUBMIT_MS, 10) || truth.ASK_SUBMIT_MS,
  answer: parseInt(process.env.TRUTH_ANSWER_MS, 10) || truth.ANSWER_MS,
  react: parseInt(process.env.TRUTH_REACT_MS, 10) || truth.REACT_MS,
};
// UNO bot "thinking" pause (Misi 8, Sensei): a human-like random
// 5-10 s so bot turns feel natural instead of instant; the client
// labels the wait "is thinking". UNO_BOT_THINK_MS (env) pins the
// pause for tests/simulations.
function unoBotThinkMs() {
  const fixed = parseInt(process.env.UNO_BOT_THINK_MS || '', 10);
  if (Number.isFinite(fixed) && fixed >= 0) return fixed;
  return 5000 + Math.round(Math.random() * 5000);
}
const RECONNECT_GRACE_MS = parseInt(process.env.RECONNECT_GRACE_MS, 10) || 60 * 1000;
// Misi 4C (Sensei): a seat whose human has been gone this long is taken
// over by a bot until the human returns or the game ends. The env
// override exists only so tests can run fast.
const TAKEOVER_MS = parseInt(process.env.BOT_TAKEOVER_MS, 10) || 18 * 1000;
// Ludo multiplayer AFK (Sensei 2026-11-05): 30s tanpa aksi saat giliran
// -> bot mengambil alih; player bisa reclaim via 'ludo_reclaim'.
// Env override exists only so tests can run fast.
const LUDO_AFK_MS = parseInt(process.env.LUDO_AFK_MS, 10) || 30 * 1000;
// Rocket & Black Holes AFK (Sensei 2026-12-27): same 30s multiplayer
// takeover as Ludo, reclaim via 'rocket_reclaim'. Env override for tests.
const ROCKET_AFK_MS = parseInt(process.env.ROCKET_AFK_MS, 10) || 30 * 1000;
// Rocket Next gate (Sensei 2026-12-28): after a turn passes, the next
// player's 60s timer / bot think / AFK clock do NOT start until the
// required client(s) ack 'rocket_next' (their Next button, pressed or
// auto after 4s once their animation finished). This cap is only an
// anti-stall fallback for a client that never acks (hidden tab, old
// client, disconnect): it must exceed worst-case animation (~7.5s)
// plus the 4s Next window, so a healthy client always acks first.
// Env override exists only so tests can run fast.
const ROCKET_NEXT_GATE_MS = parseInt(process.env.ROCKET_NEXT_GATE_MS, 10) || 12 * 1000;
// All-bot grace (Sensei 2026-11-11): when the last organic player
// leaves, the game waits this long before the 15s draw timer arms
// (total 75s). Same length as the reconnect grace (one grace for
// every way of losing the last human). Env override exists only so
// tests can run fast, like ALL_BOT_END_MS.
const ALL_BOT_GRACE_MS = parseInt(process.env.ALL_BOT_GRACE_MS, 10) || RECONNECT_GRACE_MS;
// All-bot auto-end (Sensei 2026-11-06): a multiplayer session with no
// organic player left ends as a draw within this window and the room is
// emptied. Env override exists only so tests can run fast.
const ALL_BOT_END_MS = parseInt(process.env.ALL_BOT_END_MS, 10) || 15 * 1000;
// 2026-11-06 (Sensei): Ngintip — at most 10 spectators per room. The cap
// itself is never shown to anyone; a full room only reports FULL.
const MAX_SPECTATORS = Number(process.env.MAX_SPECTATORS) || 10;
// Opsi B (Sensei 2026-11-05): dealer countdown — semua Ready, game
// start setelah jeda ini. Env override exists only for tests.
const COUNTDOWN_MS = parseInt(process.env.COUNTDOWN_MS, 10) || 5 * 1000;
// Opsi B: leader takeover request auto-accepts if the leader does not
// answer within this long. Env override exists only for tests.
const LEADER_TAKEOVER_MS = parseInt(process.env.LEADER_TAKEOVER_MS, 10) || 30 * 1000;
// Idle-room auto-kick (Sensei 2026-11-06): a lobby with no activity at
// all for this long is emptied — every member still stuck there is
// kicked, but the room itself stays a visible, joinable lobby (and the
// leader-takeover flow is untouched). Any room action (join, leave,
// color, ready, level, chat, ...) resets the timer; heartbeat pings
// and client_log telemetry do NOT. A room with a live voice mic is
// held, not kicked (Sensei 2026-11-19 — see kickIdleRoom). Env
// override exists only so tests can run fast.
const ROOM_IDLE_MS = parseInt(process.env.ROOM_IDLE_MS, 10) || 60 * 1000;
// Tournament host-gone (Sensei 2026-11-22): after the referee's
// reconnect grace expires, the room waits this long for the host to
// come back (rejoin / ref_join) before the abandoned room is
// destroyed. Total host absence before destroy: grace + this value
// (60s + 5 min in production). Env override exists only so tests
// can run fast.
const TOURNAMENT_HOST_GONE_MS = parseInt(process.env.TOURNAMENT_HOST_GONE_MS, 10) || 5 * 60 * 1000;
const MSG_PER_SEC = 20;

const rooms = new RoomManager();
rooms.provisionPool(); // Opsi B: 4 named rooms per game, owned by the dealer
const players = new Map(); // playerId -> {id, nickname, socket, roomCode, seat, connected, active, avatar, frame}

// Single session (profile sync, Tahap D, 2026-11-07): one verified
// uid may hold only ONE device session. uid -> { sessionId, playerId,
// socket }. Guests (no uid) and Arona AI (isAI) never enter this map
// and are never kicked. In-memory only — a restart drops all sessions,
// exactly like rooms. A second tab on the SAME device shares the
// device sessionId, so it rebinds instead of kicking (only the most
// recently registered socket per uid is tracked).
// Audit hash (Cacat 1 Fix 1, 2026-11-07, Sensei): a 12-hex SHA-256
// prefix identifies a uid/sessionId in the log WITHOUT exposing the
// raw value (SEC-02/SEC-06). Two equal values hash equal, so a
// hello's sessionHash can be matched against a session_replaced
// entry to prove where the second hello came from.
const sidHash = (s) => (s ? crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 12) : null);
const sessions = new Map();
function registerSession(player, sessionId) {
  if (!player.uid || player.isAI || !sessionId) return;
  const prev = sessions.get(player.uid);
  if (prev && prev.socket !== player.socket && prev.sessionId !== sessionId
    && prev.socket && prev.socket.readyState === 1) {
    // A different device just logged in with this uid: the old
    // device is told why, then its socket is closed. Room cleanup
    // runs through the normal 'close' path (handleDisconnect) —
    // the kicked player is treated as an ordinary disconnect, with
    // no new game logic (bot takeover / draw / destroy as usual).
    // Audit (Cacat 1 Fix 1, 2026-11-07, Sensei): log the kick with
    // HASHED ids only, so the next false-kick report can be traced
    // from flyctl logs without exposing any raw uid/sessionId.
    logger.log(null, 'session_replaced', {
      uidHash: sidHash(player.uid),
      prevSessionHash: sidHash(prev.sessionId),
      newSessionHash: sidHash(sessionId),
      prevSocketOpen: prev.socket && prev.socket.readyState === 1,
    });
    send(prev.socket, { type: 'session_replaced' });
    try { prev.socket.close(); } catch { /* already gone */ }
  }
  sessions.set(player.uid, { sessionId, playerId: player.id, socket: player.socket });
}
function forgetSession(socket) {
  for (const [uid, s] of sessions) {
    if (s.socket === socket) sessions.delete(uid);
  }
}

// 2026-11-06 (Sensei): Arona invite daily limit — 30 successful invites
// per day (WIB calendar date), server-wide. In-memory only: a server
// restart resets the counter (rooms die on restart too, so this matches
// the server's existing durability). Env override exists only so tests
// can use a small limit; production always uses 30.
const AI_DAILY_INVITE_LIMIT = parseInt(process.env.AI_DAILY_INVITE_LIMIT, 10) || 30;
const aiInviteDaily = { date: null, count: 0 };
function aiInvitesLeft() {
  const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10); // WIB
  if (aiInviteDaily.date !== today) { aiInviteDaily.date = today; aiInviteDaily.count = 0; }
  return Math.max(0, AI_DAILY_INVITE_LIMIT - aiInviteDaily.count);
}

// ---------------- maintenance mode ----------------
// The maintenance state lives in RTDB (game/maintenance.js) so it
// survives a restart — a restart must never silently reopen the
// server. The cache is loaded once and refreshed by every admin save
// and by the schedule tick.
let maintenanceCache = null;
async function getMaintenance() {
  if (maintenanceCache) return maintenanceCache;
  try {
    maintenanceCache = await maintenance.loadMaintenance(rtdb);
  } catch (e) {
    console.error('[maintenance] gagal memuat state:', e.message);
    maintenanceCache = maintenance.defaultMaintenance();
  }
  return maintenanceCache;
}

// Refuse a hello/rejoin while maintenance is active: send the public
// maintenance view, then close the socket. Returns true when refused.
// Arona AI is exempt: it authenticates with AI_TOKEN (not a player
// account) and Sensei may invite it into a test room during
// maintenance. Whitelisted test accounts pass through.
async function refuseIfMaintenance(ws, uid, isAI) {
  if (isAI) return false;
  const state = await getMaintenance();
  const now = Date.now();
  if (!maintenance.isActive(state, now)) return false;
  if (maintenance.isWhitelisted(state, uid)) return false;
  send(ws, { type: 'maintenance', maintenance: maintenance.publicMaintenance(state, now) });
  try { ws.close(); } catch { /* already gone */ }
  return true;
}

// Cut off every connected player who may not stay during maintenance:
// all of them get the maintenance view (so their marquee updates),
// then non-whitelist, non-AI sockets are closed. A close runs the
// normal disconnect path (handleDisconnect) — bot takeover / draw /
// destroy as usual, with no new game logic.
async function maintenanceCutoff() {
  const state = await getMaintenance();
  const pub = maintenance.publicMaintenance(state, Date.now());
  for (const p of players.values()) {
    if (!p.socket || p.socket.readyState !== 1) continue;
    send(p.socket, { type: 'maintenance', maintenance: pub });
    if (!p.isAI && !maintenance.isWhitelisted(state, p.uid)) {
      try { p.socket.close(); } catch { /* already gone */ }
    }
  }
}

// The schedule tick: when a scheduled time arrives, persist
// enabled=true (clearing the schedule so it fires exactly once),
// refresh the cache, and cut off the players who must leave.
// A tick error is logged, never a crash.
async function maintenanceTick() {
  try {
    const state = await getMaintenance();
    const now = Date.now();
    if (!state.enabled && state.scheduledAt !== null && now >= state.scheduledAt) {
      maintenanceCache = await maintenance.saveMaintenance(rtdb, { ...state, enabled: true, scheduledAt: null });
      await maintenanceCutoff();
    }
  } catch (e) {
    console.error('[maintenance] tick gagal:', e.message);
  }
}
const maintenanceTimer = setInterval(() => { maintenanceTick(); }, MAINTENANCE_TICK_MS);
maintenanceTimer.unref();

// ---------------- helpers ----------------
function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function sendError(ws, message) { send(ws, { type: 'error', message }); }
function broadcast(room, obj, exceptId) {
  // Ngintip (Sensei 2026-11-06): spectators watch the same session live,
  // so public broadcasts (game_over, chat, uno_events) reach them too.
  // Only current members hear room traffic: a player who left the game
  // (leave_game / surrender) keeps their seat but has roomCode null,
  // so they must not keep receiving game updates at the main menu.
  for (const p of [...room.players, ...room.spectators]) {
    if (p.id === exceptId || !p.connected || !p.socket) continue;
    if (p.roomCode !== room.code) continue;
    send(p.socket, obj);
  }
}
// Voice chat: voice traffic goes to seated players ONLY — spectators
// never hear voice state (broadcast() above would include them).
function broadcastVoice(room, obj, exceptId) {
  for (const p of room.players) {
    if (p.id === exceptId || !p.connected || !p.socket) continue;
    if (p.roomCode !== room.code) continue;
    send(p.socket, obj);
  }
}
function getPlayerBySocket(ws) { return ws._playerId ? players.get(ws._playerId) : null; }

// Display name (Misi 4C): while a bot holds a disconnected human's
// seat, everyone sees the name + "bot" (Sensei's rule: "Noir bot").
function dispName(p) { return p.takenOver && !p.isAI ? `${p.nickname} bot` : p.nickname; }

// Turnamen v2 (Sensei 2026-11-25, Fase 1): the nickname snapshot
// stored at registration is the ACCOUNT nickname (set from the
// verified Google display name at hello) — the typed hello name
// never overrides it. Falls back to the session nickname when no
// account is attached (defense in depth; login wajib always has one).
function accountNickname(player) {
  return (player.account && player.account.profile && player.account.profile.nickname)
    || player.nickname;
}

// 2026-11-07 (Sensei): avatar + frame for one player, resolved from the
// manifests — bots and old clients carry none (null). Spread into every
// snapshot that lists a player, so the client renders the slot.
// Fase 6: name color + title ride along (allowlist ids from the
// account, set only by the validated set_skins route — never from a
// hello payload, so a forged display value can never reach a room).
function cosmeticOut(p) {
  return {
    avatar: resolveAvatar(p && p.avatar),
    frame: resolveFrame(p && p.frame),
    nameColor: (p && p.nameColor) || 'default',
    title: (p && p.title) || null,
  };
}

// A seat is bot-driven when it is a real bot seat OR a human seat
// currently taken over under Misi 4C.
function seatDriven(p) { return !!p && (!!p.isBot || !!p.takenOver); }

// ---------------- snapshots ----------------
const REASONS = {
  checkmate: 'Skakmat!', stalemate: 'Remis — stalemate', fifty: 'Remis — aturan 50 langkah',
  repetition: 'Remis — repetisi 3x', timeout: 'Waktu habis', resign: 'Menyerah',
  forfeit: 'Lawan keluar dari permainan', habis: 'Kartu habis!',
  deck_habis: 'Seri — deck habis! Skor dari kartu tersedikit.',
  semua_keluar: 'Semua lawan keluar',
  semua_bot: 'Semua pemain keluar — game berakhir seri',
  unlimited: 'Game Unlimited selesai — satu pemain tersisa!',
  kicked: 'Pemain di-kick wasit',
  rocket: 'Rocket & Black Holes selesai!',
  tower: 'Protect The Guild selesai!',
};

function lobbySnapshot(room, forPlayer) {
  // 2026-11-06 (Sensei, P2): is Arona available to invite? (connected
  // and not in any room — the client hides the Invite button otherwise).
  // Only a CONNECTED, free agent counts — a stale record from a
  // restarted agent must not shadow the live one (it made aiOnline
  // false forever after any agent restart).
  const ai = [...players.values()].find((p) => p.isAI && p.connected && !p.roomCode);
  return {
    type: 'lobby_update', code: room.code, name: room.name, game: room.game, status: room.status,
    you: forPlayer ? forPlayer.id : null,
    leaderId: room.leaderId,
    // Tournament (Sensei 2026-11-21): the room kind + title + whether
    // the referee is currently watching. The referee's uid is never
    // sent — only their presence.
    isTournament: !!room.isTournament,
    tournamentTitle: room.title || null,
    refereePresent: room.spectators.some((p) => p.watchVia === 'referee' && p.connected),
    // Tournament Fase 3: whether THIS socket is the room's referee —
    // the client shows the referee panel/bar from this flag alone
    // (deriving it from the player lists would be fragile: the
    // game_state roster omits spectators entirely).
    isReferee: forPlayer ? forPlayer.watchVia === 'referee' : false,
    // Opsi B: Ready states + dealer countdown, so the lobby can render
    // who is ready and the 5s standby.
    ready: [...room.ready],
    countdownEndsAt: room.countdownEndsAt,
    // Opsi B: dealer countdown length (s) so the client can clamp the
    // displayed seconds (device/server clock skew once showed "6").
    countdownSecs: Math.ceil(COUNTDOWN_MS / 1000),
    seats: SEATS[room.game],
    unoMode: room.game === 'uno' ? room.unoMode : undefined,
    unoUnlimited: room.game === 'uno' ? room.unoUnlimited : undefined,
    // Ludo Jahat (Sensei 2026-11-09, Part 4): room mode for the lobby.
    ludoMode: room.game === 'ludo' ? room.ludoMode : undefined,
    // 2026-11-06 (Sensei, P3): Ludo bot fill (default true). Rocket
    // fills empty seats the same way (Sensei 2026-12-27).
    fillBots: (room.game === 'ludo' || room.game === 'rocket' || room.game === 'tower') ? room.fillBots !== false : undefined,
    rocketSize: room.game === 'rocket' ? room.rocketSize : undefined,
    maxPlayers: MAX_PLAYERS[room.game],
    aiOnline: !!ai,
    // 2026-11-06 (Sensei): invites left today (daily limit 30).
    aiInvitesLeft: aiInvitesLeft(),
    truthSettings: room.game === 'truth' ? room.truthSettings : undefined,
    // Misi 9: the lobby lists ALL room members; spectators are flagged.
    // 2026-11-06 (bug Ludo tanpa bot): kursi kosong "inactive" disaring
    // — mereka bukan pemain, hanya placeholder supaya seat-indexed.
    players: [...room.players, ...room.spectators].filter((p) => !p.inactive).map((p) => ({
      id: p.id, nickname: dispName(p), seat: p.seat, isBot: !!p.isBot, isAI: !!p.isAI,
      ...cosmeticOut(p),
      takenOver: !!p.takenOver, spectating: p.inSession === false,
      // Tournament (Sensei 2026-11-21): the referee badge in the lobby.
      isReferee: p.watchVia === 'referee',
      ready: room.ready.has(p.id),
      // 2026-11-06 (Sensei): lobby zone color (null = not picked yet).
      zoneColor: p.zoneColor || null,
      tdRole: p.tdRole || null,
    })),
  };
}

function chessColor(seat) { return seat === 0 ? 'w' : 'b'; }

// UNO playing time (2026-10-27, Sensei): the server owns the clock.
// startedAt is set whenever a fresh UNO state is created; endedAt is
// frozen the first time the game ends, so a finished game's duration
// never keeps growing. A new round is a new game: it gets a fresh
// startedAt (see the four room.uno creation sites below).
function unoPlayDurationMs(room) {
  const u = room.uno;
  if (!u || !u.startedAt) return null;
  if (u.st && u.st.over && !u.endedAt) u.endedAt = Date.now();
  return Math.max(0, (u.endedAt || Date.now()) - u.startedAt);
}

function gameSnapshot(room, player) {
  const base = {
    type: 'game_state', code: room.code, game: room.game, status: room.status,
    you: player.id, leaderId: room.leaderId, deadline: room.deadline,
    // Tournament (Sensei 2026-11-21): the room kind + title + whether
    // the referee is currently watching (uid never sent).
    isTournament: !!room.isTournament,
    tournamentTitle: room.title || null,
    refereePresent: room.spectators.some((p) => p.watchVia === 'referee' && p.connected),
    // Tournament Fase 3: whether THIS socket is the room's referee
    // (see lobbySnapshot — the client shows the referee bar from this).
    isReferee: player.watchVia === 'referee',
    // Tournament pause (Sensei 2026-11-21, Fase 2): pauseEndsAt is
    // the auto-resume moment (pause start + the 5-minute cap) — the
    // client counts down to it; null while the game runs.
    paused: !!room.paused,
    pauseEndsAt: room.paused && room.pauseStartedAt ? room.pauseStartedAt + PAUSE_MAX_MS : null,
    // 2026-11-06 (Fase 1): session id so a client screenshot / network
    // trace can be matched against the same session in /debug/logs.
    sessionId: room.sessionId || null,
    // Misi 9: spectators get the same board with a watch-only flag
    spectating: player.inSession === false,
    // 2026-11-06 (bug Ludo tanpa bot): kursi kosong "inactive" disaring
    // dari daftar pemain — mereka bukan pemain, hanya placeholder
    // supaya room.players tetap seat-indexed (seat = color index).
    players: room.players.filter((p) => !p.inactive).map((p) => ({
      id: p.id, nickname: dispName(p), seat: p.seat, isBot: !!p.isBot, isAI: !!p.isAI,
      ...cosmeticOut(p),
      takenOver: !!p.takenOver, leftPermanently: !!p.leftPermanently,
      // Tournament (Sensei 2026-11-21): a kicked seat keeps its
      // placeholder in the roster — the client greys it out instead
      // of showing it as a live player.
      surrendered: !!p.surrendered, kicked: !!p.kicked,
      color: room.game === 'chess' ? chessColor(p.seat) : undefined,
      // a taken-over seat is present (the bot plays it), not "offline"
      connected: p.connected || !!p.takenOver,
    })),
    // 2026-11-06 (Fase 4): the spectator list for the chat panel (eye
    // icon) — id is needed so the leader can kick one by hand.
    spectators: room.spectators.map((p) => ({ id: p.id, nickname: p.nickname, isReferee: p.watchVia === 'referee', ...cosmeticOut(p) })),
  };
  if (room.game === 'ludo' && room.ludo) {
    base.state = ludo.toClient(room.ludo.st, player.seat);
    // Ludo cards (Sensei 2026-11-10): per-seat snapshot — my hand
    // only, public hand counts, my own draw/reveal/defense options.
    if (!room.ludo.cards) room.ludo.cards = cards.newCards();
    base.state.cards = cards.toClient(room.ludo.cards, player.seat, player.inSession === false);
    // 2026-11-06 (Sensei, P5): live game timer (server-owned start).
    base.playStartedAt = room.ludo.startedAt || null;
    base.playDurationMs = room.ludo.startedAt ? Date.now() - room.ludo.startedAt : null;
  } else if (room.game === 'rocket' && room.rocket) {
    base.state = rocket.toClient(room.rocket.st, player.seat);
    base.nextGate = !!room.rocketNextGate;
    base.playStartedAt = room.rocket.startedAt || null;
    base.playDurationMs = room.rocket.startedAt ? Date.now() - room.rocket.startedAt : null;
  } else if (room.game === 'tower' && room.tower) {
    base.state = tower.toClient(room.tower.st, player.seat);
    base.playStartedAt = room.tower.startedAt || null;
    base.playDurationMs = room.tower.startedAt ? Date.now() - room.tower.startedAt : null;
  } else if (room.game === 'chess') {
    base.state = chess.toClient(room.chess);
  } else if (room.game === 'truth' && room.truth) {
    base.state = truth.snapshot(room.truth.st);
    base.truthStage = room.truthStage;
  } else if (room.uno) {
    const u = room.uno;
    base.state = uno.toClient(u.st, player.seat);
    // Tournament referee (Sensei 2026-11-21, keputusan no. 3): the
    // referee sees EVERY player's hand. toClient(seat -1) already
    // hides all hands (counts only) for spectators — the referee
    // variant overrides `hands` with the full arrays, no engine
    // change. The referee never plays, so playable flags stay false.
    // Ordinary Ngintip spectators keep the counts-only view.
    if (player.watchVia === 'referee') {
      base.state.hands = u.st.hands.map((h) => h.slice());
    }
    base.playStartedAt = u.startedAt || null;
    base.playDurationMs = unoPlayDurationMs(room);
    base.round = u.round;
    base.negateEndsAt = room.negateEndsAt || null;
    base.giftEndsAt = room.giftEndsAt || null;
    base.scores = room.players
      .filter((p) => p.active !== false)
      .map((p) => ({ nickname: dispName(p), points: room.scoreBoard[p.id] || 0, ...cosmeticOut(p) }));
  }
  return base;
}

function sendLobby(room) {
  for (const p of [...room.players, ...room.spectators]) {
    if (p.connected && p.socket && p.roomCode === room.code) send(p.socket, lobbySnapshot(room, p));
  }
}
function sendGameState(room) {
  for (const p of room.players) {
    if (!p.connected || !p.socket) continue;
    if (p.roomCode !== room.code) continue; // left the game, seat kept
    if (p.active !== false) send(p.socket, gameSnapshot(room, p));
    // a player who quit mid-session keeps a seat placeholder in the
    // roster but watches as a spectator (Misi 9)
    else if (p.inSession === false) send(p.socket, gameSnapshot(room, p));
  }
  // Misi 9: spectators watch the same session live
  for (const p of room.spectators) {
    if (p.connected && p.socket) send(p.socket, gameSnapshot(room, p));
  }
}

// 2026-11-06 (Sensei, P5): final Ludo ranking — the game stops at the
// first winner (4/4 home); the rest rank by pawns home, then total
// board progress. Engine seat index == room.players index (seated by
// color order in startLudoSession).
function ludoRanking(room) {
  const st = room.ludo.st;
  return room.players.map((p, i) => ({
    nickname: dispName(p),
    ...cosmeticOut(p),
    rank: 0, // filled after the sort
    pawnsHome: ludo.homeCount(st, i),
    captures: (st.captures || [0, 0, 0, 0])[i],
    progress: st.players[i].tokens.reduce((s, t) => s + Math.max(0, t.progress), 0),
    isBot: !!p.isBot,
    // A surrendered seat keeps its board rank (no re-ranking) but is
    // flagged here and pays 0 coins (gameover.js) — pawnsHome /
    // progress stay as the true board state, not a score.
    surrendered: !!p.surrendered,
    // Tournament (Sensei 2026-11-21): the client tags a kicked seat
    // "di-kick wasit" instead of "menyerah".
    kicked: !!p.kicked,
  })).sort((a, b) => b.pawnsHome - a.pawnsHome || b.progress - a.progress)
    .map((r, idx) => ({ ...r, rank: idx + 1 }));
}

// Rocket & Black Holes (Sensei 2026-12-27): final ranking — the
// engine finish order is authoritative (last player auto-ranked).
// An unfinished game (all-bot draw) ranks the rest by board position
// after every ranked seat, mirroring gameover.rocketPositions.
function rocketRanking(room) {
  const st = room.rocket.st;
  const rankBySeat = new Map((st.ranking || []).map((seat, i) => [seat, i + 1]));
  return room.players.map((p, i) => ({
    nickname: dispName(p),
    ...cosmeticOut(p),
    rank: 0, // filled after the sort
    seat: i,
    position: st.players[i] ? st.players[i].position : 0,
    finished: !!(st.players[i] && st.players[i].finished),
    engineRank: rankBySeat.get(i) || null,
    isBot: !!p.isBot,
    surrendered: !!p.surrendered,
    kicked: !!p.kicked,
  })).sort((a, b) => {
    if (a.engineRank !== null && b.engineRank !== null) return a.engineRank - b.engineRank;
    if (a.engineRank !== null) return -1;
    if (b.engineRank !== null) return 1;
    return b.position - a.position;
  }).map((r, idx) => ({ ...r, rank: idx + 1 }));
}

function gameOverPayload(room, result) {
  // 2026-11-06 (Fase 1): one log line per game over, here — every
  // broadcast site builds its payload through this function.
  // 2026-11-08 (anti-exploit audit): the line carries durationMs +
  // turns so a finished game describes itself in the log — the
  // validator can be audited without pairing session_start.
  const metrics = gameover.gameMetrics(room, Date.now());
  logger.log(room, 'game_over', {
    reason: result.reason,
    durationMs: metrics.durationMs,
    turns: metrics.turns,
  });
  const payload = {
    type: 'game_over', game: room.game,
    result, reasonText: REASONS[result.reason] || result.reason,
    // 2026-11-06 (Sensei): no decision phase anymore — a finished game
    // shows results, each player confirms, and the room returns to its
    // lobby. Rematch ("Main Lagi") survives only in solo bot rooms.
    allowRematch: !!room.isBotRoom,
  };
  if (result.leaverId) payload.leaverId = result.leaverId;
  // Voluntary exit / surrender (Sensei 2026-11-11): every player who
  // surrendered, by id — the client shows them at 0 points with a
  // "menyerah" note. Per-player flags ride the score/ranking lists
  // below; chess has no such list, so this array covers it.
  payload.surrenderedIds = room.players.filter((p) => p.surrendered).map((p) => p.id);
  // Tournament (Sensei 2026-11-21): every player the referee kicked —
  // the client phrases them as "di-kick wasit" instead of "menyerah".
  // Kicked players are also flagged surrendered (0 Coin/XP), so this
  // array is display-only; the coins logic reads surrendered.
  payload.kickedIds = room.players.filter((p) => p.kicked).map((p) => p.id);
  if (room.game === 'chess' && result.winnerColor) {
    const w = room.players.find((p) => chessColor(p.seat) === result.winnerColor);
    payload.winnerNickname = w ? dispName(w) : null;
  }
  if (room.game === 'truth') {
    payload.awards = result.awards;
    payload.scores = (room.truth ? room.truth.st.players : []).map((p) => {
      const rp = room.players.find((x) => x.id === p.id);
      const surrendered = !!(rp && rp.surrendered);
      return { playerId: p.id, nickname: rp ? dispName(rp) : p.id, points: surrendered ? 0 : p.points, surrendered, kicked: !!(rp && rp.kicked), ...cosmeticOut(rp) };
    });
  }
  if (room.game === 'ludo') {
    payload.winnerSeat = result.winner;
    const w = room.players[result.winner];
    payload.winnerNickname = w ? dispName(w) : null;
    // 2026-11-06 (Sensei, P5): final ranking + frozen game duration.
    payload.playDurationMs = room.ludo && room.ludo.startedAt
      ? Date.now() - room.ludo.startedAt : null;
    payload.ranking = room.ludo ? ludoRanking(room) : [];
  }
  if (room.game === 'rocket') {
    payload.winnerSeat = result.winner;
    const w = room.players[result.winner];
    payload.winnerNickname = w ? dispName(w) : null;
    payload.playDurationMs = room.rocket && room.rocket.startedAt
      ? Date.now() - room.rocket.startedAt : null;
    payload.ranking = room.rocket ? rocketRanking(room) : [];
  }
  if (room.game === 'uno') {
    payload.playDurationMs = unoPlayDurationMs(room);
    payload.turnCount = room.uno ? (room.uno.st.turnCount || 0) : 0;
    payload.winnerSeat = result.winner;
    const w = room.players[result.winner];
    payload.winnerNickname = w ? dispName(w) : null;
    payload.scores = room.players
      // Turnamen (Sensei 2026-11-21, Fase 3): kicked players stay
      // visible in the results at 0 points with a "di-kick wasit" tag
      // — the same treatment as a surrendered player. Their active
      // flag is false, so the filter must let them through explicitly.
      .filter((p) => p.active !== false || p.kicked)
      .map((p) => ({ nickname: dispName(p), points: p.surrendered ? 0 : (room.scoreBoard[p.id] || 0), surrendered: !!p.surrendered, kicked: !!p.kicked, ...cosmeticOut(p) }));
    // Full round ranking (2026-11-01, Sensei): every player, earliest
    // finisher on top — drives the scrollable results popup.
    const scoring = result.scoring
      || (room.uno && (result.reason === 'habis' || result.reason === 'unlimited' || result.reason === 'deck_habis')
        ? uno.scoreRound(room.uno.st) : null);
    if (scoring) {
      payload.ranking = scoring.ranking.map((e) => {
        const p = room.players[e.player];
        const surrendered = !!(p && p.surrendered);
        return { nickname: p ? dispName(p) : '?', rank: e.rank, points: surrendered ? 0 : e.score, finished: e.finished, surrendered, kicked: !!(p && p.kicked), ...cosmeticOut(p) };
      });
    }
    // Misi 10 unlimited: the ranking is the story — first finisher is
    // the winner, the last player left is the final finisher.
    if (result.reason === 'unlimited' && room.uno) {
      payload.loserSeat = result.loser;
      const l = room.players[result.loser];
      payload.loserNickname = l ? dispName(l) : null;
      payload.finished = room.uno.st.finished.map((f) => {
        const fp = room.players[f.player];
        const surrendered = !!(fp && fp.surrendered);
        return { nickname: fp ? dispName(fp) : '?', rank: f.rank, points: surrendered ? 0 : f.score, surrendered, kicked: !!(fp && fp.kicked), ...cosmeticOut(fp) };
      });
    }
  }
  // Fase 2 (2026-11-07): coin/XP/stats, server-side, once per game.
  // The guard lives inside awardGameCoins (room.coinsAwarded, set
  // synchronously before the first write) — every broadcast site
  // builds its payload through this function, so a re-broadcast can
  // never farm coins. Fire-and-forget: the payload must not wait on
  // RTDB. Each logged-in player then gets their OWN fresh balance
  // over their own socket (never inside the shared payload).
  gameover.awardGameCoins(rtdb, room, result).then((awards) => {
    for (const a of awards) {
      if (a.player) a.player.account = a.full;
      if (a.player && a.player.connected && a.player.socket) {
        send(a.player.socket, {
          type: 'account',
          account: a.account,
          earnedCoins: a.earned.coins,
          earnedXp: a.earned.xp,
          leveledUpTo: a.earned.levelsGained > 0 ? a.earned.newLevel : null,
          achievementsUnlocked: a.newAchievements || [],
        });
      }
    }
  }).catch((e) => console.error('[coins] gagal memberi hadiah game:', e.message));
  // Turnamen v2 (Sensei 2026-11-25, Fase 1): record the result of a
  // game played in a v2 tournament room. Fire-and-forget like the
  // coin award above — the payload must not wait on RTDB. The guard
  // (room.v2MatchRecorded, set synchronously BEFORE the first async
  // call — same discipline as room.coinsAwarded) makes a re-broadcast
  // record nothing twice; the module also refuses a second result
  // for the same match. Plain rooms (no tournamentId) skip this.
  if (room.tournamentId && !room.v2MatchRecorded) {
    room.v2MatchRecorded = true;
    tournaments.recordMatchResult(rtdb, room, payload, Date.now())
      .catch((e) => console.error('[turnamen-v2] gagal mencatat hasil:', e.message));
  }
  return payload;
}

// ---------------- timers ----------------
function clearTurnTimer(room) {
  if (room.timer) { clearTimeout(room.timer); room.timer = null; }
  room.deadline = null;
  // NOTE: room.truthTimerFn is deliberately NOT cleared here — the
  // tournament pause freezes the timer via clearTurnTimer and the
  // resume path needs the stored callback back. A stale fn is
  // harmless: resume only uses it when a timer was actually frozen
  // (pausedRemainingMs !== null), and for truth games the timer is
  // only ever armed by truthSetTimer, which always stores its fn.
  // The fn is cleared when resume consumes it and when the game
  // ends (clearPauseState in backToLobby).
}
// ms is optional (default: the full turn timeout) — the tournament
// resume path re-arms the timer with the remaining time it froze.
function startTurnTimer(room, ms) {
  clearTurnTimer(room);
  const wait = ms === undefined ? turnTimeoutMs(room) : Math.max(0, ms);
  room.deadline = Date.now() + wait;
  room.timer = setTimeout(() => onTurnTimeout(room), wait);
}

// BUG #3 (2026-11-07): the turn timer must never die. When it fires
// during a window/gift phase it re-arms as a 5s watchdog instead of
// returning bare — a phase whose own clock never resolves can no
// longer strand the game with no timer at all (clients showed 0 and
// nothing moved until a reload).
function startTurnWatchdog(room) {
  clearTurnTimer(room);
  room.deadline = Date.now() + 5000;
  room.timer = setTimeout(() => onTurnTimeout(room), 5000);
}

function onTurnTimeout(room) {
  if (room.status !== 'playing') return;
  if (room.game === 'chess') {
    const loserColor = room.chess.turn;
    const winnerColor = loserColor === 'w' ? 'b' : 'w';
    room.chess.over = { result: winnerColor === 'w' ? '1-0' : '0-1', reason: 'timeout' };
    room.status = 'over';
    clearTurnTimer(room);
    const payload = gameOverPayload(room, { ...room.chess.over, winnerColor });
    broadcast(room, payload);
    endToLobby(room);
  } else if (room.game === 'ludo') {
    if (!room.ludo || room.ludo.st.over) return;
    ludoAutoStep(room);
  } else if (room.game === 'rocket') {
    // 60s turn timer (Sensei 2026-12-27): timeout = auto-roll once.
    // Double six keeps the turn and rocketSync re-arms a fresh 60s.
    if (!room.rocket || room.rocket.st.over) return;
    doRocketRoll(room);
  } else {
    const u = room.uno;
    if (!u || u.st.over) return;
    // BUG #3 (2026-11-07): the turn timer is paused during window
    // phases, but it must never DIE there — re-arm as a 5s watchdog
    // so a phase that never resolves on its own cannot strand the game.
    if (u.st.negateWindow || u.st.giftPhase) { startTurnWatchdog(room); return; }
    const seat = u.st.turn;
    if (!u.active[seat]) { unoFixTurn(room); startTurnTimer(room); sendGameState(room); scheduleBotIfNeeded(room); return; }
    if (u.st.pendingDraw > 0) {
      uno.drawCard(u.st, seat);
    } else {
      const d = uno.drawCard(u.st, seat);
      if (d.ok && !d.lostTurn && u.st.drewThisTurn) uno.passTurn(u.st, seat);
    }
    // 2026-11-06 (Sensei): a timeout auto-draw can exhaust the deck.
    if (unoFinishIfOver(room)) return;
    unoFixTurn(room);
    startTurnTimer(room);
    sendGameState(room);
    scheduleBotIfNeeded(room);
  }
}

function unoFixTurn(room) {
  const u = room.uno;
  if (!u) return;
  let guard = 0;
  const n = u.st.hands.length;
  while (!u.active[u.st.turn] && guard++ < n + 2) {
    u.st.turn = (((u.st.turn + u.st.dir) % n) + n) % n;
  }
}

// ---------------- forfeit / disconnect ----------------
// UNO mid-game room departure (2026-11-01, Sensei): the leaver's seat is
// taken over by a bot IN PLACE while at least one organic (human) player
// remains in the game — same seat, same hand, the game continues
// uninterrupted. Leadership passes to a random remaining organic.
// With no organics left, the game ends with no winner and the session is
// destroyed outright. Every path leaves the timers, turn order, and the
// leaver's client in a clean state — no stuck player, room, or session.
function unoPlayerLeavesRoom(room, player) {
  const u = room.uno;
  voiceOnLeaveRoom(player, room);
  // Cancel any active window/gift phase first (same as forfeit).
  // BUG #3 (2026-11-07): the turn timer was cleared when the window
  // opened, so closing a phase here must restart it — otherwise the
  // game is left timer-less (clients show 0, nothing moves).
  const hadPhase = !!(u.st.negateWindow || u.st.giftPhase);
  if (u.st.negateWindow) uno.closeNegateWindow(u.st);
  if (u.st.giftPhase) uno.cancelGiftPhase(u.st);
  clearNegateTimer(room);
  // Resume the turn when a phase was just closed: the game is still
  // playing, no phase remains, and the turn timer is dead.
  const resumeTurn = () => {
    if (!hadPhase || room.status !== 'playing') return;
    if (u.st.negateWindow || u.st.giftPhase) return;
    startTurnTimer(room);
  };

  const liveSeat = u.active[player.seat] && !player.takenOver;
  const wasLeader = room.leaderId === player.id;
  const leaverName = dispName(player);
  // Organics: humans still holding a live seat, excluding the leaver.
  const organics = room.players.filter((p) =>
    p.id !== player.id && !p.isBot && p.connected && u.active[p.seat]);
  const passLeader = () => {
    if (wasLeader && organics.length) {
      room.leaderId = organics[Math.floor(Math.random() * organics.length)].id;
    }
  };

  if (!liveSeat) {
    // Leaver holds no live seat (already finished / taken over): the seat
    // must stay in the roster until the session ends (engine indexes are
    // seat-based), so hand the seat to a dedicated placeholder bot in
    // place (same seat index) and free the human's identity. BUG
    // (2026-11-07): the old code left the HUMAN's own object in the
    // roster — that object is persistent (Misi 4B), so the next
    // sendGameState kept reaching the leaver's re-attached socket and
    // dragged them back into the old room (stale room state).
    const tt = room.takeoverTimers.get(player.id);
    if (tt) { clearTimeout(tt); room.takeoverTimers.delete(player.id); }
    const idx0 = room.players.indexOf(player);
    const placeholder = {
      id: 'bot-' + crypto.randomUUID(),
      nickname: leaverName,
      isBot: true, socket: null, roomCode: room.code, seat: player.seat,
      connected: true, active: true, inSession: true,
    };
    players.set(placeholder.id, placeholder);
    if (idx0 >= 0) room.players[idx0] = placeholder;
    player.takenOver = false;
    player.leftPermanently = false;
    passLeader();
    if (hadPhase) { unoFixTurn(room); resumeTurn(); }
    if (rooms.get(room.code)) sendGameState(room);
    if (hadPhase) scheduleBotIfNeeded(room);
    checkAllBot(room);
    return;
  }

  // A bot takes the seat: hand it to a dedicated bot object in place
  // (same seat index, so the engine stays aligned) and free the human's
  // identity. BUG (2026-11-07): the old code mutated the HUMAN's own
  // player object into a bot in place (isBot/nickname/socket) and left
  // it in the roster — that object is persistent (Misi 4B), so the bot
  // flags leaked into the next game and the next sendGameState dragged
  // the leaver back into the old UNO room. Same pattern as the Ludo
  // Bug #10 fix in forfeitPlayer.
  const usedNames = new Set(room.players.map((p) => p.nickname));
  const botName = bot.BOT_NAMES.find((n) => !usedNames.has(n)) || 'Bot Cadangan';
  const idx = room.players.indexOf(player);
  const botPlayer = {
    id: 'bot-' + crypto.randomUUID(),
    nickname: botName,
    isBot: true, socket: null, roomCode: room.code, seat: player.seat,
    connected: true, active: true, inSession: true,
  };
  players.set(botPlayer.id, botPlayer);
  if (idx >= 0) room.players[idx] = botPlayer;
  player.takenOver = false;
  player.leftPermanently = false;
  passLeader();
  unoFixTurn(room);
  resumeTurn();
  sendGameState(room);
  scheduleBotIfNeeded(room);
  broadcast(room, {
    type: 'chat', from: 'Sistem',
    text: `${leaverName} keluar — digantikan ${botName}!`,
  });
  // All-bot auto-end (Sensei 2026-11-06): if this was the last human,
  // the game ends as a draw within 15s instead of at once.
  checkAllBot(room);
}

function forfeitPlayer(room, playerId, keepIdentity = false) {
  logger.log(room, 'forfeit', { player: playerId });
  const player = room.players.find((p) => p.id === playerId);
  voiceOnLeaveRoom(player, room);
  room.forfeitTimers.delete(playerId);
  if (room.status !== 'playing') {
    if (player) { rooms.removePlayer(room, playerId); if (!keepIdentity) players.delete(playerId); }
    if (rooms.get(room.code)) sendLobby(room);
    return;
  }
  if (room.game === 'chess') {
    const winnerColor = player && player.seat === 0 ? 'b' : 'w';
    // 2026-11-06: the payload carries the leaver's id so each client can
    // phrase the forfeit line from its own point of view ("Kamu keluar..."
    // for the leaver, "Lawan keluar..." for the winner and spectators).
    room.chess.over = {
      result: winnerColor === 'w' ? '1-0' : '0-1', reason: 'forfeit',
      leaverId: player ? player.id : null,
    };
    room.status = 'over';
    clearTurnTimer(room);
    broadcast(room, gameOverPayload(room, { ...room.chess.over, winnerColor }));
    endToLobby(room);
  } else if (room.game === 'truth') {
    // Truth survives a departure: the engine keeps the seat and the
    // turn timers auto-pass a ghost answerer, so the game plays out
    // for everyone who stayed.
    rooms.removePlayer(room, playerId);
    if (rooms.get(room.code)) sendGameState(room);
  } else if (room.game === 'ludo') {
    // Ludo multiplayer leave (Sensei 2026-11-05): PERMANENT — the bot
    // takes over the seat for the rest of the game, no reclaim. (AFK
    // and force-close are different: those stay reclaimable.)
    // BUG #10 (2026-11-05): the old code marked the HUMAN's own player
    // object takenOver/leftPermanently, but that object is persistent
    // (Misi 4B) — the flags leaked into the next game and the seat was
    // bot-driven from turn 1. Fix: hand the seat to a dedicated bot
    // object in place (same seat index, so the engine stays aligned)
    // and free the human's identity (both flags cleared).
    if (player) {
      const idx = room.players.indexOf(player);
      const bot = {
        id: 'bot-' + crypto.randomUUID(),
        nickname: `${player.nickname} bot`,
        isBot: true, socket: null, roomCode: room.code, seat: player.seat,
        connected: true, active: true, inSession: true,
      };
      players.set(bot.id, bot);
      if (idx >= 0) room.players[idx] = bot;
      if (room.leaderId === player.id) {
        const next = room.players.find((p) => !p.isBot)
          || room.spectators.find((p) => !p.isBot);
        room.leaderId = next ? next.id : null;
      }
      player.takenOver = false;
      player.leftPermanently = false;
      clearLudoAfk(room, playerId);
    }
    if (room.ludo && !room.ludo.st.over) {
      // If it was their turn, the bot plays on via ludoSync.
      ludoSync(room);
    } else {
      sendGameState(room);
    }
  } else if (room.game === 'rocket') {
    // Rocket leave (Sensei 2026-12-27): PERMANENT, exactly like Ludo —
    // a dedicated bot object takes the seat in place (same seat index,
    // engine stays aligned) and the human identity is freed.
    if (player) {
      const idx = room.players.indexOf(player);
      const botPlayer = {
        id: 'bot-' + crypto.randomUUID(),
        nickname: `${player.nickname} bot`,
        isBot: true, socket: null, roomCode: room.code, seat: player.seat,
        connected: true, active: true, inSession: true,
      };
      players.set(botPlayer.id, botPlayer);
      if (idx >= 0) room.players[idx] = botPlayer;
      if (room.leaderId === player.id) {
        const next = room.players.find((p) => !p.isBot)
          || room.spectators.find((p) => !p.isBot);
        room.leaderId = next ? next.id : null;
      }
      player.takenOver = false;
      player.leftPermanently = false;
      clearRocketAfk(room, playerId);
    }
    if (room.rocket && !room.rocket.st.over) rocketSync(room);
    else sendGameState(room);
  } else if (room.game === 'tower') {
    // Tower leave: bot takes the seat in place, role preserved.
    if (player) {
      const idx = room.players.indexOf(player);
      const botPlayer = {
        id: 'bot-' + crypto.randomUUID(),
        nickname: `${player.nickname} bot`,
        isBot: true, socket: null, roomCode: room.code, seat: player.seat,
        connected: true, active: true, inSession: true, tdRole: player.tdRole,
      };
      players.set(botPlayer.id, botPlayer);
      if (idx >= 0) room.players[idx] = botPlayer;
      if (room.leaderId === player.id) {
        const next = room.players.find((p) => !p.isBot) || room.spectators.find((p) => !p.isBot);
        room.leaderId = next ? next.id : null;
      }
      player.takenOver = false;
      player.leftPermanently = false;
    }
    sendGameState(room);
  } else {
    const u = room.uno;
    // Misi 10: leaving mid-window cancels the phase safely — a window
    // just closes, and gifted cards return to their owners. The turn
    // timer was paused for the phase, so it restarts below if the game
    // continues.
    const hadPhase = !!(u.st.negateWindow || u.st.giftPhase);
    if (u.st.negateWindow) uno.closeNegateWindow(u.st);
    if (u.st.giftPhase) uno.cancelGiftPhase(u.st);
    clearNegateTimer(room);
    // Misi 4C: a taken-over seat is never destroyed by a forfeit —
    // the bot keeps playing it until the game ends.
    if (player && u.active[player.seat] && !player.takenOver) {
      u.active[player.seat] = false;
      for (const c of u.st.hands[player.seat]) u.st.deck.push(c);
      u.st.hands[player.seat] = [];
      uno.shuffle(u.st.deck);
      player.active = false;
      unoFixTurn(room);
      const remaining = u.active.map((a, i) => (a ? i : -1)).filter((i) => i >= 0);
      if (remaining.length <= 1 && !u.st.over) {
        u.st.over = { winner: remaining[0] ?? -1, reason: 'semua_keluar' };
        room.status = 'over';
        clearTurnTimer(room);
        broadcast(room, gameOverPayload(room, u.st.over));
        endToLobby(room);
      } else {
        sendGameState(room);
      }
    }
    if (hadPhase && room.status === 'playing' && u.st && !u.st.over) {
      unoFixTurn(room);
      startTurnTimer(room);
      sendGameState(room);
      scheduleBotIfNeeded(room);
    }
  }
  if (!keepIdentity) players.delete(playerId);
  // The freed seat no longer belongs to this identity: clear the room
  // binding on the object itself, so a stale roomCode can never block
  // the player from joining another room (the identity is deleted
  // above, but the object may still be referenced elsewhere).
  if (player) player.roomCode = null;
  // All-bot auto-end (Sensei 2026-11-06): a forfeit can leave the room
  // bot-only — arm the 15s draw timer when no human remains.
  if (rooms.get(room.code)) checkAllBot(room);
}

// Detach a player from their room through the normal leave path —
// spectator drop, bot-room teardown, mid-game forfeit / UNO bot
// takeover, or lobby removal — exactly like 'leave_room'. The
// player's identity is NOT deleted here (Misi 4B: leaving detaches
// from the room only); the caller owns the identity and any reply.
// Voice chat: a player leaving the room must vanish from everyone's
// voice channel — peers close the dead peer connection and clear the
// seat mic icon. Idempotent: safe to call on every leave path
// (detach, leave_game, surrender, kick, forfeit, grace expiry).
// Call BEFORE the player's roomCode is cleared.
function voiceOnLeaveRoom(player, room) {
  if (!player || !player.voiceOn) return;
  player.voiceOn = false; player.voiceMuted = false;
  if (room && rooms.get(room.code)) {
    broadcastVoice(room, { type: 'voice_peer_left', playerId: player.id }, player.id);
  }
}

function detachFromRoom(player) {
  const room = player.roomCode ? rooms.get(player.roomCode) : null;
  voiceOnLeaveRoom(player, room);
  if (!room) { player.roomCode = null; return; }
  // 2026-11-06 (Sensei, bug penonton): a Ngintip spectator is NOT a
  // session player — leaving must just drop them from
  // room.spectators. The forfeit / UNO-bot-takeover paths below
  // assume a seat in room.players, so they never removed a
  // spectator; the server kept sending game_state and the client
  // rendered the same room again (penonton "balik nonton").
  const isSpectator = player.inSession === false
    || room.spectators.some((p) => p.id === player.id);
  if (isSpectator) {
    rooms.removePlayer(room, player.id);
    if (rooms.get(room.code) && room.status === 'playing') sendGameState(room);
  } else if (room.isBotRoom) {
    teardownBotRoom(room);
  } else if (room.status === 'playing') {
    // anggap forfeit langsung
    const t = room.forfeitTimers.get(player.id);
    if (t) { clearTimeout(t); room.forfeitTimers.delete(player.id); }
    // UNO: a mid-game leaver's seat is taken by a bot while humans
    // remain (2026-11-01, Sensei); other games keep forfeit rules.
    if (room.game === 'uno') unoPlayerLeavesRoom(room, player);
    else forfeitPlayer(room, player.id, true);
  } else {
    // Clear the leaver's room binding BEFORE the lobby broadcast,
    // so the snapshot's aiOnline is correct: Arona leaving must make
    // the Invite button reappear for the leader right away (bug
    // 2026-11-06: sendLobby ran first, aiOnline stayed false, and no
    // later update fixed it — the room then went idle).
    player.roomCode = null;
    rooms.removePlayer(room, player.id);
    if (rooms.get(room.code)) {
      sendLobby(room);
    }
  }
  // 2026-11-06 (Sensei): an emptied room has nothing to watch —
  // stop the idle timer instead of letting it fire on a ghost.
  if (rooms.get(room.code) && rooms.memberCount(room) === 0) clearRoomIdle(room);
  player.roomCode = null;
}

function handleDisconnect(player) {
  player.connected = false;
  player.socket = null;
  const room = player.roomCode ? rooms.get(player.roomCode) : null;
  if (!room) { players.delete(player.id); return; }
  logger.log(room, 'disconnect', { player: player.id });
  // Misi 4A: EVERY room type gets the same reconnect grace — a refresh or
  // a dropped connection must never destroy a seat instantly. Room types
  // differ only in what expireGrace() does when the player never returns.
  // (Rejoin cancels this timer: route('rejoin') clears forfeitTimers.)
  const t = setTimeout(() => expireGrace(room, player.id), RECONNECT_GRACE_MS);
  room.forfeitTimers.set(player.id, t);
  // Misi 4C: in a multiplayer game in progress, a bot warms up to take
  // over this seat (engageTakeover). Solo bot rooms skip this — they
  // are torn down at grace expiry instead.
  if (room.status === 'playing') armTakeover(room, player);
  // A required Next-gate acker who just dropped must not stall the
  // gate until its cap: prune (and open if nobody is left to wait for).
  if (room.game === 'rocket' && room.status === 'playing') rocketNextGatePrune(room);
  if (room.status === 'lobby') sendLobby(room); else sendGameState(room);
  // All-bot auto-end (Sensei 2026-11-06): if every human just dropped,
  // the 15s draw timer starts now; a rejoin cancels it.
  if (rooms.get(room.code)) checkAllBot(room);
}

function expireGrace(room, playerId) {
  room.forfeitTimers.delete(playerId);
  const player = players.get(playerId);
  if (!player || player.connected) return;
  logger.log(room, 'grace_expired', { player: playerId });
  // 2026-11-22 (Sensei): a tournament referee whose grace ran out is a
  // host gone long — arm the host-gone clock (cancelled on rejoin /
  // ref_join). Voluntary leaves never reach this function.
  const wasReferee = room.isTournament && player.watchVia === 'referee';
  if (room.isBotRoom) {
    // bot room is a solo table: it ends together with its human
    teardownBotRoom(room);
    players.delete(playerId);
    return;
  }
  if (room.status === 'playing' && !room.players.some((p) => p.id === playerId)) {
    // Misi 9: a SPECTATOR who never returns holds no seat — release
    // the membership instead of engaging any session machinery.
    rooms.removePlayer(room, playerId);
    players.delete(playerId);
    if (wasReferee) armHostGoneTimer(room);
    if (rooms.get(room.code)) sendGameState(room);
    return;
  }
  if (room.status === 'playing') {
    // 2026-11-09 (Sensei): a disconnected player who never returns
    // within grace is REMOVED firmly — no bot-held seat forever.
    // Rejoin inside grace still reclaims the seat (route rejoin
    // clears forfeitTimers + releaseTakeover). UNO needs its own
    // leave path: forfeitPlayer skips a seat the bot already took
    // over (Misi 4C guard), so the ghost seat would stay active to
    // game end — unoPlayerLeavesRoom swaps in a real bot and frees
    // the identity, exactly like a manual leave. (Both paths arm
    // checkAllBot at their tail, as before.)
    if (room.game === 'uno') {
      unoPlayerLeavesRoom(room, player);
      players.delete(playerId);
    } else {
      forfeitPlayer(room, playerId);
    }
    return;
  }
  // lobby / over: forfeitPlayer's non-playing branch releases the
  // seat and deletes the identity, as before.
  forfeitPlayer(room, playerId);
  if (wasReferee) armHostGoneTimer(room);
}

// ---------------- Misi 4C: bot takeover of a disconnected seat ----------------
// Arm the takeover timer for a disconnected human seat in a game in
// progress. Called on disconnect, and at game start for seats whose
// human was already gone (they never got a disconnect event in-game).
function armTakeover(room, player) {
  if (room.isBotRoom || player.isBot || player.takenOver || player.connected) return;
  if (room.takeoverTimers.has(player.id)) return;
  const tt = setTimeout(() => engageTakeover(room, player.id), TAKEOVER_MS);
  room.takeoverTimers.set(player.id, tt);
}

function engageTakeover(room, playerId) {
  room.takeoverTimers.delete(playerId);
  const player = room.players.find((p) => p.id === playerId);
  if (!player || player.connected || player.isBot || player.takenOver) return;
  if (!rooms.get(room.code) || room.status !== 'playing') return;
  player.takenOver = true;
  // the room sees the seat change hands (name + "bot") at once
  sendGameState(room);
  driveTakenSeat(room, player);
}

// Start (or resume) bot play for a taken-over seat, per game type.
// Ludo has no separate driver: scheduleLudoBot (via ludoSync's chain)
// moves any seatDriven seat, so a taken-over seat just needs a nudge
// when it is already its turn — without resetting the turn timer.
function driveTakenSeat(room, player) {
  if (room.game === 'uno') scheduleBotIfNeeded(room);
  else if (room.game === 'chess') scheduleChessTakeover(room);
  else if (room.game === 'truth') scheduleTruthBots(room);
  else if (room.game === 'ludo') { sendGameState(room); scheduleLudoBot(room); }
  else if (room.game === 'rocket') {
    rocketNextGatePrune(room); // leaver/surrenderer stops gating
    sendGameState(room); scheduleRocketBot(room);
  }
}

// The human is back: hand the seat back. Any bot move already
// scheduled re-checks seatDriven() when it fires, so nothing moves
// for a reclaimed seat.
function releaseTakeover(room, player) {
  const tt = room.takeoverTimers.get(player.id);
  if (tt) { clearTimeout(tt); room.takeoverTimers.delete(player.id); }
  // A surrendered seat is bot-driven for the rest of the game and can
  // never be reclaimed (rejoin_game validates this too — this guard
  // covers the disconnect-rejoin path as well).
  if (player.surrendered) return;
  // Permanent leave (Sensei 2026-11-05): the bot keeps the seat forever.
  if (player.leftPermanently) return;
  if (player.takenOver) player.takenOver = false;
}

// ---------------- Ludo AFK (Sensei 2026-11-05) ----------------
// Multiplayer Ludo only: a human who does not act within LUDO_AFK_MS of
// their turn is taken over by a bot (takenOver=true). They can reclaim
// with 'ludo_reclaim' — unless they left via the button (leftPermanently).
// MODULE-LEVEL functions (QC 2026-11-05: nesting these inside another
// function made them invisible to ludoSync/teardownBotRoom/ludoFinish).
function clearLudoAfk(room, playerId) {
  if (!room.ludoAfkTimers) return;
  const t = room.ludoAfkTimers.get(playerId);
  if (t) { clearTimeout(t); room.ludoAfkTimers.delete(playerId); }
}
function clearAllLudoAfk(room) {
  if (!room.ludoAfkTimers) return;
  for (const t of room.ludoAfkTimers.values()) clearTimeout(t);
  room.ludoAfkTimers.clear();
}
function armLudoAfk(room, player) {
  if (room.game !== 'ludo' || room.isBotRoom || room.status !== 'playing') return;
  if (!player || player.isBot || player.takenOver || player.leftPermanently) return;
  if (!room.ludoAfkTimers) room.ludoAfkTimers = new Map();
  clearLudoAfk(room, player.id);
  const t = setTimeout(() => engageLudoAfk(room, player.id), LUDO_AFK_MS);
  room.ludoAfkTimers.set(player.id, t);
}
function engageLudoAfk(room, playerId) {
  if (room.ludoAfkTimers) room.ludoAfkTimers.delete(playerId);
  const player = room.players.find((p) => p.id === playerId);
  if (!player || player.isBot || player.takenOver || player.leftPermanently) return;
  if (!rooms.get(room.code) || room.status !== 'playing' || room.game !== 'ludo') return;
  if (!room.ludo || room.ludo.st.over) return;
  // Only AFK if it is still their turn (a stale timer is harmless).
  if (room.ludo.st.turn !== player.seat) return;
  player.takenOver = true;
  sendGameState(room);
  scheduleLudoBot(room);
}

// ---------------- Rocket AFK (Sensei 2026-12-27) ----------------
// Multiplayer Rocket only: a human who does not roll within
// ROCKET_AFK_MS of their turn is taken over by a bot (takenOver=true).
// They can reclaim with 'rocket_reclaim' — unless they left via the
// button (leftPermanently). Mirrors the Ludo AFK block above.
function clearRocketAfk(room, playerId) {
  if (!room.rocketAfkTimers) return;
  const t = room.rocketAfkTimers.get(playerId);
  if (t) { clearTimeout(t); room.rocketAfkTimers.delete(playerId); }
}
function clearAllRocketAfk(room) {
  if (!room.rocketAfkTimers) return;
  for (const t of room.rocketAfkTimers.values()) clearTimeout(t);
  room.rocketAfkTimers.clear();
}
function armRocketAfk(room, player) {
  if (room.game !== 'rocket' || room.isBotRoom || room.status !== 'playing') return;
  if (room.rocketNextGate) return; // Next gate: AFK clock starts at gate open
  if (!player || player.isBot || player.takenOver || player.leftPermanently) return;
  if (!room.rocketAfkTimers) room.rocketAfkTimers = new Map();
  clearRocketAfk(room, player.id);
  const t = setTimeout(() => engageRocketAfk(room, player.id), ROCKET_AFK_MS);
  room.rocketAfkTimers.set(player.id, t);
}
function engageRocketAfk(room, playerId) {
  if (room.rocketAfkTimers) room.rocketAfkTimers.delete(playerId);
  const player = room.players.find((p) => p.id === playerId);
  if (!player || player.isBot || player.takenOver || player.leftPermanently) return;
  if (!rooms.get(room.code) || room.status !== 'playing' || room.game !== 'rocket') return;
  if (!room.rocket || room.rocket.st.over) return;
  if (room.rocket.st.turn !== player.seat) return;
  player.takenOver = true;
  rocketNextGatePrune(room);
  sendGameState(room);
  scheduleRocketBot(room);
}

// ---------------- Misi 9: room membership & sessions ----------------
// room.players is the SESSION roster (seat order — the engine contract
// never changes); room.spectators holds members who watch. Moving
// between the lists is how "keluar game" (to the room lobby) differs
// from "keluar room" (membership released, see leave_room).
function moveToSpectators(room, player) {
  const i = room.players.findIndex((p) => p.id === player.id);
  if (i < 0) return;
  room.players.splice(i, 1);
  room.players.forEach((p, idx) => { p.seat = idx; });
  player.seat = -1;
  player.inSession = false;
  room.spectators.push(player);
}

function moveToPlayers(room, player) {
  const i = room.spectators.findIndex((p) => p.id === player.id);
  if (i < 0) return;
  room.spectators.splice(i, 1);
  player.seat = room.players.length;
  player.inSession = true;
  player.watchVia = null;
  room.players.push(player);
}

// 2026-11-11 (Sensei, bug "tiba-tiba jadi penonton"): a reconnect can
// leave a STALE spectator entry for the same identity in the room —
// the rejoin path drops the transient hello identity from `players`
// but never from `room.spectators`, so sendGameState keeps sending
// that entry's spectating=true snapshot to the live socket AFTER the
// real seat's spectating=false snapshot, and the spectator snapshot
// wins in the client. Sweep the room's spectators for entries that
// are the same identity as a seated player: same verified uid
// (logged-in), or the same live socket (the transient identity was
// created on this very connection). Only spectators are removed —
// never room.players (dropping a seat mid-game would shift the
// engine's seat indexes). Returns how many ghost entries were cut.
function dedupeSpectatorGhosts(room, player) {
  if (!room || !player) return 0;
  let removed = 0;
  for (let i = room.spectators.length - 1; i >= 0; i--) {
    const s = room.spectators[i];
    if (s.id === player.id) continue;
    const sameUid = !!(player.uid && s.uid && s.uid === player.uid);
    const sameSocket = !!(player.socket && s.socket && s.socket === player.socket);
    if (!sameUid && !sameSocket) continue;
    room.spectators.splice(i, 1);
    removed++;
  }
  if (removed > 0) logger.log(room, 'spectator_ghost', { player: player.id, removed });
  return removed;
}

// ---------------- Tournament (Sensei 2026-11-21) ----------------
// The referee is a special spectator (watchVia 'referee'): they watch
// the game with every player's hand visible (UNO) and hold the
// pause/kick/destroy powers. Their identity is the verified login uid
// stored in room.refereeId — proven at room creation and at ref_join.
// The per-message check below only needs the server-set role, because
// watchVia is never taken from client input.
function refereeOf(room) {
  return room.spectators.find((p) => p.watchVia === 'referee') || null;
}

function isReferee(room, player) {
  return !!player && player.watchVia === 'referee'
    && room.spectators.some((p) => p.id === player.id);
}

// Shared guard for the ref_* messages: tournament room + the sender
// is that room's referee. Sends the error itself; returns false when
// the caller must stop.
function requireReferee(room, player, ws) {
  if (!room.isTournament) { sendError(ws, 'Ini bukan room turnamen'); return false; }
  if (!isReferee(room, player)) { sendError(ws, 'Hanya wasit yang bisa melakukan ini'); return false; }
  return true;
}

// Shared tail of every kick: cut the room binding and tell the
// target's client to leave. The caller sets surrendered/kicked when
// the seat placeholder stays in the roster (UNO/Ludo/Chess — the
// flags zero the coins); Truth removes the player from the roster
// instead, so absence alone pays 0 (see refKickTruth).
function refKickCommon(room, target) {
  voiceOnLeaveRoom(target, room);
  target.roomCode = null;
  if (target.socket) send(target.socket, { type: 'left_room', reason: 'kicked_by_referee' });
}

// UNO kick (Sensei 2026-11-21): the hand returns to the deck and is
// shuffled; the seat deactivates; the turn moves to the next active
// seat. One active seat left = that player wins; none left = the
// game ends with no winner. Mirrors forfeitPlayer's UNO branch —
// except a kicked seat is NEVER bot-held (no takenOver guard: an
// AFK seat the bot already drives is still kickable).
function refKickUno(room, referee, target) {
  const u = room.uno;
  const seat = target.seat;
  if (!u.active[seat]) { sendError(referee.socket, 'Pemain itu sudah keluar dari game'); return; }
  if (uno.isFinished(u.st, seat)) { sendError(referee.socket, 'Pemain itu sudah finis'); return; }
  // Misi 10: leaving mid-window cancels the phase safely (same as
  // forfeit) — the turn timer died with the phase, so it restarts
  // below when the game continues.
  const hadPhase = !!(u.st.negateWindow || u.st.giftPhase);
  if (u.st.negateWindow) uno.closeNegateWindow(u.st);
  if (u.st.giftPhase) uno.cancelGiftPhase(u.st);
  clearNegateTimer(room);
  for (const c of u.st.hands[seat]) u.st.deck.push(c);
  u.st.hands[seat] = [];
  uno.shuffle(u.st.deck);
  u.active[seat] = false;
  target.active = false;
  target.surrendered = true; // 0 Coin/XP (coinsForEntry checks this first)
  target.kicked = true;
  refKickCommon(room, target);
  unoFixTurn(room);
  const remaining = u.active.map((a, i) => (a ? i : -1)).filter((i) => i >= 0);
  logger.log(room, 'ref_kick', { by: referee.id, target: target.id, game: 'uno' });
  broadcast(room, { type: 'chat', from: 'Sistem', text: `${dispName(target)} di-kick wasit — kartunya kembali ke deck.` });
  if (remaining.length <= 1 && !u.st.over) {
    u.st.over = { winner: remaining[0] ?? -1, reason: 'kicked' };
    room.status = 'over';
    clearTurnTimer(room);
    broadcast(room, gameOverPayload(room, u.st.over));
    endToLobby(room);
    return;
  }
  if (hadPhase) startTurnTimer(room);
  sendGameState(room);
  scheduleBotIfNeeded(room);
}

// Ludo kick (Sensei 2026-11-21): every pawn leaves the board (the
// seat empties); the turn skips the seat. One active seat left =
// that player wins; none left = no winner. The engine already skips
// inactive seats (nextPlayer/checkWinner), so the kick only has to
// empty the seat and clean up any pending attack/defense/capture
// naming it — then advance or resume the flow once.
function refKickLudo(room, referee, target) {
  const st = room.ludo.st;
  const seat = target.seat;
  const ps = st.players[seat];
  if (!ps || !ps.active) { sendError(referee.socket, 'Pemain itu sudah keluar dari game'); return; }
  target.surrendered = true; // 0 Coin/XP (coinsForEntry checks this first)
  target.kicked = true;
  refKickCommon(room, target);
  // Empty the seat: pawns off the board, effects cleared.
  ps.active = false;
  for (const t of ps.tokens) t.progress = -1;
  for (let i = 0; i < 4; i++) {
    st.frozen[seat][i] = 0; st.burning[seat][i] = 0; st.chill[seat][i] = 0;
    if (st.shield) st.shield[seat][i] = 0;
  }
  st.poisoned[seat] = 0; st.stunned[seat] = 0; st.boltLuck[seat] = 0; st.poisonHalved[seat] = 0;
  if (st.pendingCapture && st.pendingCapture.seat === seat) st.pendingCapture = null;
  // clearAttack also clears pendingMove — capture it first so a
  // fizzled attack can resume the caster's move below.
  const pending = st.pendingMove;
  // A pending attack naming this seat: a caster kick forfeits the
  // attack outright; a target kick drops the target (an attack with
  // no targets left fizzles and the caster's move resumes).
  let fizzledAttack = false;
  if (st.attack) {
    if (st.attack.caster === seat) {
      ludo.clearAttack(st);
    } else {
      st.attack.targets = st.attack.targets.filter((t) => t.player !== seat);
      if (!st.attack.targets.length) {
        ludo.clearAttack(st);
        fizzledAttack = true;
      }
    }
  }
  // A pending defense prompt naming this seat as victim: drop the
  // victim; with no victims left the attack fizzles the same way.
  const cd = room.ludo.cards;
  if (cd && cd.pendingDefense && cd.pendingDefense.victims[seat] !== undefined) {
    delete cd.pendingDefense.victims[seat];
    if (!Object.keys(cd.pendingDefense.victims).length) {
      cards.clearDefenseTimer(cd);
      cd.pendingDefense = null;
      ludo.clearAttack(st);
      fizzledAttack = true;
    }
  }
  logger.log(room, 'ref_kick', { by: referee.id, target: target.id, game: 'ludo' });
  broadcast(room, { type: 'chat', from: 'Sistem', text: `${dispName(target)} di-kick wasit — pionnya dikosongkan dari papan.` });
  // The kicked seat's turn ends at once — it forfeits the rest of
  // its turn (including any extra roll); endTurn skips inactive
  // seats, so the next active player rolls.
  if (st.turn === seat) ludo.endTurn(st);
  else if (fizzledAttack && pending) ludoAfterMove(room, pending);
  if (room.status !== 'playing' || st.over) return; // the resumed flow ended the game
  const active = st.players.filter((p) => p.active);
  if (active.length <= 1) {
    if (active.length === 1) {
      st.winner = st.players.indexOf(active[0]);
      st.over = true;
      st.phase = ludo.PHASE_OVER;
      // Send the final board BEFORE the game-over modal, like
      // ludoAfterMove does for a normal win.
      sendGameState(room);
      ludoFinish(room);
    } else {
      // No active seat left: no winner (draw), no coins — every
      // player was kicked (all surrendered, so coinsForEntry pays 0).
      room.status = 'over';
      clearTurnTimer(room);
      clearAllLudoAfk(room);
      if (room.ludo.cards) cards.clearDefenseTimer(room.ludo.cards);
      broadcast(room, gameOverPayload(room, { winner: null, reason: 'kicked' }));
      endToLobby(room);
    }
    return;
  }
  ludoSync(room);
}

// Chess kick (Sensei 2026-11-21): no pieces can be returned — the
// opponent wins, like a forfeit. (The scheme flags this as a
// derivation Sensei has not confirmed specifically for chess.)
function refKickChess(room, referee, target) {
  const winnerColor = target.seat === 0 ? 'b' : 'w';
  target.surrendered = true; // 0 Coin/XP (coinsForEntry checks this first)
  target.kicked = true;
  refKickCommon(room, target);
  room.chess.over = {
    result: winnerColor === 'w' ? '1-0' : '0-1', reason: 'kicked',
    leaverId: target.id,
  };
  room.status = 'over';
  clearTurnTimer(room);
  logger.log(room, 'ref_kick', { by: referee.id, target: target.id, game: 'chess' });
  broadcast(room, { type: 'chat', from: 'Sistem', text: `${dispName(target)} di-kick wasit — lawan menang.` });
  broadcast(room, gameOverPayload(room, { ...room.chess.over, winnerColor }));
  endToLobby(room);
}

// Truth kick (Sensei 2026-11-21): the player leaves the rotation and
// their points are void (0), like a surrender. The roster removal
// mirrors forfeitPlayer's truth branch — the engine keeps the ghost
// seat (turn timers auto-pass it) and the room keeps playing; only
// when NO player remains does the game end with no winner (draw).
function refKickTruth(room, referee, target) {
  const st = room.truth.st;
  const ep = st.players.find((p) => p.id === target.id);
  if (!ep) { sendError(referee.socket, 'Pemain itu sudah keluar dari game'); return; }
  ep.points = 0;
  refKickCommon(room, target);
  rooms.removePlayer(room, target.id);
  logger.log(room, 'ref_kick', { by: referee.id, target: target.id, game: 'truth' });
  broadcast(room, { type: 'chat', from: 'Sistem', text: `${dispName(target)} di-kick wasit — poinnya hangus.` });
  if (!rooms.get(room.code)) return; // defensive: the room is gone
  if (room.players.length === 0) {
    room.status = 'over';
    room.truthStage = null;
    clearTurnTimer(room);
    clearTruthBotTimers(room);
    broadcast(room, gameOverPayload(room, { reason: 'kicked', awards: null }));
    endToLobby(room);
    return;
  }
  sendGameState(room);
}

// Mid-game referee kick (Sensei 2026-11-21): the referee's kick is
// NOT a forfeit and NOT a bot takeover — the seat empties per game
// (§3.3): UNO cards return to the deck, Ludo pawns leave the board,
// chess is a win for the opponent, truth voids the points. The
// kicked player always scores 0 Coin/XP.
function refKickPlaying(room, referee, target) {
  if (room.game === 'uno') refKickUno(room, referee, target);
  else if (room.game === 'ludo') refKickLudo(room, referee, target);
  else if (room.game === 'chess') refKickChess(room, referee, target);
  else if (room.game === 'truth') refKickTruth(room, referee, target);
  else sendError(referee.socket, 'Game tidak dikenal');
}

// ---------------- Tournament pause (Sensei 2026-11-21, Fase 2) ----------------
// The referee may freeze a game for at most 5 minutes (PAUSE_MAX_MS,
// keputusan no. 1); the game auto-resumes when the cap hits. Every
// game clock freezes: the turn timer (all games), the truth stage
// timer (same handle + its stored callback), the UNO negate/gift
// window, the Ludo defense prompt, bot think timers and Ludo AFK
// timers. Disconnect behavior (reconnect grace, bot takeover) is NOT
// frozen — it is independent of game flow, and a paused game must
// not trap a disconnected seat.

// Freeze every game clock, remembering each one's remaining time.
function freezeRoomTimers(room) {
  // Turn timer (all games) / truth stage timer (same handle).
  // For truth, the stage callback stays in room.truthTimerFn —
  // clearTurnTimer deliberately does not void it (see its note),
  // so resume can re-arm the same stage with the frozen remaining.
  if (room.timer) {
    room.pausedRemainingMs = room.deadline ? Math.max(0, room.deadline - Date.now()) : null;
    clearTurnTimer(room);
  } else {
    room.pausedRemainingMs = null;
  }
  // UNO negate window / gift phase (one handle, one endsAt at a time).
  room.pausedNegate = null;
  if (room.negateTimer) {
    const endsAt = room.negateEndsAt || room.giftEndsAt;
    room.pausedNegate = {
      kind: room.negateEndsAt ? 'negate' : 'gift',
      remainingMs: endsAt ? Math.max(0, endsAt - Date.now()) : 0,
    };
    clearNegateTimer(room);
  }
  // Ludo defense prompt (deadlineMs is stored on the prompt itself).
  room.pausedDefense = null;
  const cd = room.ludo && room.ludo.cards;
  if (cd && cd.pendingDefense && cd.pendingDefense.timer) {
    const pd = cd.pendingDefense;
    room.pausedDefense = { remainingMs: Math.max(0, pd.deadlineMs - Date.now()) };
    clearTimeout(pd.timer);
    pd.timer = null;
  }
  // Bot think timers + Ludo AFK: freshly re-armed on resume (their
  // remaining time is not worth preserving — a bot "thinking" for
  // 2s more or less changes nothing).
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  clearTruthBotTimers(room);
  clearAllLudoAfk(room);
  clearAllRocketAfk(room);
}

// Re-arm every frozen clock with its remaining time.
function resumeRoomTimers(room) {
  // Turn timer / truth stage timer.
  if (room.pausedRemainingMs !== null && room.pausedRemainingMs !== undefined) {
    if (room.game === 'truth' && room.truthTimerFn) {
      const fn = room.truthTimerFn;
      room.truthTimerFn = null; // consumed exactly once
      truthSetTimer(room, room.pausedRemainingMs, fn);
    } else {
      startTurnTimer(room, room.pausedRemainingMs);
    }
  }
  room.pausedRemainingMs = null;
  // UNO negate window / gift phase.
  if (room.pausedNegate) {
    const p = room.pausedNegate;
    room.pausedNegate = null;
    if (p.kind === 'negate') armNegateTimer(room, p.remainingMs);
    else armGiftTimer(room, p.remainingMs);
  }
  // Ludo defense prompt.
  if (room.pausedDefense) {
    const cd = room.ludo && room.ludo.cards;
    const pd = cd && cd.pendingDefense;
    if (pd) {
      pd.deadlineMs = Date.now() + room.pausedDefense.remainingMs;
      armDefenseTimer(room, pd, room.pausedDefense.remainingMs);
    }
    room.pausedDefense = null;
  }
  // Bots + Ludo AFK, freshly re-armed. (Chess AI is a no-op here:
  // scheduleChessAiIfNeeded only runs in bot rooms, and tournament
  // rooms are humans-only — called anyway so a future AI seat
  // resumes correctly.)
  if (room.game === 'uno') scheduleBotIfNeeded(room);
  else if (room.game === 'ludo') {
    scheduleLudoBot(room);
    // AFK belongs to the turn holder only (see ludoSync's arming) —
    // re-arm exactly that seat, fresh.
    const st = room.ludo.st;
    const cur = room.players[st.turn];
    if (cur && !cur.isBot && !cur.takenOver && !cur.surrendered
      && st.players[st.turn] && st.players[st.turn].active) armLudoAfk(room, cur);
  } else if (room.game === 'rocket') {
    scheduleRocketBot(room);
    const st = room.rocket.st;
    const cur = room.players[st.turn];
    if (cur && !cur.isBot && !cur.takenOver && !cur.surrendered) armRocketAfk(room, cur);
  } else if (room.game === 'chess') scheduleChessAiIfNeeded(room);
  else if (room.game === 'truth') scheduleTruthBots(room);
}

// Drop all pause state (a game that ends while paused — kick or
// surrender during the pause — leaves nothing behind for the next
// match). Called from backToLobby; the live pause path clears its
// own fields as it consumes them.
function clearPauseState(room) {
  if (room.pauseTimer) { clearTimeout(room.pauseTimer); room.pauseTimer = null; }
  room.paused = false;
  room.pauseStartedAt = null;
  room.pausedRemainingMs = null;
  room.pausedNegate = null;
  room.pausedDefense = null;
  room.truthTimerFn = null;
}

function pauseGame(room, referee) {
  room.paused = true;
  room.pauseStartedAt = Date.now();
  freezeRoomTimers(room);
  // The 5-minute cap (keputusan no. 1): the game auto-resumes when
  // the cap hits — a referee who walks away cannot freeze a game
  // forever. The callback re-checks: the game may have ended or
  // been resumed by hand meanwhile.
  if (room.pauseTimer) clearTimeout(room.pauseTimer);
  room.pauseTimer = setTimeout(() => {
    room.pauseTimer = null;
    if (!rooms.get(room.code) || room.status !== 'playing' || !room.paused) return;
    resumeGame(room, { auto: true });
  }, PAUSE_MAX_MS);
  logger.log(room, 'ref_pause', { by: referee.id });
  broadcast(room, { type: 'chat', from: 'Sistem', text: 'Game dijeda wasit — maks 5 menit, lalu lanjut otomatis.' });
  sendGameState(room);
}

function resumeGame(room, opts) {
  if (!room.paused) return;
  const auto = !!(opts && opts.auto);
  if (room.pauseTimer) { clearTimeout(room.pauseTimer); room.pauseTimer = null; }
  room.paused = false;
  room.pauseStartedAt = null;
  resumeRoomTimers(room);
  logger.log(room, auto ? 'ref_auto_resume' : 'ref_resume', { room: room.code });
  broadcast(room, { type: 'chat', from: 'Sistem', text: auto ? 'Waktu jeda habis — game lanjut otomatis.' : 'Wasit melanjutkan game.' });
  sendGameState(room);
}

// ---------------- Opsi B: dealer (bot) ----------------
// The dealer owns the room lifecycle: it starts the 5s countdown when
// everyone is Ready, and starts the game when the countdown fires.
// Countdown rules (Sensei 2026-11-05): it cancels when anyone
// un-Readies, leaves, a new player joins, or the leader changes a
// setting. There is no automatic kick — the leader kicks by hand.

function allHumansReady(room) {
  // Tournament (Sensei 2026-11-21): the referee never Readies — they
  // are not a player, so they must not block the dealer countdown.
  const humans = [...room.players, ...room.spectators].filter((p) => !p.isBot && !p.inactive && p.watchVia !== 'referee');
  if (humans.length < 2) return false;
  // 2026-11-06 (Sensei, bug: Ludo tanpa bot 2 pemain tidak start):
  // Ludo tanpa bot TIDAK lagi butuh 4 manusia — game 2-3 pemain jalan
  // dengan kursi kosong yang di-skip engine (active seats). Syarat
  // tinggal: minimal 2 manusia, semua Ready.
  return humans.every((p) => room.ready.has(p.id));
}

function startDealerCountdown(room, onFire) {
  rooms.cancelCountdown(room);
  room.countdownEndsAt = Date.now() + COUNTDOWN_MS;
  room.countdownTimer = setTimeout(() => {
    rooms.cancelCountdown(room);
    if (!rooms.get(room.code)) return;
    onFire();
  }, COUNTDOWN_MS);
  if (room.status === 'lobby') sendLobby(room);
}

// 2026-11-06 (Fase 1): cancel a running dealer countdown AND log it
// — but only when a countdown is actually running. The internal
// cancels (backToLobby, resetPoolRoom, startSession) stay silent:
// the countdown is already over there, so a line would be noise.
function cancelCountdownLogged(room, reason, player) {
  if (!room.countdownTimer) return;
  logger.log(room, 'countdown_cancel', { reason, player: player ? player.id : null });
  rooms.cancelCountdown(room);
}

// Lobby: everyone Ready (min 2 humans) -> 5s countdown -> game starts.
function maybeStartLobbyCountdown(room) {
  if (room.isBotRoom || room.status !== 'lobby') return;
  if (room.countdownTimer) return;
  if (!allHumansReady(room)) return;
  logger.log(room, 'countdown_start', { secs: Math.ceil(COUNTDOWN_MS / 1000) });
  startDealerCountdown(room, () => dealerStartGame(room));
}

// Lobby countdown fired: the dealer starts a fresh session.
function dealerStartGame(room) {
  if (!rooms.get(room.code)) return;
  if (room.status !== 'lobby' || room.isBotRoom) return;
  if (room.players.length < 2) return;
  rooms.cancelCountdown(room);
  startSession(room);
}

// Opsi B: a pool room is never destroyed. When its session dies with
// no humans left (or it is emptied any other way), reset it to a clean
// empty lobby: drop bot players from the global map, clear the member
// lists and all session state, so the next players find a fresh room.
function resetPoolRoom(room) {
  for (const p of [...room.players, ...room.spectators]) {
    if (p.isBot) players.delete(p.id);
    p.roomCode = null;
    p.surrendered = false;
  }
  room.players = [];
  room.spectators = [];
  if (room.allBotTimer) { clearTimeout(room.allBotTimer); room.allBotTimer = null; }
  if (room.allBotGraceTimer) { clearTimeout(room.allBotGraceTimer); room.allBotGraceTimer = null; }
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  room.leaderId = null;
  room.ready.clear();
  rooms.cancelCountdown(room);
  room.uno = null;
  room.ludo = null;
  clearRocketNextGate(room);
  room.rocket = null;
  stopTowerLoop(room);
  room.tower = null;
  room.chess = null;
  room.truth = null;
  room.truthStage = null;
  room.status = 'lobby';
  clearTurnTimer(room);
  clearRoomIdle(room);
}

// No new session: the room returns to its lobby with every member a
// plain member again (spectators merge back into the players list).
function backToLobby(room) {
  // Tournament pause (Sensei 2026-11-21, Fase 2): a game that ends
  // while paused leaves no pause behind for the next match.
  clearPauseState(room);
  // 2026-11-06 (bug Ludo tanpa bot): buang placeholder kursi kosong —
  // mereka hanya hidup selama session, jangan ikut ke lobby (dan jangan
  // sampai kepilih jadi leader di bawah).
  room.players = room.players.filter((p) => !p.inactive);
  // Tournament (Sensei 2026-11-21): the referee NEVER becomes a
  // player — they stay a spectator for the next match.
  for (const p of [...room.spectators]) {
    if (p.watchVia === 'referee') continue;
    moveToPlayers(room, p);
  }
  // Voluntary leavers (leave_game / surrender) kept their seat during
  // the game but are no longer members — drop them now instead of
  // showing them as ghost lobby members. Their roomCode is null,
  // which is exactly how they are told apart from members.
  for (const p of [...room.players]) {
    if (p.roomCode !== room.code) rooms.removePlayer(room, p.id);
  }
  for (const p of room.players) { p.inSession = true; p.surrendered = false; }
  room.uno = null;
  room.ludo = null;
  clearRocketNextGate(room);
  room.rocket = null;
  room.chess = null;
  room.truth = null;
  room.truthStage = null;
  room.status = 'lobby';
  clearTurnTimer(room);
  if (room.allBotGraceTimer) { clearTimeout(room.allBotGraceTimer); room.allBotGraceTimer = null; }
  if (room.allBotTimer) { clearTimeout(room.allBotTimer); room.allBotTimer = null; }
  room.ready.clear();
  rooms.cancelCountdown(room);
  if (room.players.length === 0) {
    // Opsi B: pool rooms persist empty for the next players.
    // A tournament room persists while its referee stays — the lobby
    // waits for the next match's players (the referee's client needs
    // the lobby snapshot to render it; leader is null until someone
    // joins and becomes leader via addPlayer).
    const tournamentAlive = room.isTournament && !!refereeOf(room);
    if (!room.isPoolRoom && !tournamentAlive) rooms.destroy(room.code);
    clearRoomIdle(room);
    if (tournamentAlive) { room.leaderId = null; sendLobby(room); }
    return;
  }
  if (!room.players.some((p) => p.id === room.leaderId)) room.leaderId = room.players[0].id;
  // 2026-11-06 (Sensei): the idle window starts when the lobby phase
  // starts — the confirm click after a game is client-side only, so the
  // return itself counts as the room's last activity.
  room.lastActivityAt = Date.now();
  armRoomIdle(room);
  sendLobby(room);
}

// Game over (Sensei 2026-11-06): no decision phase anymore. The room
// returns to its lobby with the surviving players; a rematch is decided
// in the lobby via the normal Ready flow. Ngintip spectators are
// detached — their watch ends with the game (their client shows the
// results panel with a "cari tontonan lain" button).
function endToLobby(room) {
  for (const p of [...room.spectators]) {
    if (p.watchVia !== 'ngintip') continue;
    room.spectators.splice(room.spectators.indexOf(p), 1);
    p.roomCode = null;
  }
  backToLobby(room);
}

// ---------------- Idle-room auto-kick (Sensei 2026-11-06) ----------------
// A lobby that sees no activity at all for ROOM_IDLE_MS is emptied:
// every member still stuck there is kicked, but the pool room itself
// is never destroyed — it stays a visible, joinable lobby (and the
// leader-takeover flow is untouched). The timer is room-wide: any
// action by any member resets it for everyone. A live voice mic holds
// the room instead (Sensei 2026-11-19): talking players are not idle.
function clearRoomIdle(room) {
  if (room.idleTimer) { clearTimeout(room.idleTimer); room.idleTimer = null; }
}
function armRoomIdle(room) {
  clearRoomIdle(room);
  if (room.status !== 'lobby') return;
  if (rooms.memberCount(room) === 0) return;
  // 2026-11-22 (Sensei): tournament lobbies are never idle-kicked —
  // a referee waiting for players is normal, and the room must stand
  // until the host destroys it or is gone long (host-gone timer).
  if (room.isTournament) return;
  room.idleTimer = setTimeout(() => kickIdleRoom(room), ROOM_IDLE_MS);
}
function touchRoom(room) {
  room.lastActivityAt = Date.now();
  if (room.status !== 'lobby') { clearRoomIdle(room); return; }
  armRoomIdle(room);
}
// Messages that are NOT room activity: the 15s heartbeat ping, the 5s
// client_log telemetry flush, and browsing the room/watch lists.
const ROOM_IDLE_IGNORED = new Set(['ping', 'client_log', 'list_rooms', 'watch_list', 'list_tournament_rooms', 'claim_daily', 'claim_mission', 'buy_item', 'spin', 'leaderboard', 'set_skins', 'set_profile', 'inbox', 'inbox_read', 'claim_gift']);
// Tournament pause (Sensei 2026-11-21): game moves rejected while a
// game is paused. Everything else stays open — chat, ref_kick,
// ref_resume, leave_game, surrender, leave_room, rejoin_game, voice.
// (There is no uno_uno message: the UNO! shout rides in uno_play.)
const PAUSED_MOVE_TYPES = new Set([
  'chess_move',
  'uno_play', 'uno_draw', 'uno_pass', 'uno_negate', 'uno_reset', 'uno_gift',
  'ludo_roll', 'ludo_move', 'ludo_next', 'ludo_capture_choose', 'ludo_attack',
  'ludo_card_draw', 'ludo_card_save', 'ludo_card_return', 'ludo_card_use',
  'ludo_card_discard', 'ludo_card_defense', 'ludo_reclaim',
  'rocket_roll', 'rocket_reclaim', 'rocket_next',
  'truth_ask', 'truth_ask_question', 'truth_answer', 'truth_pass',
  'truth_react', 'truth_kurang_greget', 'truth_next',
]);
function touchRoomFor(player, type) {
  if (ROOM_IDLE_IGNORED.has(type)) return;
  if (!player.roomCode) return;
  const room = rooms.get(player.roomCode);
  if (room) touchRoom(room);
}
function kickIdleRoom(room) {
  room.idleTimer = null;
  if (rooms.get(room.code) !== room) return; // room was destroyed meanwhile
  if (room.status !== 'lobby') return;
  if (rooms.memberCount(room) === 0) return;
  if (room.isTournament) return; // defensive: armRoomIdle never arms one
  // Defensive: the timer is re-armed on every action, so a fire means
  // a full quiet window — but never kick on a stale timer.
  if (Date.now() - room.lastActivityAt < ROOM_IDLE_MS) { armRoomIdle(room); return; }
  // Voice chat (Sensei 2026-11-19): a live mic holds the room —
  // players talking over voice are not idle even though no WS message
  // flows (audio is peer-to-peer). Re-arm and check again next window;
  // once every mic is off, muted, or gone, the next fire kicks as
  // usual (the mute/leave message itself re-arms the timer, so the
  // room then gets one normal quiet window).
  const liveMics = voice.liveMicPlayers(room);
  if (liveMics.length > 0) {
    logger.log(room, 'idle_held_voice', { players: liveMics.map((p) => p.id) });
    armRoomIdle(room);
    return;
  }
  const kicked = [...room.players, ...room.spectators].map((p) => p.id);
  logger.log(room, 'idle_kick', { kicked });
  for (const p of [...room.players, ...room.spectators]) {
    if (p.isBot) {
      rooms.removePlayer(room, p.id);
      players.delete(p.id);
      continue;
    }
    if (p.connected && p.socket) send(p.socket, { type: 'left_room', reason: 'idle' });
    rooms.removePlayer(room, p.id);
    p.roomCode = null;
  }
  // The room stays: an empty pool lobby, still listed and joinable.
  clearRoomIdle(room);
}

// ---------------- Tournament host-gone (Sensei 2026-11-22) ----------------
// A tournament room is never auto-deleted — except when its host has
// been disconnected for a long time. Armed once, in expireGrace, when
// the referee's reconnect grace runs out; cancelled when the referee
// comes back (rejoin / ref_join). On fire the abandoned room is
// destroyed in any phase and every remaining member is told why.
function clearHostGoneTimer(room) {
  if (room.hostGoneTimer) { clearTimeout(room.hostGoneTimer); room.hostGoneTimer = null; }
}
function armHostGoneTimer(room) {
  clearHostGoneTimer(room);
  room.hostGoneTimer = setTimeout(() => destroyAbandonedTournament(room), TOURNAMENT_HOST_GONE_MS);
}
function destroyAbandonedTournament(room) {
  room.hostGoneTimer = null;
  if (rooms.get(room.code) !== room) return; // room was destroyed meanwhile
  const ref = refereeOf(room);
  if (ref && ref.connected) return; // the host came back meanwhile
  logger.log(room, 'tournament_host_gone', {});
  for (const m of [...room.players, ...room.spectators]) {
    m.roomCode = null;
    if (m.socket) send(m.socket, { type: 'left_room', reason: 'host_gone' });
  }
  rooms.destroy(room.code);
}

// ---------------- All-bot auto-end (Sensei 2026-11-06) ----------------
// A multiplayer session with no organic (human, connected) player left
// is pointless — bots playing alone occupy a pool room. The game ends
// as a draw (no winner, no stats) once the grace below runs out and
// the room is emptied. Spectators never count: they only watch.
// Arona AI never counts (isAI): a room with only Arona + bots is
// bot-only. A taken-over seat never counts either — its human is gone,
// even though the seat is still bot-driven.
function organicPlayers(room) {
  return room.players.filter((p) => !p.isBot && !p.isAI && !p.takenOver && p.connected);
}

function checkAllBot(room) {
  if (!room.isPoolRoom || room.isBotRoom) return;
  if (room.status !== 'playing') return;
  if (organicPlayers(room).length > 0) {
    if (room.allBotTimer) { clearTimeout(room.allBotTimer); room.allBotTimer = null; }
    if (room.allBotGraceTimer) { clearTimeout(room.allBotGraceTimer); room.allBotGraceTimer = null; }
    return;
  }
  if (room.allBotTimer || room.allBotGraceTimer) return;
  // No organic player left: 60s grace first (a disconnected human may
  // rejoin, a voluntary leaver may press Rejoin), then the existing
  // 15s draw timer. Total 75s — idempotent, never double-armed.
  const totalSecs = Math.ceil((ALL_BOT_GRACE_MS + ALL_BOT_END_MS) / 1000);
  broadcast(room, {
    type: 'chat', from: 'Sistem',
    text: `Tidak ada pemain lagi — game berakhir seri dalam ${totalSecs} detik kalau tidak ada yang kembali.`,
  });
  room.allBotGraceTimer = setTimeout(() => onAllBotGraceExpired(room), ALL_BOT_GRACE_MS);
  logger.log(room, 'allbot_grace', { secs: Math.ceil(ALL_BOT_GRACE_MS / 1000) });
}

// The 60s grace ran out with still no organic player: arm the 15s
// draw timer exactly like before (same broadcast, same timer).
function onAllBotGraceExpired(room) {
  room.allBotGraceTimer = null;
  if (!rooms.get(room.code)) return;
  if (room.status !== 'playing') return;
  if (organicPlayers(room).length > 0) return; // someone came back
  if (room.allBotTimer) return;
  broadcast(room, {
    type: 'chat', from: 'Sistem',
    text: `Tidak ada pemain lagi — game berakhir seri dalam ${Math.ceil(ALL_BOT_END_MS / 1000)} detik.`,
  });
  room.allBotTimer = setTimeout(() => endAllBot(room), ALL_BOT_END_MS);
  logger.log(room, 'allbot_armed', { secs: Math.ceil(ALL_BOT_END_MS / 1000) });
}

function drawResult(room) {
  if (room.game === 'chess') return { result: '1/2-1/2', reason: 'semua_bot', winnerColor: null };
  if (room.game === 'uno') return { winner: -1, reason: 'semua_bot' };
  if (room.game === 'ludo') return { winner: -1, reason: 'semua_bot' };
  if (room.game === 'rocket') return { winner: -1, reason: 'semua_bot' };
  if (room.game === 'tower') return { winner: -1, reason: 'semua_bot' };
  return { awards: [], reason: 'semua_bot' }; // truth
}

function endAllBot(room) {
  room.allBotTimer = null;
  if (room.allBotGraceTimer) { clearTimeout(room.allBotGraceTimer); room.allBotGraceTimer = null; }
  if (!rooms.get(room.code)) return;
  if (room.status !== 'playing') return;
  if (organicPlayers(room).length > 0) return; // someone came back
  logger.log(room, 'allbot_end', { reason: 'semua_bot' });
  const result = drawResult(room);
  if (room.game === 'chess' && room.chess) room.chess.over = { ...result };
  if (room.game === 'uno' && room.uno) room.uno.st.over = { ...result };
  if (room.game === 'ludo' && room.ludo) room.ludo.st.over = { ...result };
  if (room.game === 'rocket' && room.rocket) {
    room.rocket.st.over = true;
    room.rocket.st.phase = rocket.PHASE_OVER;
    clearAllRocketAfk(room);
  }
  if (room.game === 'truth') clearTruthBotTimers(room);
  if (room.game === 'tower') { stopTowerLoop(room); if (room.tower) room.tower.st.over = true; }
  room.status = 'over';
  clearTurnTimer(room);
  broadcast(room, gameOverPayload(room, result));
  // Opsi B: a pool room is never destroyed — reset it to an empty lobby
  // for the next players instead (spectators are detached with it; their
  // client already shows the results panel).
  if (room.isPoolRoom) resetPoolRoom(room);
  else rooms.destroy(room.code);
}

// Start a session with exactly the current room.players as the roster.
// 2026-11-06 (Sensei): no decision phase — every start is a fresh lobby
// start, so UNO scores always reset.
function startSession(room) {
  // 2026-11-06 (Sensei): a started game is not a lobby — the idle
  // watchdog stops here and restarts in backToLobby when the game ends.
  clearRoomIdle(room);
  // BUG #10 (2026-11-05): a new session starts clean — AFK/permanent-
  // leave flags from the previous session must not leak into it (a
  // player who was AFK-taken-over in the previous game would otherwise
  // start the next game bot-driven from turn 1).
  for (const p of room.players) { p.takenOver = false; p.leftPermanently = false; p.surrendered = false; p.kicked = false; }
  // A stale all-bot grace timer from the previous game must not fire
  // into this one (its fire handler re-checks, but never arm stale).
  if (room.allBotGraceTimer) { clearTimeout(room.allBotGraceTimer); room.allBotGraceTimer = null; }
  if (room.allBotTimer) { clearTimeout(room.allBotTimer); room.allBotTimer = null; }
  // 2026-11-06 (Fase 1): a fresh session id — every log line of this
  // game carries it, so server and client traces can be matched.
  room.sessionId = room.code + '-' + Date.now();
  // Fase 2: a new game may earn coins again — the per-game award
  // guard (room.coinsAwarded) resets here, nowhere else.
  room.coinsAwarded = false;
  room.ready.clear(); // Ready states are consumed by the start
  rooms.cancelCountdown(room);
  if (room.game === 'uno') {
    // Destroy the old session outright, rebuild a new one on the same
    // room (room ID kept) — the unified starter (2026-11-01, Sensei).
    startUnoSession(room, { resetScores: true });
  } else if (room.game === 'chess') {
    while (room.players.length > 2) moveToSpectators(room, room.players[room.players.length - 1]);
    room.chess = chess.newGame();
    // Anti-exploit (2026-11-08): server-owned game start for the
    // coin validator (duration); plies come from history.length - 1.
    room.chess.startedAt = Date.now();
    room.status = 'playing';
    for (const p of room.players) { p.inSession = true; armTakeover(room, p); }
    startTurnTimer(room);
    sendGameState(room);
  } else if (room.game === 'truth') {
    for (const p of room.players) p.inSession = true;
    const started = startTruthGame(room);
    if (!started.ok) backToLobby(room);
  } else if (room.game === 'ludo') {
    // 2026-11-06 (bug Ludo tanpa bot): kursi kosong diisi placeholder
    // "inactive" (bukan bot) — startLudoSession selalu berhasil selama
    // minimal 2 manusia; tidak ada lagi "bailed start" ke lobby.
    if (!startLudoSession(room)) return;
  } else if (room.game === 'rocket') {
    if (!startRocketSession(room)) return;
  } else if (room.game === 'tower') {
    if (!startTowerSession(room)) return;
  }
  // 2026-11-06 (Fase 1): the roster is final here (bots filled in,
  // seats ordered) — one line describing who plays what.
  logger.log(room, 'session_start', {
    game: room.game,
    seats: room.players.map((p) => ({
      id: p.id, nickname: p.nickname, seat: p.seat, zoneColor: p.zoneColor || null,
    })),
  });
  // All-bot auto-end (Sensei 2026-11-06): defensive — a session can only
  // start with humans Ready, but never let one start bot-only.
  checkAllBot(room);
}

// A seat the requester can take back with rejoin_game: their own
// taken-over, non-surrendered seat in a game still in progress.
function hasRejoinableSeat(player, code) {
  const room = rooms.get(code);
  if (!room || room.status !== 'playing') return false;
  return room.players.some((p) => p.id === player.id && p.takenOver && !p.surrendered);
}

// Misi 9: "keluar game" mid-session — REMOVED 2026-11-11 (Sensei):
// leave_game no longer turns the player into a spectator. It is a
// voluntary takeover now (see the leave_game case): the seat stays
// bot-held in the roster and the player leaves the room, able to
// rejoin with rejoin_game. The function is deleted, not left as dead
// code — no other caller existed.

// Misi 9: spectators watch; they never act inside the session.
function mustBePlaying(player) {
  if (player.inSession === false) {
    sendError(player.socket, 'Kamu sedang menonton — kalau mau main, masuk room yang slotnya masih available ya');
    return false;
  }
  return true;
}

// ---------------- game actions ----------------
// Unified UNO session start (2026-11-01, Sensei): the old session is
// DESTROYED outright — turn/bot/negate timers cleared, engine state
// nulled — then a brand-new session is built on the SAME room object
// (room ID / code kept). Every start path (lobby start, bot-room rematch,
// lobby rematch) routes through here, so a restart can
// never inherit stale timers, an armed bot timeout, takeover flags, or
// half-reset state — the old "sering stuck saat mulai lagi" source.
// opts: { resetScores } — true only for a fresh lobby start;
//       { prevRound } — round counter carried across sessions.
// Lucky UNO seat (2026-12-11, Sensei): the seat index of the player
// whose verified email is LUCKY_UNO_EMAIL, or -1 when that account
// is not in the room. Room.players is seat-indexed after
// shuffleSeats, so the array index IS the seat.
function luckyUnoSeat(room) {
  return room.players.findIndex((p) => p && p.email === LUCKY_UNO_EMAIL);
}

function startUnoSession(room, opts) {
  opts = opts || {};
  // --- teardown: destroy the session, keep the room ---
  clearTurnTimer(room);
  clearNegateTimer(room);
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  room.uno = null;
  // --- rebuild: a brand-new session on the same room ---
  rooms.shuffleSeats(room); // UNO: seat order reshuffled every session (Misi 2)
  const n = room.players.length;
  room.uno = {
    st: uno.newGame(n, { mode: room.unoMode || 'normal', unlimited: !!room.unoUnlimited, luckySeat: luckyUnoSeat(room) }),
    active: new Array(n).fill(true),
    round: (opts.prevRound || 0) + 1,
    startedAt: Date.now(),
  };
  if (opts.resetScores || !room.scoreBoard) room.scoreBoard = {};
  for (const p of room.players) {
    if (room.scoreBoard[p.id] === undefined) room.scoreBoard[p.id] = 0;
    p.inSession = true;
    armTakeover(room, p); // Misi 4C
  }
  room.status = 'playing';
  startTurnTimer(room);
  sendGameState(room);
  scheduleBotIfNeeded(room);
}

// Start a Ludo session (Sensei 2026-11-05, fix QC Bug #2): the engine is
// always 4 seats, so a multiplayer room with 2-3 humans gets bot fillers
// for the empty seats (same names as the solo bot room). Extra members
// beyond 4 watch as spectators. Bots are session fillers: removed and
// re-created every game, never room members.
function startLudoSession(room) {
  for (const p of [...room.players]) {
    if (p.isBot) { rooms.removePlayer(room, p.id); players.delete(p.id); }
  }
  while (room.players.length > 4) moveToSpectators(room, room.players[room.players.length - 1]);
  // 2026-11-06 (Sensei): lobby zone colors — the engine colors seats by
  // index (red 0, green 1, yellow 2, blue 3), so seat the players in
  // color order and fill the leftover colors with same-color bots.
  const COLOR_ORDER = ['red', 'green', 'yellow', 'blue'];
  const BOT_NAMES = ['Komputer Merah', 'Komputer Hijau', 'Komputer Kuning', 'Komputer Biru'];
  const seated = new Array(4).fill(null);
  const activeColors = [];
  for (const p of [...room.players]) {
    const i = COLOR_ORDER.indexOf(p.zoneColor);
    if (i < 0 || seated[i]) { moveToSpectators(room, p); continue; }
    seated[i] = p;
  }
  for (let i = 0; i < 4; i++) {
    if (seated[i]) { activeColors.push(COLOR_ORDER[i]); continue; }
    // 2026-11-06 (Sensei, bug: Ludo tanpa bot 2 pemain tidak start):
    // bot fill off — kursi kosong diisi placeholder "inactive", BUKAN
    // bot. Placeholder menjaga room.players tetap seat-indexed (seat =
    // color index) supaya room.players[st.turn] + snapshot konsisten,
    // tapi disaring dari daftar pemain yang dikirim ke klien
    // (lobbySnapshot + gameSnapshot) dan tidak pernah dapat giliran
    // (engine skip via active seats) maupun AFK takeover.
    if (room.fillBots === false) {
      seated[i] = {
        id: 'empty-' + COLOR_ORDER[i] + '-' + room.code,
        nickname: '', inactive: true, isBot: false, socket: null,
        roomCode: room.code, seat: i, connected: false, active: false,
        zoneColor: COLOR_ORDER[i],
      };
      continue;
    }
    const bp = {
      id: 'bot-' + crypto.randomUUID(),
      nickname: BOT_NAMES[i],
      isBot: true, socket: null, roomCode: room.code, seat: i, connected: true, active: true,
      zoneColor: COLOR_ORDER[i],
    };
    players.set(bp.id, bp);
    seated[i] = bp;
    activeColors.push(COLOR_ORDER[i]);
  }
  room.players = seated;
  room.players.forEach((p, idx) => { p.seat = idx; });
  // 2026-11-06 (Sensei, P5): session start time — live timer + final duration.
  // Ludo Jahat (Sensei 2026-11-09, Part 4): the room mode rides into the
  // engine — 'normal' plays classic Ludo, 'jahat' enables attack blocks.
  room.ludo = { st: ludo.newGame(activeColors, room.ludoMode || 'normal'), startedAt: Date.now(), rolls: 0, cards: cards.newCards() }; // rolls: anti-exploit coin validator (turns)
  room.status = 'playing';
  for (const p of room.players) { p.inSession = true; if (!p.inactive) armTakeover(room, p); }
  // ludoSync (bukan manual startTurnTimer+sendGameState): it also arms
  // the AFK timer for the first turn player (caught by ludo_server test).
  ludoSync(room);
  return true;
}

// Start a Rocket & Black Holes session (Sensei 2026-12-27): 2-8
// players, table cap chosen by the host in the lobby (room.rocketSize,
// default 4, set via set_rocket_size). Members beyond the cap watch
// as spectators. Bot fill (default on, leader toggle set_bot_fill
// like Ludo) fills the empty seats up to the cap with Komputer bots;
// with fill off the humans play 2-cap handed with no placeholder
// seats (the engine takes the exact player count, so room.players
// stays seat-indexed either way).
const ROCKET_BOT_NAMES = ['Komputer Pink', 'Komputer Ungu', 'Komputer Biru', 'Komputer Mint',
  'Komputer Kuning', 'Komputer Oranye', 'Komputer Merah', 'Komputer Teal'];
function rocketCap(room) {
  const cap = room.rocketSize;
  return Number.isInteger(cap) && cap >= 2 && cap <= 8 ? cap : 4;
}
function startRocketSession(room) {
  for (const p of [...room.players]) {
    if (p.isBot) { rooms.removePlayer(room, p.id); players.delete(p.id); }
  }
  const cap = rocketCap(room);
  while (room.players.length > cap) moveToSpectators(room, room.players[room.players.length - 1]);
  if (room.players.length < 2) return false;
  if (room.fillBots !== false) {
    while (room.players.length < cap) {
      const seat = room.players.length;
      const bp = {
        id: 'bot-' + crypto.randomUUID(),
        nickname: ROCKET_BOT_NAMES[seat],
        isBot: true, socket: null, roomCode: room.code, seat,
        connected: true, active: true,
      };
      players.set(bp.id, bp);
      room.players.push(bp);
    }
  }
  room.players.forEach((p, idx) => { p.seat = idx; });
  // startedAt/rolls: anti-exploit coin validator (game/coinRules.js).
  room.rocket = { st: rocket.newGame(room.players.length), startedAt: Date.now(), rolls: 0 };
  room.status = 'playing';
  for (const p of room.players) { p.inSession = true; armTakeover(room, p); }
  rocketSync(room);
  return true;
}

// Start a Tower Defense co-op session (Sensei 2026-12-28): exactly 4
// seats, one role each (dps/defense/builder/nuker). Humans keep the
// role they picked in the lobby (td_pick_role); duplicates/unpicked
// get a remaining role; bots fill every empty seat. The server ticks
// the simulation at 10Hz and broadcasts state at 5Hz.
const TOWER_BOT_NAMES = { dps: 'Komputer DPS', defense: 'Komputer Defense', builder: 'Komputer Builder', nuker: 'Komputer Nuker' };
function stopTowerLoop(room) {
  if (room.tower && room.tower.timer) { clearInterval(room.tower.timer); room.tower.timer = null; }
}
function startTowerSession(room) {
  for (const p of [...room.players]) {
    if (p.isBot) { rooms.removePlayer(room, p.id); players.delete(p.id); }
  }
  while (room.players.length > 4) moveToSpectators(room, room.players[room.players.length - 1]);
  if (room.players.length < 1) return false;
  const taken = new Set();
  for (const p of room.players) {
    if (p.tdRole && tower.ROLES.includes(p.tdRole) && !taken.has(p.tdRole)) taken.add(p.tdRole);
    else p.tdRole = null;
  }
  for (const p of room.players) {
    if (!p.tdRole) { p.tdRole = tower.ROLES.find((r) => !taken.has(r)); taken.add(p.tdRole); }
  }
  for (const role of tower.ROLES) {
    if (taken.has(role)) continue;
    const bp = {
      id: 'bot-' + crypto.randomUUID(), nickname: TOWER_BOT_NAMES[role],
      isBot: true, socket: null, roomCode: room.code, seat: room.players.length,
      connected: true, active: true, tdRole: role,
    };
    players.set(bp.id, bp);
    room.players.push(bp);
    taken.add(role);
  }
  room.players.sort((a, b) => tower.ROLES.indexOf(a.tdRole) - tower.ROLES.indexOf(b.tdRole));
  room.players.forEach((p, idx) => { p.seat = idx; });
  const roles = room.players.map((p) => p.tdRole);
  room.tower = { st: tower.newGame(roles), startedAt: Date.now(), timer: null, tickCount: 0 };
  room.status = 'playing';
  for (const p of room.players) { p.inSession = true; armTakeover(room, p); }
  sendGameState(room);
  room.tower.timer = setInterval(() => towerTick(room), 100);
  if (room.tower.timer.unref) room.tower.timer.unref();
  return true;
}
function towerTick(room) {
  if (!rooms.get(room.code) || room.game !== 'tower' || room.status !== 'playing' || !room.tower) {
    stopTowerLoop(room); return;
  }
  const t = room.tower;
  t.tickCount += 1;
  // Bots (and taken-over seats) act once a second.
  if (t.tickCount % 10 === 0) {
    room.players.forEach((p, seat) => { if (p.isBot || p.takenOver) tower.botAct(t.st, seat); });
  }
  tower.tick(t.st, 100);
  if (t.st.over) {
    stopTowerLoop(room);
    room.status = 'over';
    sendGameState(room);
    broadcast(room, gameOverPayload(room, { winner: t.st.won ? 0 : null, reason: 'tower' }));
    endToLobby(room);
    return;
  }
  if (t.tickCount % 2 === 0) sendGameState(room);
}

// Opsi B: handleStartGame dihapus — tidak ada lagi tombol "Mulai Main"
// milik host. Dealer memulai game lewat dealerStartGame() (countdown
// 5 detik setelah semua Ready) yang memanggil startSession(room,
// { fresh: true }). Mode UNO dibaca dari room.unoMode/room.unoUnlimited
// yang sudah diatur leader di lobby via 'set_uno_mode'.

function countPieces(board) {
  let n = 0;
  for (const p of board) if (p) n++;
  return n;
}

// What a chess move did, captured BEFORE it is applied (Misi 8: the
// persona skill chat triggers need the moved/captured piece types).
function chessMoveMeta(room, from, to, moverIsBot) {
  const moved = room.chess.board[from];
  const victim = room.chess.board[to];
  return {
    moverIsBot,
    movedType: moved ? moved.t : null,
    capturedType: victim ? victim.t : null,
    movedTo: to,
  };
}

function handleChessMove(player, room, data) {
  if (!mustBePlaying(player)) return;
  if (room.status !== 'playing' || !room.chess) { sendError(player.socket, 'Game belum berjalan'); return; }
  if (chessColor(player.seat) !== room.chess.turn) { sendError(player.socket, 'Bukan giliranmu'); return; }
  const from = chess.parseSq(data.from);
  const to = chess.parseSq(data.to);
  const meta = chessMoveMeta(room, from, to, !!player.isBot);
  const before = countPieces(room.chess.board);
  const r = chess.applyMove(room.chess, from, to, data.promotion);
  if (!r.ok) { sendError(player.socket, r.error === 'langkah tidak legal' ? 'Langkah tidak legal' : 'Langkah tidak valid'); return; }
  afterChessMove(room, r, { ...meta, captured: countPieces(room.chess.board) < before });
}

// Shared tail of a successful chess move (human or the VS AI persona):
// game over, or next turn + let the AI answer when it is its move.
// In VS AI rooms the persona also reacts in chat (Misi 7): captures,
// checks, and the final result get the occasional in-character line.
function afterChessMove(room, r, meta) {
  clearTurnTimer(room);
  if (r.status) {
    room.status = 'over';
    const winnerColor = r.status.result === '1-0' ? 'w' : r.status.result === '0-1' ? 'b' : null;
    sendGameState(room);
    broadcast(room, gameOverPayload(room, { ...r.status, winnerColor }));
    personaResultLine(room, winnerColor);
    endToLobby(room);
  } else {
    startTurnTimer(room);
    sendGameState(room);
    personaMoveLine(room, meta);
    scheduleChessAiIfNeeded(room);
    scheduleChessTakeover(room);
  }
}

// ----- VS AI persona chat (Misi 7) -----
function personaName(room) {
  const botPlayer = room.players.find((p) => p.isBot);
  return botPlayer ? botPlayer.nickname : 'AI';
}

function broadcastPersonaChat(room, text) {
  broadcast(room, { type: 'chat', from: personaName(room), text });
}

function schedulePersonaLine(room, line) {
  if (!line) return;
  setTimeout(() => {
    if (!rooms.get(room.code)) return;
    broadcastPersonaChat(room, line.text);
  }, line.delayMs);
}

// The board truth a persona may quote in chat: player name, who is
// ahead on material (bot's perspective; the bot is always Black),
// capture tallies, move number, and who is in check right now.
function chessFacts(room) {
  const st = room.chess;
  const human = room.players.find((p) => !p.isBot);
  const evalCp = chessbot.evaluate(st); // white perspective
  const inCheckNow = chess.inCheck(st.board, st.turn);
  return {
    name: human ? human.nickname : 'kamu',
    material: evalCp < -60 ? 'ahead' : evalCp > 60 ? 'behind' : 'even',
    capturesByBot: room.aiCaptures ? room.aiCaptures.bot : 0,
    capturesByHuman: room.aiCaptures ? room.aiCaptures.human : 0,
    moveNumber: st.full,
    checkSide: inCheckNow ? (st.turn === 'b' ? 'bot' : 'human') : null,
  };
}

function personaResultLine(room, winnerColor) {
  if (!room.isBotRoom || !room.aiChat) return;
  const category = winnerColor === 'b' ? 'win' : winnerColor === 'w' ? 'lose' : 'draw';
  const line = personachat.eventLine(room.aiChat, room.aiPersona, category, chessFacts(room), Math.random, Date.now());
  schedulePersonaLine(room, line);
}

const PIECE_VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900 };

// Gemini's parade moment (Misi 8): both his knights still alive and
// the one that just moved has crossed into the human's half.
function botKnightsAdvanced(room, meta) {
  let knights = 0;
  for (const p of room.chess.board) if (p && p.t === 'n' && p.c === 'b') knights++;
  return knights >= 2 && Math.floor(meta.movedTo / 8) <= 3;
}

// Meta's bait (Misi 8): after his move the human CAN capture one of
// his pieces worth a knight or more — poisoned or not, he taunts.
function metaOffersBait(room) {
  for (const m of chess.allLegalMoves(room.chess, 'w')) {
    const victim = room.chess.board[m.to];
    if (victim && victim.c === 'b' && (PIECE_VALUES[victim.t] || 0) >= 300) return true;
  }
  return false;
}

function personaMoveLine(room, meta) {
  if (!room.isBotRoom || !room.aiChat || !meta) return;
  if (meta.captured) {
    if (meta.moverIsBot) room.aiCaptures.bot += 1;
    else room.aiCaptures.human += 1;
  }
  let category = null;
  if (room.aiPersona === 'gemini' && !meta.moverIsBot && meta.capturedType === 'n') category = 'knightLost';
  else if (room.aiPersona === 'gemini' && meta.moverIsBot && meta.movedType === 'n'
    && (room.aiParadeCount || 0) < 2 && botKnightsAdvanced(room, meta)) category = 'parade';
  else if (room.aiPersona === 'meta' && meta.moverIsBot && metaOffersBait(room)) category = 'bait';
  else if (room.aiPersona === 'claude' && meta.moverIsBot && meta.capturedType === 'q') category = 'grind';
  else if (meta.captured) category = meta.moverIsBot ? 'botCaptured' : 'humanCaptured';
  else if (chess.inCheck(room.chess.board, room.chess.turn)) {
    category = meta.moverIsBot ? 'botGaveCheck' : 'botInCheck';
  }
  if (!category) return;
  const line = personachat.eventLine(room.aiChat, room.aiPersona, category, chessFacts(room), Math.random, Date.now());
  if (line && category === 'parade') room.aiParadeCount = (room.aiParadeCount || 0) + 1;
  schedulePersonaLine(room, line);
}

// A long think deserves an occasional mid-wait remark ("Sebentar,
// posisi ini menarik…"), fired partway into the scheduled pause and
// re-checked against the persona's chance/gap rules when it lands.
function scheduleThinkLine(room, thinkMs) {
  if (!room.aiChat || thinkMs < 20000) return;
  room.aiThinkTimer = setTimeout(() => {
    room.aiThinkTimer = null;
    if (!rooms.get(room.code) || room.status !== 'playing') return;
    const line = personachat.eventLine(room.aiChat, room.aiPersona, 'longThink', chessFacts(room), Math.random, Date.now());
    if (line) broadcastPersonaChat(room, line.text);
  }, Math.round(thinkMs * 0.4));
}

// Position facts the thinking-time model needs (Misi 7): which phase
// of the game we are in, whether the persona is in check, how many
// legal moves exist, and whether an obvious recapture is available.
function chessThinkContext(room) {
  const st = room.chess;
  const legal = chess.allLegalMoves(st, st.turn);
  let canRecapture = false;
  if (st.lastMove) {
    const target = chess.parseSq(st.lastMove.to);
    const victim = st.board[target];
    if (victim && victim.c !== st.turn) {
      canRecapture = legal.some((m) => m.to === target);
    }
  }
  return {
    moveNumber: st.full,
    inCheck: chess.inCheck(st.board, st.turn),
    legalCount: legal.length,
    canRecapture,
  };
}

// VS AI chess (Misi 6): when the side to move belongs to the persona,
// schedule its answer after a dramatic "thinking" pause. pickThinkMs
// caps the pause inside the turn limit, so the AI never times out.
// CHESS_AI_THINK_MS (env) pins the pause for tests/simulations.
function scheduleChessAiIfNeeded(room) {
  if (room.game !== 'chess' || !room.isBotRoom || room.status !== 'playing' || !room.chess || room.chess.over) return;
  if (room.botTimer) return;
  const seat = room.chess.turn === 'w' ? 0 : 1;
  const p = room.players[seat];
  if (!p || !p.isBot) return;
  const fixed = parseInt(process.env.CHESS_AI_THINK_MS || '', 10);
  const thinkMs = Number.isFinite(fixed) && fixed >= 0
    ? fixed
    : chessbot.pickThinkMs(Math.random, CHESS_TURN_TIMEOUT_MS, chessThinkContext(room));
  scheduleThinkLine(room, thinkMs);
  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    if (!rooms.get(room.code) || room.status !== 'playing') return;
    runChessAiTurn(room);
  }, thinkMs);
}

function runChessAiTurn(room) {
  if (room.aiThinkTimer) { clearTimeout(room.aiThinkTimer); room.aiThinkTimer = null; }
  if (room.status !== 'playing' || !room.chess || room.chess.over) return;
  const seat = room.chess.turn === 'w' ? 0 : 1;
  const p = room.players[seat];
  if (!p || !p.isBot) return;
  const mv = chessbot.chooseMove(room.chess, room.aiPersona);
  if (!mv) return;
  const meta = chessMoveMeta(room, mv.from, mv.to, true);
  const before = countPieces(room.chess.board);
  const r = chess.applyMove(room.chess, mv.from, mv.to, mv.promo);
  if (!r.ok) return; // cannot happen: chooseMove returns legal moves only
  afterChessMove(room, r, { ...meta, captured: countPieces(room.chess.board) < before });
}

// ----- Chess filler bot (Misi 4C) -----
// In a multiplayer room, a taken-over seat is played by a neutral
// filler (the balanced GPT recipe — no persona, no chat). The think
// pause is capped by the time LEFT on this turn's clock, which has
// already been running while the human was away; CHESS_AI_THINK_MS
// (env) pins the pause for tests/simulations.
function scheduleChessTakeover(room) {
  if (room.game !== 'chess' || room.isBotRoom || room.status !== 'playing' || !room.chess || room.chess.over) return;
  if (room.botTimer) return;
  const seat = room.chess.turn === 'w' ? 0 : 1;
  const p = room.players[seat];
  if (!p || !p.takenOver) return;
  const fixed = parseInt(process.env.CHESS_AI_THINK_MS || '', 10);
  let thinkMs;
  if (Number.isFinite(fixed) && fixed >= 0) {
    thinkMs = fixed;
  } else {
    const remaining = room.deadline ? Math.max(0, room.deadline - Date.now()) : CHESS_TURN_TIMEOUT_MS;
    thinkMs = Math.min(
      chessbot.pickThinkMs(Math.random, Math.max(remaining, 3000), chessThinkContext(room)),
      Math.max(400, remaining - 1200),
    );
  }
  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    if (!rooms.get(room.code) || room.status !== 'playing') return;
    runChessTakeoverTurn(room);
  }, thinkMs);
}

function runChessTakeoverTurn(room) {
  if (room.status !== 'playing' || !room.chess || room.chess.over) return;
  const seat = room.chess.turn === 'w' ? 0 : 1;
  const p = room.players[seat];
  if (!p || !p.takenOver) return; // reclaimed by its human meanwhile
  const mv = chessbot.chooseMove(room.chess, 'gpt');
  if (!mv) return;
  const meta = chessMoveMeta(room, mv.from, mv.to, true);
  const before = countPieces(room.chess.board);
  const r = chess.applyMove(room.chess, mv.from, mv.to, mv.promo);
  if (!r.ok) return; // cannot happen: chooseMove returns legal moves only
  afterChessMove(room, r, { ...meta, captured: countPieces(room.chess.board) < before });
}

// Shared tail of a successful UNO play (human or bot): scoring on a win,
// otherwise advance the turn and broadcast the new state + engine events.
// 2026-11-06 (Sensei): deck-exhausted draw — the engine ends the game
// (st.over set, reason 'deck_habis') from drawCard. Any UNO path that
// observes a freshly-set st.over must run the same game-over flow as a
// normal win: score once, bank it, broadcast, back to lobby. The
// room.status guard makes it safe to call after afterUnoPlay too.
function unoFinishIfOver(room, events) {
  const u = room.uno;
  if (!u || !u.st.over || room.status !== 'playing') return false;
  clearTurnTimer(room);
  clearNegateTimer(room);
  const scoring = uno.scoreRound(u.st);
  u.st.over.scoring = scoring;
  scoring.scores.forEach((s, i) => {
    const p = room.players[i];
    if (p) room.scoreBoard[p.id] = (room.scoreBoard[p.id] || 0) + s;
  });
  room.status = 'over';
  const payload = gameOverPayload(room, u.st.over);
  // Draw: no single winner — top scorer is the fewest-cards player.
  const top = scoring.ranking[0];
  payload.points = top ? top.score : 0;
  if (events && events.length) payload.events = events;
  broadcast(room, payload);
  endToLobby(room);
  return true;
}

function afterUnoPlay(room, player, r) {
  const u = room.uno;
  clearTurnTimer(room);
  let note = null;
  if (r.penalty) note = `${dispName(player)} lupa bilang UNO! Penalti +${r.penalty}`;
  if (r.won) {
    // Unified scoring (2026-11-01, Sensei): every player scores, the
    // earliest finisher biggest. Computed once here, stashed on st.over
    // for the game-over payload.
    const scoring = uno.scoreRound(u.st);
    u.st.over.scoring = scoring;
    scoring.scores.forEach((s, i) => {
      const p = room.players[i];
      if (p) room.scoreBoard[p.id] = (room.scoreBoard[p.id] || 0) + s;
    });
    room.status = 'over';
    clearTurnTimer(room);
    const payload = gameOverPayload(room, u.st.over);
    payload.points = scoring.scores[u.st.over.winner];
    if (note) payload.note = note;
    if (r.events && r.events.length) payload.events = r.events;
    broadcast(room, payload);
    endToLobby(room);
    return;
  }
  if (r.gameOver) {
    // Misi 10 unlimited: one player left (the final finisher — small
    // score, never 0). Scores computed once at game end.
    clearNegateTimer(room);
    const scoring = uno.scoreRound(u.st);
    u.st.over.scoring = scoring;
    scoring.scores.forEach((s, i) => {
      const p = room.players[i];
      if (p) room.scoreBoard[p.id] = (room.scoreBoard[p.id] || 0) + s;
    });
    room.status = 'over';
    clearTurnTimer(room);
    const payload = gameOverPayload(room, u.st.over);
    payload.points = scoring.scores[u.st.over.winner];
    if (r.events && r.events.length) payload.events = r.events;
    broadcast(room, payload);
    endToLobby(room);
    return;
  }
  if (r.finished) {
    // Misi 10 unlimited: a finisher banks a rank and the game continues
    // for everyone else; their score is computed at game end.
    note = `${dispName(player)} FINIS peringkat ${r.finished.rank}!`;
  }
  if (u.st.negateWindow) {
    // Misi 10: a UNO! shout pauses the game — no turn timer, no bot
    // turn — until the 5-second Negate! window resolves (see
    // openNegateWindowFlow). The turn already advanced in the engine.
    unoFixTurn(room);
    sendGameState(room);
    if (r.events && r.events.length) broadcast(room, { type: 'uno_events', events: r.events });
    if (note) broadcast(room, { type: 'chat', from: 'Sistem', text: note });
    openNegateWindowFlow(room);
    return;
  }
  unoFixTurn(room);
  startTurnTimer(room);
  sendGameState(room);
  if (r.events && r.events.length) broadcast(room, { type: 'uno_events', events: r.events });
  if (note) broadcast(room, { type: 'chat', from: 'Sistem', text: note });
  scheduleBotIfNeeded(room);
}

// ---------------- Misi 10: Negate! window + gift phase (server clock) ----------------
// The engine records the window; this driver owns the 5s/10s clocks and
// the bot reactions. Timeouts are the safety net for every edge (a human
// who disconnects mid-window, a taken-over seat, a missed click).
function clearNegateTimer(room) {
  if (room.negateTimer) { clearTimeout(room.negateTimer); room.negateTimer = null; }
  room.negateEndsAt = null;
  room.giftEndsAt = null;
}

// Misi 10 window expiry, extracted (Sensei 2026-11-21, Tournament
// Fase 2): the tournament resume path re-arms the same expiry after a
// pause, so the body lives here instead of inside an anonymous
// setTimeout closure.
function expireNegateWindow(room) {
  room.negateTimer = null;
  room.negateEndsAt = null;
  if (!rooms.get(room.code) || room.status !== 'playing' || !room.uno) return;
  // BUG #3 (2026-11-07): the turn timer was cleared when the window
  // opened, so it must be re-armed here even when the window was
  // already closed by another path (closeNegateWindow false) — the
  // old code re-armed only on truthy and left the game timer-less.
  uno.closeNegateWindow(room.uno.st);
  unoFixTurn(room);
  startTurnTimer(room);
  sendGameState(room);
  scheduleBotIfNeeded(room);
}

function expireGiftPhase(room) {
  room.negateTimer = null;
  room.giftEndsAt = null;
  if (!rooms.get(room.code) || room.status !== 'playing' || !room.uno) return;
  const rr = uno.resolveGiftTimeout(room.uno.st);
  sendGameState(room);
  if (rr.events) broadcast(room, { type: 'uno_events', events: rr.events });
  unoFixTurn(room);
  startTurnTimer(room);
  sendGameState(room);
  scheduleBotIfNeeded(room);
}

function armNegateTimer(room, ms) {
  room.negateEndsAt = Date.now() + ms;
  room.negateTimer = setTimeout(() => expireNegateWindow(room), ms);
}

function armGiftTimer(room, ms) {
  room.giftEndsAt = Date.now() + ms;
  room.negateTimer = setTimeout(() => expireGiftPhase(room), ms);
}

function openNegateWindowFlow(room) {
  const u = room.uno;
  if (!u || !u.st.negateWindow) return;
  // bots that hold Negate! fire at once (Sensei: bot otomatis memakai Negate).
  // Bots never auto-fire Reset (revised 2026-10-26): it is a human
  // decision card — a bot holding only Reset simply lets the clock run.
  for (let s = 0; s < u.st.hands.length; s++) {
    if (!u.active[s]) continue;
    const p = room.players[s];
    if (!seatDriven(p)) continue;
    const card = u.st.hands[s].find((c) => c.kind === 'negate');
    if (card && u.st.hands[s].length >= 2 && u.st.negateUses < 2) {
      const r = uno.playNegate(u.st, s, card.id);
      if (r.ok) { afterNegatePlayed(room, p, r); return; }
    }
  }
  // no bot negated: humans get the 5-second window
  armNegateTimer(room, 5000);
}

function afterNegatePlayed(room, player, r) {
  const u = room.uno;
  clearNegateTimer(room);
  sendGameState(room);
  if (r.events) broadcast(room, { type: 'uno_events', events: r.events });
  // bots gift at once (lowest card); humans get the 10-second phase
  const st = u.st;
  if (st.giftPhase) {
    const botEvents = [];
    while (st.giftPhase) {
      const seat = st.giftPhase.pending.find((s) => {
        const p = room.players[s];
        return u.active[s] && seatDriven(p);
      });
      if (seat === undefined) break;
      const card = bot.lowestCard(st.hands[seat]);
      if (!card) break;
      const gr = uno.giveCard(st, seat, card.id);
      if (!gr.ok) break;
      botEvents.push(...(gr.events || []));
    }
    if (botEvents.length) broadcast(room, { type: 'uno_events', events: botEvents });
    sendGameState(room);
  }
  if (!st.giftPhase) {
    // resolved by bots alone (or no humans pending): game continues
    unoFixTurn(room);
    startTurnTimer(room);
    sendGameState(room);
    scheduleBotIfNeeded(room);
    return;
  }
  armGiftTimer(room, 10000);
}

function handleUnoNegate(player, room, data) {
  if (!mustBePlaying(player)) return;
  const u = room.uno;
  if (room.status !== 'playing' || !u) { sendError(player.socket, 'Game belum berjalan'); return; }
  const r = uno.playNegate(u.st, player.seat, data.cardId);
  if (!r.ok) {
    const msgs = {
      'tidak ada jendela negate': 'Tidak ada jendela Negate saat ini',
      'jatah negate habis': 'Jatah Negate sudah habis (maks 2 per game)',
      'bukan kartu negate': 'Itu bukan kartu Negate!',
      'negate butuh minimal 2 kartu di tangan': 'Negate tidak bisa dimainkan sebagai kartu terakhir',
    };
    sendError(player.socket, msgs[r.error] || 'Tidak bisa memakai Negate');
    return;
  }
  afterNegatePlayed(room, player, r);
}

// Reset (revised 2026-10-26): a UNO! window card, NOT a pile answer.
// Resolves immediately — reshuffle, redeal, caster moves first — then
// the turn clock restarts on the caster.
function handleUnoReset(player, room, data) {
  if (!mustBePlaying(player)) return;
  const u = room.uno;
  if (room.status !== 'playing' || !u) { sendError(player.socket, 'Game belum berjalan'); return; }
  const r = uno.playReset(u.st, player.seat, data.cardId);
  if (!r.ok) {
    const msgs = {
      'tidak ada jendela Uno!': 'Tidak ada jendela Uno! saat ini',
      'jatah reset habis': 'Jatah Reset sudah habis (maks 2 per game)',
      'bukan kartu reset': 'Itu bukan kartu Reset!',
      'reset butuh minimal 2 kartu di tangan': 'Reset tidak bisa dimainkan sebagai kartu terakhir',
    };
    sendError(player.socket, msgs[r.error] || 'Tidak bisa memakai Reset');
    return;
  }
  clearNegateTimer(room);
  sendGameState(room);
  if (r.events) broadcast(room, { type: 'uno_events', events: r.events });
  unoFixTurn(room);
  startTurnTimer(room);
  sendGameState(room);
  scheduleBotIfNeeded(room);
}

function handleUnoGift(player, room, data) {
  if (!mustBePlaying(player)) return;
  const u = room.uno;
  if (room.status !== 'playing' || !u) { sendError(player.socket, 'Game belum berjalan'); return; }
  const r = uno.giveCard(u.st, player.seat, data.cardId);
  if (!r.ok) { sendError(player.socket, 'Kamu tidak perlu memberi kartu / kartu tidak valid'); return; }
  sendGameState(room);
  if (r.events) broadcast(room, { type: 'uno_events', events: r.events });
  if (!u.st.giftPhase) {
    // last gift resolved the phase: game continues
    clearNegateTimer(room);
    unoFixTurn(room);
    startTurnTimer(room);
    sendGameState(room);
    scheduleBotIfNeeded(room);
  }
}

function handleUnoPlay(player, room, data) {
  if (!mustBePlaying(player)) return;
  const u = room.uno;
  if (room.status !== 'playing' || !u) { sendError(player.socket, 'Game belum berjalan'); return; }
  if (u.st.negateWindow || u.st.giftPhase) { sendError(player.socket, 'Tunggu dulu — jendela Uno! sedang berjalan'); return; }
  if (u.st.turn !== player.seat) { sendError(player.socket, 'Bukan giliranmu'); return; }
  const isDrawn = u.st.drewThisTurn && u.st.drawnCard === data.cardId;
  const playFn = isDrawn ? uno.playDrawnCard : uno.playCard;
  const r = playFn(u.st, player.seat, data.cardId, { saidUno: data.saidUno, wildColor: data.wildColor });
  if (!r.ok) {
    const msgs = { 'bukan giliranmu': 'Bukan giliranmu', 'kartu tidak cocok': 'Kartu tidak cocok', 'pilih warna dulu': 'Pilih warna dulu untuk kartu wild', 'kartu tidak ada di tanganmu': 'Kartu tidak ada di tanganmu', 'hanya kartu sejenis yang bisa menumpuk': 'Hanya kartu sejenis yang bisa menumpuk tumpukan ini', '+4 tidak bisa ditumpuk di mode normal': 'Mode Normal: +4 tidak bisa ditumpuk — ambil kartunya!', 'tumpukan +4 hanya bisa dijawab +4': 'Tumpukan +4 hanya bisa dijawab +4', 'kartu spesial hanya bisa dipakai melawan tumpukan': 'Kartu spesial hanya bisa dipakai melawan tumpukan', 'negate hanya bisa dipakai saat ada yang teriak Uno!': 'Negate hanya bisa dipakai saat ada yang teriak Uno!', 'reset hanya bisa dipakai saat ada yang teriak Uno!': 'Reset hanya bisa dipakai saat ada yang teriak Uno!' };
    sendError(player.socket, msgs[r.error] || 'Langkah tidak valid');
    return;
  }
  afterUnoPlay(room, player, r);
}

function handleUnoDraw(player, room) {
  if (!mustBePlaying(player)) return;
  const u = room.uno;
  if (room.status !== 'playing' || !u) { sendError(player.socket, 'Game belum berjalan'); return; }
  if (u.st.negateWindow || u.st.giftPhase) { sendError(player.socket, 'Tunggu dulu — jendela Uno! sedang berjalan'); return; }
  const r = uno.drawCard(u.st, player.seat);
  if (!r.ok) {
    const msgs = { 'bukan giliranmu': 'Bukan giliranmu', 'sudah ambil kartu giliran ini': 'Kamu sudah ambil kartu' };
    sendError(player.socket, msgs[r.error] || 'Tidak bisa ambil kartu');
    return;
  }
  // 2026-11-06 (Sensei): deck-exhausted draw — drawCard ended the game.
  if (unoFinishIfOver(room, r.events)) return;
  clearTurnTimer(room);
  unoFixTurn(room);
  startTurnTimer(room);
  sendGameState(room);
  if (r.events) broadcast(room, { type: 'uno_events', events: r.events });
  scheduleBotIfNeeded(room);
}

function handleUnoPass(player, room) {
  if (!mustBePlaying(player)) return;
  const u = room.uno;
  if (room.status !== 'playing' || !u) { sendError(player.socket, 'Game belum berjalan'); return; }
  if (u.st.negateWindow || u.st.giftPhase) { sendError(player.socket, 'Tunggu dulu — jendela Uno! sedang berjalan'); return; }
  const r = uno.passTurn(u.st, player.seat);
  if (!r.ok) { sendError(player.socket, 'Ambil kartu dulu atau mainkan kartumu'); return; }
  clearTurnTimer(room);
  unoFixTurn(room);
  startTurnTimer(room);
  sendGameState(room);
  scheduleBotIfNeeded(room);
}

function handleUnoNewRound(player, room) {
  if (room.game !== 'uno' || room.status !== 'over' || !room.uno) {
    sendError(player.socket, 'Belum ada ronde yang selesai'); return;
  }
  // 2026-11-06 (Sensei): no decision phase — a multiplayer rematch is
  // decided in the room lobby (Ready loop), never from here.
  if (!room.isBotRoom) {
    sendError(player.socket, 'Ronde berikutnya diputuskan di lobby room ya');
    return;
  }
  // keluarkan pemain yang sudah tidak aktif, rapatkan seat
  // (Misi 4C: kursi hantu yang masih dipegang bot & manusianya tidak
  // kembali ikut dikeluarkan — bot hanya memegang sampai game selesai)
  for (const p of [...room.players]) {
    if (p.active === false || (p.takenOver && !p.connected)) {
      rooms.removePlayer(room, p.id);
      // Reap the identity only while it is still bound to this room; a
      // leaver who kept theirs (Misi 4B) may already be playing elsewhere.
      if (p.roomCode === room.code) players.delete(p.id);
    }
  }
  if (room.players.length < 2) { sendError(player.socket, 'Butuh minimal 2 pemain'); return; }
  // Destroy the old session outright, rebuild a new one on the same
  // room (room ID kept) — the unified starter (2026-11-01, Sensei).
  startUnoSession(room, { prevRound: room.uno ? room.uno.round : 0 });
}

// ---------------- Truth or Truth (Misi 3 Fase 2) ----------------
// The engine is a pure state machine; this driver owns the clock:
// spin -> ASK window -> answering -> reacting -> next spin. Every engine
// event is broadcast as `truth_event` (the mandatory on-screen popups)
// and mirrored by the MC bot when the room has only 2 humans.
function nickOf(room, playerId) {
  const p = room.players.find((x) => x.id === playerId);
  return p ? dispName(p) : 'Pemain';
}

function truthSetTimer(room, ms, fn) {
  clearTurnTimer(room);
  room.deadline = Date.now() + ms;
  room.timer = setTimeout(() => { room.timer = null; fn(); }, ms);
  // Tournament pause (Sensei 2026-11-21): remember the stage
  // callback so a paused truth game can resume with the same stage
  // and its remaining time.
  room.truthTimerFn = fn;
}

function mcSay(room, text) { broadcast(room, { type: 'chat', from: 'MC', text }); }

function mcSpeak(room, events) {
  if (!room.truth || !room.truth.mc) return;
  for (const e of events) {
    if (e.type === 'turn_started') {
      mcSay(room, `🎡 Putaran ke-${e.turnNumber} dari ${e.totalTurns}! Rodanya berhenti di ${nickOf(room, e.playerId)}!`);
    } else if (e.type === 'ask_claimed') {
      mcSay(room, `🙋 ${nickOf(room, e.playerId)} mau bertanya!`);
    } else if (e.type === 'question_ready') {
      mcSay(room, `❓ ${nickOf(room, e.playerId)} bertanya: ${room.truth.st.current.question}`);
    } else if (e.type === 'card_opened') {
      mcSay(room, `📖 Soalnya: ${e.question}`);
    } else if (e.type === 'passed') {
      mcSay(room, `⏭️ ${nickOf(room, e.playerId)} skip!!`);
    } else if (e.type === 'answer_timeout') {
      mcSay(room, `⌛ Waktu habis! ${nickOf(room, e.playerId)} tidak menjawab.`);
    } else if (e.type === 'ask_expired') {
      mcSay(room, `🤔 ${nickOf(room, e.playerId)} kelamaan menyusun pertanyaan — giliran hangus!`);
    } else if (e.type === 'game_over' && e.awards && e.awards.topScorer) {
      mcSay(room, `🏆 Selesai! Poin tertinggi: ${nickOf(room, e.awards.topScorer.playerId)} dengan ${e.awards.topScorer.points} poin!`);
    }
  }
}

function emitTruthEvents(room, events) {
  if (!events || !events.length) return;
  broadcast(room, { type: 'truth_event', events });
  mcSpeak(room, events);
}

function startTruthGame(room) {
  const s = room.truthSettings || { totalQuestions: null, explicitMode: false };
  const r = truth.createGame({
    playerIds: room.players.map((p) => p.id),
    questions: s.explicitMode ? questions.EXPLICIT : questions.ALL,
    explicitMode: s.explicitMode,
    totalQuestions: s.totalQuestions === null ? undefined : s.totalQuestions,
  });
  if (!r.ok) return r;
  room.truth = { st: r.state, mc: room.players.filter((p) => !p.isBot).length < 3, startedAt: Date.now() }; // startedAt: anti-exploit coin validator (duration)
  room.status = 'playing';
  for (const p of room.players) armTakeover(room, p); // Misi 4C
  room.truthStage = 'spin';
  if (room.truth.mc) {
    mcSay(room, '🎤 Karena pemainnya pas-pasan, MC ikut menemani — aku yang putar rodanya yaa!');
  }
  sendGameState(room);
  emitTruthEvents(room, [{
    type: 'turn_started', playerId: r.state.current.answererId,
    turnNumber: 1, totalTurns: r.state.totalTurns, round: 1,
  }]);
  truthSetTimer(room, TRUTH_TIMING.spin, () => truthOpenAsk(room));
  return { ok: true };
}

function truthOpenAsk(room) {
  if (!room.truth || room.status !== 'playing') return;
  room.truthStage = 'ask';
  sendGameState(room);
  // The pause notice differs per mode (Sensei): explicit rooms announce
  // a random explicit question instead of inviting an ASK.
  broadcast(room, { type: 'truth_event', events: [{
    type: room.truth.st.explicitMode ? 'explicit_question_incoming' : 'ask_window_open',
  }] });
  truthSetTimer(room, TRUTH_TIMING.askWindow, () => {
    if (!room.truth || room.status !== 'playing') return;
    const r = truth.openCard(room.truth.st);
    if (!r.ok) return; // an ASK claim holds the turn; its own timer rules
    truthAfterQuestion(room, r.events);
  });
}

function truthAfterQuestion(room, events) {
  room.truthStage = 'answer';
  sendGameState(room);
  emitTruthEvents(room, events);
  truthSetTimer(room, TRUTH_TIMING.answer, () => {
    if (!room.truth || room.status !== 'playing') return;
    const r = truth.timeoutTurn(room.truth.st);
    if (r.ok) truthOnTurnClosed(room, r.events);
  });
  scheduleTruthBots(room);
}

function truthOnTurnClosed(room, events) {
  const finished = room.truth.st.phase === 'finished';
  if (finished) {
    room.status = 'over';
    room.truthStage = null;
    clearTurnTimer(room);
    clearTruthBotTimers(room);
  } else {
    room.truthStage = 'spin';
  }
  sendGameState(room);
  emitTruthEvents(room, events);
  if (finished) {
    broadcast(room, gameOverPayload(room, { awards: room.truth.st.awards }));
    endToLobby(room);
    return;
  }
  truthSetTimer(room, TRUTH_TIMING.spin, () => truthOpenAsk(room));
}

function truthGuard(player, room) {
  if (room.game !== 'truth' || room.status !== 'playing' || !room.truth) {
    sendError(player.socket, 'Game Truth belum berjalan');
    return false;
  }
  return mustBePlaying(player);
}

function handleTruthSetRules(player, room, data) {
  if (room.game !== 'truth') { sendError(player.socket, 'Ini bukan room Truth'); return; }
  // Tournament (Sensei 2026-11-21, keputusan no. 5): the rules are
  // LOCKED since the room was created.
  if (room.isTournament) { sendError(player.socket, 'Aturan turnamen terkunci sejak room dibuat'); return; }
  if (room.leaderId !== player.id) { sendError(player.socket, 'Hanya leader room yang bisa set aturan'); return; }
  if (room.status !== 'lobby') { sendError(player.socket, 'Aturan hanya bisa diubah di lobby'); return; }
  if (data.totalQuestions !== undefined) room.truthSettings.totalQuestions = data.totalQuestions;
  if (data.explicitMode !== undefined) room.truthSettings.explicitMode = data.explicitMode;
  // Opsi B: changing a setting resets everyone's Ready (a setting
  // change must never trap players into a game they did not agree to)
  // and cancels a running countdown.
  room.ready.clear();
  rooms.cancelCountdown(room);
  sendLobby(room);
}

function handleTruthAsk(player, room) {
  if (!truthGuard(player, room)) return;
  if (room.truthStage !== 'ask') { sendError(player.socket, 'Jendela ASK belum terbuka'); return; }
  const r = truth.claimAsk(room.truth.st, player.id);
  if (!r.ok) { sendError(player.socket, r.error); return; }
  sendGameState(room);
  emitTruthEvents(room, r.events);
  // the asker now has ASK_SUBMIT_MS to actually send the question
  truthSetTimer(room, TRUTH_TIMING.askSubmit, () => {
    if (!room.truth || room.status !== 'playing') return;
    const ex = truth.expireAskWindow(room.truth.st);
    if (ex.ok) truthOnTurnClosed(room, ex.events);
  });
}

function handleTruthAskQuestion(player, room, data) {
  if (!truthGuard(player, room)) return;
  const r = truth.submitAskQuestion(room.truth.st, player.id, data.question);
  if (!r.ok) { sendError(player.socket, r.error); return; }
  truthAfterQuestion(room, r.events);
}

function enterTruthReact(room, events) {
  room.truthStage = 'react';
  sendGameState(room);
  emitTruthEvents(room, events);
  truthSetTimer(room, TRUTH_TIMING.react, () => {
    if (!room.truth || room.status !== 'playing') return;
    const e = truth.endTurn(room.truth.st);
    if (e.ok) truthOnTurnClosed(room, e.events);
  });
  scheduleTruthBots(room);
}

function handleTruthAnswer(player, room, data) {
  if (!truthGuard(player, room)) return;
  const r = truth.submitAnswer(room.truth.st, player.id, data.text);
  if (!r.ok) { sendError(player.socket, r.error); return; }
  enterTruthReact(room, r.events);
}

function handleTruthPass(player, room) {
  if (!truthGuard(player, room)) return;
  const r = truth.passTurn(room.truth.st, player.id);
  if (!r.ok) { sendError(player.socket, r.error); return; }
  truthOnTurnClosed(room, r.events);
}

function handleTruthReact(player, room, data) {
  if (!truthGuard(player, room)) return;
  const r = truth.react(room.truth.st, player.id, data.kind);
  if (!r.ok) { sendError(player.socket, r.error); return; }
  sendGameState(room);
  emitTruthEvents(room, r.events);
}

function handleTruthKurangGreget(player, room) {
  if (!truthGuard(player, room)) return;
  const r = truth.kurangGreget(room.truth.st, player.id);
  if (!r.ok) { sendError(player.socket, r.error); return; }
  sendGameState(room);
  emitTruthEvents(room, r.events);
}

function handleTruthNext(player, room) {
  if (!truthGuard(player, room)) return;
  if (room.truth.st.current.answererId !== player.id) {
    sendError(player.socket, 'Hanya penjawab yang bisa lanjut');
    return;
  }
  const r = truth.endTurn(room.truth.st);
  if (!r.ok) { sendError(player.socket, r.error); return; }
  truthOnTurnClosed(room, r.events);
}

// ---------------- Truth bots (playtest rooms) ----------------
// Bots cannot really answer (Sensei): this driver simulates answers
// from game/bot.js, lets bots react to answers, and shortens a bot's
// own reaction window so a solo test game keeps moving.
function truthBotLater(room, ms, fn) {
  if (!room.truthBotTimers) room.truthBotTimers = new Set();
  const t = setTimeout(() => {
    room.truthBotTimers.delete(t);
    if (!rooms.get(room.code) || !room.truth || room.status !== 'playing') return;
    fn();
  }, ms);
  room.truthBotTimers.add(t);
  return t;
}

function clearTruthBotTimers(room) {
  if (!room.truthBotTimers) return;
  for (const t of room.truthBotTimers) clearTimeout(t);
  room.truthBotTimers.clear();
}

function scheduleTruthBots(room) {
  if (!room.truth || room.status !== 'playing') return;
  const st = room.truth.st;
  if (room.truthStage === 'answer' && st.phase === 'answering') {
    const ans = room.players.find((p) => p.id === st.current.answererId);
    if (seatDriven(ans)) {
      const delay = Math.min(2000 + Math.random() * 2000, TRUTH_TIMING.answer * 0.4);
      truthBotLater(room, delay, () => {
        const r = truth.submitAnswer(st, ans.id, bot.pickTruthAnswer());
        if (r.ok) { enterTruthReact(room, r.events); return; }
        // BUG #3 (2026-11-07): a failed bot answer must not idle the
        // game until the 120s timeout — retry once while the same
        // answerer is still waited on.
        if (room.truth && room.status === 'playing' && st.phase === 'answering'
          && st.current && st.current.answererId === ans.id) {
          truthBotLater(room, 2000, () => {
            const r2 = truth.submitAnswer(st, ans.id, bot.pickTruthAnswer());
            if (r2.ok) enterTruthReact(room, r2.events);
          });
        }
      });
    }
    return;
  }
  if (room.truthStage === 'react' && st.phase === 'reacting') {
    for (const p of room.players) {
      if (!seatDriven(p) || p.id === st.current.answererId) continue;
      if (Math.random() < 0.25) continue; // some bots stay quiet
      truthBotLater(room, 500 + Math.random() * TRUTH_TIMING.react * 0.5, () => {
        const kind = truth.REACTIONS[Math.floor(Math.random() * truth.REACTIONS.length)];
        const r = truth.react(st, p.id, kind);
        if (!r.ok) return;
        sendGameState(room);
        emitTruthEvents(room, r.events);
        if (Math.random() < 0.3) { // sometimes a second reaction
          const kind2 = truth.REACTIONS[Math.floor(Math.random() * truth.REACTIONS.length)];
          const r2 = truth.react(st, p.id, kind2);
          if (r2.ok) { sendGameState(room); emitTruthEvents(room, r2.events); }
        }
      });
    }
    const ans = room.players.find((p) => p.id === st.current.answererId);
    if (seatDriven(ans)) {
      // do not make the human wait out a bot's full reaction window
      truthBotLater(room, TRUTH_TIMING.react * 0.75, () => {
        const e = truth.endTurn(st);
        if (e.ok) truthOnTurnClosed(room, e.events);
      });
    }
  }
}

// ---------------- UNO bots ----------------
// If the current turn belongs to a bot-driven seat (a real bot, or a
// human seat taken over under Misi 4C), let it move after a delay.
function scheduleBotIfNeeded(room) {
  if (room.game !== 'uno' || room.status !== 'playing' || !room.uno || room.uno.st.over) return;
  if (room.uno.st.negateWindow || room.uno.st.giftPhase) return; // Misi 10: window phases have their own flow
  if (room.botTimer) return;
  const seat = room.uno.st.turn;
  if (!room.uno.active[seat]) return;
  const p = room.players[seat];
  if (!seatDriven(p)) return;
  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    if (!rooms.get(room.code)) return; // room was torn down meanwhile
    runBotTurn(room);
  }, unoBotThinkMs());
}

function runBotTurn(room) {
  if (room.status !== 'playing' || !room.uno || room.uno.st.over) return;
  if (room.uno.st.negateWindow || room.uno.st.giftPhase) return; // Misi 10: window phases have their own flow
  const seat = room.uno.st.turn;
  const p = room.players[seat];
  if (!seatDriven(p)) return; // reclaimed by its human meanwhile
  const acts = bot.takeTurn(room.uno.st, seat);
  if (!acts.length) return;
  const events = acts.flatMap((a) => (a.r && a.r.events) || []);
  const playAct = [...acts].reverse().find((a) => a.action === 'play' || a.action === 'playDrawn');
  if (playAct) {
    afterUnoPlay(room, p, { ...playAct.r, events });
    return;
  }
  // draw-only turn (took the pile / drew a card, maybe passed).
  // 2026-11-06 (Sensei): a bot draw can exhaust the deck — end as a draw.
  if (unoFinishIfOver(room, events)) return;
  clearTurnTimer(room);
  unoFixTurn(room);
  startTurnTimer(room);
  sendGameState(room);
  if (events.length) broadcast(room, { type: 'uno_events', events });
  scheduleBotIfNeeded(room);
}

// A bot room exists only for its human: remove the bots and the room itself.
function teardownBotRoom(room) {
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  clearNegateTimer(room);
  clearTruthBotTimers(room);
  clearAllLudoAfk(room);
  clearAllRocketAfk(room);
  for (const p of [...room.players]) {
    if (p.isBot) { rooms.removePlayer(room, p.id); players.delete(p.id); }
  }
  rooms.destroy(room.code);
}

// ---------------- Ludo Jahat (Fase 1) ----------------
// Server owns every rule; the client only sends intent. Card hands
// are never broadcast: gameSnapshot -> ludo.toClient hides other
// hands and the deck order. Announcements reveal only the card used.
function ludoBotThinkMs() {
  const fixed = parseInt(process.env.LUDO_BOT_THINK_MS || '', 10);
  if (Number.isFinite(fixed) && fixed >= 0) return fixed;
  return 1500; // 1.5s between bot actions (Sensei 2026-11-04)
}
function ludoAnnounce(room, text) {
  broadcast(room, { type: 'ludo_announce', text });
}
// Ludo cards: public card-use / draw banners (Sensei 2026-11-10).
// Pushed as animation events so the client plays them IN ORDER —
// after the attack/capture they answer, never before. The draw
// banner carries ONLY the category (defense/booster): the face stays
// private to the drawing player. The use banner carries the card id
// so the client can show its SVG visual next to the text.
function pushCardAnnounce(room, seat, card, kind) {
  const name = dispName(room.players[seat]);
  const text = kind === 'defense'
    ? `${name} defense dengan kartu ${cards.CARD_NAMES[card]}!`
    : `${name} memakai kartu ${cards.CARD_NAMES[card]}!`;
  ludo.pushAnim(room.ludo.st, { kind: 'card_announce', player: seat, card, text });
}
function pushCardDrawAnnounce(room, seat, card) {
  const category = cards.isDefense(card) ? 'defense' : 'booster';
  ludo.pushAnim(room.ludo.st, {
    kind: 'card_announce', player: seat, category,
    text: `${dispName(room.players[seat])} dapat kartu ${category}!`,
  });
}
function ludoSync(room) {
  if (!room.ludo || room.ludo.st.over) return;
  startTurnTimer(room);
  sendGameState(room);
  scheduleLudoBot(room);
  // AFK (Sensei 2026-11-05): clear stale timers, arm 30s for the human
  // whose turn it is (multiplayer Ludo only; bot rooms skip this).
  clearAllLudoAfk(room);
  const cur = room.players[room.ludo.st.turn];
  if (cur && !cur.isBot && !room.isBotRoom) armLudoAfk(room, cur);
}
function ludoFinish(room) {
  const st = room.ludo.st;
  room.status = 'over';
  clearTurnTimer(room);
  clearAllLudoAfk(room);
  // A defense prompt must not fire after the game is over.
  if (room.ludo.cards) cards.clearDefenseTimer(room.ludo.cards);
  broadcast(room, gameOverPayload(room, { winner: st.winner, reason: 'ludo' }));
  // Bug #14 (2026-11-06): a finished Ludo room must return to its lobby
  // like every other game — without this the pool room stays 'over',
  // disappears from the room list and can never start a new game.
  endToLobby(room);
}
function scheduleLudoBot(room) {
  if (room.game !== 'ludo' || room.status !== 'playing' || !room.ludo || room.ludo.st.over) return;
  if (room.botTimer) return;
  const st = room.ludo.st;
  const p = room.players[st.turn];
  if (!seatDriven(p)) return;
  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    if (!rooms.get(room.code) || room.status !== 'playing') return;
    ludoBotStep(room);
  }, ludoBotThinkMs());
}
// Classic Ludo post-move: the engine already pushed move/capture/home
// animation events; just advance the flow and sync.
function ludoAfterMove(room, moveResult) {
  const st = room.ludo.st;
  // Ludo cards: a doubled six never grants an extra roll (a capture
  // or home entry from the same move still does). The engine already
  // decided 'extra' from st.dice, so read the six before it runs.
  const boosterSix = !!room.ludo.boosterDoubled && st.dice === 6;
  room.ludo.boosterDoubled = false;
  const flow = ludo.afterMoveFlow(st, moveResult);
  if (flow.over) {
    // Send the final board + win animation BEFORE the game-over modal;
    // ludoSync would refuse once st.over is set, so send directly.
    sendGameState(room);
    ludoFinish(room);
    return;
  }
  if (boosterSix && !moveResult.captured.length && !moveResult.enteredHome) {
    // The doubled six's extra roll is consumed: wait for Next instead.
    st.phase = ludo.PHASE_NEXT;
  }
  ludoSync(room);
}
function doLudoRoll(room) {
  const st = room.ludo.st;
  if (st.phase !== ludo.PHASE_ROLL || st.over) return { ok: false, error: 'bukan waktunya kocok' };
  // Ludo cards (Sensei 2026-11-10): a booster re-roll must not eat
  // the draw/use banners pushed just before it — keep them.
  ludo.clearAnim(st, ['card_announce']);
  st.lastRoll = null; // stale roll from a previous turn must not linger
  const real = ludo.rollDice(st);
  // Ludo Jahat (Sensei 2026-11-09, Part 4; rework 2026-11-10): the
  // picked poison target rolls the real dice (lucky-dice odds
  // included) but PLAYS the halved value — effective for everything
  // (no base exit on a poisoned 6, no extra roll, sixCount never
  // rises). Other debuffed seats only lose 20% six chance (rollDice)
  // and play their roll as-is. The client shows real first, then
  // the halved value (realValue rides the dice event).
  st.realDice = real;
  st.dice = st.poisonHalved[st.turn] > 0 ? ludo.poisonedRoll(real) : real;
  // Anti-exploit (2026-11-08): server-side roll counter for the coin
  // validator (turns). Every roll counts — human and bot alike, and
  // even a roll with no legal move (the dice was still cast).
  room.ludo.rolls = (room.ludo.rolls || 0) + 1;
  if (st.dice === 6) st.sixCount += 1;
  // Ludo cards: a Booster x2 roll doubles AFTER poison halving, and
  // sixCount only ever rises on the REAL (pre-double) six — a doubled
  // 6 is not a six for the cap or the extra roll (see ludoAfterMove).
  let doubled = false;
  const cd = room.ludo.cards;
  if (cd && cd.boosterArmed && cd.boosterArmed.seat === st.turn) {
    cd.boosterArmed = null;
    st.dice = st.dice * 2;
    room.ludo.boosterDoubled = true;
    doubled = true;
  }
  st.steps = st.dice;
  st.playerRolls[st.turn] = st.dice; // each yard dice shows its player's last roll
  ludo.pushAnim(st, {
    kind: 'dice', player: st.turn, value: st.dice,
    realValue: st.realDice !== st.dice ? st.realDice : undefined,
  });
  if (doubled) {
    ludo.pushLog(st, `${dispName(room.players[st.turn])} mengocok: ${real} → ×2 jadi ${st.dice}!`);
  } else if (st.poisonHalved[st.turn] > 0) {
    ludo.pushLog(st, `${dispName(room.players[st.turn])} mengocok: ${real} → ☠️ jadi ${st.dice}!`);
  } else {
    ludo.pushLog(st, `${dispName(room.players[st.turn])} mengocok: ${st.dice}.`);
  }
  st.phase = ludo.PHASE_MOVE;
  const moves = ludo.legalMoves(st, st.turn, st.steps, st.dice);
  if (!moves.length) {
    // Preserve the roll for the client's no-move animation beat.
    // Manual Next (Sensei 2026-11-04): do NOT auto endTurn.
    st.lastRoll = st.dice;
    ludo.pushAnim(st, { kind: 'nomove', player: st.turn, value: st.dice });
    ludo.pushLog(st, `${dispName(room.players[st.turn])} tidak bisa jalan.`);
    st.phase = ludo.PHASE_NEXT;
    // A booster roll with no move never reaches ludoAfterMove, so the
    // doubled flag must die here — never leak it into a later turn.
    room.ludo.boosterDoubled = false;
    return { ok: true, noMove: true };
  }
  return { ok: true };
}
// Capture choice (Sensei 2026-11-10, fix 2): shared apply path —
// the move applies at once, or parks as a pending choice when
// several enemy pawns share the landing square (the mover picks
// exactly one victim before the move applies).
function applyLudoMoveWithChoice(room, seat, token, spare, announce) {
  const st = room.ludo.st;
  const r = ludo.applyMove(st, seat, token, st.steps, st.dice, spare);
  if (!r.ok && r.needsChoice) {
    // The defense banners (fix 4) wait until the move has actually
    // landed — they ride along with the parked choice.
    st.pendingCapture = { seat, token, victims: r.victims, spare: spare || [], announce: announce || null };
    ludoSync(room);
    return { ok: true, pending: true };
  }
  if (!r.ok) { ludoSync(room); return r; }
  const out = finishLudoMove(room, seat, r);
  if (announce) {
    // finishLudoMove already synced once (the move/capture events);
    // send again so the banners — pushed after those events — reach
    // the clients before the next transition clears the queue.
    for (const a of announce) pushCardAnnounce(room, a.seat, a.card, 'defense');
    ludoSync(room);
  }
  return out;
}
// Resolve a parked capture choice (human tap, bot pick, or timeout):
// the chosen victim is validated against the parked list, then the
// move finally applies.
function resolveLudoCaptureChoice(room, victim) {
  const st = room.ludo.st;
  const pc = st.pendingCapture;
  if (!pc) return { ok: false, error: 'tidak ada injakan untuk dipilih' };
  const found = (pc.victims || []).find((v) => v.player === victim.player && v.token === victim.token);
  if (!found) return { ok: false, error: 'korban tidak valid' };
  const announce = pc.announce;
  st.pendingCapture = null;
  const r = ludo.applyMove(st, pc.seat, pc.token, st.steps, st.dice, pc.spare, found);
  if (!r.ok) { ludoSync(room); return r; }
  const out = finishLudoMove(room, pc.seat, r);
  if (announce) {
    for (const a of announce) pushCardAnnounce(room, a.seat, a.card, 'defense');
    ludoSync(room);
  }
  return out;
}
// Bot / timeout pick for a parked capture: the furthest victim
// (same policy as botChooseAttack for fire/ice).
function pickCaptureVictim(pc) {
  const victims = (pc.victims || []).slice();
  victims.sort((a, b) => (b.progress || 0) - (a.progress || 0));
  return victims[0] || null;
}
function doLudoMove(room, tokenIdx) {
  const st = room.ludo.st;
  if (st.phase !== ludo.PHASE_MOVE || st.over) return { ok: false, error: 'bukan waktunya jalan' };
  const cd = room.ludo.cards;
  // A pending draw / reveal / defense must resolve first — the turn
  // is paused there, so a second move would corrupt the stored result.
  if (cd && (cd.pendingDraw || cd.pendingReveal || cd.pendingDefense)) {
    return { ok: false, error: 'selesaikan kartu dulu' };
  }
  // A parked capture choice must resolve first — the move it belongs
  // to has not applied yet, so a second move would corrupt it.
  if (st.pendingCapture) {
    return { ok: false, error: 'pilih korban dulu' };
  }
  ludo.clearAnim(st);
  const seat = st.turn;
  // Ludo cards (Sensei 2026-11-10, §4.6): BEFORE applyMove, check
  // whether the landing square holds enemy tokens whose owners can
  // negate the capture (anti-step / Absolute Defense). Defended
  // victims are prompted in parallel (7s); the move waits for them.
  if (st.mode === 'jahat' && cd) {
    const planned = ludo.legalMoves(st, seat, st.steps, st.dice)
      .find((m) => m.token === tokenIdx);
    if (planned && planned.kind === 'move' && planned.to <= 50) {
      const abs = ludo.absOf(seat, planned.to);
      if (abs !== null && !ludo.isSafeAbs(abs)) {
        const victims = {};
        for (const v of ludo.tokensAtAbs(st, abs)) {
          if (v.player === seat) continue;
          // Shield auto-blocks the capture (fix 3): no anti-step
          // prompt for a shielded victim — the shield answers itself.
          if (st.shield && st.shield[v.player][v.token] > 0) continue;
          const options = cards.defenseOptions(cd, 'step', v.player);
          if (!options.length) continue;
          if (!victims[v.player]) victims[v.player] = { options, tokens: [] };
          victims[v.player].tokens.push(v.token);
        }
        if (Object.keys(victims).length) {
          createCardDefense(room, {
            attack: 'step', caster: seat, victims,
            resume: { kind: 'step', token: tokenIdx },
          });
          return { ok: true };
        }
      }
    }
  }
  const r = applyLudoMoveWithChoice(room, seat, tokenIdx);
  return r;
}
// Post-apply half of a Ludo move: animation + logs, then the attack
// block check, the purple draw check, or the normal after-move flow.
// Shared by doLudoMove and the anti-step resolution (same move, the
// defended victims excluded from the capture via `spare`).
function finishLudoMove(room, seat, r) {
  const st = room.ludo.st;
  const mv = r.move;
  ludo.pushAnim(st, { kind: 'move', player: seat, token: mv.token, from: mv.from, to: mv.to });
  if (r.exited) {
    ludo.pushLog(st, `${dispName(room.players[seat])} mengeluarkan bidak.`);
  }
  if (r.enteredHome) {
    ludo.pushLog(st, `${dispName(room.players[seat])} memasukkan bidak ke rumah!`);
  }
  if (r.captured.length) {
    ludo.pushAnim(st, {
      kind: 'capture', player: seat,
      victims: r.captured.map((v) => ({ player: v.player, token: v.token })),
    });
    const names = r.captured.map((v) => dispName(room.players[v.player])).join(', ');
    ludo.pushLog(st, `${dispName(room.players[seat])} memakan bidak ${names}!`);
    ludoAnnounce(room, `${dispName(room.players[seat])} memakan bidak ${names}!`);
  }
  // BUG #4 (2026-11-05): a normal advance was never logged — only
  // exit/home/capture had log lines, so the log skipped most moves.
  if (!r.exited && !r.enteredHome && !r.captured.length) {
    ludo.pushLog(st, `${dispName(room.players[seat])} maju ${st.steps} langkah.`);
  }
  // A shield that ticked to 0 on this move expires: the card returns
  // to the deck + shuffle (silent, like every shuffle).
  if (r.shieldExpired && room.ludo.cards) cards.recycle(room.ludo.cards, 'shield');
  // Shield blocks a capture (Sensei 2026-11-10, fix 3): the shielded
  // pawn stays put, its shield is consumed, and the card returns to
  // the deck + shuffle. Shield still does NOT block AOE (bolt/poison)
  // — those never reach this code path.
  if (r.shieldBlocked && r.shieldBlocked.length && room.ludo.cards) {
    for (const v of r.shieldBlocked) {
      cards.recycle(room.ludo.cards, 'shield');
      ludo.pushLog(st, `${dispName(room.players[v.player])} menangkis injakan dengan Shield!`);
      // Card banner (fix 4): pushed after the move/capture events, so
      // it shows once the pawn has landed.
      pushCardAnnounce(room, v.player, 'shield', 'defense');
    }
  }
  // Ludo Jahat (Sensei 2026-11-09, Part 4): landing EXACTLY on a red
  // attack block triggers the block's attack — checked on the ABSOLUTE
  // track square (every pawn walks the full loop, so every player can
  // hit every block). Bolt strikes at once (no choice); fire/ice/
  // poison with no legal target fizzle with a log line; otherwise the
  // game waits in phase 'attack' for the target choice / pass.
  if (st.mode === 'jahat' && mv.kind === 'move' && mv.to <= 50) {
    const kind = ludo.attackKindAtAbs(ludo.absOf(seat, mv.to));
    if (kind) {
      if (kind === 'bolt') {
        const victims = ludo.applyBolt(st, seat);
        const names = victims.map((v) => dispName(room.players[v])).join(', ');
        ludo.pushLog(st, `${dispName(room.players[seat])} menyambar ${names} dengan ${ATTACK_LABEL.bolt}!`);
        ludo.pushLog(st, `⚡ ${dispName(room.players[seat])} dilimpahi hoki petir: +${Math.round(ludo.BOLT_LUCK_BONUS * 100)}% peluang 6 (${ludo.BOLT_LUCK_TURNS} giliran).`);
        // Ludo cards (§4.5): bolt victims holding anti-petir (or
        // Absolute Defense) are prompted in parallel (7s); the rest
        // are already stunned by applyBolt, and the caster's bolt
        // luck was granted at bolt time regardless.
        const cd = room.ludo.cards;
        const promptVictims = {};
        if (cd) {
          for (const v of victims) {
            const options = cards.defenseOptions(cd, 'bolt', v);
            if (options.length) promptVictims[v] = { options };
          }
        }
        if (Object.keys(promptVictims).length) {
          createCardDefense(room, {
            attack: 'bolt', caster: seat, victims: promptVictims,
            resume: { kind: 'bolt', moveResult: r },
          });
          return { ok: true };
        }
        ludoAfterMove(room, r);
        return { ok: true };
      }
      const targets = ludo.attackTargets(st, kind, seat);
      if (!targets.length) {
        ludo.pushLog(st, `${dispName(room.players[seat])} mendarat di block ${ATTACK_LABEL[kind]} — tidak ada target!`);
        ludoAfterMove(room, r);
        return { ok: true };
      }
      ludo.enterAttack(st, kind, seat, ludo.absOf(seat, mv.to), r);
      ludo.pushLog(st, `${dispName(room.players[seat])} mendarat di block ${ATTACK_LABEL[kind]}!`);
      ludoSync(room);
      return { ok: true };
    }
  }
  // Ludo cards (§4.1): landing exactly on a purple block pauses the
  // move flow — no ludoAfterMove yet. Bots draw + resolve inline;
  // humans get a pendingDraw (the deck shows DRAW until they tap it).
  if (st.mode === 'jahat' && mv.kind === 'move' && mv.to <= 50) {
    const abs = ludo.absOf(seat, mv.to);
    if (abs !== null && cards.PURPLE_BLOCKS.includes(abs)) {
      const cd = room.ludo.cards;
      if (cd) {
        ludo.pushLog(st, `${dispName(room.players[seat])} mendarat di petak ungu!`);
        if (seatDriven(room.players[seat])) {
          resolvePurpleDraw(room, seat, r);
        } else {
          cd.pendingDraw = { seat, abs, moveResult: r };
          ludoSync(room);
        }
        return { ok: true };
      }
    }
  }
  ludoAfterMove(room, r);
  return { ok: true };
}
// Ludo Jahat attack labels for log lines (Indonesian, client-facing).
// Archetype (Sensei 2026-11-10): "Name — Archetype", shown everywhere
// an attack is announced — trigger log, pass, defense, bolt strike.
const ATTACK_LABEL = { fire: '🔥 Api — Knockback', ice: '❄️ Es — Petrified', poison: '☠️ Racun — Debuff', bolt: '⚡ Petir — Disabler' };
// Resolve a pending attack (target chosen) or pass it (hangus), then
// resume the interrupted move flow (extra roll / Next). The server
// re-validates the target inside ludo.resolveAttack — a forged target
// from the client can never apply.
function doLudoAttack(room, data) {
  const st = room.ludo.st;
  if (st.phase !== ludo.PHASE_ATTACK || st.over || !st.attack) {
    return { ok: false, error: 'bukan waktunya menyerang' };
  }
  const cd = room.ludo.cards;
  if (cd && cd.pendingDefense) return { ok: false, error: 'menunggu jawaban bertahan' };
  const pending = st.pendingMove;
  const atk = st.attack;
  const caster = atk.caster;
  if (data.pass) {
    ludo.clearAttack(st);
    ludo.pushLog(st, `${dispName(room.players[caster])} melewatkan serangan ${ATTACK_LABEL[atk.kind]}.`);
    ludoAfterMove(room, pending);
    return { ok: true };
  }
  // Never trust the client's target: re-check it against the server's
  // own target list before any shield / hand check runs.
  const canon = atk.targets.find((t) => t.player === data.target.player
    && (atk.kind === 'poison' || t.token === data.target.token));
  if (!canon) return { ok: false, error: 'target tidak valid' };
  // Ludo cards (§4.4/§4.5): a shielded fire/ice target blocks the
  // attack outright (shield consumed, card back to the deck, no
  // prompt). Otherwise a victim holding the matching card (or
  // Absolute Defense) gets a 7s defense prompt instead of the hit.
  if ((atk.kind === 'fire' || atk.kind === 'ice') && st.shield
    && st.shield[canon.player][canon.token] > 0) {
    st.shield[canon.player][canon.token] = 0;
    if (cd) cards.recycle(cd, 'shield');
    // Blocked visual (fix 4): the projectile still flies and lands,
    // but the token never moves and no effect applies — then the card
    // banner shows the Shield that stopped it.
    ludo.pushAnim(st, {
      kind: 'attack_cast', attack: atk.kind, fromTrack: atk.block,
      toPlayer: canon.player, toToken: canon.token, toProgress: canon.progress, blocked: true,
    });
    ludo.pushAnim(st, {
      kind: 'attack_hit', attack: atk.kind,
      toPlayer: canon.player, toToken: canon.token, toProgress: canon.progress, blocked: true,
    });
    ludo.pushLog(st, `${dispName(room.players[canon.player])} menangkis serangan dengan Shield!`);
    pushCardAnnounce(room, canon.player, 'shield', 'defense');
    ludo.clearAttack(st);
    ludoAfterMove(room, pending);
    return { ok: true };
  }
  const options = cd ? cards.defenseOptions(cd, atk.kind, canon.player) : [];
  if (options.length) {
    createCardDefense(room, {
      attack: atk.kind, caster,
      victims: { [canon.player]: { options } },
      resume: { kind: 'attack', target: { player: canon.player, token: canon.token } },
    });
    return { ok: true };
  }
  return applyLudoAttack(room, atk, canon, pending);
}
// Apply a validated attack target (fire/ice/poison): engine resolve +
// logs + resume. On an engine rejection the attack stays open so the
// caster can retry — the same behaviour as before the card system.
function applyLudoAttack(room, atk, target, pending) {
  const st = room.ludo.st;
  const r = ludo.resolveAttack(st, target);
  if (!r.ok) return r;
  ludo.clearAttack(st);
  if (atk.kind === 'fire') {
    // A burned token goes home clean — its shield goes with it, and
    // the card is NOT returned (only expiry / blocking recycle it).
    if (st.shield) st.shield[r.victim.player][r.victim.token] = 0;
    ludo.pushLog(st, `${dispName(room.players[atk.caster])} membakar bidak ${dispName(room.players[r.victim.player])} dengan bola api!`);
    // Burning (Sensei 2026-11-11): the victim cannot leave base
    // for BURNING_TURNS of its own turns.
    ludo.pushLog(st, `🔥 ${dispName(room.players[r.victim.player])} terbakar! Tidak bisa keluar base (${ludo.BURNING_TURNS})`);
  } else if (atk.kind === 'ice') {
    // Chill (Sensei 2026-11-11, Opsi A): name the splashed pawns,
    // deduped by player (two chilled pawns of one player are named
    // once); no neighbours = plain freeze line.
    const chillNames = [...new Set((r.chilled || []).map((c) => dispName(room.players[c.player])))];
    const chillPart = chillNames.length
      ? ` ${chillNames.join(' & ')} ikut kena chill (${ludo.CHILL_TURNS}).`
      : '';
    ludo.pushLog(st, `${dispName(room.players[atk.caster])} membekukan bidak ${dispName(room.players[r.victim.player])} (${ludo.FREEZE_TURNS})!${chillPart}`);
  } else if (atk.kind === 'poison') {
    ludo.pushLog(st, `${dispName(room.players[atk.caster])} meracuni ${dispName(room.players[r.victimSeat])}! ☠️ Racun — Debuff: semua pemain kecuali ${dispName(room.players[atk.caster])} kena −20% peluang 6 (${ludo.POISON_TURNS} giliran).`);
  }
  ludoAfterMove(room, pending);
  return { ok: true };
}
// Timeout / bot pass for a pending attack (the 60s turn timer and the
// AFK takeover both end here — never a crash, see ludoAutoStep).
function doLudoPassAttack(room) {
  const st = room.ludo.st;
  if (st.phase !== ludo.PHASE_ATTACK || !st.attack) return { ok: false, error: 'tidak ada serangan aktif' };
  // The caster already chose a target once a defense prompt is open —
  // the prompt (not a pass) resolves the attack now.
  if (room.ludo.cards && room.ludo.cards.pendingDefense) {
    return { ok: false, error: 'menunggu jawaban bertahan' };
  }
  const pending = st.pendingMove;
  const caster = st.attack.caster;
  ludo.clearAttack(st);
  ludo.pushLog(st, `${dispName(room.players[caster])} melewatkan serangan (waktu habis).`);
  ludoAfterMove(room, pending);
  return { ok: true };
}

// ---------------- Ludo cards: defense prompts + draws (Sensei 2026-11-10) ----------------
// One 7s prompt for a whole attack: every victim with a matching card
// answers in parallel; bots answer at once (specific, else Absolute,
// else let it land); unanswered humans default to "let it land" when
// the timer fires. The move/attack flow resumes in resolveCardDefense.
// Tournament pause (Sensei 2026-11-21, Fase 2): the defense prompt
// timer, extracted so the resume path can re-arm it with the
// remaining time after a pause.
function armDefenseTimer(room, pd, ms) {
  pd.timer = setTimeout(() => {
    if (!rooms.get(room.code) || room.status !== 'playing') return;
    if (room.ludo.cards && room.ludo.cards.pendingDefense === pd) resolveCardDefense(room);
  }, ms);
}

function createCardDefense(room, spec) {
  const cd = room.ludo.cards;
  const pd = {
    attack: spec.attack, caster: spec.caster, victims: {},
    timer: null, deadlineMs: Date.now() + cards.DEFENSE_TIMEOUT_MS,
    resume: spec.resume,
  };
  for (const [seatStr, v] of Object.entries(spec.victims)) {
    pd.victims[Number(seatStr)] = {
      options: v.options.slice(), answered: null, used: null,
      tokens: v.tokens ? v.tokens.slice() : undefined,
    };
  }
  cd.pendingDefense = pd;
  for (const seatStr of Object.keys(pd.victims)) {
    const seat = Number(seatStr);
    if (!seatDriven(room.players[seat])) continue;
    answerDefenseVictim(room, pd, seat, cards.botDefenseChoice(cd, spec.attack, seat));
  }
  if (Object.values(pd.victims).every((v) => v.answered)) {
    resolveCardDefense(room);
    return;
  }
  armDefenseTimer(room, pd, cards.DEFENSE_TIMEOUT_MS);
  ludoSync(room);
}
// Record one victim's answer. Using a card consumes it (back to the
// deck + shuffle) right away; the effect is applied at resolution, so
// a mid-prompt disconnect can never duplicate or lose the card.
function answerDefenseVictim(room, pd, seat, use) {
  const cd = room.ludo.cards;
  const v = pd.victims[seat];
  if (!v || v.answered) return false;
  if (use !== null) {
    if (!v.options.includes(use)) return false;
    const hand = cd.hands[seat];
    const i = hand.indexOf(use);
    if (i < 0) return false;
    hand.splice(i, 1);
    cards.recycle(cd, use);
    v.used = use;
    v.answered = 'defend';
  } else {
    v.answered = 'let';
  }
  return true;
}
function resolveCardDefense(room) {
  const cd = room.ludo.cards;
  const pd = cd && cd.pendingDefense;
  if (!pd) return;
  if (pd.timer) { clearTimeout(pd.timer); pd.timer = null; }
  cd.pendingDefense = null;
  const st = room.ludo.st;
  const defended = Object.keys(pd.victims).map(Number)
    .filter((s) => pd.victims[s].answered === 'defend');
  if (pd.attack === 'step') {
    const spare = [];
    for (const s of defended) {
      for (const t of (pd.victims[s].tokens || [])) spare.push({ player: s, token: t });
    }
    // The move may park as a capture choice (several victims left
    // after sparing) — the shared helper handles that. The defense
    // banners wait until the move has actually landed: they ride
    // along with the parked choice when one exists.
    const announce = defended.map((s) => ({ seat: s, card: pd.victims[s].used }));
    applyLudoMoveWithChoice(room, pd.caster, pd.resume.token, spare, announce);
    return;
  }
  if (pd.attack === 'bolt') {
    // applyBolt already stunned everyone; a defender's stun is lifted.
    // The bolt cast + hit already played before the prompt, so the
    // card banners follow at once (fix 4).
    for (const s of defended) {
      st.stunned[s] = 0;
      ludo.pushLog(st, `${dispName(room.players[s])} menangkis Petir ⚡ dengan ${cards.CARD_NAMES[pd.victims[s].used]}!`);
      pushCardAnnounce(room, s, pd.victims[s].used, 'defense');
    }
    ludoAfterMove(room, pd.resume.moveResult);
    return;
  }
  const victimSeat = Number(Object.keys(pd.victims)[0]);
  const pending = st.pendingMove;
  if (defended.includes(victimSeat)) {
    // Blocked visual (fix 4): the projectile still flies and lands,
    // but the token never moves and no effect applies — then the card
    // banner shows what stopped it.
    const atk = st.attack;
    if (atk) {
      const canon = atk.targets.find((t) => t.player === victimSeat
        && (pd.attack === 'poison' || t.token === pd.resume.target.token));
      ludo.pushAnim(st, {
        kind: 'attack_cast', attack: pd.attack, fromTrack: atk.block,
        toPlayer: victimSeat, toToken: canon ? canon.token : undefined,
        toProgress: canon ? canon.progress : undefined, toSeat: victimSeat, blocked: true,
      });
      ludo.pushAnim(st, {
        kind: 'attack_hit', attack: pd.attack,
        toPlayer: victimSeat, toToken: canon ? canon.token : undefined,
        toProgress: canon ? canon.progress : undefined, toSeat: victimSeat, blocked: true,
      });
    }
    ludo.pushLog(st, `${dispName(room.players[victimSeat])} menangkis ${ATTACK_LABEL[pd.attack]} dengan ${cards.CARD_NAMES[pd.victims[victimSeat].used]}!`);
    pushCardAnnounce(room, victimSeat, pd.victims[victimSeat].used, 'defense');
    ludo.clearAttack(st);
    ludoAfterMove(room, pending);
    return;
  }
  applyLudoAttack(room, st.attack, pd.resume.target, pending);
}
// Bot / timeout policy for an already-drawn card (§4.7): booster and
// shield auto-use at once; a defense card is saved if the hand has
// room, otherwise returned to the deck. Then the paused move resumes.
function resolveDrawnCard(room, seat, card, moveResult) {
  const st = room.ludo.st;
  const cd = room.ludo.cards;
  if (card === 'booster-x2') {
    cards.recycle(cd, card);
    cd.boosterArmed = { seat };
    ludo.pushLog(st, `${dispName(room.players[seat])} memakai Booster ×2!`);
    // Card banner (fix 4): pushed before the re-roll — doLudoRoll
    // keeps card_announce events, so the order stays draw -> use -> dice.
    pushCardAnnounce(room, seat, card, 'use');
    st.phase = ludo.PHASE_ROLL;
    const r = doLudoRoll(room);
    if (!r.ok) { ludoAfterMove(room, moveResult); return; }
    ludoSync(room);
    return;
  }
  if (card === 'shield') {
    cards.recycle(cd, card);
    cards.grantShield(st, seat, moveResult.move.token);
    ludo.pushLog(st, `${dispName(room.players[seat])} memasang Shield pada bidaknya.`);
    pushCardAnnounce(room, seat, card, 'use');
    ludoAfterMove(room, moveResult);
    return;
  }
  if (cd.hands[seat].length < cards.MAX_HAND) {
    cd.hands[seat].push(card);
  } else {
    cards.recycle(cd, card);
    ludo.pushLog(st, `${dispName(room.players[seat])} mengembalikan kartu ke deck.`);
  }
  ludoAfterMove(room, moveResult);
}
// A bot landing on purple draws + resolves immediately inline — no
// pendingDraw phase for bots (and the same policy resolves a human's
// timed-out draw). The drawn face is never logged or broadcast.
function resolvePurpleDraw(room, seat, moveResult) {
  const cd = room.ludo.cards;
  const card = cards.drawCard(cd);
  ludo.pushLog(room.ludo.st, `${dispName(room.players[seat])} mendapat kartu.`);
  // Public draw banner (fix 5): category only, never the card name.
  pushCardDrawAnnounce(room, seat, card);
  resolveDrawnCard(room, seat, card, moveResult);
}
function ludoBotStep(room) {
  const st = room.ludo.st;
  if (room.status !== 'playing' || st.over) return;
  const seat = st.turn;
  const p = room.players[seat];
  if (!seatDriven(p)) return;
  // Capture choice (Sensei 2026-11-10, fix 2): a bot-driven seat
  // parked on a choice picks the furthest victim at once.
  if (st.pendingCapture && st.pendingCapture.seat === seat) {
    const pick = pickCaptureVictim(st.pendingCapture);
    if (pick) resolveLudoCaptureChoice(room, pick);
    return;
  }
  // Ludo cards: a bot-driven seat paused on a draw or a reveal
  // resolves it with the bot policy (the 60s timer covers humans).
  const cd = room.ludo.cards;
  if (cd && cd.pendingDefense) {
    let answered = false;
    for (const sStr of Object.keys(cd.pendingDefense.victims)) {
      const s = Number(sStr);
      const v = cd.pendingDefense.victims[s];
      if (!v.answered && seatDriven(room.players[s])) {
        answered = answerDefenseVictim(room, cd.pendingDefense, s,
          cards.botDefenseChoice(cd, cd.pendingDefense.attack, s)) || answered;
      }
    }
    if (answered && Object.values(cd.pendingDefense.victims).every((v) => v.answered)) {
      resolveCardDefense(room);
    }
    return;
  }
  if (cd && cd.pendingDraw && cd.pendingDraw.seat === seat) {
    const pd = cd.pendingDraw;
    cd.pendingDraw = null;
    resolvePurpleDraw(room, pd.seat, pd.moveResult);
    return;
  }
  if (cd && cd.pendingReveal && cd.pendingReveal.seat === seat) {
    const rev = cd.pendingReveal;
    cd.pendingReveal = null;
    resolveDrawnCard(room, rev.seat, rev.card, rev.moveResult);
    return;
  }
  if (st.phase === ludo.PHASE_ROLL) {
    const r = doLudoRoll(room);
    if (r.ok) ludoSync(room);
    return;
  }
  if (st.phase === ludo.PHASE_MOVE) {
    const moves = ludo.legalMoves(st, seat, st.steps, st.dice);
    const mv = ludo.botChooseMove(st, seat, moves);
    if (mv) doLudoMove(room, mv.token);
    else { room.ludo.boosterDoubled = false; ludo.endTurn(st); ludoSync(room); }
    return;
  }
  // Ludo Jahat (Sensei 2026-11-09, Part 4): a bot on an attack block
  // picks its target at once (fire/ice: furthest enemy token; poison:
  // most threatening color) or passes when nothing is legal. A stunned
  // bot skips its turn (same 1.5s pacing as a bot Next).
  if (st.phase === ludo.PHASE_ATTACK) {
    const atk = st.attack;
    const pick = atk ? ludo.botChooseAttack(st, atk.kind, seat, atk.targets) : null;
    if (pick) doLudoAttack(room, { target: pick });
    else doLudoPassAttack(room);
    return;
  }
  if (st.phase === ludo.PHASE_STUN) {
    ludo.passTurn(st);
    ludoSync(room);
    return;
  }
  if (st.phase === ludo.PHASE_NEXT) {
    // Bot auto-clicks Next (with 1.5s delay via scheduleLudoBot).
    ludo.passTurn(st);
    ludoSync(room);
    return;
  }
}
function ludoAutoStep(room) {
  // Timeout: take the first legal, safe action repeatedly (max 10).
  for (let i = 0; i < 10; i++) {
    const st = room.ludo.st;
    if (room.status !== 'playing' || st.over) break;
    // Capture choice (Sensei 2026-11-10, fix 2): the 60s timeout
    // picks the furthest victim — the turn never stalls on a choice.
    if (st.pendingCapture) {
      const pick = pickCaptureVictim(st.pendingCapture);
      if (pick) resolveLudoCaptureChoice(room, pick);
      continue;
    }
    // Ludo cards: a pending defense / draw / reveal resolves with the
    // timeout policy — unanswered victims let the attack land, a draw
    // or reveal resolves like a bot's. Never throw, never stall.
    const cd = room.ludo.cards;
    if (cd && cd.pendingDefense) { resolveCardDefense(room); continue; }
    if (cd && cd.pendingDraw) {
      const pd = cd.pendingDraw;
      cd.pendingDraw = null;
      resolvePurpleDraw(room, pd.seat, pd.moveResult);
      continue;
    }
    if (cd && cd.pendingReveal) {
      const rev = cd.pendingReveal;
      cd.pendingReveal = null;
      resolveDrawnCard(room, rev.seat, rev.card, rev.moveResult);
      continue;
    }
    if (st.phase === 'roll') { doLudoRoll(room); continue; }
    if (st.phase === 'move') {
      const moves = ludo.legalMoves(st, st.turn, st.steps, st.dice);
      if (!moves.length) { room.ludo.boosterDoubled = false; ludo.passTurn(st); break; }
      doLudoMove(room, moves[0].token);
      continue;
    }
    if (st.phase === 'next') { ludo.passTurn(st); break; }
    // Ludo Jahat (Sensei 2026-11-09, Part 4): the 60s timeout passes a
    // pending attack (never crashes) and skips a stunned turn. The old
    // 'defense' / 'swap' branches called functions that NEVER existed
    // (dead code from the removed card system) — a timeout in those
    // phases would have thrown ReferenceError. They are deleted here;
    // the engine has no such phases anymore.
    if (st.phase === 'attack') { doLudoPassAttack(room); continue; }
    if (st.phase === 'stun') { ludo.passTurn(st); break; }
    break;
  }
  ludoSync(room);
}

// ---------------- Rocket & Black Holes (Sensei 2026-12-27) ----------------
// Server owns every rule; the client only sends rocket_roll intent.
// One action per turn (roll + move + portal + bump resolve inside the
// engine), so the driver is far smaller than Ludo's: sync, bot step,
// timeout auto-roll, finish. Bot pacing mirrors Ludo (1.5s).
function rocketBotThinkMs() {
  const fixed = parseInt(process.env.ROCKET_BOT_THINK_MS || '', 10);
  if (Number.isFinite(fixed) && fixed >= 0) return fixed;
  return 1500;
}
// Next gate (Sensei 2026-12-28): who must ack before the next turn's
// clocks start. A human next player gates only on themselves (their
// timer is the one at stake; other clients' Next pause is cosmetic
// and their animation queue preserves order). A bot-driven next seat
// gates on every connected human watcher, so the bot never rolls
// while a human is still in their Next pause (solo vs bot included).
// Taken-over / surrendered / disconnected humans never gate.
function rocketNextRequired(room) {
  const eligible = (p) => !!p && !p.isBot && !p.takenOver && !p.surrendered
    && !p.leftPermanently && !!p.connected;
  const cur = room.players[room.rocket.st.turn];
  if (cur && !seatDriven(cur)) return eligible(cur) ? [cur.id] : [];
  return room.players.filter(eligible).map((p) => p.id);
}
function clearRocketNextGate(room) {
  if (!room.rocketNextGate) return;
  clearTimeout(room.rocketNextGate.timer);
  room.rocketNextGate = null;
}
function rocketOpenNextGate(room) {
  if (!room.rocketNextGate) return false;
  clearRocketNextGate(room);
  if (room.game === 'rocket' && room.status === 'playing'
    && room.rocket && !room.rocket.st.over) rocketSync(room);
  return true;
}
// Drop required ackers who left / were taken over / disconnected;
// open the gate when everyone still required has acked (or nobody is
// left to wait for). Returns true when the gate opened.
function rocketNextGatePrune(room) {
  const gate = room.rocketNextGate;
  if (!gate) return false;
  for (const id of [...gate.required]) {
    const p = room.players.find((x) => x.id === id);
    if (!p || p.isBot || p.takenOver || p.surrendered
      || p.leftPermanently || !p.connected) gate.required.delete(id);
  }
  // A turn holder who reclaims their seat mid-gate becomes required:
  // their timer must not start before their own Next either.
  const cur = room.rocket && room.players[room.rocket.st.turn];
  if (cur && !seatDriven(cur) && !cur.isBot && !cur.surrendered
    && !cur.leftPermanently && cur.connected && !gate.acks.has(cur.id)) {
    gate.required.add(cur.id);
  }
  if ([...gate.required].every((id) => gate.acks.has(id))) {
    return rocketOpenNextGate(room);
  }
  return false;
}
function rocketNextAck(room, player) {
  const gate = room.rocketNextGate;
  if (!gate || !player || !gate.required.has(player.id)) return;
  gate.acks.add(player.id);
  rocketNextGatePrune(room);
}
// Arm the gate instead of rocketSync after a turn passes: no turn
// timer, no bot think, no AFK clock until ack / cap. The snapshot
// goes out now so clients can animate; deadline stays null ('--').
function rocketArmNextGate(room) {
  clearRocketNextGate(room);
  const required = rocketNextRequired(room);
  if (!required.length) { rocketSync(room); return; }
  clearTurnTimer(room);
  clearAllRocketAfk(room);
  room.rocketNextGate = {
    required: new Set(required),
    acks: new Set(),
    timer: setTimeout(() => {
      room.rocketNextGate = null;
      if (room.game === 'rocket' && room.status === 'playing'
        && room.rocket && !room.rocket.st.over) rocketSync(room);
    }, ROCKET_NEXT_GATE_MS),
  };
  sendGameState(room);
}
function rocketSync(room) {
  if (!room.rocket || room.rocket.st.over) return;
  if (room.rocketNextGate) {
    // A sync during the gate (leave/reclaim/join) must not start the
    // next turn's clocks early; it may only prune/open the gate.
    if (!rocketNextGatePrune(room)) sendGameState(room);
    return;
  }
  startTurnTimer(room);
  sendGameState(room);
  scheduleRocketBot(room);
  clearAllRocketAfk(room);
  const cur = room.players[room.rocket.st.turn];
  if (cur && !cur.isBot && !room.isBotRoom) armRocketAfk(room, cur);
}
function rocketFinish(room) {
  const st = room.rocket.st;
  clearRocketNextGate(room);
  room.status = 'over';
  clearTurnTimer(room);
  clearAllRocketAfk(room);
  broadcast(room, gameOverPayload(room, { winner: st.winner, reason: 'rocket' }));
  endToLobby(room);
}
function scheduleRocketBot(room) {
  if (room.game !== 'rocket' || room.status !== 'playing' || !room.rocket || room.rocket.st.over) return;
  if (room.rocketNextGate) return; // bot waits for the Next gate
  if (room.botTimer) return;
  const p = room.players[room.rocket.st.turn];
  if (!seatDriven(p)) return;
  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    if (!rooms.get(room.code) || room.status !== 'playing') return;
    if (!room.rocket || room.rocket.st.over) return;
    if (!seatDriven(room.players[room.rocket.st.turn])) return;
    doRocketRoll(room);
  }, rocketBotThinkMs());
}
// Indonesian log lines for one resolved roll (names live here, the
// engine only knows seats — same split as Ludo).
function rocketLogRoll(room, r) {
  const st = room.rocket.st;
  const name = dispName(room.players[r.seat]);
  rocket.pushLog(st, `${name} mengocok: ${r.dice[0]} + ${r.dice[1]} = ${r.roll}.`);
  if (r.rocket) rocket.pushLog(st, `🚀 ${name} naik rocket ${r.rocket.id}: ${r.rocket.from} → ${r.rocket.to}!`);
  if (r.blackhole) rocket.pushLog(st, `🕳️ ${name} tersedot black hole ${r.blackhole.id}: ${r.blackhole.from} → ${r.blackhole.to}!`);
  for (const b of r.bumps) {
    rocket.pushLog(st, `${dispName(room.players[b.seat])} terdorong mundur: ${b.from} → ${b.to}!`);
  }
  if (r.finish) rocket.pushLog(st, `🏁 ${name} finis peringkat ${r.finish.rank}!`);
  if (r.autoFinish) {
    rocket.pushLog(st, `🏁 ${dispName(room.players[r.autoFinish.seat])} peringkat ${r.autoFinish.rank}.`);
  }
  if (r.extraTurn) rocket.pushLog(st, `${name} dapat giliran ekstra!`);
}
// The one roll path for humans, bots, AFK takeover and the 60s
// timeout — every caller funnels through here.
function doRocketRoll(room) {
  const st = room.rocket.st;
  const r = rocket.roll(st);
  if (!r.ok) return r;
  room.rocket.rolls = (room.rocket.rolls || 0) + 1;
  rocketLogRoll(room, r);
  logger.log(room, 'rocket_roll', {
    seat: r.seat, dice: r.dice, roll: r.roll, from: r.from, to: r.to,
    rocket: r.rocket ? r.rocket.id : null,
    blackhole: r.blackhole ? r.blackhole.id : null,
    bumps: r.bumps.map((b) => b.seat),
    finish: r.finish ? r.finish.rank : null,
    extraTurn: r.extraTurn, over: r.over,
  });
  if (r.over) {
    // Final board + finish animation BEFORE the game-over modal.
    clearRocketNextGate(room);
    sendGameState(room);
    rocketFinish(room);
    return r;
  }
  // Extra turn (double six): same player, no antar-pemain pause.
  // Turn passed: Next gate holds every clock until ack / cap.
  if (r.extraTurn) rocketSync(room);
  else rocketArmNextGate(room);
  return r;
}

// ---------------- message router ----------------
// Verifies a REQUIRED Firebase ID token (login wajib, Opsi A,
// Sensei 2026-11-19). Returns { uid, name, email } for a valid
// token — name/email are the VERIFIED Google claims (Sensei
// 2026-11-08: a new account's nickname comes from these, never
// from the hello payload) — or null after sending an error
// (missing token, invalid token, or a token when the server has
// no verifier). A human hello without a token is refused, never
// silently admitted as a guest; the socket is NOT closed, so the
// client can re-hello after login without reconnecting.
// EXCEPTION: when the server has no verifier at all (no
// FIREBASE_PROJECT_ID — local dev / the test suite), there is
// nothing to verify against, so a tokenless hello is still
// admitted as a guest ({ uid: null }) while any token is refused
// (never trusted blindly). Staging + production always set the
// env var, so the gate is always on in every real deployment.
async function verifyRequiredToken(ws, idToken) {
  if (!tokenVerifier) {
    // No verifier: dev/test mode. A token can never be trusted
    // without one; a tokenless hello plays as a guest, as before.
    if (idToken) {
      sendError(ws, 'Login belum diaktifkan di server ini');
      return null;
    }
    return { uid: null, name: null, email: null };
  }
  if (!idToken) {
    sendError(ws, 'Masuk dengan Google dulu untuk main');
    return null;
  }
  try {
    const decoded = await tokenVerifier.verify(idToken);
    return { uid: decoded.uid, name: decoded.name || null, email: decoded.email || null };
  } catch {
    sendError(ws, 'Login tidak valid — silakan masuk dengan Google lagi ya');
    return null;
  }
}

// Loads (or first-time creates) the account for a verified uid. A
// new account is built only from newAccount — never seeded from
// client data (Sensei 2026-11-08). Returns null on a database
// failure: the hello caller refuses the login (fail-closed, login
// wajib — without an account there is no guest fallback), and the
// error stays server-side.
async function loadAccountFor(uid, nickname) {
  try {
    const account = await accounts.loadOrCreate(rtdb, uid, nickname);
    // Audit (Cacat 2 Fix 2, 2026-11-07, Sensei): log the loaded
    // account so an account switch (a different uid loading a
    // different profile) is visible in flyctl logs. uid is hashed,
    // never raw (SEC-06).
    if (account) {
      logger.log(null, 'account_loaded', {
        uidHash: sidHash(uid),
        nickname: account.profile.nickname,
        avatar: account.profile.avatar,
        createdAt: account.profile.createdAt,
      });
    }
    return account;
  } catch (e) {
    console.error('[account] gagal memuat akun:', e.message);
    return null;
  }
}

async function route(ws, type, data) {
  const player = getPlayerBySocket(ws);

  if (type === 'hello') {
    // 2026-11-06 (Sensei, P2): nickname "Arona" is reserved for the AI
    // agent — a human hello carrying it (without a valid aiToken) is
    // refused. The agent always proves its token.
    if (!data.aiToken && data.nickname && data.nickname.trim().toLowerCase() === 'arona') {
      sendError(ws, 'Nickname "Arona" dicadangkan untuk Arona AI');
      ws.close();
      return;
    }
    let p = player;
    const isRehello = !!p;
    if (!p) {
      // Login wajib (Opsi A, Sensei 2026-11-19): a human hello must
      // carry a valid Firebase ID token. The AI agent is exempt —
      // it proves its own shared secret instead, unchanged.
      const isAI = !!data.aiToken;
      if (isAI && (!AI_TOKEN || data.aiToken !== AI_TOKEN)) {
        sendError(ws, 'Token AI tidak valid');
        ws.close();
        return;
      }
      const verified = isAI
        ? { uid: null, name: null, email: null }
        : await verifyRequiredToken(ws, data.idToken);
      if (verified === null) return;
      const uid = verified.uid;
      // Maintenance gate (2026-11-07, Sensei): after the token is
      // verified (uid known) and before the player is created.
      if (await refuseIfMaintenance(ws, uid, isAI)) return;
      p = { id: crypto.randomUUID(), uid, nickname: isAI ? 'Arona' : data.nickname, baseNickname: isAI ? 'Arona' : data.nickname, isAI, socket: ws, roomCode: null, seat: 0, connected: true, active: true, inSession: true, avatar: data.avatar || null, frame: data.frame || null, email: verified.email ? String(verified.email).toLowerCase() : null };
      players.set(p.id, p);
      ws._playerId = p.id;
      // Verified user: load (or first-time create) the account. A
      // NEW account's nickname comes from the VERIFIED Google
      // display name (first word, max 8 chars — Sensei 2026-11-08),
      // never from the hello payload.
      if (uid) {
        p.account = await loadAccountFor(uid, accounts.googleDisplayNickname(verified.name, verified.email));
        // Fail-closed (login wajib): without an account there is no
        // guest fallback — refuse the hello, drop the player, and
        // let the client show a retry screen. The socket stays open.
        if (!p.account) {
          players.delete(p.id);
          delete ws._playerId;
          sendError(ws, 'Gagal memuat akun — coba masuk lagi ya');
          return;
        }
        // The account nickname is the source of truth for a
        // logged-in player — the typed hello name never overrides it.
        p.nickname = p.account.profile.nickname;
        p.baseNickname = p.account.profile.nickname;
        // Account cosmetics only fill in when the client sent none —
        // an explicit hello pick always wins for this session.
        if (!p.avatar && p.account.profile.avatar) p.avatar = p.account.profile.avatar;
        if (!p.frame && p.account.profile.frame) p.frame = p.account.profile.frame;
      }
    } else {
      if (p.isAI) {
        // an AI seat must always re-prove its token on re-hello
        if (!data.aiToken || !AI_TOKEN || data.aiToken !== AI_TOKEN) {
          sendError(ws, 'Token AI diperlukan');
          ws.close();
          return;
        }
      }
      // A verified seat can never switch uid: a re-hello carrying
      // a token for a DIFFERENT account is refused. (The old
      // guest-login path — a guest re-helloing with a token — is
      // gone with login wajib: no guest can exist to log in.)
      if (data.idToken && !p.isAI) {
        const verified = await verifyRequiredToken(ws, data.idToken);
        if (verified === null) return;
        if (p.uid && verified.uid !== p.uid) {
          sendError(ws, 'Akun ini berbeda dengan akun saat masuk tadi');
          return;
        }
      }
      p.nickname = p.isAI ? 'Arona' : (p.account && p.account.profile.nickname ? p.account.profile.nickname : data.nickname);
      // BUG #2 (2026-11-07): the hello payload carries the user's own
      // chosen name — it is the base name the room dedupe starts from
      // (a rename refreshes it; the deduped display name never does).
      p.baseNickname = p.isAI ? 'Arona' : (p.account && p.account.profile.nickname ? p.account.profile.nickname : data.nickname);
      // 2026-11-07 (Sensei): cosmetics ride the hello. Only update when
      // sent — an old client that sends no avatar/frame must not wipe
      // what the picker already stored (validator keeps it undefined).
      if (data.avatar !== undefined) p.avatar = data.avatar;
      if (data.frame !== undefined) p.frame = data.frame;
      // 2026-11-10 (Sensei): an owned unreleased avatar (e.g. gifted
      // Vivian f13) is stripped to null by the hello validator
      // (validAvatarId) — refill from the account like the new-player
      // branch above, or every re-hello (picker/shop save, reconnect)
      // wipes it from the session while the account still owns it.
      // The ownership clamp below still strips anything not owned.
      if (p.account) {
        if (!p.avatar && p.account.profile.avatar) p.avatar = p.account.profile.avatar;
        if (!p.frame && p.account.profile.frame) p.frame = p.account.profile.frame;
      }
      p.socket = ws;
      p.connected = true;
      // BUG (2026-11-07): a human identity must never stay flagged as a
      // bot — the old UNO leave path mutated the leaver into a bot in
      // place, and the flag then leaked into the next game. The leave
      // path no longer does that, but a re-hello clears it anyway so a
      // poisoned identity can never come back as a bot.
      if (!p.isAI) p.isBot = false;
    }
    // Fase 4 (2026-11-07): a logged-in player may only wear cosmetics
    // the account owns (starter m1 is free for everyone). A forged or
    // stale hello carrying a premium item never bought is stripped
    // here, before the welcome + room snapshots go out.
    if (p.uid && p.account) {
      const c = accounts.clampOwnedCosmetics(p.account, p.avatar, p.frame);
      p.avatar = c.avatar;
      p.frame = c.frame;
      // 2026-12-17: since the premium/Vivian release, a hello can
      // carry an AVAILABLE avatar the account does not own — the
      // validator no longer strips it, so the clamp above nulls it.
      // Refill from the account profile (re-clamped) instead of
      // leaving the player avatar-less, exactly like the old
      // validator-strip path did.
      if (!p.avatar && p.account.profile.avatar) {
        p.avatar = accounts.clampOwnedCosmetics(p.account, p.account.profile.avatar, p.frame).avatar;
      }
      if (!p.frame && p.account.profile.frame) {
        p.frame = accounts.clampOwnedCosmetics(p.account, p.avatar, p.account.profile.frame).frame;
      }
      // Fase 6: display identity comes from the sanitized account
      // profile (allowlist ids only) — never from the hello payload.
      p.nameColor = p.account.profile.nameColor || 'default';
      p.title = p.account.profile.title || null;
    }
    // Single session (Tahap D): runs ONLY here, after the token was
    // verified above — a hello with a bad token returns early and
    // can never kick anyone. Same sessionId = same-device reconnect
    // (rebind silently); different sessionId = a new device, so the
    // old session is replaced (see registerSession).
    // Maintenance gate (2026-11-07, Sensei): a re-hello is checked
    // against the final uid, before the session is registered — a
    // refused re-hello never gets a welcome.
    if (isRehello && await refuseIfMaintenance(ws, p.uid, p.isAI)) return;
    registerSession(p, data.sessionId);
    // 2026-11-11 (bug penonton): a reconnect may have left a stale
    // spectator entry for this identity in the room — cut it before
    // the welcome + room snapshots go out, or its spectating=true
    // snapshot overrides the real seat. No-op when not in a room.
    if (p.roomCode) {
      const ghostRoom = rooms.get(p.roomCode);
      if (ghostRoom) dedupeSpectatorGhosts(ghostRoom, p);
    }
    // Inbox (2026-11-07, Sensei): the message list rides the welcome
    // (logged-in players only — guests see NOTHING, Sensei 2026-11-08)
    // so the header badge is correct at once; later refreshes come
    // from the 'inbox' message. A failed read never blocks the hello
    // — the client retries via 'inbox' when the panel opens.
    let inboxMessages = [];
    try {
      inboxMessages = p.uid && p.account
        ? await inbox.visibleMessages(rtdb, Date.now(), { uid: p.uid, createdAt: p.account.profile.createdAt })
        : [];
    } catch { inboxMessages = []; }
    // Maintenance (2026-11-07, Sensei): the public view rides the
    // welcome so the client can show the marquee; the whitelist is
    // never included (see game/maintenance.js publicMaintenance).
    const maintenanceState = await getMaintenance();
    send(ws, { type: 'welcome', playerId: p.id, nickname: p.nickname, isAI: !!p.isAI, loggedIn: !!p.uid, account: p.uid ? accounts.publicAccount(p.account) : null, inbox: inboxMessages, voiceEnabled: voice.isVoiceEnabled(), maintenance: maintenance.publicMaintenance(maintenanceState, Date.now()) });
    logger.log(null, 'hello', { player: p.id, nickname: p.nickname, isAI: !!p.isAI, sessionHash: sidHash(data.sessionId) });
    // 2026-11-07 (Sensei): a re-hello (e.g. avatar/frame change in the
    // picker) refreshes the room view at once, so everyone sees the new
    // cosmetics without rejoining.
    if (isRehello && p.roomCode) {
      const room = rooms.get(p.roomCode);
      if (room) {
        if (room.status === 'lobby') { send(ws, lobbySnapshot(room, p)); sendLobby(room); }
        else { send(ws, gameSnapshot(room, p)); sendGameState(room); }
      }
    }
    return;
  }

  if (type === 'rejoin') {
    const p = players.get(data.playerId);
    const room = rooms.get(data.code);
    if (!p || !room || p.roomCode !== room.code) { sendError(ws, 'Sesi tidak ditemukan, masuk ulang ya'); return; }
    if (p.isAI) {
      const cur = ws._playerId ? players.get(ws._playerId) : null;
      if (!cur || !cur.isAI) { sendError(ws, 'Sesi tidak ditemukan, masuk ulang ya'); return; }
    }
    if (p.uid) {
      // Verified seat: a rejoin must prove the same Google account
      // owns this seat. (Only the AI seat has uid null now.)
      const verified = await verifyRequiredToken(ws, data.idToken);
      if (verified === null || verified.uid !== p.uid) {
        if (verified !== null) sendError(ws, 'Sesi tidak ditemukan, masuk ulang ya');
        return;
      }
    }
    // Maintenance gate (2026-11-07, Sensei): after the uid is proven
    // (p.uid final) and before the seat is reclaimed.
    if (await refuseIfMaintenance(ws, p.uid, p.isAI)) return;
    const ft = room.forfeitTimers.get(p.id);
    if (ft) { clearTimeout(ft); room.forfeitTimers.delete(p.id); }
    // 2026-11-22 (Sensei): the referee is back — the abandoned-room
    // clock stops (same "coming back cancels pending doom" as grace).
    if (room.isTournament && p.watchVia === 'referee') clearHostGoneTimer(room);
    p.socket = ws; p.connected = true; ws._playerId = p.id;
    // Rejoin is a reconnect from the same device: refresh the
    // tracked socket so the sessions map never points at a dead
    // socket (Cacat 1 Fix 2, 2026-11-07, Sensei). The sessionId
    // is unchanged (same device proved by the idToken) — only
    // the socket moves. Arona AI never enters the map.
    // NOTE: when the old socket already closed, forgetSession has
    // dropped the entry, so _sess is undefined and this is a no-op
    // (the map stays empty until the next hello). The stale-socket
    // case — old socket still open — is the one this closes.
    const _sess = sessions.get(p.uid);
    if (_sess && p.uid && !p.isAI) sessions.set(p.uid, { sessionId: _sess.sessionId, playerId: p.id, socket: ws });
    // 2026-11-06 (Sensei, P2): the hello that preceded this rejoin
    // created a transient player on this same socket. Drop it, or it
    // stays in `players` forever (connected=true, dead socket) and
    // shadows the real seat in getPlayerBySocket, the AI lookup, and
    // aiOnline — every later invite would go to the dead socket.
    for (const [id, other] of players) {
      if (id !== p.id && other.socket === ws) players.delete(id);
    }
    // 2026-11-11 (bug penonton): the loop above drops the transient
    // identity from `players` only — if it (or an older one) also
    // sits in room.spectators, cut it there too, or its
    // spectating=true snapshot keeps overriding the real seat.
    dedupeSpectatorGhosts(room, p);
    // Misi 4C: coming back reclaims the seat from the bot at once —
    // the name loses its "bot" suffix and pending bot moves stand down.
    releaseTakeover(room, p);
    // All-bot auto-end (Sensei 2026-11-06): a human is back — cancel
    // the 15s draw timer if one was armed.
    checkAllBot(room);
    logger.log(room, 'rejoin', { player: p.id });
    const rejoinMaintenance = await getMaintenance();
    send(ws, { type: 'welcome', playerId: p.id, nickname: p.nickname, rejoined: true, voiceEnabled: voice.isVoiceEnabled(), maintenance: maintenance.publicMaintenance(rejoinMaintenance, Date.now()) });
    // Refresh the room's view of the rejoined player, phase-correctly:
    // sendGameState on a lobby room crashes (no game state exists yet).
    // 2026-11-06 (Sensei): coming back is room activity — it resets the idle timer.
    if (room.status === 'lobby') { touchRoom(room); send(ws, lobbySnapshot(room, p)); sendLobby(room); }
    else {
      send(ws, gameSnapshot(room, p));
      sendGameState(room);
    }
    return;
  }

  if (!player) { sendError(ws, 'Kirim hello dulu ya'); return; }
  player.socket = ws;

  const needRoom = () => {
    const room = player.roomCode ? rooms.get(player.roomCode) : null;
    if (!room) { sendError(ws, 'Kamu tidak di room mana pun'); return null; }
    return room;
  };

  // 2026-11-06 (Sensei): idle-room watchdog — any real action in the
  // room resets the room-wide idle timer (ping / client_log / browsing
  // do not count; see ROOM_IDLE_IGNORED).
  touchRoomFor(player, type);

  // Tournament pause (Sensei 2026-11-21, Fase 2): while a game is
  // paused, no move is accepted — the referee's pause freezes the
  // game, not just the clocks. Chat, ref_kick, ref_resume, leaving
  // and voice all still work (see PAUSED_MOVE_TYPES).
  if (player.roomCode && PAUSED_MOVE_TYPES.has(type)) {
    const pr = rooms.get(player.roomCode);
    if (pr && pr.paused) {
      sendError(ws, 'Game sedang dijeda wasit — tunggu dilanjutkan');
      return;
    }
  }

  // Ludo cards (Sensei 2026-11-10): shared guard for the six card
  // messages — a Ludo game in progress in Jahat mode. The turn /
  // victim checks live in each case (a defense answer comes from the
  // victim, not the turn holder). Returns the room or null.
  const needLudoJahat = () => {
    const room = needRoom();
    if (!room) return null;
    if (room.game !== 'ludo' || room.status !== 'playing' || !room.ludo) {
      sendError(ws, 'Game Ludo belum berjalan'); return null;
    }
    if (room.ludo.st.mode !== 'jahat') {
      sendError(ws, 'Kartu hanya ada di mode Jahat'); return null;
    }
    return room;
  };

  switch (type) {
    // Opsi B: create_room dihapus — room multiplayer sudah disediakan
    // server (pool Red/Blue/Green/Yellow per game); pemain pilih dari
    // list via join_room. Klien lama yang mengirim ini mendapat
    // 'Perintah tidak dikenal' dari default case di bawah.
    case 'create_bot_room': {
      // Solo UNO table: the human plus (size - 1) server-side bots, game starts at once.
      if (player.roomCode) { sendError(ws, 'Kamu sudah di sebuah room'); return; }
      const created = rooms.create('uno', player);
      if (!created.ok) { sendError(ws, created.error); return; }
      const room = created.room;
      room.isBotRoom = true;
      room.unoMode = data.mode || 'normal';
      room.unoUnlimited = !!data.unlimited;
      for (let i = 0; i < data.size - 1; i++) {
        const bp = {
          id: 'bot-' + crypto.randomUUID(), nickname: bot.BOT_NAMES[i % bot.BOT_NAMES.length],
          isBot: true, socket: null, roomCode: room.code, seat: 0, connected: true, active: true,
        };
        players.set(bp.id, bp);
        rooms.addPlayer(room, bp);
      }
      rooms.shuffleSeats(room);
      const n = room.players.length;
      room.uno = { st: uno.newGame(n, { mode: room.unoMode, unlimited: room.unoUnlimited, luckySeat: luckyUnoSeat(room) }), active: new Array(n).fill(true), round: 1, startedAt: Date.now() };
      room.scoreBoard = {};
      for (const p of room.players) room.scoreBoard[p.id] = 0;
      room.status = 'playing';
      startTurnTimer(room);
      sendGameState(room);
      scheduleBotIfNeeded(room);
      return;
    }
    case 'create_truth_bot_room': {
      // Solo Truth playtest table (Sensei): the human plus bots that
      // simulate answers; the game starts at once with default rules.
      if (player.roomCode) { sendError(ws, 'Kamu sudah di sebuah room'); return; }
      const created = rooms.create('truth', player);
      if (!created.ok) { sendError(ws, created.error); return; }
      const room = created.room;
      room.isBotRoom = true;
      for (let i = 0; i < data.size - 1; i++) {
        const bp = {
          id: 'bot-' + crypto.randomUUID(), nickname: bot.BOT_NAMES[i % bot.BOT_NAMES.length],
          isBot: true, socket: null, roomCode: room.code, seat: 0, connected: true, active: true,
        };
        players.set(bp.id, bp);
        rooms.addPlayer(room, bp);
      }
      const started = startTruthGame(room);
      if (!started.ok) { teardownBotRoom(room); sendError(ws, started.error); }
      return;
    }
    case 'create_ludo_bot_room': {
      // Ludo Jahat Fase 1: human (red, seat 0) + 3 Komputer seats.
      // Seat order is fixed clockwise (red/green/yellow/blue) to match
      // the dark board design — no seat shuffle for Ludo.
      if (player.roomCode) { sendError(ws, 'Kamu sudah di sebuah room'); return; }
      const created = rooms.create('ludo', player);
      if (!created.ok) { sendError(ws, created.error); return; }
      const room = created.room;
      // BUG #10 (2026-11-05): the human's seat must start human-driven.
      player.takenOver = false;
      player.leftPermanently = false;
      room.isBotRoom = true;
      const botNames = ['Komputer Hijau', 'Komputer Kuning', 'Komputer Biru'];
      for (const name of botNames) {
        const bp = {
          id: 'bot-' + crypto.randomUUID(), nickname: name,
          isBot: true, socket: null, roomCode: room.code, seat: 0, connected: true, active: true,
        };
        players.set(bp.id, bp);
        rooms.addPlayer(room, bp);
      }
      // Ludo Jahat (Sensei 2026-11-09, Part 4): solo mode from the menu
      // picker (validated to 'normal' | 'jahat' by validate.js).
      room.ludoMode = data.mode || 'normal';
      room.ludo = { st: ludo.newGame(undefined, room.ludoMode), startedAt: Date.now(), rolls: 0, cards: cards.newCards() }; // startedAt/rolls: anti-exploit coin validator
      room.status = 'playing';
      startTurnTimer(room);
      sendGameState(room);
      scheduleLudoBot(room);
      return;
    }
    case 'create_rocket_bot_room': {
      // Rocket & Black Holes solo (Sensei 2026-12-27): human (seat 0)
      // + (size - 1) Komputer seats, size 2-8 default 4, game starts
      // at once — mirrors Ludo solo.
      if (player.roomCode) { sendError(ws, 'Kamu sudah di sebuah room'); return; }
      const created = rooms.create('rocket', player);
      if (!created.ok) { sendError(ws, created.error); return; }
      const room = created.room;
      player.takenOver = false;
      player.leftPermanently = false;
      room.isBotRoom = true;
      const size = Number.isInteger(data.size) ? data.size : 4;
      room.rocketSize = size;
      for (let seat = 1; seat < size; seat++) {
        const bp = {
          id: 'bot-' + crypto.randomUUID(), nickname: ROCKET_BOT_NAMES[seat],
          isBot: true, socket: null, roomCode: room.code, seat,
          connected: true, active: true,
        };
        players.set(bp.id, bp);
        rooms.addPlayer(room, bp);
      }
      room.players.forEach((p, idx) => { p.seat = idx; });
      room.rocket = { st: rocket.newGame(size), startedAt: Date.now(), rolls: 0 };
      room.status = 'playing';
      rocketSync(room);
      return;
    }
    case 'create_tower_bot_room': {
      // Tower Defense solo (Sensei 2026-12-28): human picks a role,
      // bots fill the other three roles, game starts at once.
      if (player.roomCode) { sendError(ws, 'Kamu sudah di sebuah room'); return; }
      const created = rooms.create('tower', player);
      if (!created.ok) { sendError(ws, created.error); return; }
      const room = created.room;
      player.takenOver = false;
      player.leftPermanently = false;
      player.tdRole = data.role || 'dps';
      room.isBotRoom = true;
      room.status = 'lobby';
      if (!startTowerSession(room)) { sendError(ws, 'Gagal memulai Protect The Guild'); return; }
      return;
    }
    // ---------------- Tournament (Sensei 2026-11-21) ----------------
    // An on-demand referee room: the creator watches as the referee
    // (never a player) and picks the game + mode at creation. The
    // mode is LOCKED from here on — set_* messages refuse tournament
    // rooms (see their cases below).
    case 'create_tournament_room': {
      if (player.roomCode) { sendError(ws, 'Kamu sudah di sebuah room'); return; }
      // The referee's identity is their verified login uid — re-entry
      // proves the same uid, so a room without one could never get
      // its referee back. (Login wajib makes this always true in
      // production; the check is defense in depth.)
      if (!player.uid) { sendError(ws, 'Login dengan Google dulu untuk membuat turnamen'); return; }
      const created = rooms.createTournament(data.game, player, { title: data.title });
      if (!created.ok) { sendError(ws, created.error); return; }
      const room = created.room;
      // Tournament = humans only: no bot fill, ever (a tournament
      // seat is never filled by a bot — Sensei 2026-11-21).
      room.fillBots = false;
      if (data.game === 'uno') {
        room.unoMode = data.mode;
        room.unoUnlimited = !!data.unlimited;
      } else if (data.game === 'ludo') {
        room.ludoMode = data.mode;
      } else if (data.game === 'truth') {
        room.truthSettings = { totalQuestions: data.totalQuestions, explicitMode: data.explicitMode };
      }
      // Creating IS room activity — it arms the idle watchdog (the
      // central route() hook cannot see the room yet, the player has
      // no roomCode before this point).
      touchRoom(room);
      sendLobby(room);
      logger.log(room, 'tournament_create', { player: player.id, game: data.game, title: data.title });
      return;
    }
    case 'list_tournament_rooms': {
      send(ws, { type: 'tournament_list', rooms: rooms.listTournaments() });
      return;
    }
    case 'ref_join': {
      if (player.roomCode) { sendError(ws, 'Keluar dari room sekarang dulu'); return; }
      const room = rooms.get(data.code);
      if (!room) { sendError(ws, 'Kode room tidak ditemukan'); return; }
      if (!room.isTournament) { sendError(ws, 'Room ini bukan room turnamen'); return; }
      // Only the room's own referee (same verified uid) re-enters as
      // referee — anyone else joins as a player via join_room.
      if (!room.refereeId || !player.uid || player.uid !== room.refereeId) {
        sendError(ws, 'Hanya wasit room ini yang bisa masuk sebagai wasit'); return;
      }
      const existing = refereeOf(room);
      if (existing) {
        // A stale disconnected entry for the SAME account is replaced
        // (reconnect after the grace expired); a live referee — or
        // anyone else's entry — blocks the join.
        if (existing.connected || existing.uid !== player.uid) {
          sendError(ws, 'Wasit sudah ada di room ini'); return;
        }
        rooms.removePlayer(room, existing.id);
      }
      const r = rooms.addReferee(room, player);
      if (!r.ok) { sendError(ws, r.error); return; }
      // 2026-11-22 (Sensei): the referee is back — the abandoned-room
      // clock stops.
      clearHostGoneTimer(room);
      // Phase-correct snapshot, like rejoin.
      if (room.status === 'lobby') { send(ws, lobbySnapshot(room, player)); sendLobby(room); }
      else { send(ws, gameSnapshot(room, player)); sendGameState(room); }
      logger.log(room, 'ref_join', { player: player.id });
      return;
    }
    case 'ref_kick': {
      const room = needRoom(); if (!room) return;
      if (!requireReferee(room, player, ws)) return;
      const target = room.players.find((p) => p.id === data.playerId);
      if (!target) { sendError(ws, 'Pemain tidak ditemukan'); return; }
      if (target.id === player.id) { sendError(ws, 'Wasit tidak bisa kick diri sendiri'); return; }
      if (target.isBot) { sendError(ws, 'Bot tidak bisa di-kick'); return; }
      if (room.status === 'lobby') {
        // Lobby: plain removal, no game state to return — mirrors
        // leader_kick, with the referee's reason.
        rooms.removePlayer(room, target.id);
        logger.log(room, 'ref_kick', { by: player.id, target: target.id, phase: 'lobby' });
        voiceOnLeaveRoom(target, room);
        target.roomCode = null;
        if (target.socket) send(target.socket, { type: 'left_room', reason: 'kicked_by_referee' });
        if (rooms.get(room.code)) {
          sendLobby(room);
          broadcast(room, { type: 'chat', from: 'Sistem', text: `${dispName(target)} dikeluarkan wasit dari room.` });
        }
        return;
      }
      if (room.status !== 'playing') { sendError(ws, 'Game tidak sedang berjalan'); return; }
      refKickPlaying(room, player, target);
      return;
    }
    case 'ref_destroy': {
      const room = needRoom(); if (!room) return;
      if (!requireReferee(room, player, ws)) return;
      // Lobby only (Sensei 2026-11-21, keputusan no. 4 + 5): the game
      // must finish and return to the lobby first.
      if (room.status !== 'lobby') { sendError(ws, 'Room hanya bisa dihancurkan di lobby — selesaikan game dulu'); return; }
      const members = [...room.players, ...room.spectators];
      for (const m of members) {
        m.roomCode = null;
        if (m.socket) send(m.socket, { type: 'left_room', reason: 'room_destroyed' });
      }
      logger.log(room, 'ref_destroy', { by: player.id });
      rooms.destroy(room.code);
      return;
    }
    // Tournament pause (Sensei 2026-11-21, Fase 2, keputusan no. 1):
    // the referee freezes the game for at most 5 minutes (auto-resume
    // at the cap) and resumes it by hand. Playing only.
    case 'ref_pause': {
      const room = needRoom(); if (!room) return;
      if (!requireReferee(room, player, ws)) return;
      if (room.status !== 'playing') { sendError(ws, 'Game tidak sedang berjalan'); return; }
      if (room.paused) { sendError(ws, 'Game sudah dijeda'); return; }
      pauseGame(room, player);
      return;
    }
    case 'ref_resume': {
      const room = needRoom(); if (!room) return;
      if (!requireReferee(room, player, ws)) return;
      if (!room.paused) { sendError(ws, 'Game tidak sedang dijeda'); return; }
      resumeGame(room, {});
      return;
    }
    // Turnamen v2 Fase 1 (Sensei 2026-11-25): pendaftaran + pencatatan
    // + arsip. All state lives in RTDB (game/tournaments.js); the
    // replies below carry nicknames only — a uid NEVER goes to a
    // client. Host-only actions re-check the uid on every message.
    case 'create_tournament_v2': {
      if (!player.uid) { sendError(ws, 'Login dengan Google dulu untuk membuat turnamen'); return; }
      if (player.roomCode) { sendError(ws, 'Kamu sudah di sebuah room'); return; }
      const created = await tournaments.createTournament(rtdb, {
        hostUid: player.uid,
        hostNickname: accountNickname(player),
        title: data.title, game: data.game, mode: data.mode,
        unlimited: data.unlimited, totalQuestions: data.totalQuestions,
        explicitMode: data.explicitMode, maxSlots: data.maxSlots,
        registrationMinutes: data.registrationMinutes,
      }, Date.now());
      if (!created.ok) { sendError(ws, created.error); return; }
      send(ws, { type: 'tournament_v2_created', tournament: tournaments.publicTournament(created.record) });
      logger.log(null, 'tournament_v2_create', { player: player.id, tournamentId: created.record.id, game: data.game });
      return;
    }
    case 'list_tournaments_v2': {
      send(ws, { type: 'tournament_v2_list', tournaments: await tournaments.listOpen(rtdb) });
      return;
    }
    case 'list_tournament_archive': {
      send(ws, { type: 'tournament_archive_list', tournaments: await tournaments.listArchive(rtdb) });
      return;
    }
    case 'get_tournament_v2': {
      const record = await tournaments.loadTournament(rtdb, data.tournamentId);
      if (!record) { sendError(ws, 'Turnamen tidak ditemukan'); return; }
      send(ws, { type: 'tournament_v2_detail', tournament: tournaments.publicTournament(record) });
      return;
    }
    case 'register_tournament': {
      if (!player.uid) { sendError(ws, 'Login dengan Google dulu untuk mendaftar'); return; }
      const r = await tournaments.register(rtdb, data.tournamentId, player.uid, accountNickname(player), Date.now());
      if (!r.ok) { sendError(ws, r.error); return; }
      send(ws, { type: 'tournament_v2_registered', tournamentId: data.tournamentId, status: r.status });
      send(ws, { type: 'tournament_v2_detail', tournament: tournaments.publicTournament(r.record) });
      return;
    }
    case 'cancel_registration': {
      if (!player.uid) { sendError(ws, 'Login dengan Google dulu'); return; }
      const r = await tournaments.cancelRegistration(rtdb, data.tournamentId, player.uid, Date.now());
      if (!r.ok) { sendError(ws, r.error); return; }
      send(ws, { type: 'tournament_v2_cancelled', tournamentId: data.tournamentId });
      send(ws, { type: 'tournament_v2_detail', tournament: tournaments.publicTournament(r.record) });
      return;
    }
    case 'close_tournament_registration': {
      if (!player.uid) { sendError(ws, 'Login dengan Google dulu'); return; }
      const r = await tournaments.closeRegistration(rtdb, data.tournamentId, player.uid, Date.now());
      if (!r.ok) { sendError(ws, r.error); return; }
      send(ws, { type: 'tournament_v2_detail', tournament: tournaments.publicTournament(r.record) });
      return;
    }
    case 'start_tournament_v2': {
      if (!player.uid) { sendError(ws, 'Login dengan Google dulu untuk memulai turnamen'); return; }
      if (player.roomCode) { sendError(ws, 'Kamu sudah di sebuah room'); return; }
      // Pre-validate (host + status + >=2 registered) BEFORE creating
      // the room, so a bad start never leaves a stray room behind.
      // start() re-checks the same conditions under the mutex.
      const pre = await tournaments.loadTournament(rtdb, data.tournamentId);
      if (!pre) { sendError(ws, 'Turnamen tidak ditemukan'); return; }
      const check = tournaments.validateStart(pre, player.uid);
      if (!check.ok) { sendError(ws, check.error); return; }
      const created = rooms.createTournament(pre.meta.game, player, { title: pre.meta.title, tournamentId: pre.id });
      if (!created.ok) { sendError(ws, created.error); return; }
      const room = created.room;
      // Tournament = humans only: no bot fill, ever (Sensei 2026-11-21).
      room.fillBots = false;
      if (pre.meta.game === 'uno') {
        room.unoMode = pre.meta.mode;
        room.unoUnlimited = !!pre.meta.unlimited;
      } else if (pre.meta.game === 'ludo') {
        room.ludoMode = pre.meta.mode;
      } else if (pre.meta.game === 'truth') {
        room.truthSettings = { totalQuestions: pre.meta.totalQuestions, explicitMode: pre.meta.explicitMode };
      }
      let started;
      // Persist failed (RTDB down or a lost race) — the room must not
      // outlive it, and the referee seat addReferee just gave the host
      // must be undone, or the host keeps a stale roomCode pointing
      // at a destroyed room and can never join anything again.
      const undoRoom = () => {
        rooms.destroy(room.code);
        player.roomCode = null;
        player.seat = 0;
        player.inSession = true;
        // BUG #2 (2026-11-07): addReferee may have suffixed the
        // display name ("Noir 2") — restore the base name like
        // removePlayer does, or the suffix sticks to the identity.
        player.nickname = player.baseNickname || player.nickname;
        delete player.watchVia;
      };
      try {
        started = await tournaments.start(rtdb, pre.id, player.uid, room.code, Date.now());
      } catch (e) {
        undoRoom();
        throw e;
      }
      if (!started.ok) { undoRoom(); sendError(ws, started.error); return; }
      // Creating IS room activity — it arms the idle watchdog (the
      // central route() hook cannot see the room yet, the player has
      // no roomCode before this point). The host enters as referee.
      touchRoom(room);
      sendLobby(room);
      send(ws, { type: 'tournament_v2_started', tournamentId: pre.id, roomCode: room.code });
      logger.log(room, 'tournament_v2_start', { player: player.id, tournamentId: pre.id, game: pre.meta.game });
      return;
    }
    case 'cancel_tournament_v2': {
      if (!player.uid) { sendError(ws, 'Login dengan Google dulu'); return; }
      const r = await tournaments.cancelTournament(rtdb, data.tournamentId, player.uid, Date.now());
      if (!r.ok) { sendError(ws, r.error); return; }
      // NOTE: a linked room is NOT auto-destroyed — the referee can
      // still destroy it via ref_destroy (lobby only). The record is
      // terminal, so no result can be recorded from it afterwards.
      send(ws, { type: 'tournament_v2_detail', tournament: tournaments.publicTournament(r.record) });
      return;
    }
    case 'my_tournament_history': {
      if (!player.uid) { sendError(ws, 'Login dengan Google dulu'); return; }
      send(ws, { type: 'tournament_my_history', history: await tournaments.getMyHistory(rtdb, player.uid) });
      return;
    }
    case 'ludo_roll': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'ludo' || room.status !== 'playing' || !room.ludo) { sendError(ws, 'Game Ludo belum berjalan'); return; }
      if (player.seat !== room.ludo.st.turn) { sendError(ws, 'Bukan giliranmu'); return; }
      const r = doLudoRoll(room);
      if (!r.ok) { sendError(ws, r.error); return; }
      ludoSync(room);
      return;
    }
    case 'ludo_next': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'ludo' || room.status !== 'playing' || !room.ludo) { sendError(ws, 'Game Ludo belum berjalan'); return; }
      if (player.seat !== room.ludo.st.turn) { sendError(ws, 'Bukan giliranmu'); return; }
      if (!ludo.passTurn(room.ludo.st)) { sendError(ws, 'Belum bisa next'); return; }
      ludoSync(room);
      return;
    }
    case 'ludo_move': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'ludo' || room.status !== 'playing' || !room.ludo) { sendError(ws, 'Game Ludo belum berjalan'); return; }
      if (player.seat !== room.ludo.st.turn) { sendError(ws, 'Bukan giliranmu'); return; }
      const r = doLudoMove(room, data.token);
      if (!r.ok) { sendError(ws, r.error); return; }
      return;
    }
    case 'ludo_capture_choose': {
      // Capture choice (Sensei 2026-11-10, fix 2): the mover picks
      // exactly one victim among the parked list. Server-side
      // validation inside resolveLudoCaptureChoice — a forged victim
      // can never apply.
      const room = needRoom(); if (!room) return;
      if (room.game !== 'ludo' || room.status !== 'playing' || !room.ludo) { sendError(ws, 'Game Ludo belum berjalan'); return; }
      if (player.seat !== room.ludo.st.turn) { sendError(ws, 'Bukan giliranmu'); return; }
      if (!data.target || typeof data.target.player !== 'number' || typeof data.target.token !== 'number') {
        sendError(ws, 'Korban tidak valid'); return;
      }
      const r = resolveLudoCaptureChoice(room, data.target);
      if (!r.ok) { sendError(ws, r.error); return; }
      return;
    }
    case 'ludo_attack': {
      // Ludo Jahat (Sensei 2026-11-09, Part 4): resolve or pass a
      // pending attack. The target is re-validated server-side inside
      // doLudoAttack — a forged target can never apply.
      const room = needRoom(); if (!room) return;
      if (room.game !== 'ludo' || room.status !== 'playing' || !room.ludo) { sendError(ws, 'Game Ludo belum berjalan'); return; }
      if (player.seat !== room.ludo.st.turn) { sendError(ws, 'Bukan giliranmu'); return; }
      const r = doLudoAttack(room, data);
      if (!r.ok) { sendError(ws, r.error); return; }
      return;
    }
    // ---- Ludo cards (Sensei 2026-11-10) ----
    // Every handler re-validates against server state (turn, pending
    // draw/reveal/defense, hand contents). A forged message is
    // rejected with an Indonesian error and changes nothing. The
    // drawn face goes to the drawing player's socket ONLY (never
    // broadcast, never logged); everyone else sees generic log lines.
    case 'ludo_card_draw': {
      const room = needLudoJahat(); if (!room) return;
      if (player.seat !== room.ludo.st.turn) { sendError(ws, 'Bukan giliranmu'); return; }
      const cd = room.ludo.cards;
      const pd = cd && cd.pendingDraw;
      if (!pd || pd.seat !== player.seat) { sendError(ws, 'Tidak ada kartu untuk diambil'); return; }
      const card = cards.drawCard(cd);
      cd.pendingDraw = null;
      cd.pendingReveal = { seat: player.seat, card, moveResult: pd.moveResult };
      ludo.pushLog(room.ludo.st, `${dispName(player)} mendapat kartu.`);
      // Public draw banner (fix 5): category only, never the card name.
      pushCardDrawAnnounce(room, player.seat, card);
      send(ws, { type: 'card_reveal', card });
      ludoSync(room);
      return;
    }
    case 'ludo_card_save': {
      const room = needLudoJahat(); if (!room) return;
      if (player.seat !== room.ludo.st.turn) { sendError(ws, 'Bukan giliranmu'); return; }
      const cd = room.ludo.cards;
      const rev = cd && cd.pendingReveal;
      if (!rev || rev.seat !== player.seat) { sendError(ws, 'Tidak ada kartu untuk disimpan'); return; }
      if (!cards.isDefense(rev.card)) { sendError(ws, 'Kartu ini harus langsung dipakai'); return; }
      if (cd.hands[player.seat].length >= cards.MAX_HAND) { sendError(ws, 'Tangan sudah penuh (maks 3 kartu)'); return; }
      cd.hands[player.seat].push(rev.card);
      const mv = rev.moveResult;
      cd.pendingReveal = null;
      ludoAfterMove(room, mv);
      return;
    }
    case 'ludo_card_return': {
      const room = needLudoJahat(); if (!room) return;
      if (player.seat !== room.ludo.st.turn) { sendError(ws, 'Bukan giliranmu'); return; }
      const cd = room.ludo.cards;
      const rev = cd && cd.pendingReveal;
      if (!rev || rev.seat !== player.seat) { sendError(ws, 'Tidak ada kartu untuk dikembalikan'); return; }
      cards.recycle(cd, rev.card);
      ludo.pushLog(room.ludo.st, `${dispName(player)} mengembalikan kartu ke deck.`);
      const mv = rev.moveResult;
      cd.pendingReveal = null;
      ludoAfterMove(room, mv);
      return;
    }
    case 'ludo_card_use': {
      const room = needLudoJahat(); if (!room) return;
      if (player.seat !== room.ludo.st.turn) { sendError(ws, 'Bukan giliranmu'); return; }
      const cd = room.ludo.cards;
      const rev = cd && cd.pendingReveal;
      if (!rev || rev.seat !== player.seat) { sendError(ws, 'Tidak ada kartu untuk dipakai'); return; }
      if (data.card !== rev.card) { sendError(ws, 'Kartu itu bukan yang kamu buka'); return; }
      const st = room.ludo.st;
      if (data.card === 'booster-x2') {
        cards.recycle(cd, data.card);
        cd.boosterArmed = { seat: player.seat };
        const mv = rev.moveResult;
        cd.pendingReveal = null;
        ludo.pushLog(st, `${dispName(player)} memakai Booster ×2!`);
        // Card banner (fix 4): pushed before the re-roll — doLudoRoll
        // keeps card_announce events, so the order stays draw -> use -> dice.
        pushCardAnnounce(room, player.seat, data.card, 'use');
        // Mandatory immediate use: roll again at once, in the same
        // turn. The original landing's extra-roll entitlement is
        // consumed by this roll (doLudoRoll runs instead of it).
        st.phase = ludo.PHASE_ROLL;
        const r = doLudoRoll(room);
        if (!r.ok) { ludoAfterMove(room, mv); return; }
        ludoSync(room);
        return;
      }
      // Shield: the token that landed on purple gets 3 moves of cover.
      cards.recycle(cd, data.card);
      cards.grantShield(st, player.seat, rev.moveResult.move.token);
      const mv = rev.moveResult;
      cd.pendingReveal = null;
      ludo.pushLog(st, `${dispName(player)} memasang Shield pada bidaknya.`);
      pushCardAnnounce(room, player.seat, data.card, 'use');
      ludoAfterMove(room, mv);
      return;
    }
    case 'ludo_card_discard': {
      const room = needLudoJahat(); if (!room) return;
      if (player.seat !== room.ludo.st.turn) { sendError(ws, 'Bukan giliranmu'); return; }
      const cd = room.ludo.cards;
      const rev = cd && cd.pendingReveal;
      if (!rev || rev.seat !== player.seat) { sendError(ws, 'Tidak ada kartu untuk dibuang'); return; }
      if (cd.hands[player.seat].length < cards.MAX_HAND) { sendError(ws, 'Tangan belum penuh'); return; }
      const hand = cd.hands[player.seat];
      if (data.card !== rev.card && !hand.includes(data.card)) {
        sendError(ws, 'Kartu itu tidak ada di tanganmu'); return;
      }
      if (data.card === rev.card) {
        cards.recycle(cd, rev.card);
        ludo.pushLog(room.ludo.st, `${dispName(player)} mengembalikan kartu ke deck.`);
      } else {
        hand.splice(hand.indexOf(data.card), 1);
        cards.recycle(cd, data.card);
        hand.push(rev.card);
      }
      const mv = rev.moveResult;
      cd.pendingReveal = null;
      ludoAfterMove(room, mv);
      return;
    }
    case 'ludo_card_defense': {
      const room = needLudoJahat(); if (!room) return;
      const cd = room.ludo.cards;
      const pd = cd && cd.pendingDefense;
      if (!pd) { sendError(ws, 'Tidak ada serangan untuk ditangkis'); return; }
      const v = pd.victims[player.seat];
      if (!v) { sendError(ws, 'Kamu bukan target serangan ini'); return; }
      if (v.answered) { sendError(ws, 'Kamu sudah menjawab'); return; }
      if (data.use !== null && !v.options.includes(data.use)) {
        sendError(ws, 'Kartu itu tidak bisa dipakai untuk menangkis'); return;
      }
      if (data.use !== null && !cd.hands[player.seat].includes(data.use)) {
        sendError(ws, 'Kartu itu tidak ada di tanganmu'); return;
      }
      answerDefenseVictim(room, pd, player.seat, data.use);
      if (Object.values(pd.victims).every((x) => x.answered)) resolveCardDefense(room);
      else ludoSync(room);
      return;
    }
    case 'ludo_reclaim': {
      // Player returns from AFK and takes their seat back from the bot
      // (Sensei 2026-11-05). Permanent leavers cannot reclaim.
      const room = needRoom(); if (!room) return;
      if (room.game !== 'ludo' || room.status !== 'playing' || !room.ludo) return;
      if (player.leftPermanently) { sendError(ws, 'Kamu sudah keluar permanen dari game ini'); return; }
      if (player.surrendered) { sendError(ws, 'Kamu sudah menyerah di game ini'); return; }
      if (!player.takenOver) return;
      clearLudoAfk(room, player.id);
      player.takenOver = false;
      // Re-arm AFK if it is their turn now.
      if (room.ludo.st.turn === player.seat) armLudoAfk(room, player);
      sendGameState(room);
      return;
    }
    case 'rocket_roll': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'rocket' || room.status !== 'playing' || !room.rocket) { sendError(ws, 'Game Rocket belum berjalan'); return; }
      if (!mustBePlaying(player)) return;
      if (player.seat !== room.rocket.st.turn) { sendError(ws, 'Bukan giliranmu'); return; }
      if (seatDriven(player)) { sendError(ws, 'Kursimu sedang dimainkan bot — reclaim dulu ya'); return; }
      if (room.rocketNextGate) { sendError(ws, 'Tekan Next dulu ya'); return; }
      const r = doRocketRoll(room);
      if (!r.ok) { sendError(ws, r.error); return; }
      return;
    }
    case 'rocket_next': {
      // Next-button ack (Sensei 2026-12-28). Only a required acker's
      // ack counts; anyone else (spectator, stale client, forged) is
      // a silent no-op, never an error toast and never a gate bypass.
      const room = needRoom(); if (!room) return;
      if (room.game !== 'rocket' || room.status !== 'playing' || !room.rocket) return;
      rocketNextAck(room, player);
      return;
    }
    case 'rocket_reclaim': {
      // Player returns from AFK and takes their seat back from the bot
      // (mirrors ludo_reclaim). Permanent leavers cannot reclaim.
      const room = needRoom(); if (!room) return;
      if (room.game !== 'rocket' || room.status !== 'playing' || !room.rocket) return;
      if (player.leftPermanently) { sendError(ws, 'Kamu sudah keluar permanen dari game ini'); return; }
      if (player.surrendered) { sendError(ws, 'Kamu sudah menyerah di game ini'); return; }
      if (!player.takenOver) return;
      clearRocketAfk(room, player.id);
      player.takenOver = false;
      if (room.rocket.st.turn === player.seat) armRocketAfk(room, player);
      sendGameState(room);
      return;
    }
    case 'td_pick_role': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'tower') { sendError(ws, 'Ini bukan room Protect The Guild'); return; }
      if (room.status !== 'lobby') { sendError(ws, 'Role hanya bisa dipilih di lobby'); return; }
      if (room.players.some((p) => p !== player && p.tdRole === data.role)) {
        sendError(ws, 'Role itu sudah diambil rekan tim'); return;
      }
      player.tdRole = data.role;
      sendLobby(room);
      return;
    }
    case 'td_deploy': case 'td_upgrade': case 'td_sell': case 'td_skill': case 'td_ready_wave': case 'td_move': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'tower' || room.status !== 'playing' || !room.tower) { sendError(ws, 'Game Protect The Guild belum berjalan'); return; }
      if (!mustBePlaying(player)) return;
      const st = room.tower.st;
      let r;
      if (type === 'td_deploy') r = tower.deploy(st, player.seat, data.item, data.x, data.y);
      else if (type === 'td_upgrade') r = tower.upgrade(st, player.seat, data.id);
      else if (type === 'td_sell') r = tower.sell(st, player.seat, data.id);
      else if (type === 'td_skill') r = tower.useSkill(st, player.seat);
      else if (type === 'td_move') r = tower.move(st, player.seat, data.id, data.x, data.y);
      else {
        // Ready: when every human pressed ready (or leader alone), skip build phase.
        if (!st.readySeats.includes(player.seat)) st.readySeats.push(player.seat);
        const humans = room.players.filter((p) => !p.isBot && !p.takenOver && p.connected);
        if (st.phase === 'build' && humans.every((p) => st.readySeats.includes(p.seat))) r = tower.startWave(st);
        else r = { ok: true, waiting: true };
      }
      if (!r.ok) { sendError(ws, r.error); return; }
      sendGameState(room);
      return;
    }
    case 'ping': {
      send(ws, { type: 'pong', t: Date.now() });
      return;
    }
    // Fase 3 (2026-11-07): daily login + mission claims. The client
    // sends no amounts — the WIB date, streak, progress and reward
    // are decided by game/daily.js against the account re-read fresh
    // under the per-uid mutex, so a double claim can never pay
    // twice. Guests (no uid) are refused, never silently treated as
    // a claim. Success returns the fresh account over the owner's
    // own socket (the existing 'account' message — the client
    // toasts +N Coin and re-renders the profile).
    case 'claim_daily': {
      if (!player.uid) { sendError(ws, 'Masuk dengan Google dulu untuk klaim login harian'); return; }
      const r = await daily.claimDaily(rtdb, player.uid);
      if (!r.ok) { sendError(ws, r.error); return; }
      player.account = r.full;
      send(ws, { type: 'account', account: r.account, earnedCoins: r.coins, earnedXp: 0, leveledUpTo: null, achievementsUnlocked: r.newAchievements || [] });
      return;
    }
    case 'claim_mission': {
      if (!player.uid) { sendError(ws, 'Masuk dengan Google dulu untuk klaim misi'); return; }
      const r = await daily.claimMission(rtdb, player.uid, data.missionId);
      if (!r.ok) { sendError(ws, r.error); return; }
      player.account = r.full;
      send(ws, { type: 'account', account: r.account, earnedCoins: r.coins, earnedXp: 0, leveledUpTo: null, achievementsUnlocked: [] });
      return;
    }
    // Inbox (2026-11-07, Sensei): developer broadcasts + free gifts.
    // 'inbox' refreshes the message list for this socket — guests get
    // an EMPTY list (Sensei 2026-11-08), never the broadcasts;
    // 'inbox_read' stores read state on the account (guests
    // track it in localStorage — nothing to store server-side);
    // 'claim_gift' pays the gift atomically under the per-uid mutex
    // (game/inbox.js) and returns the fresh account + the gift, so
    // the client can toast and re-render the inbox without a reload.
    // Guests are refused, never silently treated as a claim. Claims
    // are throttled to 1/second per socket, like buys.
    case 'inbox': {
      const messages = player.uid && player.account
        ? await inbox.visibleMessages(rtdb, Date.now(), { uid: player.uid, createdAt: player.account.profile.createdAt })
        : [];
      send(ws, { type: 'inbox', messages });
      return;
    }
    case 'inbox_read': {
      if (!player.uid) return;
      await inbox.markRead(rtdb, player.uid, data.msgIds);
      return;
    }
    case 'claim_gift': {
      if (!player.uid) { sendError(ws, 'Masuk dengan Google dulu untuk klaim hadiah'); return; }
      const nowMs = Date.now();
      if (ws._lastClaimAt && nowMs - ws._lastClaimAt < 1000) {
        sendError(ws, 'Terlalu cepat — tunggu sebentar ya');
        ws._lastClaimAt = nowMs;
        return;
      }
      ws._lastClaimAt = nowMs;
      const r = await inbox.claimGift(rtdb, player.uid, data.msgId);
      if (!r.ok) { sendError(ws, r.error); return; }
      player.account = r.full;
      send(ws, { type: 'account', account: r.account, earnedCoins: r.gift.coins || 0, earnedXp: 0, leveledUpTo: null, inboxClaim: { msgId: data.msgId, gift: r.gift }, achievementsUnlocked: [] });
      return;
    }
    // Fase 4 (2026-11-07): shop purchase. The client sends only
    // { kind, id } — the price is the server manifest price, the
    // balance is re-read fresh under the per-uid mutex, and the
    // debit + grant land in one PATCH (see game/shop.js). Guests
    // cannot buy (the shop needs an account). Buys are throttled
    // to 1/second per socket on top of the 20 msg/s general limit,
    // so a burst of buy taps can never slip past as a double spend.
    // Success returns the fresh account over the owner's own socket
    // plus the purchased item, so the client can toast + re-render
    // the shop and the picker without a reload.
    case 'buy_item': {
      if (!player.uid) { sendError(ws, 'Masuk dengan Google dulu untuk membeli di toko'); return; }
      const nowMs = Date.now();
      if (ws._lastBuyAt && nowMs - ws._lastBuyAt < 1000) {
        sendError(ws, 'Terlalu cepat — tunggu sebentar ya');
        ws._lastBuyAt = nowMs;
        return;
      }
      ws._lastBuyAt = nowMs;
      const r = await shop.buyItem(rtdb, player.uid, data.kind, data.id, { password: data.password });
      if (!r.ok) { sendError(ws, r.error); return; }
      player.account = r.full;
      send(ws, { type: 'account', account: r.account, earnedCoins: 0, earnedXp: 0, leveledUpTo: null, purchased: { kind: r.kind, id: r.id, price: r.price }, achievementsUnlocked: r.newAchievements || [] });
      return;
    }
    // Fase 5 (2026-11-07): spin gratis 1x/hari. The prize is drawn
    // server-side from the weighted table (game/spin.js); the client
    // only sends "spin" and displays the number the server returns.
    // The WIB date + per-uid mutex make a second spin the same day
    // impossible even when spammed concurrently. Guests are refused
    // (the spin needs an account), never silently treated as a spin.
    case 'spin': {
      if (!player.uid) { sendError(ws, 'Masuk dengan Google dulu untuk spin gratis'); return; }
      const r = await spin.spin(rtdb, player.uid);
      if (!r.ok) { sendError(ws, r.error); return; }
      player.account = r.full;
      send(ws, { type: 'account', account: r.account, earnedCoins: r.prize, earnedXp: 0, leveledUpTo: null, spinPrize: r.prize, achievementsUnlocked: [] });
      return;
    }
    // Fase 5 (2026-11-07): leaderboard mingguan — public ranking
    // (nickname + level + XP mingguan only), aggregated server-side
    // from RTDB and cached 5 minutes. Guests may view it too; the
    // rank shown is the caller's own, or null for guests / no XP.
    case 'leaderboard': {
      const lb = await leaderboard.getLeaderboard(rtdb, player.uid || null);
      send(ws, { type: 'leaderboard', weekId: lb.weekId, rows: lb.rows, myRank: lb.myRank, myWeeklyXp: lb.myWeeklyXp });
      return;
    }
    // Fase 6 (2026-11-07): name color + title. The client sends
    // allowlist ids only; the unlock (level / achievements) is
    // checked server-side against the fresh account (game/skins.js)
    // and the change is persisted in one PATCH. Guests are refused
    // (display identity needs an account) — guests keep the
    // default color and no title, exactly as before. Success
    // returns the fresh account over the owner's own socket and
    // refreshes the room view at once, so everyone sees the new
    // color/title without rejoining.
    case 'set_skins': {
      if (!player.uid) { sendError(ws, 'Masuk dengan Google dulu untuk memakai warna nama & gelar'); return; }
      const r = await skins.setSkins(rtdb, player.uid, data.nameColor, data.title);
      if (!r.ok) { sendError(ws, r.error); return; }
      player.account = r.full;
      player.nameColor = r.full.profile.nameColor || 'default';
      player.title = r.full.profile.title || null;
      send(ws, { type: 'account', account: r.account, earnedCoins: 0, earnedXp: 0, leveledUpTo: null, achievementsUnlocked: [] });
      if (player.roomCode) {
        const room = rooms.get(player.roomCode);
        if (room) {
          if (room.status === 'lobby') sendLobby(room);
          else sendGameState(room);
        }
      }
      return;
    }
    // Profile sync (Tahap A/D, 2026-11-07): avatar, frame, nickname,
    // bio, UNO back, Ludo accent — one message, only the changed
    // fields. Mirrors set_skins: guests are refused, the account is
    // re-read + patched under the per-uid mutex (game/accounts.js,
    // incl. the PER-FIELD cooldown (nickname 1 hour, the rest
    // 5 minutes — Sensei 2026-11-10), and the fresh account
    // goes back over the owner's socket. With single session the only
    // other sockets sharing this uid are tabs on the SAME device —
    // they get the same fresh account, and every affected room view
    // is refreshed at once so everyone sees the new profile.
    case 'set_profile': {
      if (!player.uid) { sendError(ws, 'Masuk dengan Google dulu untuk mengubah profil'); return; }
      const r = await accounts.setProfile(rtdb, player.uid, data, player.isAI);
      if (!r.ok) {
        if (r.error === 'cooldown') {
          const mins = Math.max(1, Math.ceil(r.retryAfterMs / 60000));
          const label = { nickname: 'Nama', avatar: 'Avatar', frame: 'Bingkai', bio: 'Bio', unoBack: 'Skin UNO', ludoAccent: 'Aksen Ludo' }[r.field] || 'Profil';
          const dur = r.field === 'nickname' ? '1 jam' : '5 menit';
          send(ws, { type: 'error', error: 'cooldown', field: r.field, retryAfterMs: r.retryAfterMs, message: `Anda hanya bisa merubah tiap ${dur} sekali — ${label} bisa diubah lagi dalam ${mins} menit` });
          return;
        }
        sendError(ws, r.error);
        return;
      }
      player.account = r.full;
      player.nickname = r.full.profile.nickname;
      player.baseNickname = r.full.profile.nickname;
      player.avatar = r.full.profile.avatar;
      player.frame = r.full.profile.frame;
      const accountMsg = { type: 'account', account: r.account, earnedCoins: 0, earnedXp: 0, leveledUpTo: null, achievementsUnlocked: [] };
      send(ws, accountMsg);
      const refreshedRooms = new Set(player.roomCode ? [player.roomCode] : []);
      for (const other of players.values()) {
        if (other.uid !== player.uid || other.id === player.id) continue;
        if (!other.connected || !other.socket) continue;
        other.account = r.full;
        other.nickname = r.full.profile.nickname;
        other.baseNickname = r.full.profile.nickname;
        other.avatar = r.full.profile.avatar;
        other.frame = r.full.profile.frame;
        send(other.socket, accountMsg);
        if (other.roomCode) refreshedRooms.add(other.roomCode);
      }
      for (const code of refreshedRooms) {
        const room = rooms.get(code);
        if (room) {
          if (room.status === 'lobby') sendLobby(room);
          else sendGameState(room);
        }
      }
      return;
    }
    // 2026-11-06 (Sensei, Fase 1): batched client-side log lines
    // (window.onerror + key intents). Rate-limited per socket so a
    // hostile client cannot flood the log: 12 batches/minute, 20
    // entries per batch, 300 chars per entry. Excess is dropped
    // silently — logging must never break the game.
    case 'client_log': {
      const now = Date.now();
      ws._clientLogTimes = (ws._clientLogTimes || []).filter((t) => now - t < 60 * 1000);
      if (ws._clientLogTimes.length >= 12) return;
      ws._clientLogTimes.push(now);
      const room = player.roomCode ? rooms.get(player.roomCode) : null;
      for (const e of data.entries) {
        logger.log(room, 'client:' + e.type, { player: player.id, msg: e.msg || '' });
      }
      return;
    }
    case 'list_rooms': {
      const listed = rooms.list().map((r) => (hasRejoinableSeat(player, r.code)
        ? { ...r, rejoinable: true } : r));
      // A room the requester can rejoin may be hidden by list() when
      // it is full (member cap) — append it in list() shape so the
      // Rejoin button can find it. rooms.list() itself is untouched.
      for (const room of rooms.rooms.values()) {
        if (room.status !== 'playing' || room.isBotRoom) continue;
        if (listed.some((r) => r.code === room.code)) continue;
        if (!hasRejoinableSeat(player, room.code)) continue;
        listed.push({
          code: room.code,
          name: room.name,
          game: room.game,
          status: room.status,
          players: [...room.players, ...room.spectators].map((p) => p.nickname),
          maxPlayers: MAX_PLAYERS[room.game],
          seats: SEATS[room.game],
          fillBots: (room.game === 'ludo' || room.game === 'rocket') ? room.fillBots !== false : undefined,
          rocketSize: room.game === 'rocket' ? room.rocketSize : undefined,
          ludoMode: room.game === 'ludo' ? room.ludoMode : undefined,
          // Tournament (Sensei 2026-11-21): a rejoinable tournament
          // seat surfaces here too — the client shows its title.
          isTournament: room.isTournament || undefined,
          tournamentTitle: room.title || undefined,
          rejoinable: true,
        });
      }
      send(ws, { type: 'room_list', rooms: listed });
      return;
    }
    // 2026-11-06 (Sensei): Ngintip — list the pool rooms that are playing
    // right now. The spectator count and the cap are NEVER shown; a full
    // room only reports spectatorFull.
    case 'watch_list': {
      const out = [];
      for (const room of rooms.rooms.values()) {
        if (!room.isPoolRoom || room.isBotRoom || room.status !== 'playing') continue;
        out.push({
          code: room.code,
          name: room.name,
          game: room.game,
          players: room.players.map((pl) => pl.nickname),
          spectatorFull: room.spectators.length >= MAX_SPECTATORS,
          // Ludo Jahat (Sensei 2026-11-09, Part 4): Ngintip shows the mode.
          ludoMode: room.game === 'ludo' ? room.ludoMode : undefined,
        });
      }
      send(ws, { type: 'watch_list', rooms: out });
      return;
    }
    case 'join_room': {
      if (player.roomCode) { sendError(ws, 'Keluar dari room sekarang dulu'); return; }
      const room = rooms.get(data.code);
      if (!room) { sendError(ws, 'Kode room tidak ditemukan'); return; }
      if (room.isBotRoom) { sendError(ws, 'Room sudah mulai main'); return; }
      // 2026-11-06 (Sensei): a playing room can no longer be joined —
      // watching is only possible through the Ngintip menu.
      if (room.status !== 'lobby') { sendError(ws, 'Room sedang bermain — tonton lewat menu Ngintip'); return; }
      // 2026-11-11 (Bug #8, hardening): refuse a second identity for
      // the same logged-in account in this room — a failed rejoin +
      // fresh hello used to mint a duplicate seat, and Ready lives on
      // the OLD id, so the user saw their Ready vanish while the ghost
      // kept its color + Ready. Same guard as 'spectate' (guests have
      // no server-side identity to match, so they skip this check).
      if (player.uid && [...room.players, ...room.spectators].some((p) => p.uid === player.uid)) {
        sendError(ws, 'Kamu sudah di room ini — masuk lagi lewat Rejoin ya');
        return;
      }
      // Turnamen v2 (Sensei 2026-11-25, Fase 1): a room linked to a
      // v2 tournament only admits players registered ('terdaftar') in
      // that tournament — a waitlisted player is NOT admitted. The
      // referee enters via ref_join (already uid-checked). Plain v1
      // rooms (no tournamentId) are unaffected.
      if (room.tournamentId) {
        const allowed = await tournaments.isRegistered(rtdb, room.tournamentId, player.uid);
        if (!allowed) { sendError(ws, 'Room ini hanya untuk peserta turnamen yang terdaftar'); return; }
      }
      const r = rooms.addPlayer(room, player);
      if (!r.ok) { sendError(ws, r.error === 'room penuh' ? 'Room sudah penuh' : r.error); return; }
      // Opsi B: a new joiner cancels a running dealer countdown — they
      // have not Ready-ed yet, so the roster just changed.
      cancelCountdownLogged(room, 'new_player', player);
      // 2026-11-06 (Sensei): joining IS room activity — it arms the
      // idle watchdog (the central route() hook cannot see the room yet,
      // the player has no roomCode before this point).
      touchRoom(room);
      sendLobby(room);
      logger.log(room, 'join', { player: player.id, nickname: player.nickname });
      return;
    }
    // 2026-11-06 (Sensei): Ngintip — spectating is the ONLY way to watch
    // a running game. A spectator never becomes a member, never a leader,
    // and never joins the next game.
    case 'spectate': {
      if (player.roomCode) { sendError(ws, 'Keluar dari room sekarang dulu'); return; }
      const room = rooms.get(data.code);
      if (!room) { sendError(ws, 'Kode room tidak ditemukan'); return; }
      if (!room.isPoolRoom || room.isBotRoom) { sendError(ws, 'Room ini tidak bisa ditonton'); return; }
      if (room.status !== 'playing') { sendError(ws, 'Room belum mulai main — masuk room untuk ikut main ya'); return; }
      if (room.spectators.length >= MAX_SPECTATORS) { sendError(ws, 'Room ini sudah FULL — cari tontonan lain ya'); return; }
      // 2026-11-11 (bug penonton): refuse a spectate when the same
      // identity already holds a seat in this room — checked against
      // room.players, not just the requester's roomCode, because the
      // seat can be a DIFFERENT object (stale hello identity). A
      // second identity spectating your own game is exactly how the
      // ghost spectator entry is born; rejoin the seat instead.
      // Logged-in: same verified uid. Guests (uid null, no session
      // id on file): same live socket — one socket, one live player,
      // so another seat object holding this socket is stale.
      const seatByUid = player.uid && room.players.some((p) => p.uid === player.uid);
      const seatBySocket = player.socket && room.players.some((p) => p.id !== player.id && p.socket && p.socket === player.socket);
      if (seatByUid || seatBySocket) { sendError(ws, 'Kamu sudah jadi pemain di room ini — masuk lagi lewat Rejoin ya'); return; }
      const r = rooms.addSpectator(room, player);
      if (!r.ok) { sendError(ws, r.error); return; }
      send(ws, gameSnapshot(room, player));
      sendGameState(room);
      logger.log(room, 'spectate', { player: player.id });
      return;
    }
    case 'unspectate': {
      // Idempotent: the server may already have released this spectator
      // (game over releases Ngintip watchers right away), so a missing
      // room is not an error — the client just goes back to the list.
      const room = player.roomCode ? rooms.get(player.roomCode) : null;
      if (room) {
        rooms.removePlayer(room, player.id);
        logger.log(room, 'unspectate', { player: player.id });
        if (rooms.get(room.code) && room.status === 'playing') sendGameState(room);
      }
      player.roomCode = null;
      send(ws, { type: 'left_room', reason: 'unspectate' });
      return;
    }
    // Opsi B: Ready is a lobby-only message (2026-11-06: no decision
    // phase — a rematch is decided in the lobby). Ready=true marks the
    // player Ready; Ready=false unmarks them and cancels a countdown.
    // 2026-11-06 (Sensei, P2): invite Arona AI into the room. Only the
    // leader can invite; Arona joins through her own agent connection
    // (ai/agent.js) — the server only forwards the invite. Chess, UNO
    // and Ludo only (Truth not yet).
    case 'invite_arona': {
      const room = needRoom(); if (!room) return;
      if (room.isBotRoom) { sendError(ws, 'Room solo tidak bisa mengundang Arona'); return; }
      // Tournament (Sensei 2026-11-21): humans only — an AI player
      // could not be kicked by the referee (bots are un-kickable).
      if (room.isTournament) { sendError(ws, 'Turnamen hanya untuk pemain manusia'); return; }
      if (room.status !== 'lobby') { sendError(ws, 'Arona hanya bisa diundang di lobby'); return; }
      if (room.leaderId !== player.id) { sendError(ws, 'Hanya leader yang bisa mengundang Arona'); return; }
      if (room.game === 'truth') { sendError(ws, 'Arona belum bisa main Truth'); return; }
      if (room.game === 'rocket') { sendError(ws, 'Arona belum bisa main Rocket'); return; }
      if (room.game === 'tower') { sendError(ws, 'Arona belum bisa main Protect The Guild'); return; }
      if (room.players.some((p) => p.isAI)) { sendError(ws, 'Arona sudah di room ini'); return; }
      // 2026-11-06: pick a CONNECTED agent — a stale record from a
      // restarted agent must not shadow the live one.
      const ai = [...players.values()].find((p) => p.isAI && p.connected && p.socket);
      if (!ai || !ai.connected || !ai.socket) { sendError(ws, 'Arona sedang offline, coba lagi nanti'); return; }
      if (ai.roomCode) { sendError(ws, 'Arona sedang bermain di room lain'); return; }
      // 2026-11-17: fail fast on a full room — the old code forwarded
      // the invite anyway, the agent's join then failed with 'room
      // penuh', and (before the agent fix) that stuck her "busy"
      // forever. A rejected invite costs no daily-limit quota.
      if (rooms.memberCount(room) >= MAX_PLAYERS[room.game]) { sendError(ws, 'Room sudah penuh — Arona tidak bisa masuk'); return; }
      // 2026-11-06 (Sensei): 30 invites per day (WIB), server-wide.
      // Only a would-be-successful invite hits the limit — earlier
      // failures above return their own errors and cost nothing.
      if (aiInvitesLeft() <= 0) { sendError(ws, 'Batas invite Arona hari ini sudah habis.'); return; }
      send(ai.socket, { type: 'ai_invite', code: room.code, game: room.game });
      aiInviteDaily.count++;
      logger.log(room, 'ai_invite', { by: player.id, code: room.code });
      send(ws, { type: 'ai_invited', code: room.code });
      return;
    }
    case 'ready': {
      const room = needRoom(); if (!room) return;
      if (room.isBotRoom) { sendError(ws, 'Room solo tidak pakai Ready'); return; }
      if (room.status === 'lobby') {
        // Tournament (Sensei 2026-11-21): a spectator — the referee —
        // never Readies. (In a lobby the only spectators are referees;
        // Ngintip spectators only exist while a game is playing.)
        if (player.inSession === false) { sendError(ws, 'Penonton tidak bisa Ready'); return; }
        // 2026-11-06 (Sensei): Ludo zone color first — Ready is
        // impossible without a color (the client disables the button;
        // the server enforces it so a forged message cannot skip it).
        if (data.ready && room.game === 'ludo' && !room.isBotRoom && !player.zoneColor) {
          sendError(ws, 'Pilih warna zona dulu ya');
          return;
        }
        if (data.ready) room.ready.add(player.id);
        else { room.ready.delete(player.id); cancelCountdownLogged(room, 'unready', player); }
        sendLobby(room);
        logger.log(room, 'ready', { player: player.id, ready: data.ready });
        if (data.ready) maybeStartLobbyCountdown(room);
        return;
      }
      sendError(ws, 'Belum waktunya Ready');
      // 2026-11-08 (Sensei, bug countdown-stuck): a client stuck in the
      // lobby UI (its game_state was lost) keeps sending lobby actions
      // during the game — push the current game state so it syncs to
      // the board instead of staying stuck in the lobby.
      if (room.status === 'playing') send(ws, gameSnapshot(room, player));
      return;
    }
    case 'leader_takeover': {
      const room = needRoom(); if (!room) return;
      if (!room.players.includes(player)) { sendError(ws, 'Penonton tidak bisa ambil alih leader'); return; }
      if (room.isBotRoom) { sendError(ws, 'Room solo tidak punya leader'); return; }
      if (room.leaderId === player.id) { sendError(ws, 'Kamu sudah leader'); return; }
      if (room.takeoverRequest) { sendError(ws, 'Sudah ada permintaan ambil alih yang menunggu'); return; }
      const leader = rooms.findMember(room, room.leaderId);
      if (!leader || !leader.connected || !leader.socket) {
        // Leader is gone or offline: take over at once.
        room.leaderId = player.id;
        logger.log(room, 'takeover_instant', { by: player.id });
        sendLobby(room);
        return;
      }
      room.takeoverRequest = {
        requesterId: player.id,
        timer: setTimeout(() => {
          // Opsi B (Sensei 2026-11-05): no answer in 30s = auto-accept.
          if (!room.takeoverRequest) return;
          // Tell the outgoing leader the request resolved, so their
          // takeover modal closes instead of blocking the lobby.
          const oldLeader = rooms.findMember(room, room.leaderId);
          room.takeoverRequest = null;
          room.leaderId = player.id;
          logger.log(room, 'takeover_auto', { by: player.id });
          if (oldLeader && oldLeader.socket) {
            send(oldLeader.socket, { type: 'leader_takeover_resolved', requesterId: player.id });
          }
          sendLobby(room);
        }, LEADER_TAKEOVER_MS),
      };
      send(leader.socket, { type: 'leader_takeover_request', requesterId: player.id, requesterNickname: dispName(player) });
      send(ws, { type: 'leader_takeover_sent' });
      logger.log(room, 'takeover_request', { by: player.id, leader: room.leaderId });
      return;
    }
    case 'leader_takeover_response': {
      const room = needRoom(); if (!room) return;
      if (room.leaderId !== player.id) { sendError(ws, 'Hanya leader yang bisa menjawab'); return; }
      const req = room.takeoverRequest;
      if (!req) { sendError(ws, 'Tidak ada permintaan ambil alih'); return; }
      clearTimeout(req.timer);
      room.takeoverRequest = null;
      if (data.accept) {
        room.leaderId = req.requesterId;
        logger.log(room, 'takeover_accept', { by: req.requesterId, leader: player.id });
        sendLobby(room);
      } else {
        const requester = rooms.findMember(room, req.requesterId);
        if (requester && requester.socket) send(requester.socket, { type: 'leader_takeover_declined' });
        logger.log(room, 'takeover_decline', { by: req.requesterId, leader: player.id });
        sendLobby(room);
      }
      // The leader's modal is already closed by their click; this covers
      // any stale modal still open (e.g. a re-rendered one).
      send(ws, { type: 'leader_takeover_resolved', requesterId: req.requesterId });
      return;
    }
    case 'leader_kick': {
      const room = needRoom(); if (!room) return;
      if (!room.players.includes(player)) { sendError(ws, 'Penonton tidak bisa kick'); return; }
      if (room.isBotRoom) { sendError(ws, 'Room solo tidak bisa kick'); return; }
      // Tournament (Sensei 2026-11-21): only the referee kicks — the
      // players' leader_kick is disabled in tournament rooms.
      if (room.isTournament) { sendError(ws, 'Di room turnamen hanya wasit yang bisa kick'); return; }
      if (room.leaderId !== player.id) { sendError(ws, 'Hanya leader yang bisa kick member'); return; }
      const target = rooms.findMember(room, data.playerId);
      if (!target) { sendError(ws, 'Member tidak ditemukan'); return; }
      if (target.id === player.id) { sendError(ws, 'Leader tidak bisa kick diri sendiri'); return; }
      if (target.isBot) { sendError(ws, 'Bot tidak bisa di-kick'); return; }
      // Opsi B: no automatic kick — the leader kicks by hand. The kick
      // cancels a running countdown via removePlayer.
      rooms.removePlayer(room, target.id);
      logger.log(room, 'kick', { by: player.id, target: target.id });
      voiceOnLeaveRoom(target, room);
      target.roomCode = null;
      if (target.socket) send(target.socket, { type: 'left_room', reason: 'kicked' });
      if (rooms.get(room.code)) {
        if (room.status === 'lobby') sendLobby(room);
        else sendGameState(room);
      }
      return;
    }
    case 'set_uno_mode': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'uno') { sendError(ws, 'Ini bukan room UNO'); return; }
      // Tournament (Sensei 2026-11-21, keputusan no. 5): the game +
      // mode are LOCKED since the room was created.
      if (room.isTournament) { sendError(ws, 'Mode turnamen terkunci sejak room dibuat'); return; }
      if (room.leaderId !== player.id) { sendError(ws, 'Hanya leader yang bisa set mode'); return; }
      if (room.status !== 'lobby') { sendError(ws, 'Mode hanya bisa diubah di lobby'); return; }
      room.unoMode = data.mode || 'normal';
      room.unoUnlimited = !!data.unlimited;
      // Opsi B: a setting change resets everyone's Ready and cancels
      // a running countdown.
      room.ready.clear();
      cancelCountdownLogged(room, 'setting_change', player);
      sendLobby(room);
      return;
    }
    // Ludo Jahat (Sensei 2026-11-09, Part 4): leader-only, lobby-only
    // mode switch — mirrors set_uno_mode exactly (reset Ready + cancel
    // countdown on change).
    case 'set_ludo_mode': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'ludo') { sendError(ws, 'Ini bukan room Ludo'); return; }
      // Tournament (Sensei 2026-11-21, keputusan no. 5): locked.
      if (room.isTournament) { sendError(ws, 'Mode turnamen terkunci sejak room dibuat'); return; }
      if (room.leaderId !== player.id) { sendError(ws, 'Hanya leader yang bisa set mode'); return; }
      if (room.status !== 'lobby') { sendError(ws, 'Mode hanya bisa diubah di lobby'); return; }
      room.ludoMode = data.mode || 'normal';
      room.ready.clear();
      cancelCountdownLogged(room, 'setting_change', player);
      sendLobby(room);
      return;
    }
    // Rocket table cap (Sensei 2026-12-27): host-chosen 2-8, leader-
    // only, lobby-only — mirrors set_ludo_mode (reset Ready + cancel
    // countdown on change). Bots fill up to this cap at start.
    case 'set_rocket_size': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'rocket') { sendError(ws, 'Ini bukan room Rocket'); return; }
      if (room.isTournament) { sendError(ws, 'Mode turnamen terkunci sejak room dibuat'); return; }
      if (room.leaderId !== player.id) { sendError(ws, 'Hanya leader yang bisa set kapasitas'); return; }
      if (room.status !== 'lobby') { sendError(ws, 'Kapasitas hanya bisa diubah di lobby'); return; }
      room.rocketSize = data.size;
      room.ready.clear();
      cancelCountdownLogged(room, 'setting_change', player);
      sendLobby(room);
      logger.log(room, 'rocket_size', { player: player.id, size: data.size });
      return;
    }
    // 2026-11-06 (Sensei, P3): bot fill toggle — leader-only, lobby-only.
    // A setting change resets everyone's Ready and cancels a running
    // countdown (same as set_uno_mode). Only Ludo fills bots at start,
    // but the flag is room-level for future games.
    case 'set_bot_fill': {
      const room = needRoom(); if (!room) return;
      // Tournament (Sensei 2026-11-21): humans only, no bot fill, ever.
      if (room.isTournament) { sendError(ws, 'Turnamen hanya untuk pemain manusia'); return; }
      if (room.leaderId !== player.id) { sendError(ws, 'Hanya leader yang bisa atur bot'); return; }
      if (room.status !== 'lobby') { sendError(ws, 'Bot hanya bisa diatur di lobby'); return; }
      room.fillBots = data.fill;
      room.ready.clear();
      cancelCountdownLogged(room, 'setting_change', player);
      sendLobby(room);
      logger.log(room, 'bot_fill', { player: player.id, fill: data.fill });
      return;
    }
    // 2026-11-06 (Sensei): lobby zone color — pick your own, first come
    // first served. Clicking your claimed color again (color: null)
    // cancels it, freeing the color for someone else. A color change
    // resets ONLY your own Ready (personal choice, not a room setting)
    // and cancels a running countdown (an un-Ready cancels it, Opsi B).
    case 'set_ludo_color': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'ludo') { sendError(ws, 'Pilih warna hanya di room Ludo'); return; }
      if (room.isBotRoom) { sendError(ws, 'Room solo tidak pakai pilih warna'); return; }
      if (room.status !== 'lobby') {
        sendError(ws, 'Warna hanya bisa dipilih di lobby');
        // 2026-11-08 (Sensei, bug countdown-stuck): push the game state
        // so a client stuck in the lobby UI syncs to the board.
        if (room.status === 'playing') send(ws, gameSnapshot(room, player));
        return;
      }
      if (!room.players.some((p) => p.id === player.id)) { sendError(ws, 'Penonton tidak bisa pilih warna'); return; }
      const color = data.color; // null = cancel
      if (color === null) {
        if (!player.zoneColor) { sendError(ws, 'Kamu belum pilih warna'); return; }
        player.zoneColor = null;
      } else {
        if (player.zoneColor === color) return; // already yours — no-op
        const holder = room.players.find((p) => p.zoneColor === color);
        if (holder) { sendError(ws, `Warna sudah diambil ${holder.nickname}`); return; }
        player.zoneColor = color;
      }
      room.ready.delete(player.id);
      cancelCountdownLogged(room, 'color_change', player);
      sendLobby(room);
      logger.log(room, 'ludo_color', { player: player.id, color });
      return;
    }
    // Keluar Game (Sensei 2026-11-11): VOLUNTARY TAKEOVER — the seat
    // stays in the roster, bot-held (takenOver), and the player goes
    // back to the main menu. They can take the seat back with
    // rejoin_game while the game is still running. Solo bot rooms
    // have no one to hand the seat to: they tear down as before.
    case 'leave_game': {
      const room = needRoom(); if (!room) return;
      if (room.status !== 'playing' || player.inSession === false) {
        sendError(ws, 'Kamu tidak sedang di dalam game'); return;
      }
      if (room.isBotRoom) { detachFromRoom(player); send(ws, { type: 'left_game', reason: 'exit' }); return; }
      const ft = room.forfeitTimers.get(player.id);
      if (ft) { clearTimeout(ft); room.forfeitTimers.delete(player.id); }
      clearLudoAfk(room, player.id);
      clearRocketAfk(room, player.id);
      player.takenOver = true;
      player.inSession = false;
      voiceOnLeaveRoom(player, room);
      player.roomCode = null;
      logger.log(room, 'leave_game', { player: player.id });
      driveTakenSeat(room, player);
      sendGameState(room);
      checkAllBot(room);
      send(ws, { type: 'left_game', reason: 'exit' });
      return;
    }
    // Menyerah (Sensei 2026-11-11): leave the game AND disqualify.
    // The seat stays bot-driven for the rest of the game and can
    // never be reclaimed (surrendered). At game over the player
    // scores 0 points with a "menyerah" note and earns 0 coins.
    // Chess is the exception: surrender ends the game at once (the
    // existing forfeit path — opponent wins). Solo bot rooms tear
    // down as before.
    case 'surrender': {
      const room = needRoom(); if (!room) return;
      if (room.status !== 'playing' || player.inSession === false) {
        sendError(ws, 'Kamu tidak sedang di dalam game'); return;
      }
      if (room.isBotRoom) { detachFromRoom(player); send(ws, { type: 'left_game', reason: 'surrender' }); return; }
      const ft = room.forfeitTimers.get(player.id);
      if (ft) { clearTimeout(ft); room.forfeitTimers.delete(player.id); }
      clearLudoAfk(room, player.id);
      clearRocketAfk(room, player.id);
      player.surrendered = true;
      player.takenOver = true;
      player.inSession = false;
      logger.log(room, 'surrender', { player: player.id });
      if (room.game === 'chess') {
        // The forfeit path broadcasts game_over (leaverId set) and
        // returns the room to its lobby while this player is still a
        // member — only then drop them from the roster.
        forfeitPlayer(room, player.id, true);
        voiceOnLeaveRoom(player, room);
        player.roomCode = null;
        rooms.removePlayer(room, player.id);
        if (rooms.get(room.code)) sendLobby(room);
        send(ws, { type: 'left_game', reason: 'surrender' });
        return;
      }
      voiceOnLeaveRoom(player, room);
      player.roomCode = null;
      driveTakenSeat(room, player);
      sendGameState(room);
      checkAllBot(room);
      send(ws, { type: 'left_game', reason: 'surrender' });
      return;
    }
    // Masuk Lagi (Sensei 2026-11-11): take back your own bot-held
    // seat. Only the seat's owner, only while the game is still
    // running, only a voluntary takeover (never a surrender), and
    // only while the player is not in any room.
    case 'rejoin_game': {
      if (player.roomCode) { sendError(ws, 'Keluar dari room sekarang dulu'); return; }
      const room = rooms.get(data.code);
      if (!room) { sendError(ws, 'Room tidak ditemukan'); return; }
      if (room.status !== 'playing') { sendError(ws, 'Game sudah selesai'); return; }
      const seat = room.players.find((p) => p.id === player.id);
      if (!seat || !seat.takenOver) { sendError(ws, 'Kursi bukan milikmu'); return; }
      if (seat.surrendered) { sendError(ws, 'Kursi sudah tidak bisa direbut lagi'); return; }
      releaseTakeover(room, seat);
      seat.inSession = true;
      player.roomCode = room.code;
      player.inSession = true;
      // 2026-11-11 (bug penonton): same ghost sweep as rejoin — a
      // hello before this rejoin_game cannot clean it (roomCode was
      // null after leave_game), so an older stale spectator entry
      // would keep overriding the reclaimed seat.
      dedupeSpectatorGhosts(room, player);
      logger.log(room, 'rejoin_game', { player: player.id });
      // An organic player is back — cancel the grace / draw timers.
      checkAllBot(room);
      send(ws, gameSnapshot(room, player));
      sendGameState(room);
      return;
    }
    case 'leave_room': {
      // Idempotent (Sensei 2026-11-19): leaving when already out of
      // every room is a SUCCESS, not an error — the user's goal (not
      // being in a room) is already met. The old path went through
      // needRoom() and answered 'Kamu tidak di room mana pun', which
      // stranded the client on a stale lobby screen: after a server
      // restart / idle-kick / grace expiry removes the seat without
      // the client ever learning it, the lobby on screen is dead and
      // Keluar is the only way out — it must never error.
      // detachFromRoom already no-ops safely with no room (it clears
      // a stale roomCode pointing at a destroyed room).
      const room = player.roomCode ? rooms.get(player.roomCode) : null;
      if (room) logger.log(room, 'leave', { player: player.id });
      // EVERY path releases the leaver and confirms it, so the client can
      // always return to the main menu (bug fix 2026-10-21: the forfeit
      // path previously never sent left_room and the player got stuck).
      // Misi 4B: identity is persistent — leaving detaches the player from
      // the room only; the record and this socket's binding survive, so
      // the next create/join never needs a fresh hello first.
      detachFromRoom(player);
      send(ws, { type: 'left_room' });
      return;
    }
    // Opsi B: start_game dihapus — dealer memulai game (lihat
    // dealerStartGame). Klien lama yang mengirim ini mendapat
    // 'Perintah tidak dikenal' dari default case.
    case 'chat': {
      const room = needRoom(); if (!room) return;
      const now = Date.now();
      // 2026-11-06 (Sensei): the AI agent is exempt — its own 5s chat
      // cooldown governs it, and a forced welcome/goodbye must never
      // be dropped by the human 2s anti-spam (observed: a goodbye
      // sent <2s after the last event line was rejected, and the
      // full-suite Ludo test timed out waiting for it).
      if (!player.isAI && ws._lastChat && now - ws._lastChat < 2000) { sendError(ws, 'Pelan-pelan chatnya ya 😄'); return; }
      ws._lastChat = now;
      // 2026-11-06 (Fase 4): spectators chat with a visible eye badge
      // (the client tints their bubbles); players and spectators share
      // the same room chat.
      broadcast(room, { type: 'chat', from: player.nickname, text: data.text, fromSpectator: player.inSession === false, fromIsAI: !!player.isAI });
      // VS AI rooms: the persona may answer (Misi 7) — scripted brain,
      // typing delay, cooldown and abuse ladder live in personachat.
      if (room.isBotRoom && room.game === 'chess' && room.aiChat && !player.isBot) {
        const reply = personachat.respond(room.aiChat, room.aiPersona, data.text, chessFacts(room), Math.random, now);
        schedulePersonaLine(room, reply);
      }
      return;
    }
    // ---- Voice chat (Sensei 2026-11-19, staging trial) ----
    // WebRTC mesh signaling: the server ONLY relays offer/answer/ICE
    // between seated players of the same room. Audio is peer-to-peer
    // (DTLS-SRTP) and never touches the server; nothing is recorded.
    // Newcomer calls: the player who joins voice LAST creates the
    // offers (voice_peers answers with who is already voice-on), so
    // two players never offer each other at the same time.
    // Removal: delete this block + game/voice.js + the voice
    // validators, or set VOICE_ENABLED=0 (cases reject, the welcome
    // payload hides the mic button client-side).
    case 'voice_join': {
      if (!voice.isVoiceEnabled()) { sendError(ws, 'Voice chat sedang nonaktif'); return; }
      const room = needRoom(); if (!room) return;
      if (!voice.canVoice(player, room)) { sendError(ws, 'Voice hanya untuk pemain di room'); return; }
      const firstJoin = !player.voiceOn;
      player.voiceOn = true;
      player.voiceMuted = false;
      send(ws, { type: 'voice_peers', peers: voice.voicePeersOf(room, player.id) });
      // A re-join (reconnect) re-syncs silently — only a FIRST join
      // announces the new voice peer to the room.
      if (firstJoin) broadcastVoice(room, { type: 'voice_peer_joined', playerId: player.id, muted: false }, player.id);
      return;
    }
    case 'voice_leave': {
      if (!voice.isVoiceEnabled()) return;
      const room = player.roomCode ? rooms.get(player.roomCode) : null;
      voiceOnLeaveRoom(player, room);
      return;
    }
    case 'voice_offer': {
      if (!voice.isVoiceEnabled()) { sendError(ws, 'Voice chat sedang nonaktif'); return; }
      const room = needRoom(); if (!room) return;
      if (!player.voiceOn) { sendError(ws, 'Masuk voice dulu ya'); return; }
      const target = voice.voiceTarget(room, data.to);
      if (!target) { sendError(ws, 'Pemain tidak ditemukan di room ini'); return; }
      send(target.socket, { type: 'voice_offer', from: player.id, sdp: data.sdp });
      return;
    }
    case 'voice_answer': {
      if (!voice.isVoiceEnabled()) { sendError(ws, 'Voice chat sedang nonaktif'); return; }
      const room = needRoom(); if (!room) return;
      if (!player.voiceOn) { sendError(ws, 'Masuk voice dulu ya'); return; }
      const target = voice.voiceTarget(room, data.to);
      if (!target) { sendError(ws, 'Pemain tidak ditemukan di room ini'); return; }
      send(target.socket, { type: 'voice_answer', from: player.id, sdp: data.sdp });
      return;
    }
    case 'voice_ice': {
      if (!voice.isVoiceEnabled()) { sendError(ws, 'Voice chat sedang nonaktif'); return; }
      const room = needRoom(); if (!room) return;
      if (!player.voiceOn) { sendError(ws, 'Masuk voice dulu ya'); return; }
      // Batched by the client (one message per ~100ms tick across all
      // peers) so ICE trickle can never trip the 20 msg/s limit.
      // Each item is relayed on its own — one bad target never drops
      // the rest of the batch.
      for (const it of data.items) {
        const target = voice.voiceTarget(room, it.to);
        if (!target) continue;
        send(target.socket, { type: 'voice_ice', from: player.id, candidate: it.candidate });
      }
      return;
    }
    case 'voice_state': {
      if (!voice.isVoiceEnabled()) { sendError(ws, 'Voice chat sedang nonaktif'); return; }
      const room = needRoom(); if (!room) return;
      if (!player.voiceOn) { sendError(ws, 'Masuk voice dulu ya'); return; }
      player.voiceMuted = data.muted;
      broadcastVoice(room, { type: 'voice_state', from: player.id, muted: data.muted }, player.id);
      return;
    }

    case 'uno_emote': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'uno') return;
      // 2026-11-06 (Sensei): Arona stickers are AI-only — a human
      // forging one gets a clear error, not a silent drop.
      if (ARONA_STICKER_IDS.includes(data.emote) && !player.isAI) {
        sendError(ws, 'Stiker ini khusus Arona');
        return;
      }
      // Anti-spam: 8 detik per emote (Sensei, 2026-11-04). Client juga
      // cooldown sendiri; ini jaring pengaman server-side.
      const now = Date.now();
      if (ws._lastEmote && now - ws._lastEmote < 8000) return;
      ws._lastEmote = now;
      broadcast(room, { type: 'emote', seat: player.seat, emote: data.emote, from: player.nickname, fromIsAI: !!player.isAI });
      return;
    }
    case 'ludo_emote': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'ludo') return;
      // 2026-11-06 (Sensei): Arona stickers are AI-only — a human
      // forging one gets a clear error, not a silent drop.
      if (ARONA_STICKER_IDS.includes(data.emote) && !player.isAI) {
        sendError(ws, 'Stiker ini khusus Arona');
        return;
      }
      // Anti-spam: 8 detik per emote (Sensei, 2026-11-04), sama seperti UNO.
      const now = Date.now();
      if (ws._lastEmote && now - ws._lastEmote < 8000) return;
      ws._lastEmote = now;
      broadcast(room, { type: 'ludo_emote', seat: player.seat, emote: data.emote, from: player.nickname, fromIsAI: !!player.isAI });
      return;
    }
    case 'rocket_emote': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'rocket') return;
      if (ARONA_STICKER_IDS.includes(data.emote) && !player.isAI) {
        sendError(ws, 'Stiker ini khusus Arona');
        return;
      }
      // Anti-spam: 8 detik per emote, sama seperti Ludo/UNO.
      const now = Date.now();
      if (ws._lastEmote && now - ws._lastEmote < 8000) return;
      ws._lastEmote = now;
      broadcast(room, { type: 'rocket_emote', seat: player.seat, emote: data.emote, from: player.nickname, fromIsAI: !!player.isAI });
      return;
    }
    case 'chess_moves_for': {
      const room = needRoom(); if (!room) return;
      if (!mustBePlaying(player)) return;
      if (room.game !== 'chess' || room.status !== 'playing') { sendError(ws, 'Game catur belum berjalan'); return; }
      const sq = chess.parseSq(data.square);
      const moves = chess.legalMoves(room.chess, sq).map((m) => ({
        from: chess.sqName(m.from), to: chess.sqName(m.to), promo: m.promo || null,
      }));
      send(ws, { type: 'chess_legal', square: data.square, moves });
      return;
    }
    case 'chess_move': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'chess') { sendError(ws, 'Ini bukan room catur'); return; }
      handleChessMove(player, room, data);
      return;
    }
    case 'chess_resign': {
      const room = needRoom(); if (!room) return;
      if (!mustBePlaying(player)) return;
      if (room.game !== 'chess' || room.status !== 'playing') { sendError(ws, 'Game belum berjalan'); return; }
      const winnerColor = chessColor(player.seat) === 'w' ? 'b' : 'w';
      room.chess.over = { result: winnerColor === 'w' ? '1-0' : '0-1', reason: 'resign' };
      room.status = 'over';
      clearTurnTimer(room);
      broadcast(room, gameOverPayload(room, { ...room.chess.over, winnerColor }));
      endToLobby(room);
      return;
    }
    case 'uno_play': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'uno') { sendError(ws, 'Ini bukan room UNO'); return; }
      handleUnoPlay(player, room, data);
      return;
    }
    case 'uno_draw': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'uno') { sendError(ws, 'Ini bukan room UNO'); return; }
      handleUnoDraw(player, room);
      return;
    }
    case 'uno_pass': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'uno') { sendError(ws, 'Ini bukan room UNO'); return; }
      handleUnoPass(player, room);
      return;
    }
    case 'uno_negate': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'uno') { sendError(ws, 'Ini bukan room UNO'); return; }
      handleUnoNegate(player, room, data);
      return;
    }
    case 'uno_reset': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'uno') { sendError(ws, 'Ini bukan room UNO'); return; }
      handleUnoReset(player, room, data);
      return;
    }
    case 'uno_gift': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'uno') { sendError(ws, 'Ini bukan room UNO'); return; }
      handleUnoGift(player, room, data);
      return;
    }
    case 'uno_new_round': {
      const room = needRoom(); if (!room) return;
      handleUnoNewRound(player, room);
      return;
    }
    case 'create_chess_ai_room': {
      // VS AI chess (Misi 6): the human (White) plus one persona seat;
      // the game starts at once. Internally a bot room — the UI only
      // ever presents the persona as an AI opponent.
      if (player.roomCode) { sendError(ws, 'Kamu sudah di sebuah room'); return; }
      const created = rooms.create('chess', player);
      if (!created.ok) { sendError(ws, created.error); return; }
      const room = created.room;
      room.isBotRoom = true;
      room.aiPersona = data.persona;
      const bp = {
        id: 'bot-' + crypto.randomUUID(), nickname: chessbot.PERSONAS[data.persona].name,
        isBot: true, socket: null, roomCode: room.code, seat: 0, connected: true, active: true,
      };
      players.set(bp.id, bp);
      rooms.addPlayer(room, bp);
      room.chess = chess.newGame();
      room.chess.startedAt = Date.now(); // anti-exploit coin validator
      room.status = 'playing';
      room.aiChat = personachat.createState();
      room.aiCaptures = { bot: 0, human: 0 };
      room.aiParadeCount = 0;
      startTurnTimer(room);
      sendGameState(room);
      schedulePersonaLine(room, personachat.eventLine(
        room.aiChat, room.aiPersona, 'start', chessFacts(room), Math.random, Date.now()));
      return;
    }
    case 'chess_new_round': {
      const room = needRoom(); if (!room) return;
      if (room.game !== 'chess' || !room.isBotRoom || room.status !== 'over') {
        sendError(ws, 'Ronde baru hanya untuk VS AI yang sudah selesai');
        return;
      }
      room.chess = chess.newGame();
      room.chess.startedAt = Date.now(); // anti-exploit coin validator
      room.status = 'playing';
      room.aiCaptures = { bot: 0, human: 0 };
      room.aiParadeCount = 0;
      startTurnTimer(room);
      sendGameState(room);
      if (room.aiChat) {
        schedulePersonaLine(room, personachat.eventLine(
          room.aiChat, room.aiPersona, 'start', chessFacts(room), Math.random, Date.now()));
      }
      return;
    }
    case 'truth_set_rules': {
      const room = needRoom(); if (!room) return;
      handleTruthSetRules(player, room, data);
      return;
    }
    case 'truth_ask': {
      const room = needRoom(); if (!room) return;
      handleTruthAsk(player, room);
      return;
    }
    case 'truth_ask_question': {
      const room = needRoom(); if (!room) return;
      handleTruthAskQuestion(player, room, data);
      return;
    }
    case 'truth_answer': {
      const room = needRoom(); if (!room) return;
      handleTruthAnswer(player, room, data);
      return;
    }
    case 'truth_pass': {
      const room = needRoom(); if (!room) return;
      handleTruthPass(player, room);
      return;
    }
    case 'truth_react': {
      const room = needRoom(); if (!room) return;
      handleTruthReact(player, room, data);
      return;
    }
    case 'truth_kurang_greget': {
      const room = needRoom(); if (!room) return;
      handleTruthKurangGreget(player, room);
      return;
    }
    case 'truth_next': {
      const room = needRoom(); if (!room) return;
      handleTruthNext(player, room);
      return;
    }
    default:
      sendError(ws, 'Perintah tidak dikenal');
  }
}

// ---------------- HTTP static ----------------
const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// 2026-11-07 (Sensei): admin inbox — the developer sends/deletes
// inbox messages (broadcasts + gifts). Token-protected: the request
// must carry ADMIN_TOKEN as `x-admin-token` or `Authorization:
// Bearer <token>`; without the env var the endpoint stays closed.
// A small per-IP rate limit (30/min) stops token guessing bursts.
// The token is never logged.
const ADMIN_RATE = new Map(); // ip -> [timestamps ms]
function adminRateOk(ip) {
  const now = Date.now();
  const times = (ADMIN_RATE.get(ip) || []).filter((t) => now - t < 60 * 1000);
  if (times.length >= 30) return false;
  times.push(now);
  ADMIN_RATE.set(ip, times);
  return true;
}
function isAdminToken(t) {
  if (!ADMIN_TOKEN) return false;
  if (typeof t !== 'string' || t.length !== ADMIN_TOKEN.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(ADMIN_TOKEN)); }
  catch { return false; }
}
function adminTokenOk(req) {
  if (isAdminToken(req.headers['x-admin-token'])) return true;
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return isAdminToken(auth.slice(7));
  }
  return false;
}
function clientIp(req) {
  return req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : 'unknown';
}

// 2026-11-07 (Sensei): admin sessions — the hidden cPanel logs in
// once with the token (POST /admin/session) and then rides a cookie,
// so Sensei never retypes the token per request and the token never
// sits in the browser's localStorage. The cookie is HttpOnly +
// SameSite=Strict (no JS access, no cross-site sends), TTL 2 hours,
// capped at 20 live sessions (oldest evicted). Sessions are
// in-memory only: a restart logs the admin out, exactly like rooms.
const ADMIN_SESSION_COOKIE = 'mabar_admin_session';
const ADMIN_SESSION_TTL_MS = 2 * 3600 * 1000;
const ADMIN_SESSION_MAX = 20;
const ADMIN_SESSIONS = new Map(); // id -> { createdAt, expiresAt, ip }
function parseAdminSessionId(req) {
  const raw = req.headers.cookie;
  if (typeof raw !== 'string') return null;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === ADMIN_SESSION_COOKIE) {
      return part.slice(eq + 1).trim() || null;
    }
  }
  return null;
}
function adminSessionOk(req) {
  const id = parseAdminSessionId(req);
  if (!id) return false;
  const s = ADMIN_SESSIONS.get(id);
  if (!s) return false;
  if (s.expiresAt <= Date.now()) { ADMIN_SESSIONS.delete(id); return false; }
  return true;
}
// The cPanel (cookie session) and curl (header token) authenticate
// the same way — every admin endpoint uses this one check.
function adminAuthOk(req) {
  return adminTokenOk(req) || adminSessionOk(req);
}
function isHttpsRequest(req) {
  return req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted;
}
function adminSessionCookie(id, req, maxAgeSeconds) {
  // Secure only on HTTPS: localhost http must still be testable.
  const secure = isHttpsRequest(req) ? '; Secure' : '';
  return `${ADMIN_SESSION_COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}
function createAdminSession(ip) {
  const id = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  ADMIN_SESSIONS.set(id, { createdAt: now, expiresAt: now + ADMIN_SESSION_TTL_MS, ip });
  while (ADMIN_SESSIONS.size > ADMIN_SESSION_MAX) {
    let oldest = null;
    let oldestAt = Infinity;
    for (const [sid, s] of ADMIN_SESSIONS) {
      if (s.createdAt < oldestAt) { oldest = sid; oldestAt = s.createdAt; }
    }
    if (!oldest) break;
    ADMIN_SESSIONS.delete(oldest);
  }
  return id;
}
// Expired sessions are swept every 15 minutes (unref — never keeps
// the process alive on its own).
const adminSessionSweepTimer = setInterval(() => {
  const now = Date.now();
  for (const [id, s] of ADMIN_SESSIONS) {
    if (s.expiresAt <= now) ADMIN_SESSIONS.delete(id);
  }
}, 15 * 60 * 1000);
adminSessionSweepTimer.unref();

// 2026-11-07 (Sensei): login lockout — 5 failed token attempts from
// one IP inside 15 minutes lock that IP out (429) until the window
// passes; a success clears the counter. Only the event + IP are
// logged, never the token that was tried.
const ADMIN_LOGIN_MAX_FAILS = 5;
const ADMIN_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const ADMIN_LOGIN_FAILS = new Map(); // ip -> { count, firstAt }
function adminLoginLocked(ip) {
  const f = ADMIN_LOGIN_FAILS.get(ip);
  if (!f) return false;
  if (Date.now() - f.firstAt >= ADMIN_LOGIN_WINDOW_MS) {
    ADMIN_LOGIN_FAILS.delete(ip);
    return false;
  }
  return f.count >= ADMIN_LOGIN_MAX_FAILS;
}
function recordAdminLoginFail(ip) {
  const now = Date.now();
  const f = ADMIN_LOGIN_FAILS.get(ip);
  if (!f || now - f.firstAt >= ADMIN_LOGIN_WINDOW_MS) {
    ADMIN_LOGIN_FAILS.set(ip, { count: 1, firstAt: now });
    return 1;
  }
  f.count += 1;
  return f.count;
}
function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) { reject(new Error('body terlalu besar')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('body bukan JSON valid')); }
    });
    req.on('error', reject);
  });
}
// GET  /admin/inbox           -> { messages } (all, incl. expired)
// POST /admin/inbox { action: 'send', message: {...} } -> { ok, message }
// POST /admin/inbox { action: 'delete', msgId }         -> { ok }
async function handleAdminInbox(req, res) {
  if (!ADMIN_TOKEN) { res.writeHead(403); res.end('admin tidak aktif'); return; }
  const ip = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : 'unknown';
  if (!adminRateOk(ip)) { res.writeHead(429); res.end('terlalu banyak permintaan'); return; }
  if (!adminAuthOk(req)) { res.writeHead(403); res.end('forbidden'); return; }
  if (req.method === 'GET') {
    // The admin list shows EVERYTHING (including expired) so old
    // messages can be reviewed and deleted; players only ever see
    // the unexpired list (game/inbox.js listMessages).
    const rawMap = await rtdb.read(inbox.INBOX_MESSAGES_PATH);
    const all = rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)
      ? Object.values(rawMap).map((m) => inbox.sanitizeInboxMessage(m)).filter(Boolean)
      : [];
    all.sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? -1 : 1));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ messages: all }));
    return;
  }
  if (req.method !== 'POST') { res.writeHead(405); res.end('method tidak didukung'); return; }
  let body;
  try { body = await readJsonBody(req, 16 * 1024); }
  catch (e) { res.writeHead(400); res.end(e.message); return; }
  if (body.action === 'delete') {
    const r = await inbox.deleteMessage(rtdb, body.msgId);
    if (!r.ok) { res.writeHead(404); res.end(r.error); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (body.action === 'send') {
    const v = inbox.validateAdminMessage(body.message || {});
    if (!v.ok) { res.writeHead(400); res.end(v.error); return; }
    const r = await inbox.sendMessage(rtdb, v.data);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, message: r.message }));
    return;
  }
  res.writeHead(400); res.end('action harus send atau delete');
}

// POST /admin/session { token } -> { ok: true } + session cookie.
// A wrong token is 403 (429 once the IP locks out — see
// ADMIN_LOGIN_MAX_FAILS above). The token is never logged.
async function handleAdminSession(req, res) {
  if (!ADMIN_TOKEN) { res.writeHead(403); res.end('admin tidak aktif'); return; }
  if (req.method !== 'POST') { res.writeHead(405); res.end('method tidak didukung'); return; }
  const ip = clientIp(req);
  if (!adminRateOk(ip)) { res.writeHead(429); res.end('terlalu banyak permintaan'); return; }
  if (adminLoginLocked(ip)) {
    console.error('[admin] login terkunci untuk IP', ip);
    res.writeHead(429); res.end('terlalu banyak percobaan, coba lagi nanti'); return;
  }
  let body;
  try { body = await readJsonBody(req, 4 * 1024); }
  catch (e) { res.writeHead(400); res.end(e.message); return; }
  if (!isAdminToken(body.token)) {
    const count = recordAdminLoginFail(ip);
    console.error('[admin] login gagal dari IP', ip);
    if (count >= ADMIN_LOGIN_MAX_FAILS) {
      console.error('[admin] login terkunci untuk IP', ip);
      res.writeHead(429); res.end('terlalu banyak percobaan, coba lagi nanti'); return;
    }
    res.writeHead(403); res.end('forbidden'); return;
  }
  ADMIN_LOGIN_FAILS.delete(ip);
  const id = createAdminSession(ip);
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'Set-Cookie': adminSessionCookie(id, req, ADMIN_SESSION_TTL_MS / 1000),
  });
  res.end(JSON.stringify({ ok: true }));
}

// POST /admin/session/logout -> { ok: true } + cleared cookie.
function handleAdminSessionLogout(req, res) {
  if (req.method !== 'POST') { res.writeHead(405); res.end('method tidak didukung'); return; }
  const id = parseAdminSessionId(req);
  if (id) ADMIN_SESSIONS.delete(id);
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'Set-Cookie': adminSessionCookie('', req, 0),
  });
  res.end(JSON.stringify({ ok: true }));
}

// GET  /admin/maintenance -> { maintenance } (FULL state, whitelist included)
// POST /admin/maintenance { partial } -> { ok: true, maintenance }
//   A save that leaves the server active cuts off players at once.
async function handleAdminMaintenance(req, res) {
  if (!ADMIN_TOKEN) { res.writeHead(403); res.end('admin tidak aktif'); return; }
  const ip = clientIp(req);
  if (!adminRateOk(ip)) { res.writeHead(429); res.end('terlalu banyak permintaan'); return; }
  if (!adminAuthOk(req)) { res.writeHead(403); res.end('forbidden'); return; }
  if (req.method === 'GET') {
    const state = await getMaintenance();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ maintenance: state }));
    return;
  }
  if (req.method !== 'POST') { res.writeHead(405); res.end('method tidak didukung'); return; }
  let body;
  try { body = await readJsonBody(req, 16 * 1024); }
  catch (e) { res.writeHead(400); res.end(e.message); return; }
  const v = maintenance.validateAdminMaintenance(body, Date.now());
  if (!v.ok) { res.writeHead(400); res.end(v.error); return; }
  const current = await getMaintenance();
  const next = await maintenance.saveMaintenance(rtdb, { ...current, ...v.data });
  maintenanceCache = next;
  if (maintenance.isActive(next, Date.now())) await maintenanceCutoff();
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, maintenance: next }));
}

// GET /admin/accounts -> { accounts: [{ uid, nickname, coins }] } —
// the cPanel whitelist checklist + the personal-message recipient
// picker (Sensei 2026-11-08). Entries without a nickname are
// skipped; capped at 200 accounts.
async function handleAdminAccounts(req, res) {
  if (!ADMIN_TOKEN) { res.writeHead(403); res.end('admin tidak aktif'); return; }
  const ip = clientIp(req);
  if (!adminRateOk(ip)) { res.writeHead(429); res.end('terlalu banyak permintaan'); return; }
  if (!adminAuthOk(req)) { res.writeHead(403); res.end('forbidden'); return; }
  if (req.method !== 'GET') { res.writeHead(405); res.end('method tidak didukung'); return; }
  const raw = await rtdb.read('users');
  const list = [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [uid, acc] of Object.entries(raw)) {
      if (list.length >= 200) break;
      const nickname = acc && acc.profile && typeof acc.profile.nickname === 'string'
        ? acc.profile.nickname.trim() : '';
      if (!nickname) continue;
      const coins = acc && Number.isFinite(acc.coins) && acc.coins >= 0
        ? Math.floor(acc.coins) : 0;
      list.push({ uid, nickname, coins });
    }
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ accounts: list }));
}

// GET /maintenance (public, no token) -> { maintenance } (public view
// only — the whitelist never leaves the server). The game client runs
// on Firebase Hosting, a different origin from the Fly server, so
// the poll needs the CORS header.
async function handlePublicMaintenance(req, res) {
  if (req.method !== 'GET') { res.writeHead(405); res.end('method tidak didukung'); return; }
  const state = await getMaintenance();
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify({ maintenance: maintenance.publicMaintenance(state, Date.now()) }));
}

// The admin login form (no token inside, no links out): shown at the
// hidden path when there is no admin session. On success it reloads
// into the cPanel; on failure it says so in Bahasa Indonesia.
const ADMIN_LOGIN_HTML = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MABAR.io Admin</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1115;color:#e8e8e8;font-family:system-ui,sans-serif}
main{width:min(92vw,360px);padding:28px;border:1px solid #2a2e37;border-radius:12px;background:#171a21}
h1{margin:0 0 4px;font-size:20px}
p{margin:0 0 16px;color:#9aa0ad;font-size:14px}
input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #2a2e37;border-radius:8px;background:#0f1115;color:#e8e8e8;font-size:15px}
button{width:100%;margin-top:12px;padding:10px;border:0;border-radius:8px;background:#e8e8e8;color:#0f1115;font-size:15px;font-weight:600;cursor:pointer}
#error{min-height:20px;margin:12px 0 0;color:#ff8a80;font-size:14px}
</style>
</head>
<body>
<main>
<h1>MABAR.io Admin</h1>
<p>Masuk dengan token admin.</p>
<form id="f">
<input id="t" type="password" placeholder="Token admin" autocomplete="off" required>
<button type="submit">Masuk</button>
</form>
<p id="error" role="alert"></p>
</main>
<script>
document.getElementById('f').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const token = document.getElementById('t').value;
  const res = await fetch('/admin/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  if (res.ok) { location.reload(); return; }
  document.getElementById('error').textContent = 'Token salah';
});
</script>
</body>
</html>`;

// GET the hidden cPanel path: with an admin session it serves
// public/admin.html (built by the client team); without one it shows
// the login form above. The hidden URL alone is NOT the defence —
// the ADMIN_TOKEN is (see the comment at ADMIN_HIDDEN_PATH); a
// scanner that finds this path still faces the token + lockout.
function handleAdminPanel(req, res) {
  if (req.method !== 'GET') { res.writeHead(405); res.end('method tidak didukung'); return; }
  if (!adminSessionOk(req)) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(ADMIN_LOGIN_HTML);
    return;
  }
  fs.readFile(path.join(PUBLIC, 'admin.html'), (err, data) => {
    if (err) { res.writeHead(404); res.end('cPanel belum tersedia'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
  });
}

const httpServer = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    // 2026-11-08 (Sensei): browser visits to the Fly host redirect to
    // the canonical domain (noirarchive.cyou); WS + server endpoints
    // + static /assets/* are never redirected (see
    // maybeRedirectToCanonical).
    if (maybeRedirectToCanonical(req, res, url)) return;
    // BUG #8 (2026-11-07): test runs prove the server answering is the
    // one they started — a stale server from an earlier run (or another
    // agent's run on the same port) answers /healthz too, and the tests
    // then run against foreign state. TEST_RUN_ID is set only by the
    // test harness; production answers plain 'ok' as before.
    if (url.pathname === '/healthz') { res.writeHead(200); res.end(process.env.TEST_RUN_ID ? `ok ${process.env.TEST_RUN_ID}` : 'ok'); return; }
    // 2026-11-06 (Sensei, Fase 1): read the room's event ring buffer.
    // JSON only — open it in a browser while debugging a live game.
    if (url.pathname === '/debug/logs') {
      if (!DEBUG_KEY || url.searchParams.get('key') !== DEBUG_KEY) {
        res.writeHead(403); res.end('forbidden'); return;
      }
      const code = (url.searchParams.get('room') || '').trim().toUpperCase();
      if (!code) { res.writeHead(400); res.end('room wajib diisi (?room=KODE)'); return; }
      const events = logger.getRoom(code);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ room: code, count: events.length, events }));
      return;
    }
    // 2026-11-07 (Sensei): admin inbox — developer sends/deletes
    // inbox messages. Async handler; errors are caught inside.
    if (url.pathname === '/admin/inbox') {
      handleAdminInbox(req, res).catch((e) => {
        console.error('admin inbox error:', e.message);
        if (!res.headersSent) { res.writeHead(500); res.end('error'); }
      });
      return;
    }
    // 2026-11-07 (Sensei): maintenance mode — public status, admin
    // session login/logout, admin maintenance/accounts, hidden cPanel.
    if (url.pathname === '/maintenance') {
      handlePublicMaintenance(req, res).catch((e) => {
        console.error('maintenance error:', e.message);
        if (!res.headersSent) { res.writeHead(500); res.end('error'); }
      });
      return;
    }
    if (url.pathname === '/admin/session') {
      handleAdminSession(req, res).catch((e) => {
        console.error('admin session error:', e.message);
        if (!res.headersSent) { res.writeHead(500); res.end('error'); }
      });
      return;
    }
    if (url.pathname === '/admin/session/logout') {
      handleAdminSessionLogout(req, res);
      return;
    }
    if (url.pathname === '/admin/maintenance') {
      handleAdminMaintenance(req, res).catch((e) => {
        console.error('admin maintenance error:', e.message);
        if (!res.headersSent) { res.writeHead(500); res.end('error'); }
      });
      return;
    }
    if (url.pathname === '/admin/accounts') {
      handleAdminAccounts(req, res).catch((e) => {
        console.error('admin accounts error:', e.message);
        if (!res.headersSent) { res.writeHead(500); res.end('error'); }
      });
      return;
    }
    if (url.pathname === ADMIN_HIDDEN_PATH) {
      handleAdminPanel(req, res);
      return;
    }
    let rel = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end('forbidden'); return; }
    // 2026-11-07 (Sensei): the cPanel is served ONLY through the
    // hidden path after a session login — a direct /admin.html hit
    // is a 404, so the file can never be reached by guessing its name.
    if (rel === '/admin.html') { res.writeHead(404); res.end('tidak ditemukan'); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end('tidak ditemukan'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  } catch {
    res.writeHead(500); res.end('error');
  }
});

// ---------------- WebSocket ----------------
const wss = new WebSocketServer({ server: httpServer, maxPayload: 64 * 1024 });

// Bug 1 fix B (Sensei, 2026-10-23): protocol heartbeat. A client whose
// network froze without a close frame used to look connected forever —
// its seat never freed up and the client never knew. Now a socket that
// misses a whole sweep is terminated, which runs the normal disconnect
// path (reconnect grace, then the Misi 4C takeover). Healthy clients
// answer pings automatically at the protocol level. The env override
// exists only so tests can run fast.
const WS_HEARTBEAT_MS = parseInt(process.env.WS_HEARTBEAT_MS, 10) || 30 * 1000;
const heartbeatTimer = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws._alive === false) { ws.terminate(); continue; }
    ws._alive = false;
    try { ws.ping(); } catch { /* socket already broken */ }
  }
}, WS_HEARTBEAT_MS);
heartbeatTimer.unref();

wss.on('connection', (ws) => {
  ws._times = [];
  ws._alive = true;
  ws.on('pong', () => { ws._alive = true; });
  ws.on('message', (raw) => {
    try {
      // rate limit: 20 msg/detik
      const now = Date.now();
      ws._times = ws._times.filter((t) => now - t < 1000);
      if (ws._times.length >= MSG_PER_SEC) {
        logger.log(null, 'error', { where: 'rate_limit', player: ws._playerId || null });
        sendError(ws, 'Terlalu banyak pesan, santai dulu ya');
        ws.close();
        return;
      }
      ws._times.push(now);
      const v = validateMessage(raw.toString());
      if (!v.ok) {
        logger.log(null, 'error', { where: 'validate', error: v.error });
        sendError(ws, v.error);
        // 2026-11-06 (Sensei, P2): a hello carrying an aiToken that fails
        // validation is a failed AI auth attempt — close the socket
        // instead of leaving it open (the hello route does the same for
        // a well-formed but wrong token).
        try {
          const m = JSON.parse(raw.toString());
          if (m && m.type === 'hello' && m.data && typeof m.data.aiToken === 'string') ws.close();
        } catch { /* not JSON — nothing to close over */ }
        return;
      }
      // Misi 4B: route strictly in arrival order per socket. route() is
      // async (hello awaits token verification); without this chain, two
      // frames sharing one packet interleave and an action can outrun its
      // own hello — the intermittent 'Kirim hello dulu ya'. The catch is
      // inside the chain so one bad message never poisons the queue.
      ws._chain = (ws._chain || Promise.resolve()).then(() =>
        route(ws, v.type, v.data).catch((e) => {
          console.error('route error:', e.message);
          logger.log(null, 'error', { where: 'route', type: v.type, error: e.message });
          sendError(ws, 'Terjadi kesalahan, coba lagi.');
        })
      );
    } catch (e) {
      console.error('message handler error:', e.message);
      logger.log(null, 'error', { where: 'message', error: e.message });
      sendError(ws, 'Terjadi kesalahan, coba lagi.');
    }
  });
  ws.on('close', () => {
    try {
      const p = getPlayerBySocket(ws);
      // Misi 4A: only the socket that currently owns the player may run
      // disconnect handling — a stale close arriving after a rejoin on a
      // newer socket must not touch the live session.
      if (p && p.socket === ws) handleDisconnect(p);
      // Single session (Tahap D): a closing socket releases its
      // registry entry — but only when it still owns it (a newer
      // socket for the same uid already replaced it).
      forgetSession(ws);
    } catch (e) {
      console.error('close handler error:', e.message);
      logger.log(null, 'error', { where: 'close', error: e.message });
    }
  });
  ws.on('error', () => {});
});

httpServer.listen(PORT, () => {
  console.log(`Chess + UNO Arena jalan di http://localhost:${PORT}`);
  // Turnamen v2 (Sensei 2026-11-25, Fase 1, Keputusan 9a): a restart
  // abandons every tournament still open or running — rooms live in
  // memory and are gone, so each open record is cancelled (results
  // already written stay in the archive). Fire-and-forget: boot must
  // not wait on RTDB.
  tournaments.cancelAbandonedOnBoot(rtdb)
    .then((n) => { if (n > 0) console.log(`[turnamen-v2] ${n} turnamen dibatalkan otomatis (server restart)`); })
    .catch((e) => console.error('[turnamen-v2] gagal membatalkan turnamen saat boot:', e.message));
});
