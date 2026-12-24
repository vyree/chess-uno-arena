'use strict';
// Voice chat (Sensei 2026-11-19, staging trial): WebRTC mesh signaling
// helpers. The server only RELAYS signaling between seated players of
// the same room — audio flows peer-to-peer (DTLS-SRTP) and never
// touches the server, and nothing is recorded anywhere.
// Removal: delete this file + the voice cases in server.js + the voice
// validators in game/validate.js + public/voice.js and its wiring in
// public/app.js + public/index.html, or flip VOICE_ENABLED=0 (below).

// Feature flag: VOICE_ENABLED env, default ON. Set VOICE_ENABLED=0 to
// disable voice entirely — the signaling cases reject and the welcome
// payload tells the client to hide the mic button. Read at call time
// (not require time) so tests can flip it without a restart.
function isVoiceEnabled() {
  return process.env.VOICE_ENABLED !== '0';
}

// Who may use voice: a seated human player in the room — not a
// spectator (Ngintip watchers have inSession === false and/or sit in
// room.spectators), not a bot, not the Arona AI agent (no microphone).
function canVoice(player, room) {
  if (!player || !room) return false;
  if (player.isBot || player.isAI) return false;
  if (player.inSession === false) return false;
  if (!room.players.some((p) => p.id === player.id)) return false;
  if (room.spectators && room.spectators.some((p) => p.id === player.id)) return false;
  return true;
}

// Relay target: a seated, connected human in the SAME room. Bots have
// no socket, the AI has no microphone, and a disconnected peer cannot
// receive signaling (it re-syncs by re-joining voice on reconnect).
function voiceTarget(room, toId) {
  if (!room || typeof toId !== 'string') return null;
  const t = room.players.find((p) => p.id === toId);
  if (!t || t.isBot || t.isAI || !t.connected || !t.socket) return null;
  if (t.inSession === false) return null;
  return t;
}

// Voice-on members of the room (the voice_join reply), excluding one id.
function voicePeersOf(room, exceptId) {
  if (!room) return [];
  return room.players
    .filter((p) => p.voiceOn && p.id !== exceptId && !p.isBot && !p.isAI)
    .map((p) => ({ id: p.id, muted: !!p.voiceMuted }));
}

// Mic-hold (Sensei 2026-11-19): players with a LIVE mic — voice
// joined, not muted, still connected. A room with at least one is
// held against the idle sweep (kickIdleRoom): people chatting over
// voice are active even though no WS message flows (audio is
// peer-to-peer). A disconnected player never counts — their mic died
// with their socket, and voiceOn lingers until the reconnect grace
// expires (handleDisconnect does not clear it; detachFromRoom does),
// so counting it would let a ghost hold the room forever.
function liveMicPlayers(room) {
  if (!room || !room.players) return [];
  return room.players.filter((p) =>
    p.voiceOn && !p.voiceMuted && p.connected && !p.isBot && !p.isAI);
}

function hasLiveMic(room) {
  return liveMicPlayers(room).length > 0;
}

module.exports = { isVoiceEnabled, canVoice, voiceTarget, voicePeersOf, liveMicPlayers, hasLiveMic };
