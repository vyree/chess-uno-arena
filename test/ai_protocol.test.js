'use strict';
/**
 * Arona AI protocol tests (Sensei, P2, 2026-11-06, J1: Chess + UNO + Ludo).
 * Real server + real agent process (ai/agent.js) with instant pacing.
 * Negative controls first (token salah / nickname Arona / invite saat
 * offline) — these FAIL on the old code, which ignored the token and
 * let anyone claim the name "Arona".
 */
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');
const chess = require('../game/chess');
const chessSkill = require('../ai/chess_skill');
const unoSkill = require('../ai/uno_skill');
const persona = require('../ai/persona');

const PORT = 3252;
// BUG #8 (2026-11-07): a unique run id — the health check only
// accepts a /healthz that echoes it, so a stale server from an
// earlier run (or another agent's run on the same port) can never
// poison this run.
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const AI_TOKEN = 'test-token-123';
const STATE_FILE = path.join(__dirname, '..', 'ai', 'state.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;
let agent = null;
let agentOutput = '';
let serverOutput = '';

const liveClients = new Set();
afterEach(() => { for (const c of liveClients) c.close(); liveClients.clear(); });

function startServer(port, extraEnv) {
  // stdio piped (not ignored): a server crash must leave a trace.
  // The buffer is dumped to test/ai-server.log in after().
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { serverOutput += d.toString(); });
  child.stderr.on('data', (d) => { serverOutput += d.toString(); });
  return child;
}

async function waitHealthy(port) {
  const start = Date.now();
  for (;;) {
    try {
            // BUG #8 (2026-11-07): the fetch MUST time out (a wedged server
      // used to hang the suite for ~11 min) and the body must echo
      // this run's id (a stale server on the port answers too).
const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error(`server tidak mau naik di port ${port} (mungkin dipakai server lain)`);
    await sleep(100);
  }
}

function startAgent({ fresh = true, port = PORT, stateFile = STATE_FILE } = {}) {
  // Always stop the previous agent first: without this, an agent left
  // sitting in a room (e.g. test 4's, still Ready in its lobby) makes
  // every later invite fail with "Arona sedang bermain di room lain".
  // fresh=false keeps the saved seat so a killed agent can rejoin it
  // (test 8's restart step).
  // port/stateFile let the daily-limit test run its own server + agent
  // without touching the main suite server (default limit 30).
  stopAgent();
  if (fresh) { try { fs.unlinkSync(stateFile); } catch { /* no state yet */ } }
  agentOutput = '';
  agent = spawn(process.execPath, [path.join(__dirname, '..', 'ai', 'agent.js')], {
    env: {
      ...process.env,
      AI_SERVER_URL: `ws://127.0.0.1:${port}`,
      AI_TOKEN,
      AI_PACE_MIN_MS: '0',
      AI_PACE_MAX_MS: '0',
      AI_STATE_FILE: stateFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  agent.stdout.on('data', (d) => { agentOutput += d.toString(); });
  agent.stderr.on('data', (d) => { agentOutput += d.toString(); });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      clearInterval(iv); // never leak the poller: it keeps node:test alive
      reject(new Error('agent tidak connect; output:\n' + agentOutput));
    }, 8000);
    const iv = setInterval(() => {
      if (agentOutput.includes('terhubung ke')) { clearTimeout(timer); clearInterval(iv); resolve(); }
    }, 50);
  });
}

function stopAgent() {
  if (!agent) return;
  agent.kill('SIGKILL');
  agent = null;
}

// 2026-11-17: wait until the agent's stdout contains a line (the
// agent's own log is the assertion for "it released the stuck seat").
async function waitAgentLog(substr, timeout = 10000) {
  const start = Date.now();
  for (;;) {
    if (agentOutput.includes(substr)) return;
    if (Date.now() - start > timeout) {
      throw new Error(`agent log tidak pernah berisi ${JSON.stringify(substr)}; output:\n${agentOutput}`);
    }
    await sleep(50);
  }
}

before(async () => {
  server = startServer(PORT, {
    COUNTDOWN_MS: '300',
    LUDO_BOT_THINK_MS: '0',
    LUDO_AFK_MS: '800',
    BOT_TAKEOVER_MS: '500',
    RECONNECT_GRACE_MS: '10000',
    UNO_BOT_THINK_MS: '0',
    AI_TOKEN,
  });
  await waitHealthy(PORT);
});

after(() => {
  stopAgent();
  if (server) server.kill('SIGKILL');
  try { fs.writeFileSync(path.join(__dirname, 'ai-server.log'), serverOutput); } catch { /* ignore */ }
  try { fs.writeFileSync(path.join(__dirname, 'ai-agent.log'), agentOutput); } catch { /* ignore */ }
  try { fs.unlinkSync(STATE_FILE); } catch { /* ignore */ }
});

class TClient {
  constructor(port, nickname) {
    this.port = port;
    this.nickname = nickname;
    this.inbox = [];
    this.playerId = null;
  }
  async connect(extraHello) {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
    liveClients.add(this);
    this.ws.on('message', (raw) => { this.inbox.push(JSON.parse(raw.toString())); });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.send('hello', { nickname: this.nickname, ...(extraHello || {}) });
    const w = await this.waitFor((m) => m.type === 'welcome');
    this.playerId = w.playerId;
    return this;
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  clear() { this.inbox.length = 0; }
  waitFor(fn, timeout = 8000) {
    const hit = this.inbox.find(fn);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        clearInterval(iv); // never leak the poller: it keeps node:test alive
        reject(new Error('timeout menunggu pesan'));
      }, timeout);
      const iv = setInterval(() => {
        const h = this.inbox.find(fn);
        if (h) { clearTimeout(timer); clearInterval(iv); resolve(h); }
      }, 50);
    });
  }
  errors() { return this.inbox.filter((m) => m.type === 'error'); }
  async joinPoolRoom(game) {
    this.inbox.length = 0;
    this.send('list_rooms');
    const list = await this.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.game === game
      && r.status === 'lobby' && r.players.length === 0);
    assert.ok(room, `tidak ada pool room ${game} yang kosong`);
    this.send('join_room', { code: room.code });
    const lobby = await this.waitFor((m) => m.type === 'lobby_update');
    return lobby.code;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

// Ludo: the human must pick a zone colour Arona did not take. She takes
// the first free one (red in a fresh room), so a hardcoded 'red' is
// rejected, the human has no colour, Ready is refused, and the game
// never starts (observed: tests 5 & 8 sat idle until the 60s idle-kick).
function freeLudoColor(lobby) {
  const taken = new Set(lobby.players.map((p) => p.zoneColor).filter(Boolean));
  return ['red', 'green', 'yellow', 'blue'].find((c) => !taken.has(c));
}

// Auto-player for the human test client (Ludo / Chess / UNO).
function autoPlay(c, game) {
  const tracker = chessSkill.createTracker();
  // Throttle: the server rate-limits a socket to 20 msgs/sec, and an
  // accelerated game (0ms bot think, instant Arona) can otherwise push
  // the human past it in a third of a second (observed in UNO).
  // One action per 60ms max; a queued action is never dropped, so the
  // game cannot stall waiting for the human.
  let lastAct = 0;
  let pending = false;
  const act = (fn) => {
    if (pending) return;
    pending = true;
    const wait = Math.max(0, 60 - (Date.now() - lastAct));
    setTimeout(() => { pending = false; lastAct = Date.now(); fn(); }, wait);
  };
  c.ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.type !== 'game_state' || m.status !== 'playing' || !m.state) return;
    const me = m.players.find((p) => p.id === c.playerId);
    if (!me) return;
    if (game === 'ludo') {
      const st = m.state;
      if (st.turn !== me.seat || st.over) return;
      if (st.myPhase === 'roll') act(() => c.send('ludo_roll', {}));
      else if (st.myPhase === 'move' && st.legalMoves && st.legalMoves.length) {
        act(() => c.send('ludo_move', { token: st.legalMoves[0].token }));
      } else if (st.myPhase === 'next') act(() => c.send('ludo_next', {}));
    } else if (game === 'chess') {
      const st = m.state;
      const myColor = me.color;
      if (st.turn !== myColor || st.over) return;
      chessSkill.syncTracker(tracker, st);
      const mv = chessSkill.chooseMove(st, myColor, tracker, () => Math.random());
      if (mv) act(() => c.send('chess_move', { from: mv.from, to: mv.to, promotion: mv.promotion || undefined }));
    } else if (game === 'uno') {
      const st = m.state;
      if (st.turn !== me.seat || st.over) return;
      const play = unoSkill.choosePlay(st, me.seat);
      if (play) {
        const hand = st.hands[me.seat];
        const data = { cardId: play.card.id };
        if (play.card.kind === 'wild' || play.card.kind === 'wild4') {
          data.wildColor = unoSkill.chooseWildColor(hand);
        }
        if (hand.length - 1 === 1) data.saidUno = true;
        act(() => c.send('uno_play', data));
      } else if (!st.drewThisTurn) act(() => c.send('uno_draw', {}));
      else act(() => c.send('uno_pass', {}));
    }
  });
}

// --- negative controls ---

test('AI: hello dengan token salah ditolak + koneksi ditutup', async () => {
  // Two layers, both must refuse + close: a malformed token (the
  // validator) and a well-formed but wrong token (the hello route).
  for (const badToken of ['salah', 'token-salah']) {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    liveClients.add({ close: () => ws.terminate() });
    const msgs = [];
    ws.on('message', (raw) => { msgs.push(JSON.parse(raw.toString())); });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    const closed = new Promise((res) => ws.on('close', res));
    ws.send(JSON.stringify({ type: 'hello', data: { nickname: 'Penipu', aiToken: badToken } }));
    await Promise.race([closed, sleep(3000)]);
    assert.ok(msgs.some((m) => m.type === 'error'), `harus ada error token AI (${badToken})`);
    assert.equal(ws.readyState, WebSocket.CLOSED, `koneksi harus ditutup (${badToken})`);
    ws.terminate();
  }
});

test('AI: nickname Arona tanpa token ditolak', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  liveClients.add({ close: () => ws.terminate() });
  const msgs = [];
  ws.on('message', (raw) => { msgs.push(JSON.parse(raw.toString())); });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const closed = new Promise((res) => ws.on('close', res));
  ws.send(JSON.stringify({ type: 'hello', data: { nickname: 'Arona' } }));
  await Promise.race([closed, sleep(3000)]);
  assert.ok(msgs.some((m) => m.type === 'error'), 'harus ada error nickname dicadangkan');
  assert.equal(ws.readyState, WebSocket.CLOSED, 'koneksi harus ditutup');
  ws.terminate();
});

test('AI: invite saat Arona offline -> error', async () => {
  const c = await new TClient(PORT, 'QCLead').connect();
  const code = await c.joinPoolRoom('ludo');
  c.clear();
  c.send('invite_arona', {});
  const err = await c.waitFor((m) => m.type === 'error');
  assert.match(err.message, /offline/);
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  c.close();
});

// --- happy path ---

test('AI: invite leader -> Arona bergabung, pilih warna, Ready (Ludo)', async () => {
  await startAgent();
  const c = await new TClient(PORT, 'QCLead').connect();
  const code = await c.joinPoolRoom('ludo');
  // non-leader cannot invite: a second human joins first
  const c2 = await new TClient(PORT, 'QCBukanL').connect();
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  c2.clear();
  c2.send('invite_arona', {});
  const err = await c2.waitFor((m) => m.type === 'error');
  assert.match(err.message, /leader/);
  // the leader invites
  c.clear();
  c.send('invite_arona', {});
  await c.waitFor((m) => m.type === 'ai_invited');
  const lobby = await c.waitFor((m) => m.type === 'lobby_update'
    && m.players.some((p) => p.isAI && p.nickname === 'Arona'), 10000);
  const arona = lobby.players.find((p) => p.isAI);
  assert.ok(arona, 'Arona harus ada di lobby');
  // she picks a free zone colour and readies on her own
  const ready = await c.waitFor((m) => m.type === 'lobby_update'
    && m.players.some((p) => p.isAI && p.zoneColor && p.ready), 10000);
  const arona2 = ready.players.find((p) => p.isAI);
  assert.ok(['red', 'green', 'yellow', 'blue'].includes(arona2.zoneColor));
  assert.equal(arona2.ready, true);
  // 2026-11-06 (Sensei): welcome line on join — a chat from Arona
  // with a hello-bank line (sent before she readies, so it is
  // already in the inbox by now).
  const hello = await c.waitFor((m) => m.type === 'chat' && m.from === 'Arona', 10000);
  assert.ok(persona.BANK.hello.includes(hello.text), 'pesan sambutan harus dari bank hello');
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  c2.send('leave_room', {});
  await c2.waitFor((m) => m.type === 'left_room');
  c.close(); c2.close();
});

test('AI: game Ludo penuh bareng Arona -> game_over -> Arona kembali standby', async () => {
  await startAgent();
  const c = await new TClient(PORT, 'QCLead').connect();
  const code = await c.joinPoolRoom('ludo');
  c.send('invite_arona', {});
  await c.waitFor((m) => m.type === 'ai_invited');
  const lobby = await c.waitFor((m) => m.type === 'lobby_update'
    && m.players.some((p) => p.isAI && p.ready), 10000);
  // the human picks a colour, readies, then goes idle: AFK (800ms)
  // hands the human seat to a bot and the bots play the whole game.
  c.send('set_ludo_color', { color: freeLudoColor(lobby) });
  c.send('ready', { ready: true });
  const over = await c.waitFor((m) => m.type === 'game_over', 120000);
  assert.equal(over.game, 'ludo');
  assert.equal(over.result.reason, 'ludo', 'game harus selesai normal, bukan seri semua-bot');
  assert.equal(typeof over.winnerSeat, 'number', 'harus ada pemenang');
  // 2026-11-06 (Sensei): goodbye line on game over (one invite = one
  // game) — a chat from Arona with a goodbye-bank line.
  const bye = await c.waitFor((m) => m.type === 'chat' && m.from === 'Arona'
    && (persona.BANK.goodbye_win.includes(m.text)
      || persona.BANK.goodbye_lose.includes(m.text)
      || persona.BANK.goodbye_draw.includes(m.text)), 15000);
  assert.ok(bye, 'Arona harus pamit saat game selesai');
  // Arona leaves on her own after the game and is free again
  const gone = await c.waitFor((m) => m.type === 'lobby_update'
    && m.status === 'lobby' && !m.players.some((p) => p.isAI), 15000);
  assert.ok(gone, 'Arona harus keluar room setelah game selesai');
  assert.equal(gone.aiOnline, true, 'Arona harus standby lagi untuk invite berikut');
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  c.close();
});

test('AI: game Catur bareng Arona -> Arona melangkah (Hell/claude)', async () => {
  await startAgent();
  const c = await new TClient(PORT, 'QCLead').connect();
  autoPlay(c, 'chess');
  const code = await c.joinPoolRoom('chess');
  c.send('invite_arona', {});
  await c.waitFor((m) => m.type === 'ai_invited');
  await c.waitFor((m) => m.type === 'lobby_update'
    && m.players.some((p) => p.isAI && p.ready), 10000);
  c.send('ready', { ready: true });
  await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  // Arona (black) has moved at least twice: fullmove reaches 3.
  const gs = await c.waitFor((m) => m.type === 'game_state'
    && m.state && m.state.fullmove >= 3, 60000);
  assert.ok(gs.state.lastMove, 'harus ada langkah terakhir');
  assert.equal(c.errors().length, 0, 'tidak boleh ada error selama game');
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  c.close();
});

test('AI: game UNO bareng Arona -> Arona main kartu', async () => {
  await startAgent();
  const c = await new TClient(PORT, 'QCLead').connect();
  autoPlay(c, 'uno');
  const code = await c.joinPoolRoom('uno');
  c.send('invite_arona', {});
  await c.waitFor((m) => m.type === 'ai_invited');
  await c.waitFor((m) => m.type === 'lobby_update'
    && m.players.some((p) => p.isAI && p.ready), 10000);
  c.send('ready', { ready: true });
  const gs = await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  const aronaSeat = gs.players.find((p) => p.isAI).seat;
  // Arona's hand (a count from the human's view) drops below 7:
  // she played at least one card.
  const played = await c.waitFor((m) => m.type === 'game_state'
    && m.state && typeof m.state.hands[aronaSeat] === 'number'
    && m.state.hands[aronaSeat] < 7, 60000);
  assert.ok(played, 'Arona harus sudah main kartu');
  assert.equal(c.errors().length, 0, 'tidak boleh ada error selama game');
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  c.close();
});

test('AI: disconnect -> tanpa label bot -> restart -> rejoin kembali', async () => {
  await startAgent();
  const c = await new TClient(PORT, 'QCLead').connect();
  const code = await c.joinPoolRoom('ludo');
  c.send('invite_arona', {});
  await c.waitFor((m) => m.type === 'ai_invited');
  const lobby = await c.waitFor((m) => m.type === 'lobby_update'
    && m.players.some((p) => p.isAI && p.ready), 10000);
  c.send('set_ludo_color', { color: freeLudoColor(lobby) });
  c.send('ready', { ready: true });
  await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  // kill the agent mid-game: the bot takes over her seat (500ms)
  c.clear();
  stopAgent();
  const taken = await c.waitFor((m) => m.type === 'game_state'
    && m.players.some((p) => p.isAI && p.takenOver), 15000);
  const aronaTaken = taken.players.find((p) => p.isAI);
  assert.equal(aronaTaken.nickname, 'Arona',
    'kursi Arona yang diambil alih TIDAK boleh berlabel bot (§12.10)');
  // restart: she reads her saved seat and rejoins it (keep the state
  // file — a fresh start would wipe the seat she must reclaim).
  await startAgent({ fresh: false });
  const back = await c.waitFor((m) => m.type === 'game_state'
    && m.players.some((p) => p.isAI && p.connected && !p.takenOver), 15000);
  const aronaBack = back.players.find((p) => p.isAI);
  assert.equal(aronaBack.nickname, 'Arona');
  assert.equal(aronaBack.takenOver, false);
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  c.close();
});

// --- 2026-11-06 (Sensei): daily limit + Arona stickers ---

test('AI: batas invite harian — invite ke-3 ditolak (limit 2 di tes)', async () => {
  // Separate server + agent so the low test limit never touches the
  // main suite server (default 30). Must run after the tests that
  // use the main agent: startAgent stops it first.
  const LIMIT_PORT = 3253;
  const LIMIT_STATE = path.join(__dirname, 'ai-limit-state.json');
  const limitServer = startServer(LIMIT_PORT, {
    COUNTDOWN_MS: '300',
    LUDO_BOT_THINK_MS: '0',
    LUDO_AFK_MS: '800',
    BOT_TAKEOVER_MS: '500',
    RECONNECT_GRACE_MS: '10000',
    UNO_BOT_THINK_MS: '0',
    AI_TOKEN,
    AI_DAILY_INVITE_LIMIT: '2',
  });
  await waitHealthy(LIMIT_PORT);
  try {
    await startAgent({ port: LIMIT_PORT, stateFile: LIMIT_STATE });
    const c = await new TClient(LIMIT_PORT, 'QCLimit').connect();
    const code = await c.joinPoolRoom('ludo');
    // invite 1: sukses, sisa 1
    c.clear();
    c.send('invite_arona', {});
    await c.waitFor((m) => m.type === 'ai_invited');
    let lobby = await c.waitFor((m) => m.type === 'lobby_update'
      && m.players.some((p) => p.isAI), 10000);
    assert.equal(lobby.aiInvitesLeft, 1, 'sisa invite harus 1');
    const aronaId = lobby.players.find((p) => p.isAI).id;
    // kick Arona keluar supaya bisa diundang lagi
    c.send('leader_kick', { playerId: aronaId });
    await c.waitFor((m) => m.type === 'lobby_update'
      && !m.players.some((p) => p.isAI), 10000);
    // invite 2: sukses, sisa 0
    c.clear();
    c.send('invite_arona', {});
    await c.waitFor((m) => m.type === 'ai_invited');
    lobby = await c.waitFor((m) => m.type === 'lobby_update'
      && m.players.some((p) => p.isAI), 10000);
    assert.equal(lobby.aiInvitesLeft, 0, 'sisa invite harus 0');
    const aronaId2 = lobby.players.find((p) => p.isAI).id;
    c.send('leader_kick', { playerId: aronaId2 });
    await c.waitFor((m) => m.type === 'lobby_update'
      && !m.players.some((p) => p.isAI), 10000);
    // invite 3: ditolak — batas harian habis
    c.clear();
    c.send('invite_arona', {});
    const err = await c.waitFor((m) => m.type === 'error', 10000);
    assert.match(err.message, /habis/);
    c.send('leave_room', {});
    await c.waitFor((m) => m.type === 'left_room');
    c.close();
  } finally {
    stopAgent();
    limitServer.kill('SIGKILL');
    try { fs.unlinkSync(LIMIT_STATE); } catch { /* ignore */ }
  }
});

test('AI: stiker Arona khusus AI — manusia ditolak, AI boleh', async () => {
  // No real agent needed: a raw WS client with the AI token plays the
  // AI role, so the server-side rule is tested deterministically.
  const c = await new TClient(PORT, 'QCManusi').connect();
  const code = await c.joinPoolRoom('ludo');
  const ai = await new TClient(PORT, 'Arona').connect({ aiToken: AI_TOKEN });
  ai.send('join_room', { code });
  await ai.waitFor((m) => m.type === 'lobby_update');
  // human forging an Arona sticker -> clear error
  c.clear();
  c.send('ludo_emote', { emote: 'arona-1' });
  const err = await c.waitFor((m) => m.type === 'error', 10000);
  assert.match(err.message, /khusus Arona/);
  // the AI sends the same sticker -> broadcast, no error
  ai.clear();
  c.clear();
  ai.send('ludo_emote', { emote: 'arona-1' });
  const shown = await c.waitFor((m) => m.type === 'ludo_emote' && m.emote === 'arona-1', 10000);
  assert.equal(shown.from, 'Arona');
  // a dragon sticker from the human still works
  c.clear();
  c.send('ludo_emote', { emote: 'cry' });
  const dragon = await c.waitFor((m) => m.type === 'ludo_emote' && m.emote === 'cry', 10000);
  assert.ok(dragon);
  ai.send('leave_room', {});
  await ai.waitFor((m) => m.type === 'left_room');
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  ai.close(); c.close();
});

test('AI: Arona keluar dari lobby -> tombol invite muncul lagi (aiOnline true)', async () => {
  // Regression test for the 2026-11-06 live finding: after a full game
  // the Invite button never reappeared, because leave_room sent the
  // lobby broadcast BEFORE clearing the leaver's roomCode, so the
  // snapshot still said aiOnline=false. A raw AI client plays Arona's
  // role here (same pattern as the sticker test above).
  const c = await new TClient(PORT, 'QCManusi').connect();
  const code = await c.joinPoolRoom('ludo');
  const ai = await new TClient(PORT, 'Arona').connect({ aiToken: AI_TOKEN });
  ai.send('join_room', { code });
  await ai.waitFor((m) => m.type === 'lobby_update');
  c.clear();
  ai.send('leave_room', {});
  await ai.waitFor((m) => m.type === 'left_room');
  const lobby = await c.waitFor((m) => m.type === 'lobby_update'
    && !m.players.some((p) => p.isAI), 10000);
  assert.equal(lobby.aiOnline, true);
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  ai.close(); c.close();
});

// --- 2026-11-17 (Sensei): invite nyangkut (produksi NPKQH4) ---
// The agent set roomCode on ai_invite BEFORE join_room, so one failed
// join left it "busy" forever and every later invite was silently
// ignored. These tests reproduce that scheme (same failure, repeated)
// plus different failure paths, and prove the agent always recovers.

test('AI: invite ke room penuh (8/8) ditolak server, lalu berhasil setelah ada kursi kosong', async () => {
  await startAgent();
  const c = await new TClient(PORT, 'QCLead').connect();
  const code = await c.joinPoolRoom('ludo'); // member cap 8 (all games)
  // fill the room to 8/8: the leader + 7 humans
  const fillers = [];
  for (let i = 0; i < 7; i++) {
    const f = await new TClient(PORT, 'QCFill' + i).connect();
    f.send('join_room', { code });
    await f.waitFor((m) => m.type === 'lobby_update');
    fillers.push(f);
  }
  // room penuh (8/8): the server rejects at once — the agent is never
  // even contacted, so no stuck seat can form.
  c.clear();
  c.send('invite_arona', {});
  const err = await c.waitFor((m) => m.type === 'error');
  assert.match(err.message, /penuh/);
  assert.ok(!agentOutput.includes('diundang ke room'), 'agent tidak boleh menerima invite room penuh');
  // one seat frees up -> the next invite succeeds
  const freed = fillers.pop();
  freed.send('leave_room', {});
  await freed.waitFor((m) => m.type === 'left_room');
  freed.close();
  c.clear();
  c.send('invite_arona', {});
  await c.waitFor((m) => m.type === 'ai_invited');
  const lobby = await c.waitFor((m) => m.type === 'lobby_update' && m.players.some((p) => p.isAI), 10000);
  const aronaId = lobby.players.find((p) => p.isAI).id;
  assert.ok(aronaId, 'Arona harus bergabung setelah ada kursi kosong');
  // kick Arona before leaving so the pool room frees up for later tests
  c.send('leader_kick', { playerId: aronaId });
  await c.waitFor((m) => m.type === 'lobby_update' && !m.players.some((p) => p.isAI), 10000);
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  for (const f of fillers) { f.send('leave_room', {}); await f.waitFor((m) => m.type === 'left_room'); f.close(); }
  c.close();
});

test('AI: join gagal 3x berturut-turut (server tiruan) -> invite ke-4 tetap bisa', async () => {
  // Deterministic reproduction of the production stuck-state scheme:
  // a fake server answers join_room with 'Room sudah penuh' three
  // times, then accepts. The OLD agent set roomCode on the first
  // invite and ignored every later one (this test FAILS on it); the
  // fixed agent releases the pending join on each error and answers
  // the 4th invite.
  const MOCK_PORT = 3254;
  const MOCK_STATE = path.join(__dirname, 'ai-mock-state.json');
  try { fs.unlinkSync(MOCK_STATE); } catch { /* ignore */ }
  const wss = new WebSocket.Server({ port: MOCK_PORT });
  const AGENT_ID = 'agent-mock-id';
  let joins = 0;
  const sockets = new Set();
  wss.on('connection', (sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.type === 'hello') {
        sock.send(JSON.stringify({ type: 'welcome', playerId: AGENT_ID, nickname: 'Arona', isAI: true }));
        setTimeout(() => sock.send(JSON.stringify({ type: 'ai_invite', code: 'MOCK01', game: 'ludo' })), 50);
      } else if (m.type === 'join_room') {
        joins++;
        if (joins <= 3) {
          sock.send(JSON.stringify({ type: 'error', message: 'Room sudah penuh' }));
          // the leader retries, like a human would
          setTimeout(() => sock.send(JSON.stringify({ type: 'ai_invite', code: 'MOCK01', game: 'ludo' })), 100);
        } else {
          sock.send(JSON.stringify({ type: 'lobby_update', code: 'MOCK01', status: 'lobby',
            players: [{ id: AGENT_ID, nickname: 'Arona', isAI: true, ready: false }],
            leaderId: 'someone', ready: [], seats: 4, maxPlayers: 4, aiOnline: false, aiInvitesLeft: 30 }));
        }
      }
    });
  });
  await new Promise((res) => wss.on('listening', res));
  try {
    await startAgent({ port: MOCK_PORT, stateFile: MOCK_STATE });
    await waitAgentLog('join terkonfirmasi', 15000);
    assert.equal(joins, 4, 'agent harus mencoba join 4x (3 gagal + 1 sukses)');
    assert.ok(agentOutput.includes('kembali standby'), 'setiap join gagal harus melepas pending join');
  } finally {
    stopAgent();
    for (const s of sockets) { try { s.terminate(); } catch { /* ignore */ } }
    await new Promise((res) => wss.close(res));
    try { fs.unlinkSync(MOCK_STATE); } catch { /* ignore */ }
  }
});

test('AI: invite ganda berurutan -> Arona masuk sekali, tanpa duplikat', async () => {
  await startAgent();
  const c = await new TClient(PORT, 'QCLead').connect();
  const code = await c.joinPoolRoom('ludo');
  c.clear();
  c.send('invite_arona', {});
  c.send('invite_arona', {}); // second invite before the agent joins
  await c.waitFor((m) => m.type === 'ai_invited');
  const lobby = await c.waitFor((m) => m.type === 'lobby_update' && m.players.some((p) => p.isAI), 10000);
  await sleep(800); // let any duplicate join land
  const aronas = lobby.players.filter((p) => p.isAI);
  assert.equal(aronas.length, 1, 'hanya boleh ada satu Arona di room');
  // Either the agent logged the ignored duplicate, or the server
  // rejected it as "already in room" — both are loud, never silent.
  assert.ok(agentOutput.includes('diabaikan')
    || c.errors().some((e) => /sudah di room/.test(e.message)),
  'invite kedua harus ditolak secara terang-terangan (log agent / error server)');
  // kick + re-invite still works afterwards
  const aronaId = aronas[0].id;
  c.send('leader_kick', { playerId: aronaId });
  await c.waitFor((m) => m.type === 'lobby_update' && !m.players.some((p) => p.isAI), 10000);
  c.clear();
  c.send('invite_arona', {});
  await c.waitFor((m) => m.type === 'ai_invited');
  const lobby2 = await c.waitFor((m) => m.type === 'lobby_update' && m.players.some((p) => p.isAI), 10000);
  const aronaId2 = lobby2.players.find((p) => p.isAI).id;
  c.send('leader_kick', { playerId: aronaId2 });
  await c.waitFor((m) => m.type === 'lobby_update' && !m.players.some((p) => p.isAI), 10000);
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  c.close();
});

test('AI: invite saat Arona di room lain ditolak, lalu bisa setelah di-kick', async () => {
  await startAgent();
  const c1 = await new TClient(PORT, 'QCRoom1').connect();
  const code1 = await c1.joinPoolRoom('ludo');
  c1.send('invite_arona', {});
  await c1.waitFor((m) => m.type === 'ai_invited');
  const lobby1 = await c1.waitFor((m) => m.type === 'lobby_update' && m.players.some((p) => p.isAI), 10000);
  const c2 = await new TClient(PORT, 'QCRoom2').connect();
  const code2 = await c2.joinPoolRoom('ludo');
  assert.notEqual(code2, code1, 'room kedua harus berbeda');
  c2.clear();
  c2.send('invite_arona', {});
  const err = await c2.waitFor((m) => m.type === 'error');
  assert.match(err.message, /room lain/);
  // kick from room 1 -> invite to room 2 works
  const aronaId = lobby1.players.find((p) => p.isAI).id;
  c1.send('leader_kick', { playerId: aronaId });
  await c1.waitFor((m) => m.type === 'lobby_update' && !m.players.some((p) => p.isAI), 10000);
  c2.clear();
  c2.send('invite_arona', {});
  await c2.waitFor((m) => m.type === 'ai_invited');
  const lobby2 = await c2.waitFor((m) => m.type === 'lobby_update' && m.players.some((p) => p.isAI), 10000);
  const aronaId2 = lobby2.players.find((p) => p.isAI).id;
  c2.send('leader_kick', { playerId: aronaId2 });
  await c2.waitFor((m) => m.type === 'lobby_update' && !m.players.some((p) => p.isAI), 10000);
  c1.send('leave_room', {});
  await c1.waitFor((m) => m.type === 'left_room');
  c2.send('leave_room', {});
  await c2.waitFor((m) => m.type === 'left_room');
  c1.close(); c2.close();
});

test('AI: restart dengan state basi (roomCode kamar mati) -> rejoin gagal -> standby -> bisa diundang', async () => {
  // Direct reproduction of the production state.json situation: the
  // agent restarts believing it is in a room whose seat is long gone.
  const STALE_STATE = path.join(__dirname, 'ai-stale-state.json');
  fs.writeFileSync(STALE_STATE, JSON.stringify({ playerId: '00000000-0000-4000-8000-000000000000', roomCode: 'XXXXXX' }));
  try {
    await startAgent({ fresh: false, stateFile: STALE_STATE });
    await waitAgentLog('kembali standby', 10000);
    assert.ok(agentOutput.includes('rejoin ke XXXXXX gagal'), 'rejoin basi harus gagal + dibersihkan');
    const c = await new TClient(PORT, 'QCLead').connect();
    const code = await c.joinPoolRoom('ludo');
    c.send('invite_arona', {});
    await c.waitFor((m) => m.type === 'ai_invited');
    const lobby = await c.waitFor((m) => m.type === 'lobby_update' && m.players.some((p) => p.isAI), 10000);
    const aronaId = lobby.players.find((p) => p.isAI).id;
    c.send('leader_kick', { playerId: aronaId });
    await c.waitFor((m) => m.type === 'lobby_update' && !m.players.some((p) => p.isAI), 10000);
    c.send('leave_room', {});
    await c.waitFor((m) => m.type === 'left_room');
    c.close();
  } finally {
    try { fs.unlinkSync(STALE_STATE); } catch { /* ignore */ }
  }
});

test('AI: 3x invite -> join -> kick berurutan, semua sukses', async () => {
  await startAgent();
  const c = await new TClient(PORT, 'QCLead').connect();
  const code = await c.joinPoolRoom('ludo');
  for (let i = 1; i <= 3; i++) {
    c.clear();
    c.send('invite_arona', {});
    await c.waitFor((m) => m.type === 'ai_invited', 10000);
    const lobby = await c.waitFor((m) => m.type === 'lobby_update' && m.players.some((p) => p.isAI), 10000);
    const aronaId = lobby.players.find((p) => p.isAI).id;
    c.send('leader_kick', { playerId: aronaId });
    await c.waitFor((m) => m.type === 'lobby_update' && !m.players.some((p) => p.isAI), 10000);
  }
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  c.close();
});

test('AI: invite ditolak (Truth + bukan leader) tidak meracuni agent', async () => {
  await startAgent();
  const c = await new TClient(PORT, 'QCLead').connect();
  const tcode = await c.joinPoolRoom('truth');
  c.clear();
  c.send('invite_arona', {});
  const errT = await c.waitFor((m) => m.type === 'error');
  assert.match(errT.message, /Truth/);
  assert.ok(!agentOutput.includes('diundang ke room'), 'agent tidak boleh menerima invite Truth');
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  const code = await c.joinPoolRoom('ludo');
  const c2 = await new TClient(PORT, 'QCBukanL').connect();
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  c2.clear();
  c2.send('invite_arona', {});
  const errL = await c2.waitFor((m) => m.type === 'error');
  assert.match(errL.message, /leader/);
  c.clear();
  c.send('invite_arona', {});
  await c.waitFor((m) => m.type === 'ai_invited');
  const lobby = await c.waitFor((m) => m.type === 'lobby_update' && m.players.some((p) => p.isAI), 10000);
  const aronaId = lobby.players.find((p) => p.isAI).id;
  c.send('leader_kick', { playerId: aronaId });
  await c.waitFor((m) => m.type === 'lobby_update' && !m.players.some((p) => p.isAI), 10000);
  c.send('leave_room', {});
  await c.waitFor((m) => m.type === 'left_room');
  c2.send('leave_room', {});
  await c2.waitFor((m) => m.type === 'left_room');
  c.close(); c2.close();
});
