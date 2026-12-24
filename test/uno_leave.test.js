'use strict';
/**
 * UNO mid-game leave tests (2026-11-01, Sensei):
 * 1. A player who leaves mid-game is replaced by a bot IN PLACE (same
 *    seat, same hand) while organics remain — the game continues.
 * 2. Host ownership passes to a random remaining organic.
 * 3. When no organics remain, the game ends as a draw within 15s
 *    (all-bot auto-end, Sensei 2026-11-06 — ALL_BOT_END_MS) and the
 *    session is destroyed (no stuck room).
 * Runs a real server on a test port with slow bots so nothing finishes
 * on its own mid-test.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3259; // was 3218 — collided with heartbeat.test.js (Bug #8)
// BUG #8 (2026-11-07): a unique run id — the health check only
// accepts a /healthz that echoes it, so a stale server from an
// earlier run (or another agent's run on the same port) can never
// poison this run.
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const WSURL = `ws://127.0.0.1:${PORT}`;
let server = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Client {
  constructor(nick) {
    this.nick = nick;
    this.msgs = [];
    this.playerId = null;
    this.errors = [];
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(WSURL);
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
  async waitFor(pred, timeoutMs, label) {
    const start = Date.now();
    let idx = 0;
    for (;;) {
      while (idx < this.msgs.length) {
        const m = this.msgs[idx++];
        if (pred(m)) return m;
      }
      if (Date.now() - start > timeoutMs) throw new Error(`timeout: ${label} [${this.nick}]`);
      await sleep(25);
    }
  }
  lastGameState() {
    for (let i = this.msgs.length - 1; i >= 0; i--) {
      if (this.msgs[i].type === 'game_state') return this.msgs[i];
    }
    return null;
  }
}

async function makeRoom(game, hostNick, ...guestNicks) {
  const host = new Client(hostNick);
  await host.connect(); host.hello();
  await host.waitFor((m) => m.type === 'welcome', 4000, 'host welcome');
  // Opsi B: join an EMPTY pool room from the list (no create_room).
  host.send('list_rooms');
  const list = await host.waitFor((m) => m.type === 'room_list', 4000, 'room list');
  const room = list.rooms.find((r) => r.game === game
    && r.status === 'lobby' && r.players.length === 0);
  assert.ok(room, `tidak ada pool room ${game} yang kosong`);
  host.send('join_room', { code: room.code });
  const lobby = await host.waitFor((m) => m.type === 'lobby_update', 4000, 'host lobby');
  const guests = [];
  for (const nick of guestNicks) {
    const g = new Client(nick);
    await g.connect(); g.hello();
    await g.waitFor((m) => m.type === 'welcome', 4000, 'guest welcome');
    g.send('join_room', { code: lobby.code });
    await g.waitFor((m) => m.type === 'lobby_update', 4000, 'guest lobby');
    guests.push(g);
  }
  return { host, guests, code: lobby.code };
}

// Opsi B: the dealer starts once everyone in the lobby is Ready.
async function startGame(all) {
  for (const c of all) c.send('ready', { ready: true });
  await all[0].waitFor((m) => m.type === 'game_state' && m.status === 'playing', 4000, 'game mulai');
}

before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT), TEST_RUN_ID: RUN_ID,
      COUNTDOWN_MS: '300', // dealer countdown cepat di tes
      ALL_BOT_END_MS: '400', // all-bot auto-end cepat di tes (Sensei 2026-11-06)
      ALL_BOT_GRACE_MS: '400', // grace 60 dtk -> 400 ms di tes (Keluar Game + Menyerah, 2026-11-11)
      UNO_BOT_THINK_MS: '5000', // slow bots: nothing finishes on its own
      CHESS_AI_THINK_MS: '50',
    },
    stdio: 'ignore',
  });
  const start = Date.now();
  for (;;) {
    try {
            // BUG #8 (2026-11-07): the fetch MUST time out (a wedged server
      // used to hang the suite for ~11 min) and the body must echo
      // this run's id (a stale server on the port answers too).
const r = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) break;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error(`server tidak mau naik di port ${PORT} (mungkin dipakai server lain)`);
    await sleep(100);
  }
});

after(() => { if (server) server.kill('SIGKILL'); });

test('leaver diganti bot, game lanjut, leader pindah ke organik acak', async () => {
  const { host, guests, code } = await makeRoom('uno', 'TuanHost', 'TamuA', 'TamuB');
  const [a, b] = guests;
  try {
    await startGame([host, a, b]);
    const hostId = host.playerId;

    host.send('leave_room');
    await host.waitFor((m) => m.type === 'left_room', 4000, 'host left_room');

    // The game continues with the leaver's seat driven by a bot.
    const gs = await a.waitFor(
      (m) => m.type === 'game_state' && m.status === 'playing'
        && m.players.some((p) => p.isBot && /^Bot /.test(p.nickname || '')),
      4000, 'game_state pasca-leave');
    const replaced = gs.players.find((p) => p.isBot);
    assert.ok(/^Bot /.test(replaced.nickname), 'kursi leaver jadi bot: ' + replaced.nickname);
    // BUG #1 (2026-11-07): the seat is a DEDICATED bot object — the
    // leaver's own identity is freed (no leaked isBot/nickname) and no
    // longer in the roster, so later broadcasts never reach them.
    assert.ok(!gs.players.some((p) => p.id === hostId), 'identitas leaver tidak lagi di roster');
    assert.equal(gs.players.length, 3, 'roster tetap 3 kursi');
    assert.notEqual(gs.leaderId, hostId, 'leader pindah dari leaver');
    assert.ok([a.playerId, b.playerId].includes(gs.leaderId), 'leader baru = organik tersisa');
    // System announcement reaches the table.
    await a.waitFor(
      (m) => m.type === 'chat' && /digantikan/.test(m.text || ''),
      4000, 'pengumuman pergantian bot');
    void code;
  } finally {
    host.close(); a.close(); b.close();
  }
});

test('organik terakhir keluar: game selesai seri, pool room reset ke lobby', async () => {
  const { host, guests, code } = await makeRoom('uno', 'SoloHost', 'SoloTamu');
  const [a] = guests;
  try {
    await startGame([host, a]);

    // A spectator watches so the draw itself is observable (the leavers
    // are detached from the room and never see the broadcast).
    const spec = new Client('Ngintip');
    await spec.connect(); spec.hello();
    await spec.waitFor((m) => m.type === 'welcome', 4000, 'pengintip welcome');
    spec.send('spectate', { code }); // Ngintip (2026-11-06)
    await spec.waitFor((m) => m.type === 'game_state' && m.status === 'playing', 4000, 'pengintip nonton');

    a.send('leave_room');
    await a.waitFor((m) => m.type === 'left_room', 4000, 'tamu left_room');
    await host.waitFor(
      (m) => m.type === 'game_state' && m.players.some((p) => p.isBot && /^Bot /.test(p.nickname || '')),
      4000, 'tamu jadi bot');

    host.send('leave_room');
    await host.waitFor((m) => m.type === 'left_room', 4000, 'host left_room');
    // All-bot auto-end (Sensei 2026-11-06): the game ends as a draw
    // within 15s (400ms in this test), no winner counted.
    const over = await spec.waitFor(
      (m) => m.type === 'game_over' && m.result && m.result.reason === 'semua_bot',
      4000, 'game_over seri');
    assert.ok(!over.winnerNickname, 'tidak ada pemenang');

    // Opsi B: the pool room is NOT destroyed — a new player can join
    // the same code and finds a fresh empty lobby.
    const c = new Client('Pndatng');
    await c.connect(); c.hello();
    await c.waitFor((m) => m.type === 'welcome', 4000, 'pendatang welcome');
    c.send('join_room', { code });
    const lobby = await c.waitFor((m) => m.type === 'lobby_update', 4000, 'join room yang direset');
    assert.equal(lobby.status, 'lobby', 'pool room kembali ke lobby');
    assert.equal(lobby.players.length, 1, 'room kosong, hanya pendatang');
    c.close(); spec.close();
  } finally {
    host.close(); a.close();
  }
});

test('BUG #1: leaver tidak diseret kembali ke room UNO lama (stale room)', async () => {
  const { host, guests, code } = await makeRoom('uno', 'SiPergi', 'SiTingg', 'SiKetiga');
  const [a, b] = guests;
  try {
    await startGame([host, a, b]);
    const hostId = host.playerId;

    host.send('leave_room');
    await host.waitFor((m) => m.type === 'left_room', 4000, 'host left_room');
    const afterLeave = host.msgs.length;

    // Misi 4A: the client re-hellos at once after a leave. The welcome
    // must carry the ORIGINAL nickname — the old code had mutated the
    // leaver's identity into a bot in place, so the welcome came back
    // with the bot name and the flags leaked into the next game.
    host.hello();
    const welcome = await host.waitFor(
      (m) => m.type === 'welcome' && m.playerId === hostId, 4000, 're-hello welcome');
    assert.equal(welcome.nickname, 'SiPergi', 'nama asli kembali, bukan nama bot');

    // The game goes on without the leaver: a bot holds the seat (slow
    // bots think every 5s, so a turn + broadcast happens inside the
    // window) and the remaining human chats. None of it may reach the
    // leaver's socket — the old code kept the mutated identity in the
    // roster, so every sendGameState dragged the client back into the
    // old room and the next Ludo join was refused.
    a.send('chat', { text: 'probe chat pasca-leave' });
    await sleep(7000);
    const stale = host.msgs.slice(afterLeave).filter((m) =>
      (m.type === 'game_state' && m.code === code)
      || (m.type === 'chat' && /probe chat/.test(m.text || '')));
    assert.equal(stale.length, 0, 'tidak ada broadcast basi ke leaver: ' + JSON.stringify(stale.map((m) => m.type)));
    void b;
  } finally {
    host.close(); a.close(); b.close();
  }
});
