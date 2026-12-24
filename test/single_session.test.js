'use strict';
// Single session (profile sync, Tahap D, plan §6) — one verified uid
// holds ONE device session: a login from a new device kicks the old
// one ({ type: 'session_replaced' } + socket close, room cleanup via
// the existing 'close' path). Same sessionId = same-device reconnect
// (silent rebind, no kick). Guests and Arona AI are never tracked
// and never kicked. A hello with a bad token kicks nobody.
//
// NOTE on the file name: the plan calls this test/session.test.js,
// but that file already exists (Misi 9 room/session flow tests) —
// this file is test/single_session.test.js instead, so nothing is
// overwritten. Ports: 3262 main (3260 claim_abuse, 3261 profile_sync),
// 3266 audit-log server (test 7 only).
//
// Verified logins use the same test-only seam as profile_sync.test.js:
// FIREBASE_PROJECT_ID + TEST_AUTH_PUBKEY (server.js) + RS256 tokens
// minted here with the matching test keypair.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3262;
const PROJECT = 'arena-test-project';
const AI_TOKEN = 'test-ai-token';
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const otherKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeToken(sub, key, name) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: 'testkid', typ: 'JWT' };
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT, sub, iat: now, exp: now + 3600,
  };
  if (name) payload.name = name;
  const body = `${b64(header)}.${b64(payload)}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(body), key || privateKey).toString('base64url');
  return `${body}.${sig}`;
}

let server = null;
function startServer() {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), TEST_RUN_ID: RUN_ID, COUNTDOWN_MS: '300',
      FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem, AI_TOKEN,
      RECONNECT_GRACE_MS: '300',
    },
    stdio: 'ignore',
  });
}
async function waitHealthy(port = PORT, runId = RUN_ID) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (res.ok && (await res.text()).trim() === `ok ${runId}`) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server tidak sehat di port ${port} (mungkin dipakai server lain)`);
}

// Audit hash (same 12-hex SHA-256 prefix the server logs): lets the
// test match a log line to the uid/sessionId it sent, without the
// server ever printing a raw value.
const sha12 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 12);

// Audit-log server (test 7 only): a second server on LOG_PORT whose
// stdout is piped, so the test can read the JSON audit lines
// (session_replaced / hello / account_loaded) the server prints.
const LOG_PORT = 3266;
const LOG_RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function startLogServer(logLines) {
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(LOG_PORT), TEST_RUN_ID: LOG_RUN_ID, COUNTDOWN_MS: '300',
      FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem, AI_TOKEN,
      RECONNECT_GRACE_MS: '300',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let buf = '';
  proc.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    const parts = buf.split('\n');
    buf = parts.pop();
    for (const line of parts) { if (line.trim()) logLines.push(line); }
  });
  return proc;
}

let seq = 0;
class TClient {
  constructor(nickname) {
    this.nickname = (nickname || 'Pemain') + (++seq);
    this.inbox = [];
    this.waiters = [];
    this.closed = false;
    this.playerId = null;
    this.code = null;
  }
  async connect(port = PORT) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}`);
    this.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'welcome') this.playerId = m.playerId;
      if (m.type === 'lobby_update') this.code = m.code;
      this.inbox.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
    this.ws.on('close', () => { this.closed = true; });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    return this;
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  waitFor(fn, timeout = 8000) {
    const hit = this.inbox.find(fn);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout menunggu pesan')), timeout);
      this.waiters.push((m) => {
        if (fn(m)) { clearTimeout(timer); resolve(m); return true; }
        return false;
      });
    });
  }
  async waitClosed(timeout = 5000) {
    if (this.closed) return true;
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (this.closed) return true;
      await sleep(50);
    }
    return false;
  }
  async hello({ uid: sub, sessionId, aiToken } = {}) {
    const data = { nickname: this.nickname };
    // The test token mints the client's nickname as the verified
    // Google display name (Sensei 2026-11-08: the account nickname
    // comes from the token, so tests that assert it must carry it).
    if (sub) data.idToken = makeToken(sub, undefined, this.nickname);
    if (sessionId) data.sessionId = sessionId;
    if (aiToken) data.aiToken = aiToken;
    this.send('hello', data);
    return this.waitFor((m) => m.type === 'welcome');
  }
  // Rejoin an existing transient player on a NEW socket, without a
  // hello first (the allbot.test.js pattern). Verified players must
  // prove the uid with a fresh idToken.
  async rejoin({ uid: sub, playerId, code } = {}) {
    const data = { playerId };
    if (code) data.code = code;
    if (sub) data.idToken = makeToken(sub);
    this.send('rejoin', data);
    return this.waitFor((m) => m.type === 'welcome' && m.rejoined === true);
  }
  async joinEmptyPoolRoom(game) {
    this.send('list_rooms');
    const list = await this.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.game === game
      && r.status === 'lobby' && r.players.length === 0);
    assert.ok(room, `tidak ada pool room ${game} yang kosong`);
    this.send('join_room', { code: room.code });
    await this.waitFor((m) => m.type === 'lobby_update');
    return room.code;
  }
  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

test.before(async () => {
  server = startServer();
  await waitHealthy();
});
test.after(() => { if (server) server.kill('SIGKILL'); });

// ---------- (1) sessionId berbeda -> tendang ----------

test('single_session (1): dua hello satu uid sessionId berbeda -> pertama terima session_replaced lalu tertutup, kedua hidup', { timeout: 30000 }, async () => {
  const a = await new TClient('SatuA').connect();
  const b = await new TClient('SatuB').connect();
  try {
    const wa = await a.hello({ uid: 'uid-sesi-1', sessionId: 'dev-A' });
    assert.equal(wa.loggedIn, true);
    const wb = await b.hello({ uid: 'uid-sesi-1', sessionId: 'dev-B' });
    assert.equal(wb.loggedIn, true, 'perangkat B login normal');
    const replaced = await a.waitFor((m) => m.type === 'session_replaced');
    assert.equal(replaced.type, 'session_replaced');
    assert.equal(await a.waitClosed(), true, 'socket pertama tertutup setelah session_replaced');
    assert.equal(b.closed, false, 'socket kedua tetap hidup');
    // The survivor still works: a room list answers on it.
    b.send('list_rooms');
    await b.waitFor((m) => m.type === 'room_list');
  } finally {
    a.close();
    b.close();
  }
});

// ---------- (2) sessionId sama -> tidak ditendang ----------

test('single_session (2): hello ulang sessionId SAMA -> tidak ditendang, pemain tetap di room', { timeout: 30000 }, async () => {
  const a = await new TClient('DuaA').connect();
  const a2 = await new TClient('DuaA2').connect();
  try {
    await a.hello({ uid: 'uid-sesi-2', sessionId: 'dev-sama' });
    const code = await a.joinEmptyPoolRoom('chess');
    await a2.hello({ uid: 'uid-sesi-2', sessionId: 'dev-sama' });
    await sleep(500);
    assert.equal(a.closed, false, 'socket pertama tidak tertutup (reconnect perangkat sama)');
    assert.equal(a2.closed, false);
    assert.ok(!a.inbox.some((m) => m.type === 'session_replaced'), 'tidak ada session_replaced');
    assert.ok(!a2.inbox.some((m) => m.type === 'session_replaced'), 'tidak ada session_replaced');
    // The first player is still a member of the room it joined.
    const watcher = await new TClient('DuaW').connect();
    try {
      await watcher.hello({ nickname: 'Watcher', uid: 'uid-watch-2', sessionId: 'sess-watch-2' });
      watcher.send('list_rooms');
      const list = await watcher.waitFor((m) => m.type === 'room_list');
      const room = list.rooms.find((r) => r.code === code);
      // The room list names members by nickname (not id).
      assert.ok(room.players.includes(a.nickname), 'pemain pertama tetap anggota room');
    } finally { watcher.close(); }
  } finally {
    a.close();
    a2.close();
  }
});

// ---------- (3) uid berbeda tidak saling menendang (single session per-uid) ----------

test('single_session (3): dua uid BERBEDA login bersamaan -> tidak ada tendangan', { timeout: 30000 }, async () => {
  const a = await new TClient('TamuA').connect();
  const b = await new TClient('TamuB').connect();
  try {
    await a.hello({ nickname: 'SatuA', uid: 'uid-sesi-3a', sessionId: 'dev-3a' });
    await b.hello({ nickname: 'SatuB', uid: 'uid-sesi-3b', sessionId: 'dev-3b' });
    await sleep(500);
    assert.equal(a.closed, false);
    assert.equal(b.closed, false);
    assert.ok(!a.inbox.some((m) => m.type === 'session_replaced'));
    assert.ok(!b.inbox.some((m) => m.type === 'session_replaced'));
  } finally {
    a.close();
    b.close();
  }
});

// ---------- (4) Arona AI tidak pernah ditendang ----------

test('single_session (4): Arona AI tidak pernah ditendang oleh hello manusia (dan sebaliknya)', { timeout: 30000 }, async () => {
  const ai = await new TClient('Arona').connect();
  const human1 = await new TClient('ManusA').connect();
  const human2 = await new TClient('ManusB').connect();
  try {
    const wai = await ai.hello({ aiToken: AI_TOKEN });
    assert.equal(wai.isAI, true);
    await human1.hello({ uid: 'uid-sesi-4', sessionId: 'dev-H1' });
    await sleep(300);
    assert.equal(ai.closed, false, 'hello manusia tidak menendang AI');
    // A second human device kicks the first human — but not the AI.
    await human2.hello({ uid: 'uid-sesi-4', sessionId: 'dev-H2' });
    await human1.waitFor((m) => m.type === 'session_replaced');
    assert.equal(await human1.waitClosed(), true, 'manusia pertama tertendang');
    assert.equal(ai.closed, false, 'AI tetap hidup saat manusia tertendang');
    assert.equal(human2.closed, false);
    assert.ok(!ai.inbox.some((m) => m.type === 'session_replaced'));
    // And the reverse: an AI re-hello never kicks the human.
    const ai2 = await new TClient('Arona2').connect();
    try {
      await ai2.hello({ aiToken: AI_TOKEN });
      await sleep(500);
      assert.equal(human2.closed, false, 'hello AI tidak menendang manusia');
      assert.ok(!human2.inbox.some((m) => m.type === 'session_replaced'));
    } finally { ai2.close(); }
  } finally {
    ai.close();
    human1.close();
    human2.close();
  }
});

// ---------- (5) token buruk tidak menendang ----------

test('single_session (5): hello token buruk -> tidak menendang sesi siapa pun', { timeout: 30000 }, async () => {
  const a = await new TClient('LimaA').connect();
  const bad = await new TClient('LimaBd').connect();
  try {
    await a.hello({ uid: 'uid-sesi-5', sessionId: 'dev-baik' });
    // Garbage token (fails verification) for the same uid.
    bad.send('hello', { nickname: 'Nyerang', idToken: 'token-palsu-1234567890', sessionId: 'dev-jahat' });
    const err = await bad.waitFor((m) => m.type === 'error');
    assert.match(err.message, /Login tidak valid/);
    await sleep(500);
    assert.equal(a.closed, false, 'sesi asli tetap hidup');
    assert.ok(!a.inbox.some((m) => m.type === 'session_replaced'));
    // A well-formed token signed by a DIFFERENT key is also refused.
    const bad2 = await new TClient('LimaB2').connect();
    try {
      bad2.send('hello', { nickname: 'Nyerang2', idToken: makeToken('uid-sesi-5', otherKey), sessionId: 'dev-jahat-2' });
      await bad2.waitFor((m) => m.type === 'error');
      await sleep(500);
      assert.equal(a.closed, false, 'sesi asli tetap hidup (tanda tangan salah)');
      assert.ok(!a.inbox.some((m) => m.type === 'session_replaced'));
    } finally { bad2.close(); }
  } finally {
    a.close();
    bad.close();
  }
});

// ---------- (6) pemain ditendang di dalam room ----------

test('single_session (6): pemain ditendang saat di room -> room dibersihkan lewat jalur close yang sudah ada', { timeout: 30000 }, async () => {
  const a = await new TClient('EnamA').connect();
  const b = await new TClient('EnamB').connect();
  try {
    await a.hello({ uid: 'uid-sesi-6', sessionId: 'dev-lama' });
    const code = await a.joinEmptyPoolRoom('chess');
    await b.hello({ uid: 'uid-sesi-6', sessionId: 'dev-baru' });
    await a.waitFor((m) => m.type === 'session_replaced');
    assert.equal(await a.waitClosed(), true, 'socket lama tertutup');
    // The reconnect grace is 300ms in this server, so the room
    // empties through the normal expireGrace path shortly after.
    await sleep(1500);
    const watcher = await new TClient('EnamW').connect();
    try {
      await watcher.hello({ nickname: 'Watcher', uid: 'uid-watch-6', sessionId: 'sess-watch-6' });
      watcher.send('list_rooms');
      const list = await watcher.waitFor((m) => m.type === 'room_list');
      const room = list.rooms.find((r) => r.code === code);
      assert.ok(room, 'room pool tetap ada (tidak dihancurkan)');
      assert.equal(room.players.length, 0, 'room kosong setelah pemain ditendang + grace habis');
    } finally { watcher.close(); }
    // The server is still healthy and accepts new logins.
    const c = await new TClient('EnamC').connect();
    try {
      const wc = await c.hello({ uid: 'uid-sesi-6', sessionId: 'dev-ketiga' });
      assert.equal(wc.loggedIn, true, 'server tetap menerima login baru');
    } finally { c.close(); }
  } finally {
    a.close();
    b.close();
  }
});

// ---------- (7) audit logging: session_replaced + hello sessionHash ----------

test('single_session (7): tendangan tercatat di log audit sebagai HASH (bukan nilai mentah), reconnect sama tidak tercatat', { timeout: 30000 }, async () => {
  const logLines = [];
  const logServer = startLogServer(logLines);
  try {
    await waitHealthy(LOG_PORT, LOG_RUN_ID);
    const uid = 'uid-log-7';
    const a = await new TClient('TujuhA').connect(LOG_PORT);
    const b = await new TClient('TujuhB').connect(LOG_PORT);
    try {
      await a.hello({ uid, sessionId: 'dev-A' });
      await b.hello({ uid, sessionId: 'dev-B' });
      await a.waitFor((m) => m.type === 'session_replaced');
      assert.equal(await a.waitClosed(), true);
      // Wait for the audit line to arrive on the piped stdout.
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (logLines.some((l) => l.includes('"session_replaced"'))) break;
        await sleep(100);
      }
      await sleep(300); // let the sibling audit lines flush too
      const logs = logLines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      // The kick is logged with hashed ids only.
      const replaced = logs.filter((m) => m.type === 'session_replaced');
      assert.equal(replaced.length, 1, 'tepat satu baris session_replaced');
      assert.equal(replaced[0].uidHash, sha12(uid), 'uidHash = SHA-256(uid) 12 hex');
      assert.equal(replaced[0].prevSessionHash, sha12('dev-A'));
      assert.equal(replaced[0].newSessionHash, sha12('dev-B'));
      assert.equal(replaced[0].prevSocketOpen, true);
      // The hello log carries the hashed sessionId, so the second
      // hello can be matched to the kick entry.
      const hellos = logs.filter((m) => m.type === 'hello');
      assert.ok(hellos.some((m) => m.sessionHash === sha12('dev-B')), 'log hello membawa sessionHash dev-B');
      // The account load is logged (uid hashed) for both logins.
      const loaded = logs.filter((m) => m.type === 'account_loaded' && m.uidHash === sha12(uid));
      assert.ok(loaded.length >= 2, 'account_loaded tercatat untuk kedua login');
      assert.equal(loaded[0].nickname, a.nickname);
      assert.ok(loaded[0].createdAt > 0, 'account_loaded membawa createdAt');
      // No raw uid / sessionId anywhere in the collected log.
      const raw = logLines.join('\n');
      assert.ok(!raw.includes(uid), 'log tidak memuat uid mentah');
      assert.ok(!raw.includes('dev-A'), 'log tidak memuat sessionId mentah dev-A');
      assert.ok(!raw.includes('dev-B'), 'log tidak memuat sessionId mentah dev-B');
      // A same-sessionId reconnect kicks nobody and logs nothing new.
      const before = replaced.length;
      const c = await new TClient('TujuhC').connect(LOG_PORT);
      try {
        await c.hello({ uid, sessionId: 'dev-B' });
        await sleep(600);
        assert.equal(b.closed, false, 'reconnect perangkat sama tidak menendang');
        const after = logLines.map((l) => { try { return JSON.parse(l); } catch { return null; } })
          .filter((m) => m && m.type === 'session_replaced').length;
        assert.equal(after, before, 'tidak ada session_replaced baru');
      } finally { c.close(); }
    } finally {
      a.close();
      b.close();
    }
  } finally {
    logServer.kill('SIGKILL');
  }
});

// ---------- (9) hello tanpa sessionId tidak menendang ----------

test('single_session (9): hello tanpa sessionId -> sesi lama tidak ditendang (registerSession early-return)', { timeout: 30000 }, async () => {
  const uid = 'uid-nosess-9';
  const a = await new TClient('SmbilA').connect();
  const b = await new TClient('SmbilB').connect();
  try {
    await a.hello({ uid, sessionId: 'dev-x' });
    // A second hello for the same uid WITHOUT a sessionId (old
    // client, or a client that never stored one): it logs in fine
    // but must not kick the existing session.
    const wb = await b.hello({ uid });
    assert.equal(wb.loggedIn, true, 'login tanpa sessionId tetap berhasil');
    await sleep(500);
    assert.equal(a.closed, false, 'sesi lama tidak tertutup');
    assert.equal(b.closed, false);
    assert.ok(!a.inbox.some((m) => m.type === 'session_replaced'), 'tidak ada session_replaced');
    assert.ok(!b.inbox.some((m) => m.type === 'session_replaced'));
  } finally {
    a.close();
    b.close();
  }
});

// ---------- (8) rejoin memperbarui peta sessions ----------

test('single_session (8): rejoin tanpa hello dulu memperbarui peta sessions -> login perangkat ke-2 menendang socket hasil rejoin', { timeout: 30000 }, async () => {
  const uid = 'uid-rejoin-8';
  const a = await new TClient('DlpanA').connect();
  try {
    await a.hello({ uid, sessionId: 'dev-1' });
    // Rejoin requires a room seat (the rejoin route rejects a
    // player with no roomCode), so join a pool room first.
    const code = await a.joinEmptyPoolRoom('chess');
    const playerId = a.playerId;
    assert.ok(playerId, 'welcome membawa playerId');
    // A new socket re-joins the SAME seat WITHOUT a hello first,
    // while the old socket is still open (stale map entry). The
    // fix re-points the sessions map at the rejoined socket.
    const a2 = await new TClient('DlpnA2').connect();
    try {
      const wr = await a2.rejoin({ uid, playerId, code });
      assert.equal(wr.rejoined, true, 'rejoin diterima');
      assert.equal(wr.playerId, playerId, 'playerId sama setelah rejoin');
      // A login from a second device must now kick the REJOINED
      // socket (the tracked one), not the stale old socket.
      const b = await new TClient('DlpanB').connect();
      try {
        await b.hello({ uid, sessionId: 'dev-2' });
        const replaced = await a2.waitFor((m) => m.type === 'session_replaced');
        assert.equal(replaced.type, 'session_replaced');
        assert.equal(await a2.waitClosed(), true, 'socket hasil rejoin tertutup');
        assert.ok(!a.inbox.some((m) => m.type === 'session_replaced'), 'socket lama (stale) tidak menerima session_replaced');
        assert.equal(b.closed, false, 'perangkat ke-2 tetap hidup');
      } finally { b.close(); }
    } finally { a2.close(); }
  } finally {
    a.close();
  }
});
