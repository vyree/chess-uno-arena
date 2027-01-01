'use strict';
/**
 * validate.js — single choke point for all inbound WebSocket messages.
 * Every message must pass through validateMessage() before routing.
 */

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Avatar + frame (Sensei, 2026-11-07): the hello may carry the player's
// chosen cosmetics. `undefined` = not sent (old client — the server
// keeps whatever is stored); null/'' = none; an unknown id is ignored
// (normalised to null, never an error, never a crash).
const { validAvatarId, validFrameId, validCardId: validProfileCardId, resolveAvatar } = require('./cosmetics');
const { validNameColorId, validTitleId, UNO_BACKS, LUDO_ACCENTS } = require('./skins');
// TD deploy item ids derive from the engine catalog so a new hero
// (healer_hero/assassin_hero, Sensei 2026-12-29) can never again be
// rejected live as 'item tidak dikenal' by a stale hardcoded list.
const TD_ITEM_IDS = Object.keys(require('./tower').BUILDINGS);
function validCosmetic(v, isValid) {
  if (v === undefined) return { ok: true, value: undefined };
  if (v === null || v === '') return { ok: true, value: null };
  if (typeof v !== 'string') return { ok: true, value: null };
  return { ok: true, value: isValid(v) ? v : null };
}

// Strict nickname rule (Sensei 2026-11-08, baku): max 8 karakter,
// huruf + angka + spasi saja (tanpa karakter spesial). Berlaku
// untuk semua nickname baru — hello tamu maupun ganti nama.
const NICKNAME_RE = /^[\p{L}\p{N} ]+$/u;
function validNickname(n) {
  if (typeof n !== 'string') return { ok: false, error: 'nickname harus teks' };
  const t = n.trim();
  if (t.length < 1) return { ok: false, error: 'isi nickname dulu ya' };
  if (t.length > 8) return { ok: false, error: 'nickname maksimal 8 karakter' };
  if (!NICKNAME_RE.test(t)) return { ok: false, error: 'nickname hanya boleh huruf, angka, dan spasi' };
  return { ok: true, value: escapeHtml(t) };
}

// Firebase ID token: optional at this layer (the server enforces its
// presence when auth is enabled). Format check only; crypto is game/auth.js.
function validIdToken(t) {
  if (t === undefined || t === null) return { ok: true, value: null };
  if (typeof t !== 'string' || t.length < 10 || t.length > 8192) {
    return { ok: false, error: 'token login tidak valid' };
  }
  return { ok: true, value: t };
}

// AI agent token (Sensei, P2, 2026-11-06): optional at this layer — the
// server compares it against AI_TOKEN. Format check only; the value is
// never logged. Absent = a normal human hello.
function validAiToken(t) {
  if (t === undefined || t === null) return { ok: true, value: null };
  if (typeof t !== 'string' || t.length < 8 || t.length > 512) {
    return { ok: false, error: 'token AI tidak valid' };
  }
  return { ok: true, value: t };
}

// Session id (profile sync, Tahap D): one random UUID per device,
// stored in the client's localStorage and sent on every hello so the
// server can tell a new device apart from a reconnect of the same
// device. NOT a credential — auth is still the verified Firebase
// token; an unknown or missing id simply opts out of single session.
function validSessionId(s) {
  if (s === undefined || s === null) return { ok: true, value: undefined };
  if (typeof s !== 'string' || s.length < 1 || s.length > 64) {
    return { ok: false, error: 'session tidak valid' };
  }
  return { ok: true, value: s };
}

function validCode(c) {
  if (typeof c !== 'string') return { ok: false, error: 'kode room harus teks' };
  const t = c.trim().toUpperCase();
  if (!/^[A-Z2-9]{6}$/.test(t)) return { ok: false, error: 'kode room harus 6 karakter' };
  return { ok: true, value: t };
}

// Tournament room title (Sensei 2026-11-21): 1-40 chars, free text
// (any printable characters — the title shows in the public
// tournament list, so it is HTML-escaped like chat text).
function validTournamentTitle(t) {
  if (typeof t !== 'string') return { ok: false, error: 'judul harus teks' };
  const s = t.trim().replace(/\s+/g, ' ');
  if (s.length < 1) return { ok: false, error: 'isi judul turnamen dulu ya' };
  if (s.length > 40) return { ok: false, error: 'judul maksimal 40 karakter' };
  return { ok: true, value: escapeHtml(s) };
}

function validSquare(s) {
  if (typeof s !== 'string' || !/^[a-h][1-8]$/.test(s)) {
    return { ok: false, error: 'format petak salah (contoh: e2)' };
  }
  return { ok: true, value: s };
}

function validPromo(p) {
  if (p === undefined || p === null) return { ok: true, value: undefined };
  if (typeof p !== 'string' || !['q', 'r', 'b', 'n'].includes(p.toLowerCase())) {
    return { ok: false, error: 'promosi harus q/r/b/n' };
  }
  return { ok: true, value: p.toLowerCase() };
}

function validCardId(id) {
  if (typeof id !== 'string' || !/^c\d+$/.test(id) || id.length > 12) {
    return { ok: false, error: 'id kartu tidak valid' };
  }
  return { ok: true, value: id };
}

// UNO mode (Misi 5): 'normal' | 'hard' | 'hell'. Legacy Misi 2 clients
// send `extreme: true`, which maps to 'hard'; anything else → 'normal'.
function validMode(d) {
  if (d && (d.mode === 'normal' || d.mode === 'hard' || d.mode === 'chaos' || d.mode === 'hell')) return d.mode;
  return d && d.extreme === true ? 'hard' : 'normal';
}

// Ludo Jahat (Sensei 2026-11-09, Part 4): only 'normal' or 'jahat' —
// anything else falls back to 'normal' (never trust the client).
function validLudoMode(d) {
  return d && d.mode === 'jahat' ? 'jahat' : 'normal';
}

function validColor(c) {
  if (c === undefined || c === null) return { ok: true, value: undefined };
  if (!['red', 'yellow', 'green', 'blue', 'purple'].includes(c)) {
    return { ok: false, error: 'warna tidak valid' };
  }
  return { ok: true, value: c };
}

// Truth or Truth payloads (Misi 3). The truth_* message validators
// below were registered in Fase 2, when the server started routing them.
const { TOTAL_QUESTION_CHOICES } = require('./truth');
// Turnamen v2 (Sensei 2026-11-25, Fase 1): slot options + registration
// durations + the id shape live in game/tournaments.js (single source
// of truth — the validator and the module must agree). No require
// cycle: tournaments.js never requires validate.js.
const { SLOT_OPTIONS, REGISTRATION_MINUTES, isTournamentId } = require('./tournaments');
const TRUTH_REACTIONS = ['lucu', 'nangis', 'lovely', 'marah'];
function validAskQuestion(q) {
  if (typeof q !== 'string') return { ok: false, error: 'pertanyaan harus teks' };
  const t = q.trim();
  if (t.length < 3 || t.length > 200) {
    return { ok: false, error: 'pertanyaan harus 3-200 karakter' };
  }
  return { ok: true, value: escapeHtml(t) };
}
function validAnswerText(a) {
  if (typeof a !== 'string') return { ok: false, error: 'jawaban harus teks' };
  const t = a.trim();
  if (t.length < 1 || t.length > 1000) {
    return { ok: false, error: 'jawaban harus 1-1000 karakter' };
  }
  return { ok: true, value: escapeHtml(t) };
}
function validReactionKind(k) {
  if (!TRUTH_REACTIONS.includes(k)) {
    return { ok: false, error: 'reaksi harus lucu/nangis/lovely/marah' };
  }
  return { ok: true, value: k };
}

// Voice chat (Sensei 2026-11-19, staging trial): WebRTC signaling.
// The server relays SDP/ICE without reading them — validators only
// bound the shape + size (an SDP is ~2-4KB typical; an ICE candidate
// ~0.5KB). The relay target is checked server-side (same room).
function validVoiceSdp(d, wantType) {
  if (typeof d.to !== 'string' || d.to.length < 1 || d.to.length > 64) {
    return { ok: false, error: 'tujuan tidak valid' };
  }
  const s = d.sdp;
  if (!s || typeof s !== 'object') return { ok: false, error: 'sdp tidak valid' };
  if (s.type !== wantType) return { ok: false, error: 'tipe sdp tidak valid' };
  if (typeof s.sdp !== 'string' || s.sdp.length < 1 || s.sdp.length > 16384) {
    return { ok: false, error: 'sdp terlalu besar' };
  }
  return { ok: true, data: { to: d.to, sdp: { type: s.type, sdp: s.sdp } } };
}

// One ICE candidate: the RTCIceCandidateInit shape, or null for
// end-of-candidates. Only the candidate string size is bounded.
function validIceCandidate(c) {
  if (c === null || c === undefined) return { ok: true, value: null };
  if (typeof c !== 'object') return { ok: false, error: 'kandidat tidak valid' };
  if (typeof c.candidate !== 'string' || c.candidate.length > 2048) {
    return { ok: false, error: 'kandidat tidak valid' };
  }
  return {
    ok: true,
    value: {
      candidate: c.candidate,
      sdpMid: typeof c.sdpMid === 'string' ? c.sdpMid : null,
      sdpMLineIndex: typeof c.sdpMLineIndex === 'number' ? c.sdpMLineIndex : null,
    },
  };
}

// Turnamen v2 (Sensei 2026-11-25, Fase 1): the six id-only messages
// share one validator — the id is server-generated, and RTDB path
// characters (. # $ [ ] /) are rejected so a forged id can never
// walk the RTDB tree.
function tournamentIdOnly(d) {
  if (!isTournamentId(d.tournamentId)) return { ok: false, error: 'id turnamen tidak valid' };
  return { ok: true, data: { tournamentId: d.tournamentId } };
}

// Validators per message type. Each returns {ok, data} or {ok:false, error}.
const VALIDATORS = {
  hello(d) {
    const n = validNickname(d.nickname);
    if (!n.ok) return n;
    const t = validIdToken(d.idToken);
    if (!t.ok) return t;
    const a = validAiToken(d.aiToken);
    if (!a.ok) return a;
    const av = validCosmetic(d.avatar, validAvatarId);
    const fr = validCosmetic(d.frame, validFrameId);
    const s = validSessionId(d.sessionId);
    if (!s.ok) return s;
    // No client seeding anymore (Sensei 2026-11-08): a new account
    // is never seeded from the client, so the validator drops the
    // field — an old client that still sends it is ignored.
    return { ok: true, data: { nickname: n.value, idToken: t.value, aiToken: a.value, avatar: av.value, frame: fr.value, sessionId: s.value } };
  },
  list_rooms() { return { ok: true, data: {} }; },
  // 2026-11-06 (Sensei, P2): leader invites Arona AI into the room.
  invite_arona() { return { ok: true, data: {} }; },
  // Settings "Test Ping": the server only answers pong; the client
  // measures the round trip of its own game connection.
  ping() { return { ok: true, data: {} }; },
  // 2026-11-06 (Sensei, Fase 1): batched client logs — shape-checked
  // here; volume is rate-limited in server.js (12 batches/min).
  client_log(d) {
    if (!Array.isArray(d.entries)) return { ok: false, error: 'entries harus array' };
    if (d.entries.length > 20) return { ok: false, error: 'entries maksimal 20' };
    for (const e of d.entries) {
      if (!e || typeof e.type !== 'string' || e.type.length === 0 || e.type.length > 32) {
        return { ok: false, error: 'entry log tidak valid' };
      }
      if (e.msg !== undefined && typeof e.msg !== 'string') {
        return { ok: false, error: 'msg log harus teks' };
      }
    }
    return {
      ok: true,
      data: {
        entries: d.entries.map((e) => ({
          type: e.type, msg: typeof e.msg === 'string' ? e.msg.slice(0, 300) : '',
        })),
      },
    };
  },
  join_room(d) {
    const c = validCode(d.code);
    if (!c.ok) return c;
    return { ok: true, data: { code: c.value } };
  },
  // 2026-11-06 (Sensei): Ngintip — watching lives on its own messages.
  watch_list() { return { ok: true, data: {} }; },
  spectate(d) {
    const c = validCode(d.code);
    if (!c.ok) return c;
    return { ok: true, data: { code: c.value } };
  },
  unspectate() { return { ok: true, data: {} }; },
  leave_room() { return { ok: true, data: {} }; },
  // Opsi B: Ready replaces the old 'decide' vote — one message for the
  // lobby and the decision phase (ready = main lagi / ikut main).
  ready(d) {
    if (typeof d.ready !== 'boolean') return { ok: false, error: 'ready harus boolean' };
    return { ok: true, data: { ready: d.ready } };
  },
  leader_takeover() { return { ok: true, data: {} }; },
  leader_takeover_response(d) {
    if (typeof d.accept !== 'boolean') return { ok: false, error: 'accept harus boolean' };
    return { ok: true, data: { accept: d.accept } };
  },
  leader_kick(d) {
    if (typeof d.playerId !== 'string' || d.playerId.length === 0 || d.playerId.length > 64) {
      return { ok: false, error: 'playerId tidak valid' };
    }
    return { ok: true, data: { playerId: d.playerId } };
  },
  set_uno_mode(d) {
    return {
      ok: true,
      data: { mode: validMode(d), unlimited: d.unlimited === true },
    };
  },
  // 2026-11-06 (Sensei, P3): bot fill toggle — leader-only, lobby-only.
  set_bot_fill(d) {
    if (typeof d.fill !== 'boolean') return { ok: false, error: 'fill harus boolean' };
    return { ok: true, data: { fill: d.fill } };
  },
  // 2026-11-06 (Sensei): lobby zone color — null = cancel (release your
  // color); otherwise one of the 4 Ludo zones.
  set_ludo_color(d) {
    if (d.color === null || d.color === undefined) return { ok: true, data: { color: null } };
    if (!['red', 'green', 'yellow', 'blue'].includes(d.color)) {
      return { ok: false, error: 'warna zona harus merah/hijau/kuning/biru' };
    }
    return { ok: true, data: { color: d.color } };
  },
  leave_game() { return { ok: true, data: {} }; },
  // Keluar Game + Menyerah (Sensei 2026-11-11): surrender takes no
  // payload; rejoin_game takes the room code of the game to re-enter.
  surrender() { return { ok: true, data: {} }; },
  rejoin_game(d) {
    const c = validCode(d.code);
    if (!c.ok) return c;
    return { ok: true, data: { code: c.value } };
  },
  rejoin(d) {
    if (typeof d.playerId !== 'string' || d.playerId.length > 64) {
      return { ok: false, error: 'playerId tidak valid' };
    }
    const c = validCode(d.code);
    if (!c.ok) return c;
    const t = validIdToken(d.idToken);
    if (!t.ok) return t;
    return { ok: true, data: { playerId: d.playerId, code: c.value, idToken: t.value } };
  },
  // Opsi B: start_game dihapus — dealer memulai game (lihat
  // dealerStartGame di server.js). Mode UNO diatur leader via
  // 'set_uno_mode' di lobby.
  create_chess_ai_room(d) {
    // VS AI chess (Misi 6): persona picks which "AI" costume the chess
    // bot wears — gemini | gpt | meta | claude.
    const { PERSONAS } = require('./chessbot');
    if (!PERSONAS[d.persona]) return { ok: false, error: 'persona AI tidak dikenal' };
    return { ok: true, data: { persona: d.persona } };
  },
  create_bot_room(d) {
    if (![2, 4, 6, 8].includes(d.size)) {
      return { ok: false, error: 'ukuran meja bot harus 2, 4, 6, atau 8 pemain' };
    }
    // 2026-11-21 (Sensei): unlimited WAJIB diteruskan — sebelumnya
    // field ini dibuang di sini sehingga game bot TIDAK PERNAH unlimited
    // walau centangnya nyala di klien (mirror set_uno_mode).
    return { ok: true, data: { size: d.size, mode: validMode(d), unlimited: d.unlimited === true } };
  },
  // Tournament (Sensei 2026-11-21): the host creates a referee room
  // with a title + game + that game's mode. EVERY field is forwarded
  // — validate.js rebuilds message data, and a dropped field silently
  // disables a feature (the 2026-11-21 unlimited bot-room bug:
  // create_bot_room dropped `unlimited`). The single `mode` field
  // means UNO mode for UNO, Ludo mode for Ludo, and is ignored for
  // chess/truth; truth carries its own settings instead.
  create_tournament_room(d) {
    const t = validTournamentTitle(d.title);
    if (!t.ok) return t;
    if (!['chess', 'uno', 'ludo', 'truth'].includes(d.game)) {
      return { ok: false, error: 'game tidak dikenal' };
    }
    const out = {
      title: t.value, game: d.game, mode: 'normal', unlimited: false,
      totalQuestions: null, explicitMode: false,
    };
    if (d.game === 'uno') {
      out.mode = validMode(d);
      out.unlimited = d.unlimited === true;
    } else if (d.game === 'ludo') {
      out.mode = validLudoMode(d);
    } else if (d.game === 'truth') {
      if (d.totalQuestions !== undefined && d.totalQuestions !== null) {
        if (!TOTAL_QUESTION_CHOICES.includes(d.totalQuestions)) {
          return { ok: false, error: 'batas pertanyaan tidak valid' };
        }
        out.totalQuestions = d.totalQuestions;
      }
      out.explicitMode = d.explicitMode === true;
    }
    return { ok: true, data: out };
  },
  list_tournament_rooms() { return { ok: true, data: {} }; },
  // Tournament (Sensei 2026-11-21): the referee re-enters their room
  // after leaving (the uid check lives in server.js — the validator
  // only bounds the code, like spectate).
  ref_join(d) {
    const c = validCode(d.code);
    if (!c.ok) return c;
    return { ok: true, data: { code: c.value } };
  },
  // Tournament (Sensei 2026-11-21): referee kick — mirrors
  // leader_kick's playerId validation.
  ref_kick(d) {
    if (typeof d.playerId !== 'string' || d.playerId.length === 0 || d.playerId.length > 64) {
      return { ok: false, error: 'playerId tidak valid' };
    }
    return { ok: true, data: { playerId: d.playerId } };
  },
  ref_destroy() { return { ok: true, data: {} }; },
  // Tournament pause (Sensei 2026-11-21, keputusan no. 1): no
  // payload — the server decides the 5-minute cap.
  ref_pause() { return { ok: true, data: {} }; },
  ref_resume() { return { ok: true, data: {} }; },
  // Turnamen v2 Fase 1 (Sensei 2026-11-25): pendaftaran + pencatatan.
  // EVERY field is forwarded — validate.js rebuilds message data, and
  // a dropped field silently disables a feature (the 2026-11-21
  // unlimited bot-room bug: create_bot_room dropped `unlimited`).
  create_tournament_v2(d) {
    const t = validTournamentTitle(d.title);
    if (!t.ok) return t;
    if (!['chess', 'uno', 'ludo', 'truth'].includes(d.game)) {
      return { ok: false, error: 'game tidak dikenal' };
    }
    // Fase 1 = Format C (satu game): kursi = batas yang mengikat.
    if (!SLOT_OPTIONS[d.game].includes(d.maxSlots)) {
      return { ok: false, error: 'jumlah slot tidak valid untuk game ini' };
    }
    let registrationMinutes = null;
    if (d.registrationMinutes !== null && d.registrationMinutes !== undefined) {
      if (!REGISTRATION_MINUTES.includes(d.registrationMinutes)) {
        return { ok: false, error: 'durasi pendaftaran tidak valid' };
      }
      registrationMinutes = d.registrationMinutes;
    }
    const out = {
      title: t.value, game: d.game, mode: 'normal', unlimited: false,
      totalQuestions: null, explicitMode: false,
      maxSlots: d.maxSlots, registrationMinutes,
    };
    if (d.game === 'uno') {
      out.mode = validMode(d);
      out.unlimited = d.unlimited === true;
    } else if (d.game === 'ludo') {
      out.mode = validLudoMode(d);
    } else if (d.game === 'truth') {
      if (d.totalQuestions !== undefined && d.totalQuestions !== null) {
        if (!TOTAL_QUESTION_CHOICES.includes(d.totalQuestions)) {
          return { ok: false, error: 'batas pertanyaan tidak valid' };
        }
        out.totalQuestions = d.totalQuestions;
      }
      out.explicitMode = d.explicitMode === true;
    }
    return { ok: true, data: out };
  },
  list_tournaments_v2() { return { ok: true, data: {} }; },
  list_tournament_archive() { return { ok: true, data: {} }; },
  get_tournament_v2: tournamentIdOnly,
  register_tournament: tournamentIdOnly,
  cancel_registration: tournamentIdOnly,
  close_tournament_registration: tournamentIdOnly,
  start_tournament_v2: tournamentIdOnly,
  cancel_tournament_v2: tournamentIdOnly,
  my_tournament_history() { return { ok: true, data: {} }; },
  chat(d) {
    if (typeof d.text !== 'string') return { ok: false, error: 'chat harus teks' };
    const t = d.text.trim();
    if (t.length < 1) return { ok: false, error: 'chat kosong' };
    if (t.length > 200) return { ok: false, error: 'chat maksimal 200 karakter' };
    return { ok: true, data: { text: escapeHtml(t) } };
  },
  chess_moves_for(d) {
    const s = validSquare(d.square);
    if (!s.ok) return s;
    return { ok: true, data: { square: s.value } };
  },
  chess_move(d) {
    const f = validSquare(d.from);
    if (!f.ok) return f;
    const t = validSquare(d.to);
    if (!t.ok) return t;
    const p = validPromo(d.promotion);
    if (!p.ok) return p;
    return { ok: true, data: { from: f.value, to: t.value, promotion: p.value } };
  },
  chess_resign() { return { ok: true, data: {} }; },
  uno_play(d) {
    const c = validCardId(d.cardId);
    if (!c.ok) return c;
    const w = validColor(d.wildColor);
    if (!w.ok) return w;
    return {
      ok: true,
      data: { cardId: c.value, saidUno: d.saidUno === true, wildColor: w.value },
    };
  },
  uno_draw() { return { ok: true, data: {} }; },
  uno_pass() { return { ok: true, data: {} }; },
  uno_new_round() { return { ok: true, data: {} }; },
  // Misi 10 window actions (BUGFIX 2026-10-27: these routes existed in
  // server.js but were missing here, so validateMessage rejected every
  // window action live with 'perintah tidak dikenal' before routing).
  uno_negate(d) {
    const c = validCardId(d.cardId);
    if (!c.ok) return c;
    return { ok: true, data: { cardId: c.value } };
  },
  uno_gift(d) {
    const c = validCardId(d.cardId);
    if (!c.ok) return c;
    return { ok: true, data: { cardId: c.value } };
  },
  uno_reset(d) {
    const c = validCardId(d.cardId);
    if (!c.ok) return c;
    return { ok: true, data: { cardId: c.value } };
  },
  chess_new_round() { return { ok: true, data: {} }; },
  // ---- Truth or Truth (Misi 3 Fase 2) ----
  create_truth_bot_room(d) {
    if (!Number.isInteger(d.size) || d.size < 2 || d.size > 8) {
      return { ok: false, error: 'ukuran meja bot Truth harus 2-8 pemain' };
    }
    return { ok: true, data: { size: d.size } };
  },
  truth_set_rules(d) {
    const data = {};
    if (d.totalQuestions !== undefined) {
      if (d.totalQuestions !== null && !TOTAL_QUESTION_CHOICES.includes(d.totalQuestions)) {
        return { ok: false, error: 'batas pertanyaan harus 8/10/12/16/20/24' };
      }
      data.totalQuestions = d.totalQuestions;
    }
    if (d.explicitMode !== undefined) data.explicitMode = d.explicitMode === true;
    return { ok: true, data };
  },
  truth_ask() { return { ok: true, data: {} }; },
  truth_ask_question(d) {
    const q = validAskQuestion(d.question);
    if (!q.ok) return q;
    return { ok: true, data: { question: q.value } };
  },
  truth_answer(d) {
    const a = validAnswerText(d.text);
    if (!a.ok) return a;
    return { ok: true, data: { text: a.value } };
  },
  truth_pass() { return { ok: true, data: {} }; },
  truth_react(d) {
    const k = validReactionKind(d.kind);
    if (!k.ok) return k;
    return { ok: true, data: { kind: k.value } };
  },
  truth_kurang_greget() { return { ok: true, data: {} }; },
  truth_next() { return { ok: true, data: {} }; },
  // ---- Fase 3 (2026-11-07): daily login + mission claims ----
  // The client sends no amounts: claim_daily carries nothing, and
  // claim_mission carries only a mission id from the fixed allowlist.
  // The date, streak, progress and reward are all decided server-side.
  claim_daily() { return { ok: true, data: {} }; },
  claim_mission(d) {
    const { MISSION_IDS } = require('./daily');
    if (typeof d.missionId !== 'string' || !MISSION_IDS.includes(d.missionId)) {
      return { ok: false, error: 'misi tidak dikenal' };
    }
    return { ok: true, data: { missionId: d.missionId } };
  },
  // ---- Fase 4 (2026-11-07): shop purchase ----
  // The client sends ONLY { kind, id } — never a price. Any extra
  // field (in particular a forged `price`) is dropped here, so the
  // server can only ever charge the manifest price (see game/shop.js).
  // Password-locked items (2026-12-17, Sensei — avatar Rin) also
  // carry the typed `password`; it is forwarded explicitly (shape
  // only — the value is verified server-side in game/shop.js and is
  // never logged or echoed back).
  buy_item(d) {
    if (d.kind !== 'avatar' && d.kind !== 'frame' && d.kind !== 'card') {
      return { ok: false, error: 'jenis item tidak dikenal' };
    }
    if (typeof d.id !== 'string' || d.id.length < 1 || d.id.length > 64) {
      return { ok: false, error: 'id item tidak valid' };
    }
    const data = { kind: d.kind, id: d.id };
    if (d.password !== undefined) {
      if (typeof d.password !== 'string' || d.password.length > 64) {
        return { ok: false, error: 'password tidak valid' };
      }
      data.password = d.password;
    }
    return { ok: true, data };
  },
  // ---- Fase 5 (2026-11-07): spin gratis 1x/hari + leaderboard ----
  // Both carry no data: the prize is drawn server-side from the
  // weighted table (game/spin.js) and the ranking is aggregated
  // server-side (game/leaderboard.js). Nothing from the client is
  // trusted for either.
  spin() { return { ok: true, data: {} }; },
  leaderboard() { return { ok: true, data: {} }; },
  // ---- Profile sync (Tahap A, 2026-11-07): set_profile ----
  // The client sends ONLY the fields that changed (all six optional);
  // a message with no field at all is rejected. Shape + allowlist
  // only: ownership (avatar/frame actually bought) and the "Arona"
  // nickname reservation are enforced in accounts.setProfile, which
  // sees the fresh account and the player's isAI flag.
  set_profile(d) {
    const out = {};
    if (d.nickname !== undefined) {
      const n = validNickname(d.nickname);
      if (!n.ok) return n;
      out.nickname = n.value;
    }
    if (d.avatar !== undefined) {
      // Existence only (Sensei 2026-11-08): an unreleased avatar the
      // account owns (gifted pre-debut) must pass validation —
      // ownership is enforced in accounts.applyProfile, and the
      // hello validator still uses validAvatarId (guests never wear
      // unreleased items; logged-in players get theirs from the
      // account when the hello sends none).
      if (typeof d.avatar !== 'string' || !resolveAvatar(d.avatar)) {
        return { ok: false, error: 'avatar tidak dikenal' };
      }
      out.avatar = d.avatar;
    }
    if (d.frame !== undefined) {
      if (d.frame !== null && d.frame !== ''
        && (typeof d.frame !== 'string' || !validFrameId(d.frame))) {
        return { ok: false, error: 'bingkai tidak dikenal' };
      }
      out.frame = d.frame === '' ? null : d.frame; // '' = take the frame off
    }
    if (d.card !== undefined) {
      if (d.card !== null && d.card !== ''
        && (typeof d.card !== 'string' || !validProfileCardId(d.card))) {
        return { ok: false, error: 'card tidak dikenal' };
      }
      out.card = d.card === '' ? null : d.card; // '' = back to default banner
    }
    if (d.bio !== undefined) {
      if (typeof d.bio !== 'string') return { ok: false, error: 'bio harus teks' };
      if (d.bio.length > 140) return { ok: false, error: 'bio maksimal 140 karakter' };
      out.bio = escapeHtml(d.bio.trim()); // empty = clear the bio
    }
    if (d.unoBack !== undefined) {
      if (typeof d.unoBack !== 'string' || !UNO_BACKS.some((x) => x.id === d.unoBack)) {
        return { ok: false, error: 'skin UNO tidak dikenal' };
      }
      out.unoBack = d.unoBack;
    }
    if (d.ludoAccent !== undefined) {
      if (typeof d.ludoAccent !== 'string' || !LUDO_ACCENTS.some((x) => x.id === d.ludoAccent)) {
        return { ok: false, error: 'aksen Ludo tidak dikenal' };
      }
      out.ludoAccent = d.ludoAccent;
    }
    if (Object.keys(out).length === 0) {
      return { ok: false, error: 'tidak ada perubahan profil yang dikirim' };
    }
    return { ok: true, data: out };
  },
  // ---- Fase 6 (2026-11-07): name color + title ----
  // The client sends allowlist ids ONLY (never a hex, never free
  // text). The validator checks the id is known; the route checks
  // the account actually unlocked it (level / achievements) before
  // anything is stored or broadcast.
  set_skins(d) {
    const out = {};
    if (d.nameColor !== undefined) {
      if (typeof d.nameColor !== 'string' || !validNameColorId(d.nameColor)) {
        return { ok: false, error: 'warna nama tidak dikenal' };
      }
      out.nameColor = d.nameColor;
    }
    if (d.title !== undefined) {
      if (d.title !== null && (typeof d.title !== 'string' || !validTitleId(d.title))) {
        return { ok: false, error: 'gelar tidak dikenal' };
      }
      out.title = d.title;
    }
    return { ok: true, data: out };
  },
  // ---- Inbox (2026-11-07, Sensei): developer broadcasts + gifts ----
  // 'inbox' refreshes the message list (no data). 'inbox_read' marks
  // listed ids as read (the server only stores ids that are real
  // messages — a forged id is ignored, see game/inbox.js).
  // 'claim_gift' carries only a message id; the gift, the expiry and
  // the already-claimed check are all decided server-side.
  inbox() { return { ok: true, data: {} }; },
  inbox_read(d) {
    if (!Array.isArray(d.msgIds)) return { ok: false, error: 'msgIds harus array' };
    if (d.msgIds.length > 50) return { ok: false, error: 'msgIds maksimal 50' };
    for (const id of d.msgIds) {
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
        return { ok: false, error: 'id pesan tidak valid' };
      }
    }
    return { ok: true, data: { msgIds: d.msgIds.slice() } };
  },
  claim_gift(d) {
    if (typeof d.msgId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(d.msgId)) {
      return { ok: false, error: 'id pesan tidak valid' };
    }
    return { ok: true, data: { msgId: d.msgId } };
  },
  // ---- Ludo Jahat (Fase 1) ----
  create_ludo_bot_room(d) { return { ok: true, data: { mode: validLudoMode(d) } }; },
  set_ludo_mode(d) { return { ok: true, data: { mode: validLudoMode(d) } }; },
  ludo_roll() { return { ok: true, data: {} }; },
  ludo_next() { return { ok: true, data: {} }; },
  ludo_reclaim() { return { ok: true, data: {} }; },
  ludo_move(d) {
    if (!Number.isInteger(d.token) || d.token < 0 || d.token > 3) {
      return { ok: false, error: 'token harus 0-3' };
    }
    return { ok: true, data: { token: d.token } };
  },
  // Ludo Jahat (Sensei 2026-11-09, Part 4): { pass: true } to decline
  // the attack, or { target: { player, token? } } — fire/ice target a
  // token, poison targets a seat (player only, no token).
  ludo_attack(d) {
    if (d.pass === true) return { ok: true, data: { pass: true } };
    const t = d.target;
    if (!t || typeof t !== 'object') return { ok: false, error: 'target tidak valid' };
    if (!Number.isInteger(t.player) || t.player < 0 || t.player > 3) {
      return { ok: false, error: 'target tidak valid' };
    }
    if (t.token !== undefined && (!Number.isInteger(t.token) || t.token < 0 || t.token > 3)) {
      return { ok: false, error: 'target tidak valid' };
    }
    return { ok: true, data: { target: { player: t.player, token: t.token } } };
  },
  // Capture choice (Sensei 2026-11-10, fix 2): the mover picks one
  // victim among the parked list — { target: { player, token } }.
  // The server re-validates against pendingCapture; this is shape
  // only. (Was missing until 2026-11-10: the server case existed but
  // validateMessage rejected the command as unknown, so a parked
  // capture could never be answered from the client.)
  ludo_capture_choose(d) {
    const t = d.target;
    if (!t || typeof t !== 'object') return { ok: false, error: 'Korban tidak valid' };
    if (!Number.isInteger(t.player) || t.player < 0 || t.player > 3) {
      return { ok: false, error: 'Korban tidak valid' };
    }
    if (!Number.isInteger(t.token) || t.token < 0 || t.token > 3) {
      return { ok: false, error: 'Korban tidak valid' };
    }
    return { ok: true, data: { target: { player: t.player, token: t.token } } };
  },
  // ---- Ludo cards (Sensei 2026-11-10, Part 4) ----
  // Shape + allowlist only; every handler re-validates the payload
  // against server state (turn, pending draw/reveal/defense, hand).
  ludo_card_draw() { return { ok: true, data: {} }; },
  ludo_card_save() { return { ok: true, data: {} }; },
  ludo_card_return() { return { ok: true, data: {} }; },
  ludo_card_use(d) {
    if (typeof d.card !== 'string' || !['booster-x2', 'shield'].includes(d.card)) {
      return { ok: false, error: 'kartu itu tidak bisa langsung dipakai' };
    }
    return { ok: true, data: { card: d.card } };
  },
  ludo_card_discard(d) {
    const { CARD_IDS } = require('./cards');
    if (typeof d.card !== 'string' || !CARD_IDS.includes(d.card)) {
      return { ok: false, error: 'kartu tidak dikenal' };
    }
    return { ok: true, data: { card: d.card } };
  },
  ludo_card_defense(d) {
    const { CARD_IDS } = require('./cards');
    if (d.use !== null && (typeof d.use !== 'string' || !CARD_IDS.includes(d.use))) {
      return { ok: false, error: 'jawaban bertahan tidak valid' };
    }
    return { ok: true, data: { use: d.use === undefined ? null : d.use } };
  },
  // UNO table emotes (Sensei, 2026-11-04): animated reactions shown on the
  // sender's seat chip, visible to all players. Allowlist only — no URLs.
  uno_emote(d) {
    if (typeof d.emote !== 'string') return { ok: false, error: 'emote harus teks' };
    if (!EMOTE_IDS.includes(d.emote)) return { ok: false, error: 'emote tidak dikenal' };
    return { ok: true, data: { emote: d.emote } };
  },
  ludo_emote(d) {
    if (typeof d.emote !== 'string') return { ok: false, error: 'emote harus teks' };
    if (!EMOTE_IDS.includes(d.emote)) return { ok: false, error: 'emote tidak dikenal' };
    return { ok: true, data: { emote: d.emote } };
  },
  // ---- Rocket & Black Holes (Sensei 2026-12-27) ----
  // Same shapes as Ludo: the bot room takes no payload (no mode), the
  // roll / reclaim take none either (the server owns the die), and the
  // emote is allowlist-only. Rocket is deliberately NOT added to the
  // tournament game lists above — it never enters tournaments.
  create_rocket_bot_room(d) {
    // Solo table size 2-8 (default 4, the classic table); the human
    // plus (size - 1) bots. Every field forwarded explicitly.
    if (d.size === undefined || d.size === null) return { ok: true, data: { size: 4 } };
    if (!Number.isInteger(d.size) || d.size < 2 || d.size > 8) {
      return { ok: false, error: 'ukuran meja bot Rocket harus 2-8 pemain' };
    }
    return { ok: true, data: { size: d.size } };
  },
  // Host-chosen Rocket table cap 2-8 in the lobby (bot fill target).
  set_rocket_size(d) {
    if (!Number.isInteger(d.size) || d.size < 2 || d.size > 8) {
      return { ok: false, error: 'kapasitas Rocket harus 2-8 pemain' };
    }
    return { ok: true, data: { size: d.size } };
  },
  rocket_roll() { return { ok: true, data: {} }; },
  // Next-button ack: no payload, the server decides if it counts.
  rocket_next() { return { ok: true, data: {} }; },
  rocket_reclaim() { return { ok: true, data: {} }; },
  rocket_emote(d) {
    if (typeof d.emote !== 'string') return { ok: false, error: 'emote harus teks' };
    if (!EMOTE_IDS.includes(d.emote)) return { ok: false, error: 'emote tidak dikenal' };
    return { ok: true, data: { emote: d.emote } };
  },
  // ---- Tower Defense co-op (Sensei 2026-12-28) ----
  // Role/item ids are allowlists; cell coords are bounded integers.
  // The engine re-validates role ownership + zone + gold server-side.
  create_tower_bot_room(d) {
    const role = d.role === undefined ? 'dps' : d.role;
    if (!['dps', 'defense', 'builder', 'nuker'].includes(role)) return { ok: false, error: 'role tidak dikenal' };
    return { ok: true, data: { role } };
  },
  td_pick_role(d) {
    if (!['dps', 'defense', 'builder', 'nuker'].includes(d.role)) return { ok: false, error: 'role tidak dikenal' };
    return { ok: true, data: { role: d.role } };
  },
  td_deploy(d) {
    if (!TD_ITEM_IDS.includes(d.item)) return { ok: false, error: 'item tidak dikenal' };
    if (!Number.isInteger(d.x) || d.x < 0 || d.x > 6) return { ok: false, error: 'x tidak valid' };
    if (!Number.isInteger(d.y) || d.y < 0 || d.y > 13) return { ok: false, error: 'y tidak valid' };
    return { ok: true, data: { item: d.item, x: d.x, y: d.y } };
  },
  td_upgrade(d) {
    if (!Number.isInteger(d.id) || d.id < 1) return { ok: false, error: 'id tidak valid' };
    return { ok: true, data: { id: d.id } };
  },
  td_sell(d) {
    if (!Number.isInteger(d.id) || d.id < 1) return { ok: false, error: 'id tidak valid' };
    return { ok: true, data: { id: d.id } };
  },
  td_skill() { return { ok: true, data: {} }; },
  td_ready_wave() { return { ok: true, data: {} }; },
  // Move hero (Sensei 2026-12-29): handler existed in server.js but
  // this validator was missing, so validateMessage rejected every
  // td_move live with 'perintah tidak dikenal: td_move' before
  // routing. Engine re-validates ownership/zone/phase server-side.
  td_move(d) {
    if (!Number.isInteger(d.id) || d.id < 1) return { ok: false, error: 'id tidak valid' };
    if (!Number.isInteger(d.x) || d.x < 0 || d.x > 6) return { ok: false, error: 'x tidak valid' };
    if (!Number.isInteger(d.y) || d.y < 0 || d.y > 13) return { ok: false, error: 'y tidak valid' };
    return { ok: true, data: { id: d.id, x: d.x, y: d.y } };
  },
  // Voice chat (Sensei 2026-11-19, staging trial): the room comes
  // from the player's own session, never from the client payload.
  voice_join(d) {
    return { ok: true, data: {} };
  },
  voice_leave(d) {
    return { ok: true, data: {} };
  },
  voice_state(d) {
    if (typeof d.muted !== 'boolean') return { ok: false, error: 'muted harus boolean' };
    return { ok: true, data: { muted: d.muted } };
  },
  voice_offer(d) {
    return validVoiceSdp(d, 'offer');
  },
  voice_answer(d) {
    return validVoiceSdp(d, 'answer');
  },
  // ICE trickle is batched by the client (one message per ~100ms tick
  // across all peers) so it can never trip the 20 msg/s limit.
  voice_ice(d) {
    if (!Array.isArray(d.items)) return { ok: false, error: 'items harus array' };
    if (d.items.length < 1 || d.items.length > 20) return { ok: false, error: 'items 1-20' };
    const items = [];
    for (const it of d.items) {
      if (!it || typeof it !== 'object') return { ok: false, error: 'item tidak valid' };
      if (typeof it.to !== 'string' || it.to.length < 1 || it.to.length > 64) {
        return { ok: false, error: 'tujuan tidak valid' };
      }
      const c = validIceCandidate(it.candidate);
      if (!c.ok) return c;
      items.push({ to: it.to, candidate: c.value });
    }
    return { ok: true, data: { items } };
  },
};

// UNO table emote allowlist (Sensei, 2026-11-04). Client manifest in
// public/app.js (UNO_EMOTES) mirrors this list; server rejects the rest.
const UNO_EMOTE_IDS = ['cry', 'like', 'dizzy', 'makan', 'balik', 'ketawa',
  'gembira', 'ngantuk', 'sedih', 'semangat', 'nyemil', 'kaget', 'berbinar',
  'kedip', 'malu', 'peach', 'genit', 'keren', 'senang', 'tidur', 'ngakak',
  'tunjuk', 'pening', 'merajuk'];
// Arona-exclusive stickers (Sensei, 2026-11-06): Sigstick pack
// "Blue Archive - Arona" (15 stickers, assets/stickers/arona/).
// Client manifest in public/app.js (ARONA_STICKERS) mirrors the ids;
// the server rejects them from anyone but the AI (server.js emote
// cases). The validator allowlist below includes them so Arona's
// stickers pass validation.
const ARONA_STICKER_IDS = ['arona-1', 'arona-2', 'arona-3', 'arona-4',
  'arona-5', 'arona-6', 'arona-7', 'arona-8', 'arona-9', 'arona-10',
  'arona-11', 'arona-12', 'arona-13', 'arona-14', 'arona-15'];
const EMOTE_IDS = [...UNO_EMOTE_IDS, ...ARONA_STICKER_IDS];

function validateMessage(raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'pesan bukan JSON valid' };
  }
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
    return { ok: false, error: 'format pesan salah' };
  }
  const v = VALIDATORS[msg.type];
  if (!v) return { ok: false, error: `perintah tidak dikenal: ${msg.type}` };
  const r = v(msg.data || {});
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, type: msg.type, data: r.data };
}

module.exports = { validateMessage, escapeHtml, validNickname,
  validAskQuestion, validAnswerText, validReactionKind, TRUTH_REACTIONS,
  UNO_EMOTE_IDS, ARONA_STICKER_IDS };
