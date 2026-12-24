'use strict';
/**
 * Dedupe spectator duplikat + tombol Keluar mode nonton
 * (Sensei, 2026-11-11 — bug "tiba-tiba jadi penonton", room AVQZ46).
 *
 * Kontrak yang diuji (Tim Server + Tim Klien mengerjakannya paralel —
 * tes ini ditulis terhadap KONTRAK, bukan terhadap kode yang sudah ada):
 * - Dedupe server: saat hello (rehello) DAN rejoin DAN spectate, entri
 *   duplikat di room.spectators (uid/session sama dengan seorang pemain
 *   di room.players) dihapus; spectate baru ditolak bila uid/session
 *   yang sama sudah jadi pemain di room itu; room.players TIDAK pernah
 *   diubah mid-game.
 * - Tombol Keluar mode nonton: satu tombol "Keluar" di area badge
 *   penonton, tampil saat spectating, hilang saat kembali jadi pemain;
 *   klik -> 'unspectate' bila S.ngintip, 'leave_game' bila ex-pemain;
 *   SPECTATE_BLOCKED tidak lagi berisi 'leave_game' tapi TETAP berisi
 *   'surrender'.
 *
 * STATUS saat file ini ditulis (2026-11-11, dicek di working tree):
 * - Klien SUDAH mendarat (uncommitted): tombol #btn-spectate-exit di
 *   #spectate-badge, exitSpectating, SPECTATE_BLOCKED tanpa
 *   'leave_game'. Tes statis di bawah memverifikasi itu.
 * - Server BELUM mendarat (server.js tidak berubah dari HEAD 71939db):
 *   tes dedupe (a)/(b)/(c) di bawah DITULIS untuk gagal dengan pesan
 *   "MENUNGGU IMPLEMENTASI Tim Server" sampai fix-nya mendarat.
 *   Pengecualian: (c2) ex-pemain spectate room sendiri SUDAH ditolak
 *   hari ini via rooms.findMember (same-id) — tes itu lolos
 *   pra-fix dan dicatat apa adanya.
 * - Tes (d) Ngintip murni harus lolos pra- dan pasca-fix (guard
 *   regresi: dedupe tidak boleh menyapu penonton asli).
 *
 * Cara duplikat dibuat di tes (satu-satunya jalur wire yang ada):
 * pemain login U main di room; socket KEDUA hello dengan uid + sessionId
 * YANG SAMA (tanpa kick — sessionId sama = rebind, lihat
 * registerSession) lalu spectate room itu. Pra-fix, addSpectator hanya
 * memeriksa id (findMember) sehingga objek kedua lolos dan menjadi
 * entri penonton duplikat atas uid yang sama.
 *
 * Desain setup (a)/(b) yang toleran terhadap (c): bila spectate kedua
 * DITOLAK (guard (c) sudah mendarat), duplikat tidak bisa dibuat lewat
 * wire — tes lalu menegaskan room bebas-duplikat + kursi pemain utuh,
 * dengan pesan yang menyebut dedupe-on-hello/rejoin TIDAK teruji di
 * jalur itu (koordinator: butuh probe lain bila (c) saja yang mendarat
 * tanpa dedupe hello/rejoin).
 */
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 3291; // bebas: 3217-3219, 3241-3247, 3249-3250, 3252-3256, 3258-3287 terpakai tes lain
const PROJECT = 'arena-test-project';
const AI_TOKEN = 'test-ai-token-spectate-dedupe';
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;

function makeToken(sub, name) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: 'testkid', typ: 'JWT' };
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT, sub, iat: now, exp: now + 3600,
  };
  if (name) payload.name = name;
  const body = `${b64(header)}.${b64(payload)}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  return `${body}.${sig}`;
}

function startServer() {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), TEST_RUN_ID: RUN_ID, COUNTDOWN_MS: '300',
      FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem, AI_TOKEN,
      RECONNECT_GRACE_MS: '3000', BOT_TAKEOVER_MS: '10000',
      ALL_BOT_END_MS: '400', ALL_BOT_GRACE_MS: '400',
    },
    stdio: 'ignore',
  });
}

async function waitHealthy() {
  const start = Date.now();
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error(`server tidak mau naik di port ${PORT}`);
    await sleep(100);
  }
}

before(async () => {
  server = startServer();
  await waitHealthy();
});

after(() => {
  if (server) server.kill('SIGKILL');
});

// Tes yang gagal tidak boleh membocorkan socket hidup: semua klien
// ditutup antar tes (pola leave_rejoin.test.js).
const liveClients = new Set();
afterEach(() => {
  for (const c of liveClients) c.close();
  liveClients.clear();
});

class TClient {
  // Tanpa suffix seq: basis 'DupUser' (7 char) + seq global akan
  // menembus batas validator (maks 8 karakter) begitu seq >= 10 —
  // hello ditolak tanpa welcome dan tes menggantung 8 detik (bug tes,
  // bukan bug server; ditemukan 11 Nov 2026). Nama tampilan yang
  // ganda didedupe server sendiri ('DupUser 2'); tes ini menegaskan
  // id, bukan nickname.
  constructor(nickname) {
    this.nickname = nickname;
    this.inbox = [];
    this.waiters = [];
    this.playerId = null;
    this.code = null;
  }
  async connect() {
    liveClients.add(this);
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.type === 'welcome') this.playerId = m.playerId;
      if (m.type === 'lobby_update') this.code = m.code;
      this.inbox.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    return this;
  }
  // hello terpisah dari connect (pola guest_login.test.js): uid/name/
  // sessionId opsional — tamu tanpa ketiganya, login dengan ketiganya.
  async hello({ sub, name, sessionId } = {}) {
    const data = { nickname: this.nickname };
    if (sub) data.idToken = makeToken(sub, name);
    if (sessionId) data.sessionId = sessionId;
    this.send('hello', data);
    const w = await this.waitFor((m) => m.type === 'welcome');
    this.playerId = w.playerId;
    return w;
  }
  async rejoin(playerId, code, idToken) {
    const data = { playerId, code };
    if (idToken) data.idToken = idToken;
    this.send('rejoin', data);
    return this.waitFor((m) => m.type === 'welcome' && m.rejoined);
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  waitFor(fn, timeout = 8000) {
    const hit = this.inbox.find(fn);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const waiter = (m) => {
        if (fn(m)) { clearTimeout(timer); resolve(m); return true; }
        return false;
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error('timeout menunggu pesan'));
      }, timeout);
      this.waiters.push(waiter);
    });
  }
  mark() { return this.inbox.length; }
  waitFrom(from, fn, timeout = 8000) {
    for (let i = from; i < this.inbox.length; i++) {
      if (fn(this.inbox[i])) return Promise.resolve(this.inbox[i]);
    }
    return new Promise((resolve, reject) => {
      const iv = setInterval(() => {
        for (let i = from; i < this.inbox.length; i++) {
          if (fn(this.inbox[i])) { clearTimeout(timer); clearInterval(iv); resolve(this.inbox[i]); }
        }
      }, 25);
      const timer = setTimeout(() => {
        clearInterval(iv);
        reject(new Error('timeout menunggu pesan'));
      }, timeout);
    });
  }
  latest(type) {
    for (let i = this.inbox.length - 1; i >= 0; i--) {
      if (this.inbox[i].type === type) return this.inbox[i];
    }
    return null;
  }
  async joinPoolRoom(game) {
    // Pool room bisa masih dikuras tes sebelumnya — retry singkat
    // (pola ngintip.test.js).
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
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

const specIds = (state) => (state.spectators || []).map((s) => s.id);
const playerIds = (state) => (state.players || []).map((p) => p.id);

// Duo Catur: pemain pertama LOGIN (uid + nama akun), lawan juga
// login dengan uid turunan (login wajib Opsi A — tidak ada tamu).
async function startChessDuoLoggedIn(uid, name, sessionId, guestNick) {
  const t0 = Date.now();
  const u = await new TClient(name).connect();
  await u.hello({ sub: uid, name, sessionId });
  const g = await new TClient(guestNick).connect();
  await g.hello({ sub: uid + '-lawan', name: guestNick, sessionId: sessionId + '-lawan' });
  const code = await u.joinPoolRoom('chess');
  g.send('join_room', { code });
  g.code = code;
  await g.waitFor((m) => m.type === 'lobby_update');
  u.send('ready', { ready: true });
  g.send('ready', { ready: true });
  await u.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  return { u, g, code };
}

// Hasil spectate dari posisi `from` di inbox: 'error' (ditolak) atau
// 'accepted' (snapshot game_state spectating=true). Polling inbox —
// tanpa waiter gantung seperti race dua waitFor.
async function spectateOutcome(client, from, timeout = 5000) {
  const start = Date.now();
  for (;;) {
    const slice = client.inbox.slice(from);
    const err = slice.find((m) => m.type === 'error');
    if (err) return { kind: 'error', msg: err };
    const gs = slice.find((m) => m.type === 'game_state' && m.status === 'playing' && m.spectating === true);
    if (gs) return { kind: 'accepted', msg: gs };
    if (Date.now() - start > timeout) throw new Error('timeout: spectate tidak dijawab error maupun game_state');
    await sleep(25);
  }
}

// ---------- (c) spectate baru ditolak bila uid sama sudah jadi pemain ----------
test('dedupe (c): spectate ditolak bila uid yang sama sudah jadi pemain di room itu', { timeout: 30000 }, async () => {
  const { u, g, code } = await startChessDuoLoggedIn('uid-dup-c', 'DupUser', 'sess-dup-c', 'TamC');
  const s2 = await new TClient('DupUser').connect();
  await s2.hello({ sub: 'uid-dup-c', name: 'DupUser', sessionId: 'sess-dup-c' });
  assert.notEqual(s2.playerId, u.playerId, 'socket kedua harus jadi objek pemain berbeda (id baru, uid sama)');
  const from = s2.mark();
  s2.send('spectate', { code });
  const out = await spectateOutcome(s2, from);
  assert.equal(out.kind, 'error',
    'MENUNGGU IMPLEMENTASI Tim Server: spectate dari uid yang sama dengan pemain harus DITOLAK, '
    + `tapi diterima (duplikat penonton tercipta, snapshot spectating=true). Pesan: ${JSON.stringify(out.msg)}`);
  // Penolakan harus total: tidak ada entri penonton duplikat di room.
  // (latest, bukan waitFrom: spectate yang ditolak tidak memicu
  // broadcast baru, dan room tidak berubah sehingga snapshot terakhir
  // sudah mencerminkan keanggotaan saat ini.)
  const st = g.latest('game_state');
  assert.ok(st, 'pemain lawan harus sudah menerima game_state');
  assert.ok(!specIds(st).includes(s2.playerId), 'tidak boleh ada entri penonton duplikat');
  assert.ok(playerIds(st).includes(u.playerId), 'kursi pemain asli tetap di room.players');
});

// ---------- (c2) ex-pemain spectate room sendiri (sudah ditolak pra-fix) ----------
test('dedupe (c2): ex-pemain (leave_game) spectate room sendiri ditolak; kursi tetap', { timeout: 30000 }, async () => {
  const { u, g, code } = await startChessDuoLoggedIn('uid-dup-c2', 'DupUser', 'sess-dup-c2', 'TamC2');
  u.send('leave_game', {});
  const left = await u.waitFor((m) => m.type === 'left_game');
  assert.equal(left.reason, 'exit');
  const from = u.mark();
  u.send('spectate', { code });
  const out = await spectateOutcome(u, from);
  // Pra-fix sudah ditolak via rooms.findMember (id sama) — tes ini
  // mengunci perilaku itu, bukan menunggu implementasi baru.
  assert.equal(out.kind, 'error', 'ex-pemain spectate room sendiri harus ditolak');
  // (latest: spectate yang ditolak tidak memicu broadcast baru; snapshot
  // terakhir — dari sendGameState di leave_game — sudah pasca-keluar.)
  const st = g.latest('game_state');
  assert.ok(st, 'pemain lawan harus sudah menerima game_state');
  assert.ok(playerIds(st).includes(u.playerId), 'kursi ex-pemain TETAP di room.players (bot-held, rejoinable)');
  assert.ok(!specIds(st).includes(u.playerId), 'ex-pemain tidak boleh pindah ke spectators');
});

// ---------- (a) duplikat terhapus saat rehello ----------
test('dedupe (a): entri penonton duplikat terhapus saat rehello', { timeout: 30000 }, async () => {
  const { u, g, code } = await startChessDuoLoggedIn('uid-dup-a', 'DupUser', 'sess-dup-a', 'TamA');
  const s2 = await new TClient('DupUser').connect();
  await s2.hello({ sub: 'uid-dup-a', name: 'DupUser', sessionId: 'sess-dup-a' });
  const fromSpec = s2.mark();
  const fromG = g.mark(); // SEBELUM spectate: broadcast-nya tiba duluan
  s2.send('spectate', { code });
  const out = await spectateOutcome(s2, fromSpec);
  if (out.kind === 'error') {
    // Guard (c) sudah mendarat duluan: duplikat tidak bisa dibuat lewat
    // wire, jadi dedupe-on-rehello tidak punya apa-apa untuk dibersihkan.
    // Tes menegaskan room bebas-duplikat; dedupe hello TIDAK teruji di
    // jalur ini (lihat header file).
    const st = g.latest('game_state');
    assert.ok(st, 'pemain lawan harus sudah menerima game_state');
    assert.ok(!specIds(st).includes(s2.playerId), 'room harus bebas duplikat (guard c aktif)');
    assert.ok(playerIds(st).includes(u.playerId), 'kursi pemain asli tetap di room.players');
    return;
  }
  // Pra-fix: duplikat tercipta — buktikan dulu, lalu picu rehello.
  const dup = await g.waitFrom(fromG, (m) => m.type === 'game_state' && specIds(m).includes(s2.playerId));
  assert.ok(playerIds(dup).includes(u.playerId), 'pemain asli tetap di room.players saat duplikat ada');
  const fromG2 = g.mark();
  await s2.hello({ sub: 'uid-dup-a', name: 'DupUser', sessionId: 'sess-dup-a' }); // rehello
  const st = await g.waitFrom(fromG2, (m) => m.type === 'game_state');
  assert.ok(!specIds(st).includes(s2.playerId),
    'MENUNGGU IMPLEMENTASI Tim Server: rehello harus menghapus entri penonton duplikat '
    + '(uid sama dengan pemain) dari room.spectators — duplikat masih terdaftar');
  assert.ok(playerIds(st).includes(u.playerId),
    'dedupe tidak boleh mengubah room.players mid-game — kursi pemain asli harus tetap ada');
});

// ---------- (b) duplikat terhapus saat rejoin ----------
test('dedupe (b): entri penonton duplikat terhapus saat rejoin', { timeout: 30000 }, async () => {
  const { u, g, code } = await startChessDuoLoggedIn('uid-dup-b', 'DupUser', 'sess-dup-b', 'TamB');
  const uId = u.playerId;
  u.close(); // putus — pendahulu rejoin; grace 3000ms, urutan di bawah < 1 dtk
  await sleep(150);
  const s2 = await new TClient('DupUser').connect();
  await s2.hello({ sub: 'uid-dup-b', name: 'DupUser', sessionId: 'sess-dup-b' });
  const fromSpec = s2.mark();
  const fromG = g.mark(); // SEBELUM spectate: broadcast-nya tiba duluan
  s2.send('spectate', { code });
  const out = await spectateOutcome(s2, fromSpec);
  if (out.kind === 'error') {
    // Guard (c) sudah mendarat duluan — lihat catatan di tes (a).
    // Rejoin tetap harus berhasil memulihkan kursi pemain.
    const fromG2 = g.mark();
    await s2.rejoin(uId, code, makeToken('uid-dup-b', 'DupUser'));
    const st = await g.waitFrom(fromG2, (m) => m.type === 'game_state');
    assert.ok(!specIds(st).includes(s2.playerId), 'room harus bebas duplikat (guard c aktif)');
    assert.ok(playerIds(st).includes(uId), 'kursi pemain asli tetap di room.players');
    return;
  }
  // Pra-fix: duplikat tercipta — buktikan dulu, lalu rejoin kursi asli.
  const dup = await g.waitFrom(fromG, (m) => m.type === 'game_state' && specIds(m).includes(s2.playerId));
  assert.ok(playerIds(dup).includes(uId), 'pemain asli tetap di room.players saat duplikat ada');
  const fromG2 = g.mark();
  await s2.rejoin(uId, code, makeToken('uid-dup-b', 'DupUser'));
  const st = await g.waitFrom(fromG2, (m) => m.type === 'game_state');
  assert.ok(!specIds(st).includes(s2.playerId),
    'MENUNGGU IMPLEMENTASI Tim Server: rejoin harus menghapus entri penonton duplikat '
    + '(uid sama dengan pemain) dari room.spectators — duplikat masih terdaftar');
  assert.ok(playerIds(st).includes(uId),
    'dedupe tidak boleh mengubah room.players mid-game — kursi pemain asli harus tetap ada');
  const mine = s2.latest('game_state');
  assert.ok(mine, 'pemain yang rejoin harus menerima game_state');
  assert.equal(mine.you, uId, 'rejoin memulihkan kursi yang sama (id tidak berubah)');
  assert.equal(mine.spectating, false, 'pemain yang rejoin TIDAK boleh ber-flag spectating');
});

// ---------- (d) Ngintip murni tidak berubah ----------
test('dedupe (d): Ngintip murni — penonton asli tetap menonton + unspectate jalan', { timeout: 30000 }, async () => {
  const { u, g, code } = await startChessDuoLoggedIn('uid-dup-d', 'DupUser', 'sess-dup-d', 'TamD');
  // Penonton pertama + penonton login dengan uid BERBEDA.
  const w = await new TClient('Nonton').connect();
  await w.hello({ sub: 'uid-nonton-d-1', name: 'Nonton', sessionId: 'sess-nonton-d-1' });
  const fromW = w.mark();
  w.send('spectate', { code });
  const snap = await w.waitFrom(fromW, (m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(snap.spectating, true, 'penonton harus ber-flag spectating');
  const w2 = await new TClient('Nonton').connect();
  await w2.hello({ sub: 'uid-nonton-d', name: 'Nonton1', sessionId: 'sess-nonton-d' });
  const fromW2 = w2.mark();
  w2.send('spectate', { code });
  await w2.waitFrom(fromW2, (m) => m.type === 'game_state' && m.status === 'playing' && m.spectating === true);
  // Rehello penonton ASLI tidak boleh menyapu mereka (dedupe hanya
  // menyasar uid yang juga jadi pemain).
  const fromG = g.mark();
  await w.hello({ sub: 'uid-nonton-d-1', name: 'Nonton', sessionId: 'sess-nonton-d-1' });
  const st = await g.waitFrom(fromG, (m) => m.type === 'game_state');
  assert.ok(specIds(st).includes(w.playerId), 'penonton pertama harus tetap di spectators setelah rehello');
  assert.ok(specIds(st).includes(w2.playerId), 'penonton login (uid beda) harus tetap di spectators');
  assert.ok(playerIds(st).includes(u.playerId) && playerIds(st).includes(g.playerId), 'pemain tetap utuh');
  // Unspectate jalan, lalu bisa nonton lagi (pola ngintip.test.js).
  w.send('unspectate');
  const left = await w.waitFor((m) => m.type === 'left_room');
  assert.equal(left.reason, 'unspectate');
  const fromW3 = w.mark();
  w.send('spectate', { code });
  const snap2 = await w.waitFrom(fromW3, (m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(snap2.spectating, true, 'penonton bisa menonton lagi setelah unspectate');
});

// ---------- statis: tombol Keluar mode nonton ----------
const ROOT = path.join(__dirname, '..');
const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');

function extractFunction(src, name) {
  const head = src.match(new RegExp(`function ${name}\\([^)]*\\)\\s*\\{`));
  if (!head) return null;
  const brace = src.indexOf('{', head.index);
  let depth = 0;
  for (let i = brace; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(head.index, i + 1);
    }
  }
  return null;
}

test('tombol Keluar: badge penonton berisi tombol Keluar', () => {
  const badge = indexHtml.match(/<div id="spectate-badge"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(badge, '#spectate-badge tidak ditemukan di public/index.html');
  assert.ok(badge[1].includes('id="btn-spectate-exit"'),
    'MENUNGGU IMPLEMENTASI Tim Klien: tombol #btn-spectate-exit belum ada di dalam #spectate-badge');
  assert.ok(/>\s*Keluar\s*</.test(badge[1]), 'tombol di badge penonton harus berlabel "Keluar"');
});

test('tombol Keluar: klik terikat ke exitSpectating; ngintip -> unspectate, ex-pemain -> leave_game', () => {
  assert.ok(appJs.includes("$('btn-spectate-exit').onclick = exitSpectating;"),
    'MENUNGGU IMPLEMENTASI Tim Klien: klik #btn-spectate-exit belum diikat ke exitSpectating');
  const src = extractFunction(appJs, 'exitSpectating');
  assert.ok(src, 'MENUNGGU IMPLEMENTASI Tim Klien: exitSpectating() belum ada di public/app.js');
  // Jalankan fungsi aslinya dengan S + send palsu (pure branching).
  const run = (ngintip) => {
    const sent = [];
    const fn = new Function('S', 'send', `${src};\nexitSpectating();`);
    fn({ ngintip }, (type) => sent.push(type));
    return sent;
  };
  assert.deepEqual(run(true), ['unspectate'], 'S.ngintip=true harus mengirim unspectate');
  assert.deepEqual(run(false), ['leave_game'], 'S.ngintip=false (ex-pemain) harus mengirim leave_game');
});

test('tombol Keluar: SPECTATE_BLOCKED tidak berisi leave_game, tetap berisi surrender', () => {
  const m = appJs.match(/const SPECTATE_BLOCKED = \[([\s\S]*?)\];/);
  assert.ok(m, 'SPECTATE_BLOCKED tidak ditemukan di public/app.js');
  const items = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.ok(!items.includes('leave_game'),
    'MENUNGGU IMPLEMENTASI Tim Klien: SPECTATE_BLOCKED masih berisi leave_game — '
    + 'tombol Keluar ex-pemain akan diblokir klien');
  assert.ok(items.includes('surrender'), 'SPECTATE_BLOCKED harus TETAP berisi surrender');
});

test('tombol Keluar: badge tampil saat spectating, hilang saat kembali jadi pemain', () => {
  const src = extractFunction(appJs, 'onGameState');
  assert.ok(src, 'onGameState tidak ditemukan di public/app.js');
  assert.ok(
    /\$\('spectate-badge'\)\.classList\.toggle\('hidden', !\(S\.spectating/.test(src),
    'onGameState harus toggle #spectate-badge dari S.spectating (hasil resolveSpectating), '
    + 'bukan dari flag mentah — badge/tombol Keluar harus hilang saat kembali jadi pemain',
  );
});

// ---------- B2 (Bug #8, 2026-11-11): join_room identitas kedua (uid sama) ditolak ----------
// Mekanisme yang tereproduksi Tim Server: user login Ready di room ->
// socket putus -> hello baru dengan uid SAMA mencetak playerId BARU ->
// join_room diterima -> lobby berisi hantu lama (Ready=true) + identitas
// baru (Ready=false). Dari sisi user: Ready-nya "hilang sendiri".
// Hardening: join_room menolak identitas kedua untuk uid login yang sama
// di room itu (cermin guard spectate). Hanya uid login yang bisa
// didedupe — kursi AI (uid null) bukan pemain.
test('B2: join_room identitas kedua untuk uid login yang sama ditolak; join pemain lain tetap lolos', { timeout: 30000 }, async () => {
  const u = await new TClient('DupUser').connect();
  await u.hello({ sub: 'uid-dup-b2', name: 'DupUser', sessionId: 'sess-dup-b2' });
  const code = await u.joinPoolRoom('chess');
  // Socket kedua, uid SAMA — seperti hello baru pasca-putus tanpa token
  // rejoin: server mencetak playerId baru (identitas kedua).
  const s2 = await new TClient('DupUser').connect();
  await s2.hello({ sub: 'uid-dup-b2', name: 'DupUser', sessionId: 'sess-dup-b2' });
  assert.notEqual(s2.playerId, u.playerId, 'socket kedua harus jadi objek pemain berbeda (id baru, uid sama)');
  const from = s2.mark();
  s2.send('join_room', { code });
  // Jawaban harus error (bukan lobby_update) — polling inbox seperti
  // spectateOutcome, supaya regresi (diterima) gagal dengan jelas.
  const start = Date.now();
  let outcome = null;
  for (;;) {
    const slice = s2.inbox.slice(from);
    const err = slice.find((m) => m.type === 'error');
    if (err) { outcome = { kind: 'error', msg: err }; break; }
    if (slice.some((m) => m.type === 'lobby_update')) { outcome = { kind: 'accepted' }; break; }
    if (Date.now() - start > 5000) throw new Error('timeout: join_room tidak dijawab error maupun lobby_update');
    await sleep(25);
  }
  assert.equal(outcome.kind, 'error',
    'join_room identitas kedua (uid sama) harus DITOLAK — bila diterima, hantu + Ready=false tercipta lagi');
  assert.match(outcome.msg.message, /sudah di room ini/,
    'pesan error harus menjelaskan sudah di room + masuk lewat Rejoin');
  // Join normal pemain lain tetap lolos.
  const g = await new TClient('TamB2').connect();
  await g.hello({ sub: 'uid-dup-b2-lain', name: 'TamB2', sessionId: 'sess-dup-b2-lain' });
  g.send('join_room', { code });
  await g.waitFor((m) => m.type === 'lobby_update');
});
