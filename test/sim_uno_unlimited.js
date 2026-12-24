'use strict';
/**
 * Simulasi mode Unlimited UNO (Sensei 2026-11-21: "unlimited dicentang
 * tp saat 1 orang menang, dia ga lanjut").
 *
 * Tiga lapis:
 *  A. Engine murni: newGame unlimited, main acak legal — apakah game
 *     lanjut setelah finisher pertama, dan berakhir hanya saat 1 pemain
 *     tersisa (reason 'unlimited')?
 *  B. Live WS, room lobby (3 client): leader set_uno_mode unlimited,
 *     main sampai selesai — amati game_state + game_over.
 *  C. Live WS, room bot (1 client + 3 bot): create_bot_room unlimited.
 *
 * Jalankan: node test/sim_uno_unlimited.js [engine|lobby|bot|live|all]
 * (server live di-spawn sendiri di port 3299; matikan dengan Ctrl+C)
 *
 * Desain live (revisi 2026-11-21): polling atas state TERBARU per
 * client — versi sebelumnya memakai Promise.race antar waiter dan
 * tersangkut di state basi (tiap iterasi membakar timeout 30 dtk).
 */
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const U = require('../game/uno.js');

const PORT = 3299;
const WSURL = `ws://127.0.0.1:${PORT}`;
const RUN_ID = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  PASS: ${name}`);
  else { console.log(`  FAIL: ${name}${extra ? ' — ' + extra : ''}`); failures++; }
}
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- A. Engine murni ----------------
function simEngineOne(seed, nPlayers) {
  const st = U.newGame(nPlayers, { rand: rng(seed), mode: 'normal', unlimited: true });
  const finishes = []; // { turn, player, rank }
  let guard = 0;
  while (!st.over && guard++ < 5000) {
    const turn = st.turn;
    const hand = st.hands[turn];
    const playable = hand.filter((c) => { try { return U.canPlay(st, turn, c); } catch { return false; } });
    if (playable.length) {
      const card = playable[Math.floor(rng(seed * 1000 + guard)() * playable.length)];
      const r = U.playCard(st, turn, card.id, {
        saidUno: true,
        wildColor: (card.kind === 'wild' || card.kind === 'wild4') ? 'red' : undefined,
      });
      if (!r.ok) return { error: `playCard gagal: ${r.error} (turn ${st.turnCount})` };
      if (r.finished) finishes.push({ turn: st.turnCount, player: r.finished.player, rank: r.finished.rank });
    } else if (!st.drewThisTurn) {
      const r = U.drawCard(st, turn);
      if (!r.ok) return { error: `drawCard gagal: ${r.error} (turn ${st.turnCount})` };
    } else {
      const drawn = st.drawnCard;
      if (drawn && U.canPlay(st, turn, drawn)) {
        const r = U.playDrawnCard(st, turn, drawn.id, { saidUno: true, wildColor: 'red' });
        if (!r.ok) return { error: `playDrawnCard gagal: ${r.error}` };
        if (r.finished) finishes.push({ turn: st.turnCount, player: r.finished.player, rank: r.finished.rank });
      } else {
        const r = U.passTurn(st, turn);
        if (!r.ok) return { error: `passTurn gagal: ${r.error} (turn ${st.turnCount})` };
      }
    }
    if (st.negateWindow) U.closeNegateWindow(st);
  }
  if (!st.over) return { error: `game tidak selesai dalam ${guard} giliran` };
  return { finishes, over: st.over, turnCount: st.turnCount, finished: st.finished };
}

function partEngine() {
  console.log('\n[A] Engine murni — 5 game unlimited, 4 pemain, mode normal');
  for (let seed = 1; seed <= 5; seed++) {
    const r = simEngineOne(seed, 4);
    if (r.error) { check(`seed ${seed}: game selesai`, false, r.error); continue; }
    console.log(`  seed ${seed}: finis di turn [${r.finishes.map((f) => `${f.player}(rk${f.rank})@t${f.turn}`).join(', ')}] → over t${r.turnCount} reason=${r.over.reason} winner=seat${r.over.winner}`);
    check(`seed ${seed}: finisher pertama TIDAK mengakhiri game`,
      r.finishes.length > 0 && r.finishes[0].turn < r.turnCount,
      `finis pertama di turn ${r.finishes[0] && r.finishes[0].turn}, game berakhir t${r.turnCount}`);
    check(`seed ${seed}: berakhir dengan reason 'unlimited'`, r.over.reason === 'unlimited', `reason=${r.over.reason}`);
    check(`seed ${seed}: 3 finisher (n-1), pemenang = finisher pertama`,
      r.finished.length === 3 && r.over.winner === r.finished[0].player,
      `finished=${r.finished.length} winner=${r.over.winner}`);
  }
}

// ---------------- Live WS (polling atas state terbaru) ----------------
class Sim {
  constructor(nick) {
    this.nick = nick;
    this.playerId = null;
    this.lastState = null;   // game_state terbaru
    this.stateCount = 0;
    this.events = [];        // uno_events + game_over
    this.errors = [];        // pesan error server (diagnostik)
    this.lobbyUpdates = [];  // lobby_update, urutan kedatangan
    this.seat = null;
    this.actedKey = null;    // kunci state terakhir yang sudah ditindak
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(WSURL);
      this.ws.on('open', () => {
        this.ws.send(JSON.stringify({ type: 'hello', data: { nickname: this.nick } }));
        resolve();
      });
      this.ws.on('message', (raw) => {
        let m;
        try { m = JSON.parse(raw.toString()); } catch { return; }
        if (m.type === 'welcome') this.playerId = m.playerId;
        if (m.type === 'game_state') {
          this.lastState = m;
          this.stateCount++;
          if (this.seat === null && m.players) {
            const p = m.players.find((x) => x.id === this.playerId);
            if (p) this.seat = p.seat;
          }
        }
        if (m.type === 'uno_events' || m.type === 'game_over') this.events.push(m);
        if (m.type === 'error') {
          this.errors.push(m.message);
          console.log(`  [${this.nick}] ERROR dari server: ${m.message}`);
        }
        if (m.type === 'lobby_update') this.lobbyUpdates.push(m);
        if (m.type === 'room_list') this.lastRoomList = m;
      });
      this.ws.on('error', reject);
    });
  }
  send(type, data) { this.ws.send(JSON.stringify({ type, data: data || {} })); }
  close() { try { this.ws.close(); } catch { /* noop */ } }
  // tunggu predikat atas client ini (polling, tanpa waiter basi)
  async waitFor(pred, timeoutMs, label) {
    const start = Date.now();
    for (;;) {
      const r = pred(this);
      if (r) return r;
      if (Date.now() - start > timeoutMs) throw new Error(`timeout: ${label} [${this.nick}]`);
      await sleep(50);
    }
  }
}

async function startServer() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT), TEST_RUN_ID: RUN_ID,
      COUNTDOWN_MS: '300',
      BOT_TAKEOVER_MS: '500',
      RECONNECT_GRACE_MS: '1500',
      UNO_BOT_THINK_MS: '50',
    },
    stdio: 'ignore',
  });
  const start = Date.now();
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) break;
    } catch { /* not up yet */ }
    if (Date.now() - start > 10000) throw new Error(`server tidak mau naik di port ${PORT}`);
    await sleep(100);
  }
  return server;
}

async function joinPoolRoom(client, game) {
  client.send('list_rooms');
  const list = await client.waitFor((c) => c.lastRoomList, 4000, 'room_list');
  client.lastRoomList = null;
  const room = list.rooms.find((r) => r.game === game && r.status === 'lobby' && r.players.length === 0);
  if (!room) throw new Error(`tidak ada pool room ${game} yang kosong`);
  const before = client.lobbyUpdates.length;
  client.send('join_room', { code: room.code });
  return client.waitFor((c) => c.lobbyUpdates.length > before ? c.lobbyUpdates[c.lobbyUpdates.length - 1] : null, 4000, 'lobby_update');
}

// Mainkan satu game sampai over; kembalikan observasi.
async function playToEnd(clients, label, expectFinishers) {
  const obs = { unlimitedFlag: null, finishes: [], over: null, gameOverMsg: null, moves: 0 };
  const seenFinish = new Set();
  const deadline = Date.now() + 6 * 60 * 1000;
  let lastProgress = Date.now();
  for (;;) {
    if (Date.now() > deadline) { obs.timeout = true; break; }
    // game_over diterima?
    for (const c of clients) {
      const go = c.events.find((e) => e.type === 'game_over');
      if (go && !obs.gameOverMsg) {
        obs.gameOverMsg = go;
        console.log(`  [${label}] game_over diterima: reason=${go.result.reason} winner=${go.result.winner}`);
      }
    }
    // amati state terbaru semua client
    let over = null;
    for (const c of clients) {
      const gs = c.lastState;
      if (!gs || !gs.state) continue;
      if (obs.unlimitedFlag === null) obs.unlimitedFlag = !!gs.state.unlimited;
      for (const f of (gs.state.finished || [])) {
        if (!seenFinish.has(f.player)) {
          seenFinish.add(f.player);
          obs.finishes.push({ turn: gs.state.turnCount, player: f.player, rank: f.rank });
          if (obs.finishes.length === 1) obs.firstFinishBeforeGameOver = !obs.gameOverMsg;
          console.log(`  [${label}] FINIS: seat ${f.player} peringkat ${f.rank} (turn ${gs.state.turnCount}) — game_over sudah datang? ${obs.gameOverMsg ? 'YA' : 'belum'}`);
          lastProgress = Date.now();
        }
      }
      if (gs.state.over) over = gs.state.over;
    }
    if (over) { obs.over = over; break; }
    if (obs.gameOverMsg) break;
    // siapa yang harus main? (state terbaru, bukan antrean basi)
    let acted = false;
    for (const c of clients) {
      const gs = c.lastState;
      if (!gs || !gs.state || c.seat === null) continue;
      const st = gs.state;
      if (st.over) continue;
      if (st.turn !== c.seat) continue;
      if (seenFinish.has(c.seat)) continue;
      if (st.negateWindow) continue; // jendela Negate! — server jeda 5 dtk
      // Jeda pikir 150 mdetik: tanpa ini sim bermain superhuman dan
      // menabrak rate limit server (20 pesan/detik → socket ditutup).
      if (c.nextActAt && Date.now() < c.nextActAt) continue;
      const hand = st.hands[c.seat];
      const key = `${st.turnCount}|${st.turn}|${st.drewThisTurn}|${hand.length}`;
      if (c.actedKey === key) continue; // sudah ditindak — tunggu state baru
      c.actedKey = key;
      const pi = (st.playable || []).findIndex(Boolean);
      if (pi >= 0) {
        const card = hand[pi];
        c.send('uno_play', {
          cardId: card.id, saidUno: true,
          wildColor: (card.kind === 'wild' || card.kind === 'wild4') ? 'red' : undefined,
        });
      } else if (st.drewThisTurn) {
        c.send('uno_pass');
      } else {
        c.send('uno_draw');
      }
      obs.moves++;
      acted = true;
      c.nextActAt = Date.now() + 150;
      lastProgress = Date.now();
    }
    if (Date.now() - lastProgress > 60000) {
      console.log(`  [${label}] STALL: tidak ada progres 60 dtk (moves=${obs.moves} finis=${obs.finishes.length})`);
      obs.stall = true;
      break;
    }
    await sleep(acted ? 20 : 100);
  }
  return obs;
}

async function partLobby() {
  console.log('\n[B] Live WS lobby — 3 client, unlimited via set_uno_mode');
  const ps = [new Sim('U1'), new Sim('U2'), new Sim('U3')];
  for (const p of ps) {
    await p.connect();
    await p.waitFor((c) => c.playerId, 4000, 'welcome');
  }
  const lobby = await joinPoolRoom(ps[0], 'uno');
  for (let i = 1; i < 3; i++) {
    const before = ps[i].lobbyUpdates.length;
    ps[i].send('join_room', { code: lobby.code });
    await ps[i].waitFor((c) => c.lobbyUpdates.length > before, 4000, 'lobby_update join');
  }
  const before = ps[0].lobbyUpdates.length;
  ps[0].send('set_uno_mode', { mode: 'normal', unlimited: true });
  const lu = await ps[0].waitFor((c) => c.lobbyUpdates.length > before ? c.lobbyUpdates[c.lobbyUpdates.length - 1] : null, 4000, 'lobby_update set_uno_mode');
  console.log(`  lobby_update SETELAH set_uno_mode: unoUnlimited=${lu.unoUnlimited} (mode=${lu.unoMode})`);
  check('toggle unlimited sampai ke lobby', lu.unoUnlimited === true, `unoUnlimited=${lu.unoUnlimited}`);
  for (const p of ps) p.send('ready', { ready: true });
  const obs = await playToEnd(ps, 'lobby', 2);
  const go = obs.gameOverMsg;
  console.log(`  hasil: moves=${obs.moves} finis-terlihat=${obs.finishes.length} over=${JSON.stringify(obs.over)} game_over=${go ? go.result.reason : 'tidak diterima'} finisher-di-payload=${go && go.finished ? go.finished.length : '—'}${obs.timeout ? ' TIMEOUT' : ''}${obs.stall ? ' STALL' : ''}`);
  check('game_state membawa unlimited=true', obs.unlimitedFlag === true, `flag=${obs.unlimitedFlag}`);
  check('finisher pertama TIDAK mengakhiri game (game_over datang belakangan)',
    obs.finishes.length > 0 && obs.firstFinishBeforeGameOver === true,
    `finis=${JSON.stringify(obs.finishes)}`);
  check('game_over reason unlimited, pemenang = finisher pertama, 2 finisher di payload',
    !!go && go.result.reason === 'unlimited'
      && go.result.winner === obs.finishes[0].player
      && Array.isArray(go.finished) && go.finished.length === 2,
    go ? `reason=${go.result.reason} winner=${go.result.winner} finished=${go.finished && go.finished.length}` : 'tidak ada game_over');
  for (const p of ps) p.close();
}

async function partBot() {
  console.log('\n[C] Live WS bot room — 1 client + 3 bot, unlimited via create_bot_room');
  const me = new Sim('Solo');
  await me.connect();
  await me.waitFor((c) => c.playerId, 4000, 'welcome');
  me.send('create_bot_room', { size: 4, mode: 'normal', unlimited: true });
  const first = await me.waitFor((c) => c.lastState, 4000, 'game_state pertama');
  console.log(`  game_state pertama: unlimited=${first.state.unlimited} pemain=${first.players.length}`);
  check('bot room: unlimited=true sejak awal', first.state.unlimited === true, `flag=${first.state.unlimited}`);
  const obs = await playToEnd([me], 'bot', 3);
  const go = obs.gameOverMsg;
  console.log(`  hasil: moves=${obs.moves} finis-terlihat=${obs.finishes.length} over=${JSON.stringify(obs.over)} game_over=${go ? go.result.reason : 'tidak diterima'} finisher-di-payload=${go && go.finished ? go.finished.length : '—'}${obs.timeout ? ' TIMEOUT' : ''}${obs.stall ? ' STALL' : ''}`);
  check('finisher pertama TIDAK mengakhiri game (game_over datang belakangan)',
    obs.finishes.length > 0 && obs.firstFinishBeforeGameOver === true,
    `finis=${JSON.stringify(obs.finishes)}`);
  check('game_over reason unlimited, pemenang = finisher pertama, 3 finisher di payload',
    !!go && go.result.reason === 'unlimited'
      && go.result.winner === obs.finishes[0].player
      && Array.isArray(go.finished) && go.finished.length === 3,
    go ? `reason=${go.result.reason} winner=${go.result.winner} finished=${go.finished && go.finished.length}` : 'tidak ada game_over');
  me.close();
}

(async () => {
  const arg = process.argv[2] || 'all';
  try {
    if (arg === 'engine' || arg === 'all') partEngine();
    if (arg === 'live' || arg === 'all' || arg === 'lobby' || arg === 'bot') {
      const server = await startServer();
      try {
        if (arg === 'live' || arg === 'all' || arg === 'lobby') await partLobby();
        if (arg === 'live' || arg === 'all' || arg === 'bot') await partBot();
      } finally {
        server.kill();
      }
    }
  } catch (e) {
    console.log('  FAIL: exception —', e.message);
    failures++;
  }
  console.log(failures === 0 ? '\nSEMUA SIMULASI LOLOS ✅' : `\n${failures} KEGAGALAN ❌`);
  process.exit(failures === 0 ? 0 : 1);
})();
