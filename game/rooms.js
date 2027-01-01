'use strict';
/**
 * RoomManager: pure room membership & codes.
 * Game orchestration lives in server.js.
 *
 * Opsi B (Sensei 2026-11-05): multiplayer rooms are PRE-PROVISIONED
 * by the server — 4 named rooms per game (Red/Blue/Green/Yellow),
 * owned by a bot dealer, never destroyed. Players pick a room from
 * the list instead of creating one. `create()` now only serves solo
 * bot rooms (vs AI), which are still created on demand and destroyed
 * when the human leaves. The room's first joiner is its LEADER
 * (replaces the old host): the leader configures the game mode and
 * can kick members, but never owns the room itself.
 */
const crypto = require('crypto');

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
// Misi 9: this is ROOM MEMBER capacity (Sensei: max 8 per room for
// every game, joinable any time). Session sizes are smaller per game
// (a chess session is always 2) and are enforced by the server.
const MAX_PLAYERS = { chess: 8, uno: 8, truth: 8, ludo: 8, rocket: 8, tower: 8 };
// Opsi B: play seats per game (displayed as room capacity in the list;
// the member cap above stays 8 so spectators can still join).
const SEATS = { chess: 2, ludo: 4, uno: 8, truth: 8, rocket: 8, tower: 4 };
// Opsi B: pool of named rooms per game (Sensei 2026-11-05).
const ROOM_NAMES = ['Red Room', 'Blue Room', 'Green Room', 'Yellow Room'];
const POOL_GAMES = ['chess', 'uno', 'ludo', 'truth', 'rocket', 'tower'];

function genCode(existing) {
  let code;
  do {
    code = '';
    for (let i = 0; i < 6; i++) {
      code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    }
  } while (existing.has(code));
  return code;
}

class RoomManager {
  constructor() {
    this.rooms = new Map(); // code -> room
  }

  // Opsi B: build the fixed pool (4 named rooms per game, 20 total).
  // Idempotent: calling it twice provisions nothing new. The server
  // calls this once at startup; tests call it explicitly when they
  // need pool rooms.
  provisionPool() {
    let made = 0;
    for (const game of POOL_GAMES) {
      for (const name of ROOM_NAMES) {
        const exists = [...this.rooms.values()].some(
          (r) => r.isPoolRoom && r.game === game && r.name === name,
        );
        if (exists) continue;
        const code = genCode(this.rooms);
        this.rooms.set(code, this._newRoom(game, null, { code, name, isPoolRoom: true }));
        made += 1;
      }
    }
    return made;
  }

  // Shared room shape for pool rooms and on-demand (bot) rooms.
  _newRoom(game, host, opts = {}) {
    return {
      code: opts.code || genCode(this.rooms),
      game,
      name: opts.name || null, // pool rooms: 'Red Room' etc.; bot rooms: null
      isPoolRoom: !!opts.isPoolRoom,
      status: 'lobby', // lobby | playing | over (over: solo bot rooms)
      players: [],      // {id, nickname, socket, connected, seat} — session players, seat order
      spectators: [],   // Misi 9: room members watching the session (seat -1)
      allBotTimer: null, // 2026-11-06: all-bot auto-end watchdog
      lastActivityAt: 0, // 2026-11-06: idle-kick watchdog (server.js) — ms of the last room action
      idleTimer: null, // 2026-11-06: idle-kick watchdog timeout handle
      leaderId: host ? host.id : null, // Opsi B: first joiner; replaces hostId
      ready: new Set(), // Opsi B: player ids that pressed Ready (lobby only)
      countdownTimer: null, // Opsi B: dealer 5s countdown timer
      countdownEndsAt: null, // Opsi B: ms timestamp, sent to clients for display
      takeoverRequest: null, // Opsi B: { requesterId, timer } — pending leader takeover
      unoMode: 'normal', // Opsi B: leader-set UNO mode (was start_game data)
      unoUnlimited: false,
      // Ludo Jahat (Sensei 2026-11-09, Part 4): leader-set Ludo mode —
      // 'normal' (classic) or 'jahat' (4 attack blocks). Mirrors unoMode.
      ludoMode: 'normal',
      // 2026-11-06 (Sensei, P3): leader-set bot fill — true = empty seats
      // are filled with bots at game start (the old behavior). Only Ludo
      // fills bots at start; the flag is room-level for future games.
      fillBots: true,
      chess: null,
      rocket: null,     // { st, startedAt, rolls } — Rocket & Black Holes
      tower: null,      // { st, startedAt, waves, timer } — Tower Defense co-op
      rocketSize: 4,    // host-chosen Rocket table cap 2-8 (bot fill target)
      uno: null,        // { st, scores, active, round }
      truth: null,      // { st } — Truth or Truth engine state (Misi 3)
      truthStage: null, // spin | ask | answer | react (server driver)
      // "Set Aturan" panel choices (leader, lobby): null total = auto by size
      truthSettings: { totalQuestions: null, explicitMode: false },
      // Tournament (Sensei 2026-11-21): an on-demand referee room.
      // title is the host-set room title; refereeId is the referee's
      // verified login uid (re-entry proves the same uid — see
      // ref_join in server.js). The referee watches from the
      // spectators list with watchVia 'referee'.
      isTournament: !!opts.isTournament,
      title: opts.title || null,
      refereeId: opts.refereeId || null,
      // Turnamen v2 (Sensei 2026-11-25, Fase 1): the v2 tournament
      // record this room belongs to (null = plain v1 room). Only
      // players registered in that tournament may join (server.js
      // join guard), and the room's game result is recorded once
      // into the tournament (v2MatchRecorded — set synchronously
      // before the first async call, same discipline as
      // room.coinsAwarded in gameOverPayload).
      tournamentId: opts.tournamentId || null,
      v2MatchRecorded: false,
      // Tournament pause (Sensei 2026-11-21, keputusan no. 1): the
      // referee may freeze a game for at most 5 minutes. pauseTimer
      // is the auto-resume clock; the paused* fields hold the frozen
      // clocks' remaining time so resume can re-arm them exactly.
      paused: false,
      pauseStartedAt: null,
      pauseTimer: null,
      pausedRemainingMs: null, // turn / truth stage timer (room.timer)
      pausedNegate: null, // { kind: 'negate'|'gift', remainingMs }
      pausedDefense: null, // { remainingMs } — Ludo defense prompt
      timer: null,
      deadline: null,
      truthTimerFn: null, // truthSetTimer's callback for the armed timer
      forfeitTimers: new Map(), // playerId -> timeout
      takeoverTimers: new Map(), // playerId -> timeout (Misi 4C bot takeover)
      createdAt: Date.now(),
    };
  }

  // On-demand rooms — Opsi B: only solo bot rooms use this now
  // (multiplayer rooms come from provisionPool()). The creator is
  // the room's first leader.
  create(game, host) {
    if (!MAX_PLAYERS[game]) return { ok: false, error: 'game tidak dikenal' };
    const code = genCode(this.rooms);
    const room = this._newRoom(game, host);
    room.code = code;
    this.rooms.set(code, room);
    const added = this.addPlayer(room, host);
    if (!added.ok) { this.rooms.delete(code); return added; }
    return { ok: true, room };
  }

  // Tournament (Sensei 2026-11-21): an on-demand referee room. The
  // creator does NOT take a seat — they watch as the referee
  // (watchVia 'referee'), identified by their verified login uid.
  // Game + mode are set by the caller after creation and stay locked.
  createTournament(game, referee, opts = {}) {
    if (!MAX_PLAYERS[game]) return { ok: false, error: 'game tidak dikenal' };
    const code = genCode(this.rooms);
    const room = this._newRoom(game, null, {
      code, isTournament: true, title: opts.title || null, refereeId: referee.uid || null,
      tournamentId: opts.tournamentId || null, // Turnamen v2: link to the v2 record
    });
    this.rooms.set(code, room);
    const added = this.addReferee(room, referee);
    if (!added.ok) { this.rooms.delete(code); return added; }
    return { ok: true, room };
  }

  // 2026-11-21 (Sensei): the tournament referee — a spectator who
  // never counts toward the member cap, never becomes leader, and
  // never joins the next game. Mirrors addSpectator, with its own
  // watchVia tag so the server can tell referee from Ngintip.
  addReferee(room, player) {
    if (this.findMember(room, player.id)) return { ok: false, error: 'sudah di room ini' };
    // BUG #2 (2026-11-07): same rule as addPlayer — dedupe from the
    // base name, never mutate the persistent identity.
    player.baseNickname = player.baseNickname || player.nickname;
    let nick = player.baseNickname;
    let n = 2;
    const taken = (x) => room.players.some((p) => p.nickname === x)
      || room.spectators.some((p) => p.nickname === x);
    while (taken(nick)) nick = `${player.baseNickname} ${n++}`;
    player.nickname = nick;
    player.roomCode = room.code;
    player.connected = true;
    player.seat = -1;
    player.inSession = false;
    player.watchVia = 'referee';
    room.spectators.push(player);
    return { ok: true, room };
  }

  get(code) {
    if (!code) return null;
    return this.rooms.get(String(code).toUpperCase()) || null;
  }

  memberCount(room) { return room.players.length + room.spectators.length; }

  findMember(room, playerId) {
    return room.players.find((p) => p.id === playerId)
      || room.spectators.find((p) => p.id === playerId) || null;
  }

  // Misi 9: a room can be entered at ANY time (Sensei). Joining while
  // a session runs (or is being decided) makes you a spectator;
  // joining a lobby makes you a regular member (seat at session start).
  addPlayer(room, player, asSpectator = false) {
    // Tournament (Sensei 2026-11-21): the referee watches from the
    // spectators list but does NOT count toward the member cap — an
    // 8-player UNO tournament still seats 8 players with its referee
    // present. (memberCount itself still counts everyone: the empty
    // check in removePlayer must see a lone referee as a member.)
    const nonRefMembers = room.players.length
      + room.spectators.filter((p) => p.watchVia !== 'referee').length;
    if (nonRefMembers >= MAX_PLAYERS[room.game]) return { ok: false, error: 'room penuh' };
    if (this.findMember(room, player.id)) return { ok: false, error: 'sudah di room ini' };
    // BUG #2 (2026-11-07): dedupe must never mutate the persistent
    // identity — the old code wrote the suffixed name ("Noir 2") onto
    // the player object and it stuck forever. Dedupe from the stored
    // base name (set at hello) so the suffix never compounds, and
    // removePlayer restores the base name on the way out.
    player.baseNickname = player.baseNickname || player.nickname;
    let nick = player.baseNickname;
    let n = 2;
    const taken = (x) => room.players.some((p) => p.nickname === x)
      || room.spectators.some((p) => p.nickname === x);
    while (taken(nick)) nick = `${player.baseNickname} ${n++}`;
    player.nickname = nick;
    player.roomCode = room.code;
    player.connected = true;
    // 2026-11-06 (Sensei): lobby zone color — null until the player
    // picks one; claims live while the player stays a room member.
    player.zoneColor = null;
    if (asSpectator) {
      player.seat = -1;
      player.inSession = false;
      room.spectators.push(player);
    } else {
      player.seat = room.players.length;
      room.players.push(player);
    }
    // Opsi B: the first joiner of a leaderless room becomes its leader.
    if (!room.leaderId) room.leaderId = player.id;
    return { ok: true, room };
  }

  // 2026-11-06 (Sensei): Ngintip — watching is a separate path from
  // joining. A spectator never counts toward the 8-member cap, never
  // becomes leader, and never joins the next game.
  addSpectator(room, player) {
    if (this.findMember(room, player.id)) return { ok: false, error: 'sudah di room ini' };
    // BUG #2 (2026-11-07): same rule as addPlayer — dedupe from the
    // base name, never mutate the persistent identity.
    player.baseNickname = player.baseNickname || player.nickname;
    let nick = player.baseNickname;
    let n = 2;
    const taken = (x) => room.players.some((p) => p.nickname === x)
      || room.spectators.some((p) => p.nickname === x);
    while (taken(nick)) nick = `${player.baseNickname} ${n++}`;
    player.nickname = nick;
    player.roomCode = room.code;
    player.connected = true;
    player.seat = -1;
    player.inSession = false;
    player.watchVia = 'ngintip';
    room.spectators.push(player);
    return { ok: true, room };
  }

  removePlayer(room, playerId) {
    // BUG #10 (2026-11-05): takenOver/leftPermanently are per-room seat
    // state — once the player is detached from this room they are stale
    // and must not leak into the next game on the same identity.
    const removed = this.findMember(room, playerId);
    const i = room.players.findIndex((p) => p.id === playerId);
    if (i >= 0) {
      room.players.splice(i, 1);
      room.players.forEach((p, idx) => { p.seat = idx; });
    } else {
      const j = room.spectators.findIndex((p) => p.id === playerId);
      if (j < 0) return false;
      room.spectators.splice(j, 1);
    }
    if (removed) {
      removed.takenOver = false; removed.leftPermanently = false;
      removed.kicked = false; // Tournament (Sensei 2026-11-21): per-room seat state
      removed.watchVia = null;
      removed.zoneColor = null; // leaving the room frees the color claim
      // BUG #2 (2026-11-07): leaving restores the base name — a
      // deduped display name ("Noir 2") must not stick to the identity.
      removed.nickname = removed.baseNickname || removed.nickname;
    }
    // Opsi B: a member leaving invalidates their Ready and the dealer
    // countdown (a countdown with a changed roster must not fire).
    room.ready.delete(playerId);
    this.cancelCountdown(room);
    if (room.leaderId === playerId) {
      const next = room.players[0] || room.spectators[0];
      room.leaderId = next ? next.id : null;
    }
    const ft = room.forfeitTimers.get(playerId);
    if (ft) { clearTimeout(ft); room.forfeitTimers.delete(playerId); }
    const tt = room.takeoverTimers.get(playerId);
    if (tt) { clearTimeout(tt); room.takeoverTimers.delete(playerId); }
    // Opsi B: pool rooms are never destroyed — they persist empty for
    // the next players. Only on-demand (bot) rooms die when emptied.
    // 2026-11-22 (Sensei): tournament rooms persist empty too — no
    // auto-delete. Only the host's destroy button or a long host
    // disconnect (server-side host-gone timer) may destroy one.
    if (this.memberCount(room) === 0) {
      if (room.isPoolRoom || room.isTournament) {
        room.status = 'lobby';
        room.ready.clear();
        if (room.allBotTimer) { clearTimeout(room.allBotTimer); room.allBotTimer = null; }
      } else {
        this.destroy(room.code);
      }
      return true;
    }
    return true;
  }

  // Opsi B: dealer countdown helpers (server.js owns the policy of
  // when to start/cancel; these only manage the timer itself).
  cancelCountdown(room) {
    if (room.countdownTimer) { clearTimeout(room.countdownTimer); room.countdownTimer = null; }
    room.countdownEndsAt = null;
  }

  // Shuffle seat order (UNO: at game start and again every new round).
  // rand is injectable for tests; seat indexes are reassigned to match.
  shuffleSeats(room, rand) {
    const r = rand || Math.random;
    const a = room.players;
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    a.forEach((p, idx) => { p.seat = idx; });
    return room;
  }

  destroy(code) {
    const room = this.rooms.get(code);
    if (!room) return;
    if (room.timer) clearTimeout(room.timer);
    if (room.allBotTimer) clearTimeout(room.allBotTimer);
    if (room.negateTimer) clearTimeout(room.negateTimer); // Misi 10 window/gift clock
    if (room.pauseTimer) clearTimeout(room.pauseTimer); // Tournament auto-resume clock
    if (room.hostGoneTimer) clearTimeout(room.hostGoneTimer); // Tournament host-gone clock
    this.cancelCountdown(room);
    if (room.takeoverRequest && room.takeoverRequest.timer) {
      clearTimeout(room.takeoverRequest.timer);
    }
    for (const t of room.forfeitTimers.values()) clearTimeout(t);
    for (const t of room.takeoverTimers.values()) clearTimeout(t);
    this.rooms.delete(code);
  }

  list() {
    const out = [];
    for (const room of this.rooms.values()) {
      // 2026-11-06 (Sensei): playing rooms stay listed for visibility
      // (marked with their status) but can no longer be joined — watching
      // goes through the Ngintip menu instead.
      if (room.status === 'over') continue;
      if (room.isBotRoom) continue; // solo bot rooms aren't joinable
      // Tournament (Sensei 2026-11-21): tournament rooms live in
      // their own list (listTournaments) — never the regular list.
      if (room.isTournament) continue;
      if (this.memberCount(room) >= MAX_PLAYERS[room.game]) continue;
      out.push({
        code: room.code,
        name: room.name, // Opsi B: 'Red Room' etc.; null for ad-hoc rooms
        game: room.game,
        status: room.status,
        players: [...room.players, ...room.spectators].map((p) => p.nickname),
        maxPlayers: MAX_PLAYERS[room.game],
        seats: SEATS[room.game],
        // 2026-11-06 (Sensei, P3): Ludo rooms show a 'Tanpa Bot' badge
        // when the leader turned bot fill off.
        fillBots: (room.game === 'ludo' || room.game === 'rocket') ? room.fillBots !== false : undefined,
        rocketSize: room.game === 'rocket' ? room.rocketSize : undefined,
        // Ludo Jahat (Sensei 2026-11-09, Part 4): room mode badge.
        ludoMode: room.game === 'ludo' ? room.ludoMode : undefined,
      });
    }
    return out;
  }

  // Tournament (Sensei 2026-11-21): the dedicated tournament list —
  // every tournament room with its host-set title, game, status and
  // player count. Full rooms stay listed (the referee may still
  // re-enter; players read the count). The referee's uid is never
  // exposed — only whether they are currently present.
  listTournaments() {
    const out = [];
    for (const room of this.rooms.values()) {
      if (!room.isTournament || room.status === 'over') continue;
      out.push({
        code: room.code,
        title: room.title,
        game: room.game,
        status: room.status,
        players: room.players.filter((p) => !p.inactive).map((p) => p.nickname),
        playerCount: room.players.filter((p) => !p.inactive).length,
        maxPlayers: MAX_PLAYERS[room.game],
        seats: SEATS[room.game],
        unoMode: room.game === 'uno' ? room.unoMode : undefined,
        unoUnlimited: room.game === 'uno' ? room.unoUnlimited : undefined,
        ludoMode: room.game === 'ludo' ? room.ludoMode : undefined,
        refereePresent: room.spectators.some((p) => p.watchVia === 'referee' && p.connected),
      });
    }
    return out;
  }
}

module.exports = { RoomManager, MAX_PLAYERS, SEATS, genCode, ROOM_NAMES, POOL_GAMES };
