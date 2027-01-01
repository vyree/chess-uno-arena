'use strict';
/**
 * logger.js — structured game-event log (Sensei 2026-11-06, Fase 1).
 *
 * One JSON line per event to stdout (Fly captures it; read with
 * `flyctl logs`) AND a per-room ring buffer (last N events) served by
 * GET /debug/logs?room=CODE on the game server.
 *
 * Log EVENTS (actions + transitions + errors), never full game state:
 * dumping a whole game_state on every broadcast would be thousands of
 * lines a minute when the tables are busy and would bury the signal.
 * Every entry carries ts + room + game + session so a server line and
 * a client line for the same game can be matched. Entries with no
 * room (connect/validate errors) go to stdout only.
 *
 * Nothing secret ever goes in here: no tokens, no chat text, no
 * session ids beyond the room's own sessionId.
 */
const MAX_EVENTS_PER_ROOM = 200;
const MAX_ROOMS = 64; // bound memory: the oldest room buffer is dropped

function createLogger(opts) {
  opts = opts || {};
  const maxPerRoom = opts.maxPerRoom || MAX_EVENTS_PER_ROOM;
  const maxRooms = opts.maxRooms || MAX_ROOMS;
  const buffers = new Map(); // room code -> [entries], insertion order

  function log(room, type, data) {
    const entry = {
      ts: new Date().toISOString(),
      room: room ? room.code : null,
      game: room ? room.game : null,
      session: room && room.sessionId ? room.sessionId : null,
      type,
      ...(data || {}),
    };
    // stdout is the durable channel (this console.log IS the feature,
    // not a leftover debug print — see AGENTS.md §4).
    console.log(JSON.stringify(entry));
    if (!room) return entry;
    let buf = buffers.get(room.code);
    if (!buf) {
      if (buffers.size >= maxRooms) buffers.delete(buffers.keys().next().value);
      buf = [];
      buffers.set(room.code, buf);
    }
    buf.push(entry);
    if (buf.length > maxPerRoom) buf.splice(0, buf.length - maxPerRoom);
    return entry;
  }

  function getRoom(code) {
    const buf = buffers.get(code);
    return buf ? buf.slice() : [];
  }

  return { log, getRoom };
}

module.exports = { createLogger, MAX_EVENTS_PER_ROOM, MAX_ROOMS };
