'use strict';
// 2026-11-09 (Sensei, bug produksi #1/#2): pemain yang koneksinya putus
// di tengah game "stuck" — expireGrace memanggil engageTakeover, bot
// memegang kursi SELAMANYA — dan rejoin yang gagal (tanpa token) lalu
// melahirkan identitas kedua ("double"). Sejak fix, expireGrace
// MENGHAPUS TEGAS pemain yang grace-nya habis (forfeitPlayer; UNO lewat
// unoPlayerLeavesRoom karena forfeitPlayer melewatkan kursi yang sudah
// diambil alih bot), sementara rejoin DALAM grace tetap merebut kursi
// yang sama. Port 3275 (bebas).
const test = require('node:test');
const { before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3275;
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;

class Client {
  constructor(nick) {
    this.nick = nick;
    this.msgs = [];
    this.playerId = null;
    this.errors = [];
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
      this.ws.on('message', (raw) => {
        let m;
        try { m = JSON.parse(raw.toString()); } catch { return; }
        if (m.type === 'welcome') this.playerId = m.playerId;
        if (m.type === 'error') this.errors.push(m.message);
        this.msgs.push(m);
      });
    });
  }
  hello() { this.send('hello', { nickname: this.nick }); }
  send(type, data) { this.ws.send(JSON.stringify({ type, data: data || {} })); }
  close() { try { this.ws.terminate(); } catch { /* already gone */ } }
  mark() { return this.msgs.length; }
  async waitFrom(from, pred, timeoutMs, label) {
    const start = Date.now();
    let idx = from;
    for (;;) {
      while (idx < this.msgs.length) {
        const m = this.msgs[idx++];
        if (pred(m)) return m;
      }
      if (Date.now() - start > timeoutMs) throw new Error(`timeout: ${label} [${this.nick}]`);
      await sleep(25);
    }
  }
  waitNext(pred, timeoutMs, label) { return this.waitFrom(this.msgs.length, pred, timeoutMs, label); }
  async waitFor(pred, timeoutMs, label) { return this.waitFrom(0, pred, timeoutMs, label); }
  lastGameState() {
    for (let i = this.msgs.length - 1; i >= 0; i--) {
      if (this.msgs[i].type === 'game_state') return this.msgs[i];
    }
    return null;
  }
}

async function makeRoom(game, hostNick, guestNick) {
  const host = new Client(hostNick);
  await host.connect(); host.hello();
  await host.waitFor((m) => m.type === 'welcome', 4000, 'host welcome');
  host.send('list_rooms');
  const list = await host.waitFor((m) => m.type === 'room_list', 4000, 'room list');
  const room = list.rooms.find((r) => r.game === game
    && r.status === 'lobby' && r.players.length === 0);
  assert.ok(room, `tidak ada pool room ${game} yang kosong`);
  host.send('join_room', { code: room.code });
  const lobby = await host.waitFor((m) => m.type === 'lobby_update', 4000, 'host lobby');
  const guest = new Client(guestNick);
  await guest.connect(); guest.hello();
  await guest.waitFor((m) => m.type === 'welcome', 4000, 'guest welcome');
  guest.send('join_room', { code: lobby.code });
  await guest.waitFor((m) => m.type === 'lobby_update' && m.players.length === 2, 4000, 'guest lobby');
  return { host, guest, code: lobby.code };
}

async function startGame(a, b) {
  a.send('ready', { ready: true });
  b.send('ready', { ready: true });
  await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing', 4000, 'game mulai');
}

const seatOf = (state, playerId) => state.players.find((p) => p.id === playerId);

before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT), TEST_RUN_ID: RUN_ID,
      COUNTDOWN_MS: '300',
      BOT_TAKEOVER_MS: '500',
      RECONNECT_GRACE_MS: '1500',
      UNO_BOT_THINK_MS: '50',
      CHESS_AI_THINK_MS: '50',
    },
    stdio: 'ignore',
  });
  const start = Date.now();
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) break;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error(`server tidak mau naik di port ${PORT}`);
    await sleep(100);
  }
});

after(() => { if (server) server.kill('SIGKILL'); });

function unoAutoplay(client, mySeat) {
  return setInterval(() => {
    const st = client.lastGameState();
    if (!st || st.status !== 'playing' || !st.state || st.state.over) return;
    if (st.state.turn !== mySeat()) return;
    const hand = st.state.hands[mySeat()];
    if (!Array.isArray(hand)) return;
    const playableIdx = st.state.playable.findIndex(Boolean);
    if (playableIdx >= 0 && !st.state.drewThisTurn) {
      const card = hand[playableIdx];
      client.send('uno_play', {
        cardId: card.id, saidUno: hand.length === 2,
        wildColor: 'red',
      });
    } else if (!st.state.drewThisTurn) {
      client.send('uno_draw');
    } else {
      client.send('uno_pass');
    }
  }, 250);
}

test('UNO: putus di game berjalan -> sesudah grace habis kursi HILANG tegas (bot pengganti, bukan ghost)', { timeout: 40000 }, async () => {
  const { host: a, guest: b, code } = await makeRoom('uno', 'Alpha', 'Beta');
  await startGame(a, b);
  const s0 = await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing', 4000, 'game mulai');
  const aSeat = seatOf(s0, a.playerId).seat;
  const bSeat = seatOf(s0, b.playerId).seat;
  const bId = b.playerId;
  const auto = unoAutoplay(a, () => aSeat);
  try {
    b.close(); // koneksi putus mendadak
    // Sesudah grace (1,5 dtk) kursi Beta tidak lagi berisi id Beta:
    // kursi yang sama dipegang bot pengganti ber-id BARU (bukan ghost).
    const sGone = await a.waitNext((m) => m.type === 'game_state'
      && m.status === 'playing' && !seatOf(m, bId), 8000, 'kursi Beta hilang');
    const seat = sGone.players[bSeat];
    assert.ok(seat, 'kursi Beta tetap ada di roster (indeks engine)');
    assert.strictEqual(seat.isBot, true, 'kursi Beta kini dipegang bot pengganti');
    assert.notStrictEqual(seat.id, bId, 'bot pengganti ber-id baru, bukan id Beta');
    // Identitas Beta sudah dihapus: rejoin dengan id lama DITOLAK.
    const b2 = new Client('Beta');
    await b2.connect();
    b2.send('rejoin', { playerId: bId, code });
    const err = await b2.waitFor((m) => m.type === 'error', 4000, 'rejoin sesudah grace ditolak');
    assert.match(err.message, /Sesi tidak ditemukan/);
    b2.close();
  } finally {
    clearInterval(auto);
    a.close(); b.close();
  }
});

test('UNO: rejoin DALAM grace merebut kursi yang sama, tidak double', { timeout: 40000 }, async () => {
  const { host: a, guest: b, code } = await makeRoom('uno', 'Alpha', 'Beta');
  await startGame(a, b);
  const bId = b.playerId;
  b.close(); // putus mendadak
  // Segera kembali (jauh sebelum grace 1,5 dtk habis) sebagai tamu.
  const b2 = new Client('Beta');
  await b2.connect();
  const mark = b2.mark();
  b2.send('rejoin', { playerId: bId, code });
  const w = await b2.waitFrom(mark, (m) => m.type === 'welcome' && m.rejoined, 4000, 'welcome rejoin');
  assert.strictEqual(w.playerId, bId);
  // Tidak double: daftar room hanya menampilkan 2 pemain (Alpha + Beta).
  b2.send('list_rooms');
  const list = await b2.waitFrom(b2.mark(), (m) => m.type === 'room_list', 4000, 'room list sesudah rejoin');
  const room = list.rooms.find((r) => r.code === code);
  assert.ok(room, 'room masih ada');
  assert.strictEqual(room.players.length, 2);
  b2.close();
  a.close(); b.close();
});

test('Catur: putus di game berjalan -> sesudah grace habis game berakhir forfeit (lawan menang)', { timeout: 40000 }, async () => {
  const { host: a, guest: b } = await makeRoom('chess', 'Alpha', 'Beta');
  await startGame(a, b);
  b.close(); // putus mendadak
  // Sesudah grace (1,5 dtk): forfeit — Alpha (putih, seat 0) menang.
  const over = await a.waitNext((m) => m.type === 'game_over'
    && m.result && m.result.reason === 'forfeit', 8000, 'game over forfeit');
  assert.strictEqual(over.result.winnerColor, 'w');
  assert.strictEqual(over.result.leaverId, b.playerId);
  a.close(); b.close();
});
