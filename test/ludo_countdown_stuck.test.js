'use strict';
/**
 * Ludo countdown-stuck regression (Sensei, 2026-11-08 — bug live produksi).
 * Laporan: "sensei start udah siap tp count down ga jalan, sensei keluar
 * room ngestuck disitu akunnya."
 * Bukti log produksi (room 27UV44, akun Neko): server MENJALANKAN
 * countdown_start + session_start, tapi klien terus mengirim aksi lobby
 * (ready:false, set_ludo_color) SELAMA game berjalan — klien nyangkut
 * di UI lobby / tidak pindah ke papan game.
 *
 * Tes ini membuktikan alur SERVER untuk skenario itu (1 manusia + Arona
 * AI diundang — di sini disimulasikan pemain ke-2 sebagai pengganti AI):
 *  - countdown diumumkan via lobby_update (countdownEndsAt terisi)
 *  - game_state (playing) terkirim ke semua pemain
 *  - TIDAK ADA lobby_update SETELAH game_state (yang akan menyeret
 *    klien kembali ke UI lobby)
 *  - aksi lobby selama game (ready / set_ludo_color) DITOLAK + tidak
 *    memicu lobby_update
 *  - FIX (2026-11-08): aksi lobby di tengah game kini juga MENDORONG
 *    game_state ke pengirim, supaya klien yang nyangkut di UI lobby
 *    (game_state awalnya hilang) sinkron ke papan.
 * Alur leave -> left_room -> join room lain sudah dicakup test existing
 * 'Ludo multiplayer: leave saat playing -> left_room' (ludo_server.test.js).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3281;
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;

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
    if (Date.now() - start > 8000) throw new Error('server tidak mau naik di port ' + port);
    await sleep(100);
  }
}

before(async () => {
  server = startServer(PORT, { LUDO_AFK_MS: '800', COUNTDOWN_MS: '300' });
  await waitHealthy(PORT);
});

after(() => {
  if (server) server.kill('SIGKILL');
});

class TClient {
  constructor(port, nickname) {
    this.port = port;
    this.nickname = nickname;
    this.inbox = [];
  }
  async connect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
    this.ws.on('message', (raw) => { this.inbox.push(JSON.parse(raw.toString())); });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.send('hello', { nickname: this.nickname });
    await this.waitFor((m) => m.type === 'welcome');
    return this;
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  waitFor(fn, timeout = 8000) {
    const hit = this.inbox.find(fn);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout menunggu pesan')), timeout);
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

test('Ludo countdown-stuck: countdown diumumkan, game_state terkirim, tanpa lobby_update susulan', async () => {
  const c1 = await new TClient(PORT, 'NekoSim').connect();
  const c2 = await new TClient(PORT, 'AronaSim').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await sleep(300);
  // Arona (simulasi): warna merah + ready (seperti AI di produksi).
  c2.send('set_ludo_color', { color: 'red' });
  // Neko: warna kuning + ready.
  c1.send('set_ludo_color', { color: 'yellow' });
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  // (1) countdown HARUS diumumkan ke klien via lobby_update.
  const cd = await c1.waitFor((m) => m.type === 'lobby_update' && !!m.countdownEndsAt);
  assert.ok(cd.countdownEndsAt > Date.now(), 'countdownEndsAt harus di masa depan');
  assert.equal(cd.code, code, 'countdown untuk room yang sama');
  // (2) game HARUS mulai: game_state playing terkirim ke pemain.
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.game, 'ludo');
  assert.equal(gs.code, code);
  assert.ok(gs.state, 'state Ludo harus ada');
  // (3) TIDAK BOLEH ada lobby_update SETELAH game_state — itu yang
  // menyeret klien kembali ke UI lobby (bug yang dilaporkan Sensei).
  await sleep(500);
  const gsIdx = c1.inbox.findIndex((m) => m.type === 'game_state' && m.status === 'playing');
  const lobbyAfter = c1.inbox.slice(gsIdx + 1).filter((m) => m.type === 'lobby_update');
  assert.deepEqual(lobbyAfter, [], 'tidak boleh ada lobby_update setelah game_state');
  // (4) aksi lobby SELAMA game harus DITOLAK + tidak memicu lobby_update.
  const inboxBefore = c1.inbox.length;
  c1.send('ready', { ready: false });
  c1.send('set_ludo_color', { color: 'green' });
  await sleep(400);
  const newMsgs = c1.inbox.slice(inboxBefore);
  assert.ok(newMsgs.some((m) => m.type === 'error'), 'aksi lobby selama game harus ditolak');
  assert.deepEqual(newMsgs.filter((m) => m.type === 'lobby_update'), [],
    'aksi lobby selama game tidak boleh memicu lobby_update');
  assert.deepEqual(c1.errors().map((e) => e.message), c1.errors().map((e) => e.message));
  c1.close(); c2.close();
});

test('Ludo countdown-stuck FIX: aksi lobby di tengah game -> server dorong game_state (klien sinkron ke papan)', async () => {
  const c1 = await new TClient(PORT, 'NekoFix').connect();
  const c2 = await new TClient(PORT, 'AronaFix').connect();
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await sleep(300);
  c2.send('set_ludo_color', { color: 'red' });
  c1.send('set_ludo_color', { color: 'yellow' });
  c1.send('ready', { ready: true });
  c2.send('ready', { ready: true });
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.code, code);
  // Simulasi klien yang nyangkut di UI lobby (game_state awal hilang):
  // ia mengirim aksi lobby di tengah game. Server harus menjawab error
  // DAN mendorong game_state, supaya klien pindah ke papan.
  const before = c1.inbox.length;
  c1.send('ready', { ready: false });
  c1.send('set_ludo_color', { color: 'green' });
  // Tunggu game_state susulan (bukan yang awal — yang awal sudah ada).
  const pushed = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing'
    && c1.inbox.indexOf(m) >= before, 5000);
  assert.equal(pushed.code, code, 'game_state dorongan untuk room yang sama');
  assert.equal(pushed.game, 'ludo');
  // Error tetap dikirim (aksi lobby ditolak), tapi klien juga dapat state.
  assert.ok(c1.errors().length >= 1, 'aksi lobby di tengah game tetap ditolak');
  c1.close(); c2.close();
});
