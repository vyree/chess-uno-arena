'use strict';
/**
 * Mic-hold tests (Sensei 2026-11-19): a lobby room with at least one
 * LIVE voice mic (voice joined + not muted + still connected) is held
 * against the idle sweep — players chatting over voice are not idle,
 * even though no WS message flows (audio is peer-to-peer). When every
 * mic is off, muted, or gone, the idle timer runs normally again.
 *
 * Live WS (real servers, ports 3297 + 3298): a live mic survives 2+
 * idle windows; muting releases the hold; voice_leave releases the
 * hold; all-muted rooms kick on schedule; a disconnected mic holder
 * (grace ghost, voiceOn lingering but connected=false) does NOT hold
 * the room. Unit: liveMicPlayers / hasLiveMic. Static: kickIdleRoom
 * consults the voice hold.
 */
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');
const gameVoice = require('../game/voice');

const PORT = 3297;
const PORT_GHOST = 3298;
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;
let serverGhost = null;

// A failed test must not leave WS clients open — an open socket keeps
// the node:test process alive forever after the run.
const liveClients = new Set();
afterEach(() => { for (const c of liveClients) c.close(); liveClients.clear(); });

function startServer(port, extraEnv) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID, ...extraEnv },
    stdio: 'ignore',
  });
}

async function waitHealthy(port) {
  const start = Date.now();
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error(`server tidak mau naik di port ${port}`);
    await sleep(100);
  }
}

before(async () => {
  // Short reconnect grace on the main server: without it, each test's
  // room stays occupied by grace-period ghosts for 60s and the 4 pool
  // rooms run out (joinPoolRoom then burns its retry budget).
  server = startServer(PORT, { ROOM_IDLE_MS: '800', COUNTDOWN_MS: '300', RECONNECT_GRACE_MS: '500', LUDO_AFK_MS: '800' });
  // Ghost server: grace LONGER than the idle window, so a disconnected
  // mic holder is still a seated ghost (voiceOn lingering) when the
  // idle timer fires — the hold must not count them.
  serverGhost = startServer(PORT_GHOST, { ROOM_IDLE_MS: '800', COUNTDOWN_MS: '300', RECONNECT_GRACE_MS: '3000', LUDO_AFK_MS: '800' });
  await waitHealthy(PORT);
  await waitHealthy(PORT_GHOST);
});

after(() => {
  if (server) server.kill('SIGKILL');
  if (serverGhost) serverGhost.kill('SIGKILL');
});

class TClient {
  constructor(port, nickname) {
    this.port = port;
    this.nickname = nickname;
    this.inbox = [];
    this.playerId = null;
  }
  async connect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
    liveClients.add(this);
    this.ws.on('message', (raw) => { this.inbox.push(JSON.parse(raw.toString())); });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.send('hello', { nickname: this.nickname });
    const welcome = await this.waitFor((m) => m.type === 'welcome');
    this.playerId = welcome.playerId;
    return this;
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  waitFor(fn, timeout = 8000) {
    const hit = this.inbox.find(fn);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        clearInterval(iv);
        reject(new Error('timeout menunggu pesan'));
      }, timeout);
      const iv = setInterval(() => {
        const h = this.inbox.find(fn);
        if (h) { clearTimeout(timer); clearInterval(iv); resolve(h); }
      }, 50);
    });
  }
  idleKicks() { return this.inbox.filter((m) => m.type === 'left_room' && m.reason === 'idle'); }
  async joinPoolRoom(game) {
    for (let attempt = 0; attempt < 20; attempt++) {
      this.inbox.length = 0;
      this.send('list_rooms');
      const list = await this.waitFor((m) => m.type === 'room_list');
      const room = list.rooms.find((r) => r.game === game
        && r.status === 'lobby' && r.players.length === 0);
      if (room) {
        this.send('join_room', { code: room.code });
        const lobby = await this.waitFor((m) => m.type === 'lobby_update');
        this.code = lobby.code;
        return lobby.code;
      }
      await sleep(250);
    }
    throw new Error(`tidak ada pool room ${game} yang kosong`);
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

test('Mic hidup menahan idle-kick melewati 2+ window; mute melepaskannya', async () => {
  const c1 = await new TClient(PORT, 'QCM1').connect();
  const c2 = await new TClient(PORT, 'QCM2').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  c1.send('voice_join');
  await c1.waitFor((m) => m.type === 'voice_peers');
  // 2000ms = 2.5 idle windows of silence: nobody chats, nobody acts —
  // only c1's mic is live. Nobody may be kicked.
  await sleep(2000);
  assert.equal(c1.idleKicks().length, 0, 'mic hidup: pemilik mic tidak boleh di-kick');
  assert.equal(c2.idleKicks().length, 0, 'mic hidup: teman serumah tidak boleh di-kick');
  // Mute releases the hold: the kick comes one normal window after
  // the voice_state message (which itself resets the timer).
  c1.send('voice_state', { muted: true });
  const k1 = await c1.waitFor((m) => m.type === 'left_room' && m.reason === 'idle', 5000);
  const k2 = await c2.waitFor((m) => m.type === 'left_room' && m.reason === 'idle', 5000);
  assert.equal(k1.reason, 'idle');
  assert.equal(k2.reason, 'idle');
  c1.close(); c2.close();
});

test('Semua mic di-mute sejak awal: kick tetap jalan normal', async () => {
  const c1 = await new TClient(PORT, 'QCM3').connect();
  const c2 = await new TClient(PORT, 'QCM4').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  c1.send('voice_join');
  await c1.waitFor((m) => m.type === 'voice_peers');
  c1.send('voice_state', { muted: true });
  // No live mic: the kick comes ~800ms after the voice_state.
  const k1 = await c1.waitFor((m) => m.type === 'left_room' && m.reason === 'idle', 5000);
  const k2 = await c2.waitFor((m) => m.type === 'left_room' && m.reason === 'idle', 5000);
  assert.equal(k1.reason, 'idle');
  assert.equal(k2.reason, 'idle');
  c1.close(); c2.close();
});

test('voice_leave melepaskan hold', async () => {
  const c1 = await new TClient(PORT, 'QCM5').connect();
  const c2 = await new TClient(PORT, 'QCM6').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  c1.send('voice_join');
  await c1.waitFor((m) => m.type === 'voice_peers');
  // Past one full idle window with the mic live: still held.
  await sleep(1200);
  assert.equal(c1.idleKicks().length, 0, 'mic hidup: tidak boleh di-kick');
  assert.equal(c2.idleKicks().length, 0, 'mic hidup: tidak boleh di-kick');
  c1.send('voice_leave');
  const k1 = await c1.waitFor((m) => m.type === 'left_room' && m.reason === 'idle', 5000);
  const k2 = await c2.waitFor((m) => m.type === 'left_room' && m.reason === 'idle', 5000);
  assert.equal(k1.reason, 'idle');
  assert.equal(k2.reason, 'idle');
  c1.close(); c2.close();
});

test('Mic holder yang putus (grace ghost) TIDAK menahan room', async () => {
  const c1 = await new TClient(PORT_GHOST, 'QCM7').connect();
  const c2 = await new TClient(PORT_GHOST, 'QCM8').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  c1.send('voice_join');
  await c1.waitFor((m) => m.type === 'voice_peers');
  // c1 drops the socket without leaving: during the 3000ms grace its
  // player object stays seated with voiceOn still true — but
  // connected=false, so the idle timer (800ms) must NOT be held.
  c1.close();
  const k2 = await c2.waitFor((m) => m.type === 'left_room' && m.reason === 'idle', 5000);
  assert.equal(k2.reason, 'idle', 'ghost yang putus tidak boleh menahan room');
  c2.close();
});

test('hasLiveMic / liveMicPlayers: hanya mic hidup + terhubung yang dihitung', () => {
  const live = { id: 'a', voiceOn: true, voiceMuted: false, connected: true };
  const muted = { id: 'b', voiceOn: true, voiceMuted: true, connected: true };
  const off = { id: 'c', voiceOn: false, voiceMuted: false, connected: true };
  const ghost = { id: 'd', voiceOn: true, voiceMuted: false, connected: false };
  const bot = { id: 'e', voiceOn: true, voiceMuted: false, connected: true, isBot: true };
  const ai = { id: 'f', voiceOn: true, voiceMuted: false, connected: true, isAI: true };

  assert.equal(gameVoice.hasLiveMic(null), false);
  assert.equal(gameVoice.hasLiveMic({ players: [] }), false);
  assert.equal(gameVoice.hasLiveMic({ players: [muted, off, ghost, bot, ai] }), false);
  assert.equal(gameVoice.hasLiveMic({ players: [muted, live] }), true);
  assert.deepEqual(
    gameVoice.liveMicPlayers({ players: [live, muted, off, ghost, bot, ai] }).map((p) => p.id),
    ['a'],
  );
});

test('Static: kickIdleRoom berkonsultasi ke voice hold', () => {
  const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(serverSrc.includes('voice.liveMicPlayers(room)'), 'kickIdleRoom harus memanggil liveMicPlayers');
  assert.ok(serverSrc.includes("logger.log(room, 'idle_held_voice'"), 'hold harus dicatat di log');
  assert.equal(typeof gameVoice.hasLiveMic, 'function');
  assert.equal(typeof gameVoice.liveMicPlayers, 'function');
});
