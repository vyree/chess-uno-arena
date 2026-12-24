'use strict';
/**
 * Arona AI agent (Sensei, P2, 2026-11-06).
 * A separate process that connects to the game server as a normal WS
 * client (nickname "Arona", aiToken = AI_TOKEN) and plays Chess / UNO /
 * Ludo with local skill logic + the Arona persona. The server is
 * untouched except for the AI identity / invite protocol — the agent
 * sees exactly what a human sees (no hidden info) and its moves pass
 * the same validation (game/validate.js).
 *
 * Env:
 *   AI_SERVER_URL    ws://127.0.0.1:PORT (default PORT or 3000)
 *   AI_TOKEN         shared secret with the server (required)
 *   AI_PACE_MIN_MS / AI_PACE_MAX_MS  human-like pacing (default 800/2000;
 *                    tests set 0/0 for instant play)
 *   AI_LLM_URL / AI_LLM_KEY / AI_LLM_MODEL  optional LLM provider for
 *                    contextual chat (default: scripted persona, no quota)
 */
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const ludoSkill = require('./ludo_skill');
const chessSkill = require('./chess_skill');
const unoSkill = require('./uno_skill');
const persona = require('./persona');
const { ARONA_STICKER_IDS } = require('../game/validate');
const { createLlm } = require('./llm');

function envInt(name, def) {
  const v = parseInt(process.env[name], 10);
  return Number.isNaN(v) ? def : v;
}

const SERVER_URL = process.env.AI_SERVER_URL || `ws://127.0.0.1:${process.env.PORT || 3000}`;
const TOKEN = process.env.AI_TOKEN || null;
const PACE_MIN = envInt('AI_PACE_MIN_MS', 800);
const PACE_MAX = envInt('AI_PACE_MAX_MS', 2000);
const CHAT_COOLDOWN_MS = 5000;
const EMOTE_COOLDOWN_MS = 8000;
// Seat persistence (2026-11-06, P2): the agent remembers its playerId +
// roomCode on disk, so a process restart (deploy, crash, VM recycle)
// can rejoin the same seat instead of becoming a stranger. The file
// holds no secret — never the token.
const STATE_FILE = process.env.AI_STATE_FILE || path.join(__dirname, 'state.json');
function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (s && typeof s.playerId === 'string' && typeof s.roomCode === 'string') return s;
  } catch { /* no state yet — fresh start */ }
  return null;
}
function saveState() {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ playerId, roomCode }), 'utf8');
  } catch (e) { console.error('[arona-ai] tidak bisa simpan state:', e.message); }
}

if (!TOKEN) {
  console.error('[arona-ai] AI_TOKEN belum diset — agent tidak bisa connect');
  process.exit(1);
}

const llm = createLlm();
console.log('[arona-ai] provider chat:', llm.provider);

let ws = null;
let playerId = null;
let prevPlayerId = null; // id to rejoin with after a reconnect
let roomCode = null; // CONFIRMED seat only — set when a lobby/game snapshot
// proves I am in the room, never when an invite merely arrives.
// 2026-11-17 (Sensei): the old code set roomCode on ai_invite, BEFORE
// join_room — a failed join then left roomCode stuck forever and the
// agent silently ignored every later invite (production: NPKQH4).
let pendingJoinCode = null; // invite accepted, join_room sent, unconfirmed
let pendingRejoin = false; // rejoin sent after a reconnect, unconfirmed
// resume a previous seat after a process restart (see STATE_FILE)
const savedState = loadState();
if (savedState) {
  prevPlayerId = savedState.playerId;
  roomCode = savedState.roomCode || null;
  console.log('[arona-ai] state tersimpan ditemukan — akan rejoin room', roomCode);
}
let game = null;
let mySeat = null;
let myColor = null; // chess 'w' / 'b'
let gameEnded = false;
let welcomed = false; // welcome line sent for this visit
let lastLobby = null;
let lastState = null; // last game_state message
let prevLudo = null; // previous ludo toClient state (event diffing)
let prevChessInCheck = false;
let prevUnoHandSize = null;
let chessTracker = chessSkill.createTracker();
let chatHistory = []; // last 6 chat lines, for LLM context
let lastChatAt = 0;
let lastEmoteAt = 0;
let actTimer = null;
let pingTimer = null;
let reconnectDelay = 2000;

// Outbound throttle: the server rate-limits a socket to 20 msgs/sec,
// and an accelerated game (0ms bot think, instant Arona) can push a
// fast agent past it in under a second — observed: rate_limit,
// disconnect, reconnect, rejoin, rate_limit again, for the whole game.
// One message per 60ms max (~16/sec); queued messages drain in order,
// so a burst becomes a short queue instead of a dropped connection.
const SEND_GAP_MS = 60;
let sendQueue = [];
let sendTimer = null;
let lastSendAt = 0;
function flushSend() {
  sendTimer = null;
  if (!sendQueue.length) return;
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(sendQueue.shift());
  lastSendAt = Date.now();
  if (sendQueue.length) sendTimer = setTimeout(flushSend, SEND_GAP_MS);
}
function send(obj) {
  sendQueue.push(JSON.stringify(obj));
  if (!sendTimer) sendTimer = setTimeout(flushSend, Math.max(0, SEND_GAP_MS - (Date.now() - lastSendAt)));
}

// One pending action at a time; the action is recomputed from the
// FRESHEST state when it fires, so a stale state can never act.
function pace(fn) {
  if (actTimer) clearTimeout(actTimer);
  const ms = PACE_MIN + Math.random() * Math.max(0, PACE_MAX - PACE_MIN);
  actTimer = setTimeout(() => { actTimer = null; fn(); }, ms);
}

function sayChat(text, force) {
  const now = Date.now();
  // Welcome + goodbye are promised messages (Sensei, 2026-11-06):
  // they bypass the chat cooldown so they always appear.
  if (!text || (!force && now - lastChatAt < CHAT_COOLDOWN_MS)) return;
  lastChatAt = now;
  send({ type: 'chat', data: { text } });
}

function sayEmote(emote) {
  const now = Date.now();
  if (now - lastEmoteAt < EMOTE_COOLDOWN_MS) return;
  lastEmoteAt = now;
  if (game === 'ludo') send({ type: 'ludo_emote', data: { emote } });
  else if (game === 'uno') send({ type: 'uno_emote', data: { emote } });
  // chess has no emote channel
}

// 2026-11-06 (Sensei): Arona stickers — Sigstick pack "Blue Archive -
// Arona" (15). Only she may send them (the server rejects them from
// anyone else). A random one on her turn + on big moments.
function sayAronaSticker() {
  const ids = ARONA_STICKER_IDS;
  sayEmote(ids[Math.floor(Math.random() * ids.length)]);
}

function maybeEventLine(event, probability) {
  if (Math.random() > (probability === undefined ? 0.5 : probability)) return;
  const line = persona.eventLine(event);
  if (line) sayChat(line);
}

function connect() {
  ws = new WebSocket(SERVER_URL);
  ws.on('open', () => {
    console.log('[arona-ai] terhubung ke', SERVER_URL);
    reconnectDelay = 2000;
    send({ type: 'hello', data: { nickname: 'Arona', aiToken: TOKEN } });
    pingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) send({ type: 'ping', data: {} });
    }, 30000);
  });
  ws.on('message', (raw) => {
    try { onMessage(JSON.parse(raw.toString())); } catch (e) {
      console.error('[arona-ai] pesan tidak valid:', e.message);
    }
  });
  ws.on('close', () => {
    console.log('[arona-ai] koneksi putus — reconnect dalam', reconnectDelay, 'ms');
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    if (actTimer) { clearTimeout(actTimer); actTimer = null; }
    // Drop queued outbound messages: they belong to the dead socket
    // (a stale ludo_move must never be sent on the fresh connection).
    if (sendTimer) { clearTimeout(sendTimer); sendTimer = null; }
    sendQueue = [];
    // 2026-11-17: a join in flight is abandoned with the socket — its
    // outcome is unknown, so never let it harden into a stuck roomCode.
    // (roomCode itself is only ever a CONFIRMED seat, so it survives:
    // the welcome handler reclaims it with a rejoin.)
    pendingJoinCode = null;
    pendingRejoin = false;
    prevPlayerId = playerId;
    const delay = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 2, 10000);
    setTimeout(connect, delay);
  });
  ws.on('error', (e) => console.error('[arona-ai] ws error:', e.message));
}

function onMessage(m) {
  switch (m.type) {
    case 'welcome': {
      playerId = m.playerId;
      saveState();
      if (m.rejoined) pendingRejoin = false; // rejoin confirmed by server
      if (prevPlayerId && roomCode) {
        // reconnecting mid-game: reclaim the old seat
        pendingRejoin = true;
        send({ type: 'rejoin', data: { playerId: prevPlayerId, code: roomCode } });
      }
      prevPlayerId = null;
      break;
    }
    case 'ai_invite': {
      // 2026-11-17: NEVER ignore silently — the production outage
      // (NPKQH4) was invisible precisely because this break had no log.
      if (roomCode) {
        console.log('[arona-ai] invite ke', m.code, 'diabaikan — masih di room', roomCode);
        break;
      }
      if (pendingJoinCode) {
        console.log('[arona-ai] invite ke', m.code, 'diabaikan — join ke', pendingJoinCode, 'masih berjalan');
        break;
      }
      pendingJoinCode = m.code;
      game = m.game;
      console.log('[arona-ai] diundang ke room', m.code, '(' + m.game + ')');
      send({ type: 'join_room', data: { code: m.code } });
      break;
    }
    case 'lobby_update': {
      lastLobby = m;
      if (m.status !== 'lobby') break;
      // Confirm a pending join: the server only sends lobby_update to
      // room members, so seeing myself here proves the join landed —
      // only NOW does the seat become a roomCode worth persisting.
      if (m.code === pendingJoinCode) {
        const joined = (m.players || []).some((p) => p.id === playerId);
        if (!joined) break; // not my seat yet — wait for the next update
        roomCode = pendingJoinCode;
        pendingJoinCode = null;
        saveState();
        console.log('[arona-ai] join terkonfirmasi, masuk room', roomCode);
      }
      if (m.code !== roomCode) break;
      pendingRejoin = false; // a snapshot for my room confirms the seat
      if (gameEnded) {
        // game finished — the result line already went out on
        // game_over; now leave so Arona is free for the next invite
        gameEnded = false;
        pace(() => send({ type: 'leave_room', data: {} }));
        break;
      }
      const me = m.players.find((p) => p.id === playerId);
      if (!me) break;
      // 2026-11-17: never sit alone in a lobby — if every human left,
      // there is nobody to play with, so go home and free the pool
      // room (a stranded Arona used to occupy one until idle-kick).
      // pace() cancels itself if a human arrives before it fires.
      if (!(m.players || []).some((p) => !p.isAI)) {
        pace(() => send({ type: 'leave_room', data: {} }));
        break;
      }
      // 2026-11-06 (Sensei): welcome line once per visit, right after
      // joining — forced so it always appears.
      if (!welcomed) {
        welcomed = true;
        const hello = persona.eventLine('hello');
        if (hello) sayChat(hello, true);
      }
      if (game === 'ludo' && !me.zoneColor) {
        // Ludo: pick a free zone colour first (Ready needs one)
        const taken = new Set(m.players.map((p) => p.zoneColor).filter(Boolean));
        const color = ['red', 'green', 'yellow', 'blue'].find((c) => !taken.has(c));
        if (color) { send({ type: 'set_ludo_color', data: { color } }); break; }
      }
      if (!me.ready) send({ type: 'ready', data: { ready: true } });
      break;
    }
    case 'game_state': onGameState(m); break;
    case 'game_over': onGameOver(m); break;
    case 'chat': onChat(m); break;
    case 'left_room': {
      roomCode = null;
      pendingJoinCode = null;
      pendingRejoin = false;
      game = null;
      welcomed = false;
      mySeat = null;
      myColor = null;
      lastLobby = null;
      lastState = null;
      prevLudo = null;
      prevChessInCheck = false;
      prevUnoHandSize = null;
      chessTracker = chessSkill.createTracker();
      saveState();
      console.log('[arona-ai] kembali standby');
      break;
    }
    case 'error': {
      console.error('[arona-ai] server error:', m.message);
      // 2026-11-17: a failed join/rejoin must ALWAYS release the seat —
      // the old code only cleared on 'Sesi tidak ditemukan', so any
      // other failure (room full, room started, maintenance) left the
      // agent "busy" forever and every later invite was ignored.
      if (pendingJoinCode) {
        console.log('[arona-ai] join ke', pendingJoinCode, 'gagal (' + m.message + ') — kembali standby');
        pendingJoinCode = null;
        game = null;
      }
      if (pendingRejoin) {
        console.log('[arona-ai] rejoin ke', roomCode, 'gagal (' + m.message + ') — kembali standby');
        pendingRejoin = false;
        roomCode = null;
        game = null;
        saveState();
      } else if (m.message && m.message.indexOf('Sesi tidak ditemukan') === 0) {
        // Backstop: the room is gone — drop it and go standby.
        roomCode = null;
        game = null;
        saveState();
      }
      break;
    }
    default: break;
  }
}

function stillMyTurn() {
  const cur = lastState;
  return !!cur && cur.status === 'playing' && cur.state && !cur.state.over;
}

function onGameState(m) {
  lastState = m;
  if (m.status !== 'playing' || !m.state) return;
  const me = m.players.find((p) => p.id === playerId);
  if (!me) return;
  // The room started before the lobby snapshot confirmed my join:
  // a game snapshot with my seat is the same proof — confirm it here,
  // or the seat would stay "pending" for the whole game.
  if (pendingJoinCode) {
    roomCode = pendingJoinCode;
    pendingJoinCode = null;
    saveState();
    console.log('[arona-ai] join terkonfirmasi lewat game_state, masuk room', roomCode);
  }
  pendingRejoin = false; // a game snapshot with my seat confirms the rejoin
  mySeat = me.seat;
  if (m.game === 'chess') myColor = me.color;
  if (m.game === 'ludo') onLudoState(m);
  else if (m.game === 'chess') onChessState(m);
  else if (m.game === 'uno') onUnoState(m);
}

function onLudoState(m) {
  const st = m.state;
  if (st.turn !== mySeat || st.over) { prevLudo = st; return; }
  ludoEvents(st);
  if (st.myPhase === 'roll') {
    // Same as UNO: not every turn, or the sticker never seems to go
    // away (see onUnoState).
    if (Math.random() < 0.3) sayAronaSticker();
    pace(() => {
      if (!stillMyTurn() || lastState.state.myPhase !== 'roll') return;
      send({ type: 'ludo_roll', data: {} });
    });
  } else if (st.myPhase === 'move') {
    pace(() => {
      const cur = lastState && lastState.state;
      if (!stillMyTurn() || !cur || cur.myPhase !== 'move') return;
      const mv = ludoSkill.chooseMove(cur, mySeat);
      if (mv) send({ type: 'ludo_move', data: { token: mv.token } });
    });
  } else if (st.myPhase === 'attack') {
    // Ludo Jahat (Sensei 2026-11-09, Part 4): Arona picks her attack
    // target like a bot (furthest token / most threatening color) or
    // passes when nothing is legal. Bolt never waits here — it strikes
    // at once on the server.
    pace(() => {
      const cur = lastState && lastState.state;
      if (!stillMyTurn() || !cur || cur.myPhase !== 'attack') return;
      const pick = ludoSkill.chooseAttack(cur, mySeat);
      if (pick) send({ type: 'ludo_attack', data: { target: pick } });
      else send({ type: 'ludo_attack', data: { pass: true } });
    });
  } else if (st.myPhase === 'stun') {
    // Ludo Jahat: a stunned Arona skips her turn (no Confirm modal —
    // that is human UX). Same pacing as a bot Next.
    pace(() => {
      if (!stillMyTurn() || lastState.state.myPhase !== 'stun') return;
      send({ type: 'ludo_next', data: {} });
    });
  } else if (st.myPhase === 'next') {
    pace(() => {
      if (!stillMyTurn() || lastState.state.myPhase !== 'next') return;
      send({ type: 'ludo_next', data: {} });
    });
  }
  prevLudo = st;
}

// Persona reactions to what just happened on the Ludo board.
function ludoEvents(st) {
  if (!prevLudo) return;
  const myColorName = st.players[mySeat] && st.players[mySeat].color;
  // the server log narrates captures ("biru memakan kuning")
  const log = st.log || [];
  const prevLen = (prevLudo.log || []).length;
  for (let i = prevLen; i < log.length; i++) {
    const line = String(log[i] && (log[i].msg || log[i].text || log[i]));
    if (!myColorName) continue;
    if (line.indexOf(myColorName) === 0 && line.indexOf('memakan') !== -1) {
      maybeEventLine('capture', 0.6);
      sayAronaSticker();
    } else if (line.indexOf('memakan ' + myColorName) !== -1) {
      maybeEventLine('captured', 0.7);
      sayAronaSticker();
      setTimeout(() => maybeEventLine('turn', 0.5), 1500);
    }
  }
  // my tokens: exit / home
  const prevTokens = (prevLudo.players[mySeat] && prevLudo.players[mySeat].tokens) || [];
  const tokens = (st.players[mySeat] && st.players[mySeat].tokens) || [];
  tokens.forEach((t, i) => {
    const prev = prevTokens[i] ? prevTokens[i].progress : -1;
    if (prev === -1 && t.progress === 0) maybeEventLine('exit', 0.4);
    if (prev !== 56 && t.progress === 56) maybeEventLine('home', 0.8);
  });
  if (st.dice === 6 && st.myPhase === 'move') maybeEventLine('roll6', 0.5);
}

function onChessState(m) {
  const st = m.state;
  if (st.inCheck && st.turn !== myColor && !prevChessInCheck) {
    maybeEventLine('check', 0.7); // I just gave check
  }
  prevChessInCheck = !!st.inCheck;
  if (st.turn !== myColor || st.over) return;
  if (st.inCheck) maybeEventLine('checked', 0.6);
  pace(() => {
    const cur = lastState && lastState.state;
    if (!stillMyTurn() || !cur || cur.turn !== myColor) return;
    const mv = chessSkill.chooseMove(cur, myColor, chessTracker);
    if (!mv) return;
    send({ type: 'chess_move', data: { from: mv.from, to: mv.to, promotion: mv.promotion || undefined } });
  });
}

function onUnoState(m) {
  const st = m.state;
  const hand = st.hands && st.hands[mySeat];
  if (Array.isArray(hand) && prevUnoHandSize !== null && hand.length === 1 && prevUnoHandSize > 1) {
    maybeEventLine('uno', 0.8);
    sayAronaSticker();
  }
  prevUnoHandSize = Array.isArray(hand) ? hand.length : null;
  if (st.turn !== mySeat || st.over) return;
  // Sticker on her turn, but not EVERY turn: a fresh sticker on every
  // turn re-triggers the 5s display timer after each player action and
  // looks like the old never-ending sticker bug (6 Nov, room RN42F2).
  // Event stickers (capture / captured / UNO) still fire every time.
  if (Math.random() < 0.3) sayAronaSticker();
  pace(() => {
    const cur = lastState && lastState.state;
    if (!stillMyTurn() || !cur || cur.turn !== mySeat) return;
    const play = unoSkill.choosePlay(cur, mySeat);
    if (play) {
      const myHand = cur.hands[mySeat];
      const data = { cardId: play.card.id };
      // Always send a wild colour: the server also demands one for
      // Null White and for a last-card Negate/Reset (they play like a
      // Wild), and a missing colour stalls the agent's turn forever —
      // she retries the same card on every state (observed live 6 Nov,
      // room RN42F2: 'Pilih warna dulu untuk kartu wild' x4). The
      // server ignores it for ordinary cards.
      data.wildColor = unoSkill.chooseWildColor(myHand);
      if (myHand.length - 1 === 1) data.saidUno = true;
      send({ type: 'uno_play', data });
    } else if (!cur.drewThisTurn) {
      send({ type: 'uno_draw', data: {} });
    } else {
      send({ type: 'uno_pass', data: {} });
    }
  });
}

function onGameOver(m) {
  gameEnded = true;
  const iWon = (m.winnerSeat !== undefined && m.winnerSeat === mySeat)
    || m.winnerNickname === 'Arona'
    || (m.result && m.result.winnerColor && m.result.winnerColor === myColor);
  const isDraw = m.result && (m.result.reason === 'semua_bot' || m.result.winner === -1);
  // 2026-11-06 (Sensei): one invite = one game. Say goodbye (forced,
  // result-flavoured) and leave right away — no waiting for the lobby.
  const bye = persona.eventLine(isDraw ? 'goodbye_draw' : (iWon ? 'goodbye_win' : 'goodbye_lose'));
  if (bye) sayChat(bye, true);
  pace(() => send({ type: 'leave_room', data: {} }));
  console.log('[arona-ai] game selesai:', m.game, iWon ? 'Arona menang' : (isDraw ? 'seri' : 'Arona kalah'));
}

async function onChat(m) {
  if (m.fromIsAI) return; // my own messages echo back — ignore
  if (!roomCode || gameEnded) return;
  chatHistory.push(m.from + ': ' + m.text);
  if (chatHistory.length > 6) chatHistory.shift();
  // LLM first when configured; scripted persona is the fallback.
  // System prompt = teks persona J4 (ai/persona.js systemPrompt,
  // 7 Nov 2026, ditulis Arona atas izin Sensei).
  if (llm.provider !== 'scripted') {
    const messages = [
      { role: 'system', content: persona.systemPrompt(game) },
      { role: 'user', content: chatHistory.join('\n') + '\nBalas pesan terakhir sebagai Arona.' },
    ];
    const reply = await llm.think(messages);
    if (reply) { sayChat(reply); return; }
  }
  const reply = persona.chatReply(m.from, m.text);
  if (reply) sayChat(reply);
}

connect();
