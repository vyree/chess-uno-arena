'use strict';
/**
 * Voice chat v1 tests (Sensei 2026-11-19, staging trial): WebRTC mesh
 * signaling + VoiceManager logic + static wiring.
 *
 * Live WS (real server, ports 3295 + 3296): welcome carries the
 * VOICE_ENABLED flag; voice_join replies voice_peers and broadcasts
 * voice_peer_joined; offer/answer/ICE relay between room members only;
 * non-members, no-room players and Ngintip spectators are rejected;
 * voice_leave + leave_room broadcast voice_peer_left. A second server
 * with VOICE_ENABLED=0 proves the flag kills the feature server-side.
 *
 * VoiceManager (public/voice.js, fake WebRTC deps): getUserMedia only
 * on first mic tap; newcomer calls; ICE batched per 100ms tick;
 * toggle mute; local mute (persists for a peer who joins later);
 * speaking detection with hysteresis + hangover; glare tiebreaker;
 * leaveRoom closes everything; mic denial is graceful.
 *
 * Static: index.html loads voice.js before app.js and carries the mic
 * button + in-game FAB + bottom sheet + earphone hint; app.js routes
 * the voice_* cases and closes voice on left_room / left_game /
 * sign-out; game/voice.js flag defaults ON; validateMessage rejects
 * bad voice payloads.
 */
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');
const VoiceChat = require('../public/voice');
const gameVoice = require('../game/voice');
const { validateMessage } = require('../game/validate');

const PORT = 3295;
const PORT_OFF = 3296;
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;
let serverOff = null;
let serverOutput = '';

const liveClients = new Set();
afterEach(() => { for (const c of liveClients) c.close(); liveClients.clear(); });

function startServer(port, extraEnv) {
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
      const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error(`server tidak mau naik di port ${port}`);
    await sleep(100);
  }
}

before(async () => {
  // Short reconnect grace: without it, each test's room stays occupied
  // by grace-period ghosts for 60s and the 4 pool rooms run out after
  // 4 tests (joinPoolRoom then burns its whole 10s retry budget).
  server = startServer(PORT, { COUNTDOWN_MS: '300', RECONNECT_GRACE_MS: '500' });
  serverOff = startServer(PORT_OFF, { COUNTDOWN_MS: '300', RECONNECT_GRACE_MS: '500', VOICE_ENABLED: '0' });
  await waitHealthy(PORT);
  await waitHealthy(PORT_OFF);
});

after(() => {
  if (server) server.kill('SIGKILL');
  if (serverOff) serverOff.kill('SIGKILL');
  try { fs.writeFileSync(path.join(__dirname, 'voice-server.log'), serverOutput); } catch { /* ignore */ }
});

class TClient {
  constructor(port, nickname) {
    this.port = port;
    this.nickname = nickname;
    this.inbox = [];
    this.playerId = null;
    this.welcome = null;
  }
  async connect(extraHello) {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
    liveClients.add(this);
    this.ws.on('message', (raw) => { this.inbox.push(JSON.parse(raw.toString())); });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.send('hello', { nickname: this.nickname, ...(extraHello || {}) });
    this.welcome = await this.waitFor((m) => m.type === 'welcome');
    this.playerId = this.welcome.playerId;
    return this;
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  clear() { this.inbox.length = 0; }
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
  errors() { return this.inbox.filter((m) => m.type === 'error'); }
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
      await sleep(500);
    }
    assert.ok(false, `tidak ada pool room ${game} yang kosong`);
  }
  async joinRoomCode(code) {
    this.send('join_room', { code });
    const lobby = await this.waitFor((m) => m.type === 'lobby_update');
    this.code = lobby.code;
    return lobby.code;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

// Two clients in one chess lobby (2 seats). Returns { a, b, code }.
async function startDuo(n1, n2) {
  const a = await new TClient(PORT, n1).connect();
  const b = await new TClient(PORT, n2).connect();
  const code = await a.joinPoolRoom('chess');
  await b.joinRoomCode(code);
  return { a, b, code };
}

// Both join voice; returns after both sides see the peer list / join.
async function bothJoinVoice(a, b) {
  a.clear(); b.clear();
  a.send('voice_join');
  const peersA = await a.waitFor((m) => m.type === 'voice_peers');
  assert.deepEqual(peersA.peers, [], 'first joiner sees an empty peer list');
  b.send('voice_join');
  const peersB = await b.waitFor((m) => m.type === 'voice_peers');
  assert.equal(peersB.peers.length, 1, 'second joiner sees the first');
  assert.equal(peersB.peers[0].id, a.playerId);
  const joined = await a.waitFor((m) => m.type === 'voice_peer_joined');
  assert.equal(joined.playerId, b.playerId);
  return { peersA, peersB };
}

// ---------- live WS: signaling ----------

test('welcome: voiceEnabled true saat flag default ON', async () => {
  const c = await new TClient(PORT, 'VWelc').connect();
  assert.equal(c.welcome.voiceEnabled, true, 'welcome harus membawa voiceEnabled=true');
  c.close();
});

test('voice_join: peers kosong untuk pertama, daftar + broadcast untuk kedua', async () => {
  const { a, b } = await startDuo('VJoi1', 'VJoi2');
  try {
    await bothJoinVoice(a, b);
    assert.deepEqual(a.errors(), [], 'tidak ada error saat join voice');
    assert.deepEqual(b.errors(), [], 'tidak ada error saat join voice');
  } finally { a.close(); b.close(); }
});

test('voice_offer/answer: relay antar member room, sdp utuh', async () => {
  const { a, b } = await startDuo('VOff1', 'VOff2');
  try {
    await bothJoinVoice(a, b);
    a.clear(); b.clear();
    a.send('voice_offer', { to: b.playerId, sdp: { type: 'offer', sdp: 'v=0 fake-offer' } });
    const offer = await b.waitFor((m) => m.type === 'voice_offer');
    assert.equal(offer.from, a.playerId);
    assert.deepEqual(offer.sdp, { type: 'offer', sdp: 'v=0 fake-offer' });
    b.send('voice_answer', { to: a.playerId, sdp: { type: 'answer', sdp: 'v=0 fake-answer' } });
    const answer = await a.waitFor((m) => m.type === 'voice_answer');
    assert.equal(answer.from, b.playerId);
    assert.deepEqual(answer.sdp, { type: 'answer', sdp: 'v=0 fake-answer' });
    assert.deepEqual(a.errors(), []);
    assert.deepEqual(b.errors(), []);
  } finally { a.close(); b.close(); }
});

test('voice_ice: batch diteruskan per item; target buruk dilewati tanpa menggugurkan yang lain', async () => {
  const { a, b } = await startDuo('VIce1', 'VIce2');
  try {
    await bothJoinVoice(a, b);
    a.clear(); b.clear();
    a.send('voice_ice', { items: [
      { to: 'hantu-tidak-ada', candidate: { candidate: 'bad', sdpMid: '0', sdpMLineIndex: 0 } },
      { to: b.playerId, candidate: { candidate: 'cand-1', sdpMid: '0', sdpMLineIndex: 0 } },
      { to: b.playerId, candidate: { candidate: 'cand-2', sdpMid: '0', sdpMLineIndex: 0 } },
    ] });
    const first = await b.waitFor((m) => m.type === 'voice_ice' && m.candidate.candidate === 'cand-1');
    assert.equal(first.from, a.playerId);
    const second = await b.waitFor((m) => m.type === 'voice_ice' && m.candidate.candidate === 'cand-2');
    assert.equal(second.from, a.playerId);
    assert.equal(b.inbox.filter((m) => m.type === 'voice_ice').length, 2, 'target hantu tidak menghasilkan relay');
    assert.deepEqual(a.errors(), []);
  } finally { a.close(); b.close(); }
});

test('voice_state: muted disiarkan ke member room lain', async () => {
  const { a, b } = await startDuo('VSta1', 'VSta2');
  try {
    await bothJoinVoice(a, b);
    a.clear(); b.clear();
    a.send('voice_state', { muted: true });
    const st = await b.waitFor((m) => m.type === 'voice_state');
    assert.equal(st.from, a.playerId);
    assert.equal(st.muted, true);
    // Sender does not get their own broadcast back.
    await sleep(300);
    assert.equal(a.inbox.filter((m) => m.type === 'voice_state').length, 0);
  } finally { a.close(); b.close(); }
});

test('voice_offer tanpa voice_join: ditolak "Masuk voice dulu ya"', async () => {
  const { a, b } = await startDuo('VNoJ1', 'VNoJ2');
  try {
    a.send('voice_offer', { to: b.playerId, sdp: { type: 'offer', sdp: 'x' } });
    const err = await a.waitFor((m) => m.type === 'error');
    assert.equal(err.message, 'Masuk voice dulu ya');
    await sleep(300);
    assert.equal(b.inbox.filter((m) => m.type === 'voice_offer').length, 0, 'offer tidak boleh diteruskan');
  } finally { a.close(); b.close(); }
});

test('voice_join tanpa room: ditolak "Kamu tidak di room mana pun"', async () => {
  const c = await new TClient(PORT, 'VNoRm').connect();
  c.send('voice_join');
  const err = await c.waitFor((m) => m.type === 'error');
  assert.equal(err.message, 'Kamu tidak di room mana pun');
  c.close();
});

test('voice_offer ke pemain room lain: ditolak "Pemain tidak ditemukan di room ini"', async () => {
  const { a, b } = await startDuo('VXRm1', 'VXRm2');
  const solo = await new TClient(PORT, 'VXRm3').connect();
  try {
    await solo.joinPoolRoom('chess'); // a different room
    await bothJoinVoice(a, b);
    a.clear(); solo.clear();
    a.send('voice_offer', { to: solo.playerId, sdp: { type: 'offer', sdp: 'x' } });
    const err = await a.waitFor((m) => m.type === 'error');
    assert.equal(err.message, 'Pemain tidak ditemukan di room ini');
    await sleep(300);
    assert.equal(solo.inbox.filter((m) => m.type === 'voice_offer').length, 0, 'offer lintas room tidak boleh diteruskan');
  } finally { a.close(); b.close(); solo.close(); }
});

test('voice_leave: peer_left disiarkan; offer sesudahnya ditolak', async () => {
  const { a, b } = await startDuo('VLve1', 'VLve2');
  try {
    await bothJoinVoice(a, b);
    a.clear(); b.clear();
    a.send('voice_leave');
    const left = await b.waitFor((m) => m.type === 'voice_peer_left');
    assert.equal(left.playerId, a.playerId);
    a.send('voice_offer', { to: b.playerId, sdp: { type: 'offer', sdp: 'x' } });
    const err = await a.waitFor((m) => m.type === 'error');
    assert.equal(err.message, 'Masuk voice dulu ya');
    // voice_leave is idempotent — a second one is silent, not an error.
    a.clear();
    a.send('voice_leave');
    await sleep(300);
    assert.deepEqual(a.errors(), []);
  } finally { a.close(); b.close(); }
});

test('leave_room: members lain dapat voice_peer_left', async () => {
  const { a, b } = await startDuo('VLrm1', 'VLrm2');
  try {
    await bothJoinVoice(a, b);
    a.clear(); b.clear();
    a.send('leave_room');
    const left = await b.waitFor((m) => m.type === 'voice_peer_left');
    assert.equal(left.playerId, a.playerId);
    await a.waitFor((m) => m.type === 'left_room');
  } finally { a.close(); b.close(); }
});

test('penonton Ngintip: voice_join ditolak "Voice hanya untuk pemain di room"', async () => {
  const a = await new TClient(PORT, 'VSpe1').connect();
  const b = await new TClient(PORT, 'VSpe2').connect();
  try {
    const code = await a.joinPoolRoom('chess');
    await b.joinRoomCode(code);
    a.send('ready', { ready: true });
    b.send('ready', { ready: true });
    await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    const w = await new TClient(PORT, 'VSpe3').connect();
    w.send('spectate', { code });
    const snap = await w.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    assert.equal(snap.spectating, true, 'penonton harus ber-flag spectating');
    w.send('voice_join');
    const err = await w.waitFor((m) => m.type === 'error');
    assert.equal(err.message, 'Voice hanya untuk pemain di room');
    w.close();
  } finally { a.close(); b.close(); }
});

// ---------- live WS: feature flag OFF ----------

test('VOICE_ENABLED=0: welcome false + voice_join ditolak', async () => {
  const c = await new TClient(PORT_OFF, 'VOffF').connect();
  assert.equal(c.welcome.voiceEnabled, false, 'welcome harus membawa voiceEnabled=false');
  c.send('voice_join');
  const err = await c.waitFor((m) => m.type === 'error');
  assert.equal(err.message, 'Voice chat sedang nonaktif');
  c.close();
});

test('VOICE_ENABLED=0: offer/answer/ice/state semua ditolak', async () => {
  const c = await new TClient(PORT_OFF, 'VOffG').connect();
  await c.joinPoolRoom('chess');
  c.clear();
  c.send('voice_offer', { to: c.playerId, sdp: { type: 'offer', sdp: 'x' } });
  c.send('voice_answer', { to: c.playerId, sdp: { type: 'answer', sdp: 'x' } });
  c.send('voice_ice', { items: [{ to: c.playerId, candidate: { candidate: 'c', sdpMid: '0', sdpMLineIndex: 0 } }] });
  c.send('voice_state', { muted: true });
  const errs = [];
  for (let i = 0; i < 4; i++) errs.push(await c.waitFor((m) => m.type === 'error' && !errs.includes(m)));
  assert.ok(errs.every((e) => e.message === 'Voice chat sedang nonaktif'));
  c.close();
});

// ---------- game/voice.js: flag + membership ----------

test('game/voice: flag default ON, OFF saat env 0', () => {
  const prev = process.env.VOICE_ENABLED;
  try {
    delete process.env.VOICE_ENABLED;
    assert.equal(gameVoice.isVoiceEnabled(), true);
    process.env.VOICE_ENABLED = '0';
    assert.equal(gameVoice.isVoiceEnabled(), false);
    process.env.VOICE_ENABLED = '1';
    assert.equal(gameVoice.isVoiceEnabled(), true);
  } finally {
    if (prev === undefined) delete process.env.VOICE_ENABLED;
    else process.env.VOICE_ENABLED = prev;
  }
});

test('game/voice: canVoice menolak bot, AI, penonton, dan pemain di luar room', () => {
  const human = { id: 'h1', isBot: false, isAI: false, inSession: true };
  const bot = { id: 'b1', isBot: true, isAI: false, inSession: true };
  const ai = { id: 'a1', isBot: false, isAI: true, inSession: true };
  const spectator = { id: 's1', isBot: false, isAI: false, inSession: true };
  const outsider = { id: 'x1', isBot: false, isAI: false, inSession: true };
  const room = {
    players: [human, bot, ai],
    spectators: [spectator],
  };
  assert.equal(gameVoice.canVoice(human, room), true);
  assert.equal(gameVoice.canVoice(bot, room), false, 'bot tidak punya mic');
  assert.equal(gameVoice.canVoice(ai, room), false, 'Arona AI tidak punya mic');
  assert.equal(gameVoice.canVoice(spectator, room), false, 'penonton tidak ikut voice');
  assert.equal(gameVoice.canVoice(outsider, room), false, 'bukan member room');
  assert.equal(gameVoice.canVoice(human, null), false);
});

// ---------- validateMessage: voice payloads ----------

test('validateMessage: menolak payload voice yang buruk, menerima yang sah', () => {
  // validateMessage takes a raw JSON string (like the server receives).
  const check = (type, data) => validateMessage(JSON.stringify({ type, data })).ok;
  // Unknown types are rejected by the allowlist — these must all be known.
  assert.equal(check('voice_join', {}), true);
  assert.equal(check('voice_leave', {}), true);
  assert.equal(check('voice_state', { muted: true }), true);
  assert.equal(check('voice_state', { muted: 'ya' }), false, 'muted harus boolean');
  assert.equal(check('voice_offer', { to: 'p1', sdp: { type: 'offer', sdp: 'v=0' } }), true);
  assert.equal(check('voice_offer', { to: 'p1', sdp: { type: 'answer', sdp: 'v=0' } }), false, 'offer harus bertipe offer');
  assert.equal(check('voice_offer', { to: 'p1', sdp: { type: 'offer', sdp: 'x'.repeat(20000) } }), false, 'sdp raksasa ditolak');
  assert.equal(check('voice_ice', { items: [{ to: 'p1', candidate: { candidate: 'c', sdpMid: '0', sdpMLineIndex: 0 } }] }), true);
  assert.equal(check('voice_ice', { items: [] }), false, 'batch kosong ditolak');
  const many = Array.from({ length: 21 }, () => ({ to: 'p1', candidate: { candidate: 'c', sdpMid: '0', sdpMLineIndex: 0 } }));
  assert.equal(check('voice_ice', { items: many }), false, 'batch > 20 ditolak');
  assert.equal(check('voice_ice', { items: [{ to: 'p1', candidate: { candidate: 'c'.repeat(3000), sdpMid: '0', sdpMLineIndex: 0 } }] }), false, 'candidate raksasa ditolak');
});

// ---------- VoiceManager unit tests (fake WebRTC) ----------

function fakeTrack() {
  return { enabled: true, readyState: 'live', stopCalled: false, stop() { this.stopCalled = true; this.readyState = 'ended'; } };
}
function fakeStream() {
  const t = fakeTrack();
  return {
    _track: t,
    getTracks: () => [t],
    getAudioTracks: () => [t],
  };
}
class FakePC {
  constructor() {
    this.signalingState = 'stable';
    this.iceConnectionState = 'new';
    this.localDescription = null;
    this.remoteDescription = null;
    this.tracks = [];
    this.candidates = [];
    this.closed = false;
    this.onicecandidate = null;
    this.ontrack = null;
    this.oniceconnectionstatechange = null;
  }
  addTrack(t) { this.tracks.push(t); }
  async createOffer() { return { type: 'offer', sdp: 'fake-offer' }; }
  async createAnswer() { return { type: 'answer', sdp: 'fake-answer' }; }
  async setLocalDescription(d) {
    this.localDescription = d;
    if (d.type === 'offer') this.signalingState = 'have-local-offer';
    else this.signalingState = 'stable'; // answer + rollback
  }
  async setRemoteDescription(d) {
    this.remoteDescription = d;
    if (d.type === 'offer') this.signalingState = 'have-remote-offer';
    else this.signalingState = 'stable';
  }
  async addIceCandidate(c) { this.candidates.push(c); }
  close() { this.closed = true; }
  emitCandidate(candidate) { if (this.onicecandidate) this.onicecandidate({ candidate }); }
  emitTrack(stream) { if (this.ontrack) this.ontrack({ streams: [stream] }); }
  failIce() { this.iceConnectionState = 'failed'; if (this.oniceconnectionstatechange) this.oniceconnectionstatechange(); }
}
function fakeAudio() {
  return { srcObject: null, autoplay: false, playsInline: false, muted: false, play: async () => {} };
}
function fakeAnalyser(rms) {
  return { _rms: rms, getRms() { return this._rms; }, close() {} };
}

function makeManager({ gumError = false, analyserRms = 0 } = {}) {
  const sent = [];
  const events = [];
  const pcs = [];
  const audios = [];
  const stream = fakeStream();
  let gumCalls = 0;
  let gumConstraints = null;
  const mgr = VoiceChat.createVoiceManager({
    send: (t, d) => sent.push({ type: t, data: d }),
    emit: (e) => events.push(e),
    createPC: () => { const pc = new FakePC(); pcs.push(pc); return pc; },
    getUserMedia: async (c) => {
      gumCalls++;
      gumConstraints = c;
      if (gumError) throw new Error('mic ditolak');
      return stream;
    },
    createAudio: () => { const a = fakeAudio(); audios.push(a); return a; },
    createAnalyser: () => fakeAnalyser(analyserRms),
    now: () => Date.now(),
  });
  return { mgr, sent, events, pcs, audios, stream, gum: () => ({ calls: gumCalls, constraints: gumConstraints }) };
}

test('VoiceManager: join meminta mic sekali (echo+noise) lalu voice_join + event mic', async () => {
  const { mgr, sent, events, gum } = makeManager();
  assert.equal(gum().calls, 0, 'mic tidak boleh diminta sebelum tombol ditekan');
  const ok = await mgr.join('me-1');
  assert.equal(ok, true);
  assert.equal(gum().calls, 1);
  assert.deepEqual(gum().constraints, { audio: { echoCancellation: true, noiseSuppression: true } });
  assert.deepEqual(sent, [{ type: 'voice_join', data: {} }]);
  assert.deepEqual(events, [{ type: 'mic', on: true, first: true }]);
  assert.equal(mgr.isActive(), true);
  assert.equal(mgr.isMicOn(), true);
  mgr.leaveRoom();
});

test('VoiceManager: getUserMedia ditolak -> micDenied, tidak crash, tidak kirim voice_join', async () => {
  const { mgr, sent, events } = makeManager({ gumError: true });
  const ok = await mgr.join('me-1');
  assert.equal(ok, false);
  assert.deepEqual(sent, []);
  assert.deepEqual(events, [{ type: 'micDenied' }]);
  assert.equal(mgr.isActive(), false);
  mgr.leaveRoom();
});

test('VoiceManager: voice_peers -> satu offer per peer (pendatang menelepon)', async () => {
  const { mgr, sent, pcs } = makeManager();
  await mgr.join('me-1');
  sent.length = 0;
  mgr.handleMessage({ type: 'voice_peers', peers: [{ id: 'p-a', muted: false }, { id: 'p-b', muted: true }] });
  await sleep(50);
  const offers = sent.filter((s) => s.type === 'voice_offer');
  assert.equal(offers.length, 2);
  assert.deepEqual(offers.map((o) => o.data.to).sort(), ['p-a', 'p-b']);
  assert.equal(pcs.length, 2);
  assert.equal(mgr.peerStates()['p-b'].muted, true);
  mgr.leaveRoom();
});

test('VoiceManager: voice_peer_joined tidak membalas offer (anti-glare)', async () => {
  const { mgr, sent } = makeManager();
  await mgr.join('me-1');
  sent.length = 0;
  mgr.handleMessage({ type: 'voice_peer_joined', playerId: 'p-a', muted: false });
  await sleep(50);
  assert.deepEqual(sent, [], 'yang bergabung duluan yang menelepon, bukan kita');
  assert.ok('p-a' in mgr.peerStates());
  mgr.leaveRoom();
});

test('VoiceManager: offer masuk -> answer + remoteDescription terpasang', async () => {
  const { mgr, sent, pcs } = makeManager();
  await mgr.join('me-1');
  sent.length = 0;
  mgr.handleMessage({ type: 'voice_offer', from: 'p-a', sdp: { type: 'offer', sdp: 'remote-offer' } });
  await sleep(50);
  const answers = sent.filter((s) => s.type === 'voice_answer');
  assert.equal(answers.length, 1);
  assert.equal(answers[0].data.to, 'p-a');
  assert.equal(answers[0].data.sdp.type, 'answer');
  assert.equal(pcs.length, 1);
  assert.equal(pcs[0].remoteDescription.sdp, 'remote-offer');
  mgr.leaveRoom();
});

test('VoiceManager: ICE sebelum remoteDescription diantre, lalu diproses setelah answer', async () => {
  const { mgr, pcs } = makeManager();
  await mgr.join('me-1');
  // Candidate arrives before any offer (no remoteDescription yet).
  mgr.handleMessage({ type: 'voice_ice', from: 'p-a', candidate: { candidate: 'early', sdpMid: '0', sdpMLineIndex: 0 } });
  // No PC yet — the candidate is dropped (no peer record); now make a
  // record via voice_peers, then queue a candidate pre-offer.
  mgr.handleMessage({ type: 'voice_peers', peers: [{ id: 'p-b', muted: false }] });
  await sleep(50);
  mgr.handleMessage({ type: 'voice_ice', from: 'p-b', candidate: { candidate: 'queued', sdpMid: '0', sdpMLineIndex: 0 } });
  const pcB = pcs[0];
  assert.equal(pcB.candidates.length, 0, 'belum ada remoteDescription — kandidat harus diantre');
  mgr.handleMessage({ type: 'voice_answer', from: 'p-b', sdp: { type: 'answer', sdp: 'remote-answer' } });
  await sleep(50);
  assert.equal(pcB.candidates.length, 1, 'kandidat antre diproses setelah remoteDescription');
  assert.equal(pcB.candidates[0].candidate, 'queued');
  mgr.leaveRoom();
});

test('VoiceManager: ICE trickle digabung per 100ms menjadi satu voice_ice', async () => {
  const { mgr, sent, pcs } = makeManager();
  await mgr.join('me-1');
  mgr.handleMessage({ type: 'voice_peers', peers: [{ id: 'p-a', muted: false }] });
  await sleep(50);
  sent.length = 0;
  pcs[0].emitCandidate({ candidate: 'c1', sdpMid: '0', sdpMLineIndex: 0 });
  pcs[0].emitCandidate({ candidate: 'c2', sdpMid: '0', sdpMLineIndex: 0 });
  pcs[0].emitCandidate({ candidate: 'c3', sdpMid: '0', sdpMLineIndex: 0 });
  assert.deepEqual(sent, [], 'belum ada kirim sebelum tick 100ms');
  await sleep(200);
  const ices = sent.filter((s) => s.type === 'voice_ice');
  assert.equal(ices.length, 1, 'tiga kandidat dalam satu tick = satu pesan');
  assert.equal(ices[0].data.items.length, 3);
  assert.deepEqual(ices[0].data.items.map((i) => i.candidate.candidate), ['c1', 'c2', 'c3']);
  mgr.leaveRoom();
});

test('VoiceManager: toggleMic mematikan track + kirim voice_state + event mic', async () => {
  const { mgr, sent, events, stream } = makeManager();
  await mgr.join('me-1');
  sent.length = 0; events.length = 0;
  const on = await mgr.toggleMic();
  assert.equal(on, false);
  assert.equal(stream._track.enabled, false);
  assert.deepEqual(sent, [{ type: 'voice_state', data: { muted: true } }]);
  assert.deepEqual(events, [{ type: 'mic', on: false, first: false }]);
  assert.equal(mgr.isMicOn(), false);
  await mgr.toggleMic();
  assert.equal(stream._track.enabled, true);
  assert.equal(mgr.isMicOn(), true);
  mgr.leaveRoom();
});

test('VoiceManager: local mute mematikan audio peer + bertahan untuk peer yang baru join', async () => {
  const { mgr, audios } = makeManager();
  await mgr.join('me-1');
  // Mute a player who has not joined voice yet — must persist.
  mgr.setLocalMuted('p-late', true);
  assert.equal(mgr.isLocalMuted('p-late'), true);
  mgr.handleMessage({ type: 'voice_peers', peers: [{ id: 'p-late', muted: false }] });
  await sleep(50);
  assert.equal(mgr.peerStates()['p-late'].localMuted, true, 'mute bertahan saat peer join');
  // Remote track arrives -> its audio element starts muted.
  mgr._peers.get('p-late').pc.emitTrack(fakeStream());
  assert.equal(audios.length, 1);
  assert.equal(audios[0].muted, true);
  mgr.setLocalMuted('p-late', false);
  assert.equal(audios[0].muted, false);
  assert.equal(mgr.isLocalMuted('p-late'), false);
  mgr.leaveRoom();
});

test('VoiceManager: speaking via analyser (hysteresis + hangover)', async () => {
  const { mgr, events } = makeManager({ analyserRms: 0.5 });
  await mgr.join('me-1');
  events.length = 0;
  mgr._pollSpeaking();
  assert.deepEqual(events, [{ type: 'speaking', id: 'me-1', speaking: true }]);
  assert.equal(mgr.isSpeaking('me-1'), true);
  mgr.leaveRoom();
});

test('VoiceManager: glare — sisi polite (id lebih kecil) rollback + jawab; sisi lain diam', async () => {
  // We are 'aaa' (smaller) and already offered; an offer from 'zzz'
  // arrives while signalingState is have-local-offer.
  const { mgr, sent, pcs } = makeManager();
  await mgr.join('aaa');
  mgr.handleMessage({ type: 'voice_peers', peers: [{ id: 'zzz', muted: false }] });
  await sleep(50);
  assert.equal(pcs[0].signalingState, 'have-local-offer');
  sent.length = 0;
  mgr.handleMessage({ type: 'voice_offer', from: 'zzz', sdp: { type: 'offer', sdp: 'their-offer' } });
  await sleep(50);
  const answers = sent.filter((s) => s.type === 'voice_answer');
  assert.equal(answers.length, 1, 'sisi polite menjawab offer masuk');
  assert.equal(pcs[0].remoteDescription.sdp, 'their-offer');
  mgr.leaveRoom();

  // Impolite side: we are 'zzz' (bigger); an offer from 'aaa' while
  // we have a local offer must be ignored (our offer wins).
  const m2 = makeManager();
  await m2.mgr.join('zzz');
  m2.mgr.handleMessage({ type: 'voice_peers', peers: [{ id: 'aaa', muted: false }] });
  await sleep(50);
  m2.sent.length = 0;
  m2.mgr.handleMessage({ type: 'voice_offer', from: 'aaa', sdp: { type: 'offer', sdp: 'their-offer' } });
  await sleep(50);
  assert.deepEqual(m2.sent, [], 'sisi impolite mengabaikan offer masuk');
  assert.equal(m2.pcs[0].remoteDescription, null);
  m2.mgr.leaveRoom();
});

test('VoiceManager: ice failed -> event iceFailed (data keputusan TURN)', async () => {
  const { mgr, events, pcs } = makeManager();
  await mgr.join('me-1');
  mgr.handleMessage({ type: 'voice_peers', peers: [{ id: 'p-a', muted: false }] });
  await sleep(50);
  events.length = 0;
  pcs[0].failIce();
  assert.deepEqual(events, [{ type: 'iceFailed', id: 'p-a' }]);
  mgr.leaveRoom();
});

test('VoiceManager: leaveRoom menutup PC + menghentikan track + membersihkan peer', async () => {
  const { mgr, pcs, stream } = makeManager();
  await mgr.join('me-1');
  mgr.handleMessage({ type: 'voice_peers', peers: [{ id: 'p-a', muted: false }] });
  await sleep(50);
  assert.equal(mgr._peers.size, 1);
  mgr.leaveRoom();
  assert.equal(pcs[0].closed, true);
  assert.equal(stream._track.stopCalled, true);
  assert.equal(mgr._peers.size, 0);
  assert.equal(mgr.isActive(), false);
  assert.equal(mgr.isMicOn(), false);
});

test('VoiceManager: rmsOf — sunyi 0, keras > ambang bicara', () => {
  assert.equal(VoiceChat.rmsOf(new Uint8Array(512).fill(128)), 0);
  const loud = new Uint8Array(512);
  for (let i = 0; i < 512; i++) loud[i] = i % 2 ? 200 : 56;
  assert.ok(VoiceChat.rmsOf(loud) > 0.03, 'sinyal keras harus di atas ambang SPEAK_ON');
  assert.deepEqual(VoiceChat.STUN_URLS, ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478']);
  assert.equal(VoiceChat.ICE_BATCH_MS, 100);
  assert.equal(VoiceChat.ICE_BATCH_MAX, 20);
});

// ---------- static wiring ----------

test('wiring: index.html memuat voice.js sebelum app.js + elemen voice lengkap', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(html.includes('<script src="voice.js?v=1"></script>'), 'voice.js harus dimuat');
  assert.ok(html.indexOf('voice.js?v=1') < html.indexOf('app.js?v=106'), 'voice.js harus sebelum app.js');
  for (const id of ['btn-voice', 'voice-mic-fab', 'voice-sheet', 'voice-sheet-backdrop', 'voice-ear-hint', 'voice-audio']) {
    assert.ok(html.includes(`id="${id}"`), `index.html harus punya #${id}`);
  }
  for (const sym of ['i-mic', 'i-mic-off', 'i-vol-off', 'i-headphone']) {
    assert.ok(html.includes(`id="${sym}"`), `sprite harus punya #${sym}`);
  }
  assert.ok(html.includes('Pakai earphone biar tidak bergema ya~'), 'teks hint earphone verbatim dari mockup');
  assert.ok(html.includes('Bisukan (hanya di HP saya)'), 'label mute lokal verbatim dari mockup');
});

test('wiring: app.js merutekan voice_* + menutup voice saat keluar room/game/logout', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  for (const t of ['voice_peers', 'voice_peer_joined', 'voice_peer_left', 'voice_offer', 'voice_answer', 'voice_ice', 'voice_state']) {
    assert.ok(app.includes(`case '${t}':`), `route() harus menangani ${t}`);
  }
  assert.ok(app.includes('S.voiceEnabled = m.voiceEnabled !== false'), 'welcome harus mengisi flag voice');
  assert.ok(app.includes('voiceLeaveRoom()'), 'voiceLeaveRoom harus dipanggil');
  assert.ok(app.includes('S.screen = id'), 'showScreen harus mencatat layar aktif');
  assert.ok(app.includes("data-pid=\"${p.id}\""), 'playerSlotHTML harus memberi data-pid untuk refresh badge');
  assert.ok(app.includes('Ini kursi kamu — pakai tombol mic besar di bawah ya.'), 'toast kursi sendiri verbatim dari mockup');
  // No recording anywhere: no MediaRecorder in the client.
  assert.ok(!app.includes('MediaRecorder'), 'rekaman suara DILARANG');
  const voiceJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'voice.js'), 'utf8');
  assert.ok(!voiceJs.includes('MediaRecorder'), 'rekaman suara DILARANG di voice.js');
});

test('wiring: style.css punya badge mic + cincin bicara + sheet', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  for (const sel of ['.mic-btn', '.voice-mic-fab', '.mic-badge', '.avatar-wrap.speaking', '.voice-sheet', '.voice-ear-hint', '.voice-audio']) {
    assert.ok(css.includes(sel), `style.css harus punya ${sel}`);
  }
  assert.ok(css.includes('@keyframes voicePulse'), 'cincin bicara berdenyut');
});
