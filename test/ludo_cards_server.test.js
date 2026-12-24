'use strict';
// Ludo cards (Sensei 2026-11-10, staging only): spawned-server WS
// integration tests (mirror test/ludo_attack_server.test.js).
// The dice cannot be seeded, so the live game is driven through real
// WS messages with a purple-aiming move chooser (prefer a landing on
// 5/18/31/44, else the token closest behind a purple square) and fast
// bots (LUDO_BOT_THINK_MS=50). The 7s defense-prompt timeout itself
// is covered by source-level assertions + the unit tests for
// defenseOptions/botDefenseChoice/toClient — arranging a live prompt
// needs a bot to land on an attack block AND target a card-holding
// victim, which is not deterministically reachable over WS.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');
const ludo = require('../game/ludo');
const cards = require('../game/cards');

const PORT = 3243;
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PURPLE = cards.PURPLE_BLOCKS; // [5, 18, 31, 44]
const ATTACK_ABS = [4, 17, 30, 43];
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
    if (Date.now() - start > 8000) throw new Error('server tidak mau naik');
    await sleep(100);
  }
}

before(async () => {
  server = startServer(PORT, { LUDO_BOT_THINK_MS: '50', LUDO_AFK_MS: '60000', COUNTDOWN_MS: '300' });
  await waitHealthy(PORT);
});

after(() => { if (server) server.kill('SIGKILL'); });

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
      }, 25);
    });
  }
  // Same as waitFor, but only messages that arrived after fromIdx
  // (a rejected handler sends no game_state, so a stale match would lie).
  waitForNew(fn, fromIdx, timeout = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout menunggu pesan baru')), timeout);
      const iv = setInterval(() => {
        const h = this.inbox.slice(fromIdx).find(fn);
        if (h) { clearTimeout(timer); clearInterval(iv); resolve(h); }
      }, 25);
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

function latestState(c) {
  for (let i = c.inbox.length - 1; i >= 0; i--) {
    if (c.inbox[i].type === 'game_state') return c.inbox[i];
  }
  return null;
}

function waitForState(c, pred, timeout = 5000, fromIdx = 0) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const iv = setInterval(() => {
      const hit = c.inbox.slice(fromIdx)
        .filter((m) => m.type === 'game_state').find(pred);
      if (hit) { clearInterval(iv); resolve(hit); return; }
      if (Date.now() - start > timeout) {
        clearInterval(iv);
        reject(new Error('timeout menunggu game_state'));
      }
    }, 25);
  });
}

// ---------- live-game driver (real WS messages, purple-aiming) ----------
function landingAbs(seat, mv) {
  if (!mv || mv.kind === 'home' || mv.to > 50) return null;
  return ludo.absOf(seat, mv.to);
}

function scoreMove(seat, mv) {
  const abs = landingAbs(seat, mv);
  if (abs !== null && PURPLE.includes(abs)) return 1000; // land on purple
  let s = 0;
  if (mv.kind === 'exit') s += 20; // get tokens out of base
  if (abs !== null) {
    const dist = Math.min(...PURPLE.map((p) => (p - abs + 52) % 52));
    s += 10 - dist; // closer behind a purple square is better
    if (ATTACK_ABS.includes(abs)) s -= 3; // avoid attack blocks
  }
  s += mv.to * 0.01;
  return s;
}

function chooseMove(seat, moves) {
  if (!moves.length) return null;
  return moves.slice().sort((a, b) => scoreMove(seat, b) - scoreMove(seat, a))[0];
}

function freshCtx() {
  return {
    resolutions: [], // { seat, card, action } in time order
    drawBlocks: [], // { seat, abs } per observed pending draw
    privacy: null, // captured at the watched seat's first reveal
    watchedSeat: null,
    peers: {}, // seat -> TClient of the other human
    capTested: false,
    onReveal: null, // async (client, seat, card, revealState) -> true if handled
    error: null,
  };
}

// Resolve one pending draw for (c, seat): draw, read the private
// reveal, then save / use / discard per the locked rules. The test's
// onReveal hook may intercept (hand-cap forgeries) and resolve it
// itself; returning true skips the generic resolution.
async function resolveDraw(c, seat, ctx) {
  const fromIdx = c.inbox.length;
  c.send('ludo_card_draw', {});
  const revealState = await waitForState(c,
    (s) => s.state.cards && s.state.cards.pendingReveal, 5000, fromIdx);
  const card = revealState.state.cards.pendingReveal.card;
  const hand = revealState.state.cards.hand.slice();

  // Privacy snapshot, taken at the watched seat's first reveal: the
  // other human must gain no reveal and see no face in its snapshot,
  // and the new log line must stay generic (no card name).
  if (seat === ctx.watchedSeat && !ctx.privacy) {
    const peer = ctx.peers[seat];
    const before = peer.inbox.filter((m) => m.type === 'card_reveal').length;
    await sleep(150);
    const peerState = latestState(peer);
    const drawRec = ctx.drawBlocks.filter((d) => d.seat === seat).at(-1);
    // The draw handler pushes the generic line immediately before the
    // sync, so the last log entry of the reveal state IS the draw line.
    // (Length-based slicing is wrong: the server log is capped at
    // LOG_KEEP entries, so its length stops growing mid-game.)
    const log = revealState.state.log || [];
    const lastLine = log[log.length - 1] || '';
    ctx.privacy = {
      card,
      drawBlock: drawRec ? drawRec.abs : null,
      peerRevealDelta: peer.inbox.filter((m) => m.type === 'card_reveal').length - before,
      peerPendingReveal: peerState ? peerState.state.cards.pendingReveal : 'missing',
      peerDeckReady: peerState ? peerState.state.cards.deckReady : 'missing',
      peerDrawBlock: peerState ? peerState.state.cards.drawBlock : 'missing',
      logHasGeneric: lastLine.includes('mendapat kartu.'),
      logLeaksFace: lastLine.includes(cards.CARD_NAMES[card]),
    };
  }

  if (ctx.onReveal) {
    const handled = await ctx.onReveal(c, seat, card, revealState);
    if (handled) {
      ctx.resolutions.push({ seat, card, action: 'intercepted' });
      return { card, action: 'intercepted' };
    }
  }

  let action;
  const idx = c.inbox.length;
  if (card === 'booster-x2' || card === 'shield') {
    c.send('ludo_card_use', { card });
    action = 'use';
  } else if (hand.length < cards.MAX_HAND) {
    c.send('ludo_card_save', {});
    action = 'save';
  } else {
    c.send('ludo_card_discard', { card });
    action = 'discard-revealed';
  }
  await waitForState(c,
    (s) => s.state.cards && !s.state.cards.pendingReveal, 5000, idx);
  ctx.resolutions.push({ seat, card, action });
  return { card, action };
}

async function pump(clients, ctx) {
  for (const { c, seat } of clients) {
    if (ctx.error) return;
    if (Date.now() < (c._coolUntil || 0)) continue;
    const st = latestState(c);
    if (!st || !st.state || st.state.over) continue;
    const s = st.state;
    if (s.turn !== seat) continue;
    // Capture choice (Sensei 2026-11-10, fix 2): a parked choice must
    // be answered with ludo_capture_choose — sending ludo_move again
    // is rejected ('pilih korban dulu') and would stall the driver
    // until the 60s timeout. Any listed victim is valid; take the first.
    const pc = s.pendingCapture;
    if (pc && pc.seat === seat && pc.victims && pc.victims.length) {
      const pick = pc.victims[0];
      c.send('ludo_capture_choose', { target: { player: pick.player, token: pick.token } });
      c._coolUntil = Date.now() + 250;
      continue;
    }
    const cd = s.cards || {};
    if (cd.pendingDefense) {
      // A live defense prompt: answer with the first offered option
      // (the specific card when held, else Absolute); other victims
      // are bots and answer themselves at prompt creation.
      const mine = cd.pendingDefense.victims && cd.pendingDefense.victims[seat];
      if (mine && Array.isArray(mine.options) && mine.options.length) {
        c.send('ludo_card_defense', { use: mine.options[0] });
        c._coolUntil = Date.now() + 250;
      }
      continue;
    }
    if (cd.pendingReveal) continue; // resolver in flight
    if (cd.deckReady) {
      ctx.drawBlocks.push({ seat, abs: cd.drawBlock });
      c._coolUntil = Date.now() + 8000;
      resolveDraw(c, seat, ctx)
        .catch((e) => { ctx.error = ctx.error || e; })
        .finally(() => { c._coolUntil = 0; });
      continue;
    }
    if (s.phase === 'roll') {
      c.send('ludo_roll', {});
      c._coolUntil = Date.now() + 250;
    } else if (s.phase === 'move') {
      const mv = chooseMove(seat, s.legalMoves || []);
      if (mv) {
        c.send('ludo_move', { token: mv.token });
        c._coolUntil = Date.now() + 250;
      }
    } else if (s.phase === 'attack') {
      c.send('ludo_attack', { pass: true });
      c._coolUntil = Date.now() + 250;
    } else if (s.phase === 'next' || s.phase === 'stun') {
      c.send('ludo_next', {});
      c._coolUntil = Date.now() + 250;
    }
  }
}

// Drive all human clients until done(states, ctx) returns a value,
// the game ends ({ over: true }), or the deadline hits. A resolver
// failure surfaces as a thrown error, never a silent stall.
async function driveUntil(clients, done, timeoutMs, ctx) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (ctx.error) throw ctx.error;
    const states = clients.map(({ c }) => latestState(c)).filter(Boolean);
    if (states.length && states.some((s) => s.state && s.state.over)) {
      return { over: true, states };
    }
    const r = done(states, ctx);
    if (r) return { done: r, states };
    if (Date.now() > end) throw new Error(`drive timeout (${timeoutMs}ms) tanpa mencapai kondisi`);
    await pump(clients, ctx);
    await sleep(30);
  }
}

async function startJahatLobbyGame(c1, c2) {
  const code = await c1.joinPoolRoom('ludo');
  c2.send('join_room', { code });
  await c2.waitFor((m) => m.type === 'lobby_update');
  c1.send('set_ludo_mode', { mode: 'jahat' });
  await c1.waitFor((m) => m.type === 'lobby_update' && m.ludoMode === 'jahat');
  for (const [c, color] of [[c1, 'red'], [c2, 'green']]) {
    c.send('set_ludo_color', { color });
    await c.waitFor((m) => m.type === 'lobby_update');
    c.send('ready', { ready: true });
  }
  const gs = await c1.waitFor((m) => m.type === 'game_state' && m.status === 'playing', 10000);
  assert.equal(gs.state.mode, 'jahat');
  // Each client waits for its OWN snapshot: the server sends to both
  // seats in one tick, but delivery to the second socket can lag a
  // few ms behind the first — reading its inbox early is a race.
  const seatOf = async (c) => {
    const st = await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing', 10000);
    const me = st.players.find((p) => p.id === st.you);
    assert.ok(me, 'seat tidak ditemukan di snapshot');
    return me.seat;
  };
  return { code, seats: { c1: await seatOf(c1), c2: await seatOf(c2) } };
}

// ---------- source-level: timer, re-checks, privacy, autoStep ----------
test('server source: 7s defense timer, forged-use re-checks, private reveal, autoStep safety', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  // One 7s timer for the whole prompt; unanswered victims default to
  // "let it land" (resolveCardDefense only defends answered === 'defend').
  // (Turnamen Fase 2, 2026-11-21: the timer lives in armDefenseTimer
  // so the pause-resume path can re-arm it with the remaining time;
  // createCardDefense still arms it with the full 7s.)
  assert.match(src, /function armDefenseTimer\(room, pd, ms\) \{[\s\S]*?pd\.timer = setTimeout\(\(\) => \{[\s\S]*?resolveCardDefense\(room\);[\s\S]*?\}, ms\);/);
  assert.ok(src.includes('armDefenseTimer(room, pd, cards.DEFENSE_TIMEOUT_MS)'), 'createCardDefense arms the 7s defense timer');
  assert.match(src, /\.filter\(\(s\) => pd\.victims\[s\]\.answered === 'defend'\)/);
  // A forged defense answer is rejected twice: not offered, not held.
  assert.match(src, /if \(data\.use !== null && !v\.options\.includes\(data\.use\)\)/);
  assert.match(src, /if \(data\.use !== null && !cd\.hands\[player\.seat\]\.includes\(data\.use\)\)/);
  // The face goes to the drawing socket only — never broadcast.
  assert.match(src, /send\(ws, \{ type: 'card_reveal', card \}\)/);
  assert.ok(!src.includes("broadcast(room, { type: 'card_reveal'"), 'reveal must never be broadcast');
  assert.equal((src.match(/card_reveal/g) || []).length, 1, 'card_reveal is sent exactly once, privately');
  // The draw log line is generic — no card id or name in it.
  assert.match(src, /`\$\{dispName\(player\)\} mendapat kartu\.`/);
  // ludoAutoStep never stalls or throws on a pending card state.
  assert.match(src, /if \(cd && cd\.pendingDefense\) \{ resolveCardDefense\(room\); continue; \}/);
  assert.match(src, /if \(cd && cd\.pendingDraw\) \{/);
  assert.match(src, /if \(cd && cd\.pendingReveal\) \{/);
});

// ---------- forged messages ----------
test('forged card messages are rejected and change nothing (solo Jahat)', async () => {
  const c = await new TClient(PORT, 'ForgeJ').connect();
  c.send('create_ludo_bot_room', { mode: 'jahat' });
  const gs = await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.state.mode, 'jahat');
  assert.deepEqual(gs.state.cards.handCounts, [0, 0, 0, 0]);
  assert.equal(gs.state.cards.deckReady, false);
  assert.equal(gs.state.cards.pendingReveal, null);
  assert.equal(gs.state.cards.pendingDefense, null);

  // My turn, no pending draw / reveal / defense: every card message
  // must bounce with an Indonesian error.
  const forged = [
    ['ludo_card_draw', {}, /Tidak ada kartu untuk diambil/],
    ['ludo_card_save', {}, /Tidak ada kartu untuk disimpan/],
    ['ludo_card_return', {}, /Tidak ada kartu untuk dikembalikan/],
    ['ludo_card_use', { card: 'booster-x2' }, /Tidak ada kartu untuk dipakai/],
    ['ludo_card_use', { card: 'anti-bakar' }, /tidak bisa langsung dipakai/],
    ['ludo_card_discard', { card: 'anti-bakar' }, /Tidak ada kartu untuk dibuang/],
    ['ludo_card_discard', { card: 'kartu-palsu' }, /kartu tidak dikenal/],
    ['ludo_card_defense', { use: 'anti-bakar' }, /Tidak ada serangan untuk ditangkis/],
    ['ludo_card_defense', { use: null }, /Tidak ada serangan untuk ditangkis/],
    ['ludo_card_defense', { use: 'kartu-palsu' }, /jawaban bertahan tidak valid/],
  ];
  for (const [type, data, re] of forged) {
    const idx = c.inbox.length;
    c.send(type, data);
    const err = await c.waitForNew((m) => m.type === 'error', idx, 5000);
    assert.match(err.message, re, `${type} must be rejected`);
  }
  assert.equal(c.inbox.filter((m) => m.type === 'card_reveal').length, 0, 'no face was ever sent');
  const latest = latestState(c);
  assert.deepEqual(latest.state.cards.handCounts, [0, 0, 0, 0], 'forgeries changed no hand');
  assert.equal(latest.state.cards.pendingReveal, null);
  assert.equal(latest.state.cards.pendingDefense, null);

  // The game still works after the forgeries: a roll is accepted.
  c.send('ludo_roll', {});
  await waitForState(c, (s) => s.state.dice !== null, 5000, c.inbox.length);
  // Drive until the turn passes to a bot, then a draw is "not your turn".
  const ctx = freshCtx();
  const res = await driveUntil([{ c, seat: 0 }],
    (states) => (states[0] && states[0].state.turn !== 0 ? 'passed' : null),
    60000, ctx);
  assert.equal(res.done, 'passed');
  const idx = c.inbox.length;
  c.send('ludo_card_draw', {});
  const err = await c.waitForNew((m) => m.type === 'error', idx, 5000);
  assert.match(err.message, /Bukan giliranmu/);
  c.close();
});

test('normal mode: every card message is rejected (Kartu hanya ada di mode Jahat)', async () => {
  const c = await new TClient(PORT, 'ForgeN').connect();
  c.send('create_ludo_bot_room', { mode: 'normal' });
  const gs = await c.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  assert.equal(gs.state.mode, 'normal');
  assert.deepEqual(gs.state.cards.handCounts, [0, 0, 0, 0], 'normal mode starts with no cards');
  for (const [type, data] of [
    ['ludo_card_draw', {}],
    ['ludo_card_save', {}],
    ['ludo_card_return', {}],
    ['ludo_card_use', { card: 'shield' }],
    ['ludo_card_discard', { card: 'anti-bakar' }],
    ['ludo_card_defense', { use: null }],
  ]) {
    const idx = c.inbox.length;
    c.send(type, data);
    const err = await c.waitForNew((m) => m.type === 'error', idx, 5000);
    assert.match(err.message, /Kartu hanya ada di mode Jahat/, `${type} in normal mode`);
  }
  assert.equal(c.inbox.filter((m) => m.type === 'card_reveal').length, 0);
  c.close();
});

// ---------- live purple landing: DRAW state + private reveal ----------
test('WS: purple landing -> DRAW state -> private reveal (second player never sees the face)', async () => {
  const c1 = await new TClient(PORT, 'KartuA').connect();
  const c2 = await new TClient(PORT, 'KartuB').connect();
  const { seats } = await startJahatLobbyGame(c1, c2);
  const ctx = freshCtx();
  ctx.watchedSeat = seats.c1;
  ctx.peers = { [seats.c1]: c2, [seats.c2]: c1 };
  const clients = [{ c: c1, seat: seats.c1 }, { c: c2, seat: seats.c2 }];

  const res = await driveUntil(clients,
    (states, cx) => (cx.resolutions.some((r) => r.seat === seats.c1) ? 'drew' : null),
    180000, ctx);
  assert.equal(res.done, 'drew', 'the watched seat never landed on purple');
  assert.ok(ctx.privacy, 'privacy snapshot was captured at reveal time');
  const p = ctx.privacy;
  assert.ok(cards.CARD_IDS.includes(p.card), `revealed card is a real id: ${p.card}`);
  assert.ok(PURPLE.includes(p.drawBlock), `draw block is purple: ${p.drawBlock}`);
  assert.equal(p.peerRevealDelta, 0, 'no card_reveal reached the other player during the draw');
  assert.equal(p.peerPendingReveal, null, 'no face in the other snapshot');
  assert.equal(p.peerDeckReady, false, 'DRAW state belongs to the drawer only');
  assert.equal(p.peerDrawBlock, null);
  assert.equal(p.logHasGeneric, true, 'generic "mendapat kartu." log line present');
  assert.equal(p.logLeaksFace, false, 'log must never contain the card name');

  // Global invariant: each player receives exactly one card_reveal per
  // draw THEY made, with the matching card — never anyone else's.
  for (const [client, seat] of [[c1, seats.c1], [c2, seats.c2]]) {
    const got = client.inbox.filter((m) => m.type === 'card_reveal').map((m) => m.card);
    const mine = ctx.resolutions.filter((r) => r.seat === seat).map((r) => r.card);
    assert.deepEqual(got, mine, `seat ${seat} receives only its own reveals`);
  }
  // After the resolution the reveal is gone and the hand grew by at
  // most one card (defense saved) — booster/shield are used at once.
  const after = latestState(c1);
  assert.equal(after.state.cards.pendingReveal, null);
  assert.ok(after.state.cards.handCounts[seats.c1] <= 1, 'first draw adds at most one card');
  assert.deepEqual(c1.errors(), [], 'no unexpected errors for the drawer');
  assert.deepEqual(c2.errors(), [], 'no unexpected errors for the other player');
  c1.close();
  c2.close();
}, { timeout: 200000 });

// ---------- live draw banners (fix 5): category only, booster = 2 banners ----------
test('WS: draw banner is category-only; a booster draw fires draw + use banners in order', async () => {
  const c1 = await new TClient(PORT, 'BanA').connect();
  const c2 = await new TClient(PORT, 'BanB').connect();
  const { seats } = await startJahatLobbyGame(c1, c2);
  const ctx = freshCtx();
  ctx.peers = { [seats.c1]: c2, [seats.c2]: c1 };
  ctx.announces = []; // { id, player, card, category, text } in arrival order
  ctx.announceIds = new Set();
  const clients = [{ c: c1, seat: seats.c1 }, { c: c2, seat: seats.c2 }];

  // Scan every fresh game_state for card_announce events (they are
  // cleared by the next move, so the scan must run every drive tick).
  function scan(states) {
    for (const s of states) {
      for (const ev of (s.state.animEvents || [])) {
        if (ev.kind !== 'card_announce' || ctx.announceIds.has(ev.id)) continue;
        ctx.announceIds.add(ev.id);
        ctx.announces.push({ id: ev.id, player: ev.player, card: ev.card, category: ev.category, text: ev.text });
      }
    }
  }
  const catOf = (card) => (cards.isDefense(card) ? 'defense' : 'booster');

  // Phase 1: wait for the watched seat's first resolved draw, then
  // check its draw banner (category only, no card field, right player).
  const res1 = await driveUntil(clients,
    (states, cx) => {
      scan(states);
      return cx.resolutions.some((r) => r.seat === seats.c1) ? 'drew' : null;
    }, 180000, ctx);
  assert.equal(res1.done, 'drew', 'the watched seat never drew a card');
  const first = ctx.resolutions.find((r) => r.seat === seats.c1);
  const drawBanner = ctx.announces.find((a) => a.category === catOf(first.card) && a.player === seats.c1);
  assert.ok(drawBanner, `draw banner for a ${catOf(first.card)} draw must exist`);
  assert.equal(drawBanner.card, undefined, 'draw banner must never carry the card id');
  assert.match(drawBanner.text, new RegExp(`dapat kartu ${catOf(first.card)}!`),
    'draw banner text shows only the category');
  assert.ok(!drawBanner.text.includes(cards.CARD_NAMES[first.card]),
    'draw banner text must never contain the card name');

  // Phase 2: keep driving until the watched seat draws a booster —
  // its draw banner must be followed by a use banner with the card.
  const res2 = await driveUntil(clients,
    (states, cx) => {
      scan(states);
      return cx.resolutions.some((r) => r.seat === seats.c1 && !cards.isDefense(r.card)) ? 'booster' : null;
    }, 280000, ctx);
  if (res2.over) {
    // The game ended before a booster draw — the first phase already
    // proved the draw banner; a booster draw is 25% of draws, so a
    // full game without one is possible but rare. Fail loudly: the
    // booster ordering is a locked Sensei rule, not a nice-to-have.
    assert.fail('game ended before the watched seat drew a booster card');
  }
  assert.equal(res2.done, 'booster');
  const booster = ctx.resolutions.find((r) => r.seat === seats.c1 && !cards.isDefense(r.card));
  const bDraw = ctx.announces.find((a) => a.category === 'booster' && a.player === seats.c1 && a.card === undefined);
  const bUse = ctx.announces.find((a) => a.card === booster.card && a.player === seats.c1);
  assert.ok(bDraw, 'booster draw banner must exist');
  assert.ok(bUse, `use banner for ${booster.card} must exist`);
  assert.ok(bDraw.id < bUse.id, 'draw banner comes before the use banner (anim order)');
  assert.match(bUse.text, /memakai kartu/, 'use banner text');
  assert.ok(bUse.text.includes(cards.CARD_NAMES[booster.card]), 'use banner names the card');
  c1.close();
  c2.close();
}, { timeout: 300000 });

test('WS: hand cap — save with a full hand is rejected, discard-a-card-not-held is rejected', async () => {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const c1 = await new TClient(PORT, 'CapA').connect();
    const c2 = await new TClient(PORT, 'CapB').connect();
    let ctx = null;
    try {
      const { seats } = await startJahatLobbyGame(c1, c2);
      ctx = freshCtx();
      ctx.peers = { [seats.c1]: c2, [seats.c2]: c1 };
      const clients = [{ c: c1, seat: seats.c1 }, { c: c2, seat: seats.c2 }];

      // Intercept the first defense reveal that arrives while EITHER
      // human's hand is full (whichever fills first wins — watching
      // one seat only made this test a coin flip: a hand fills from
      // ~5 draws in 180s, so two seats roughly halve the wait).
      // Forge a save, forge a discard of a card not held, then
      // discard the revealed card for real.
      const humanSeats = new Set([seats.c1, seats.c2]);
      ctx.onReveal = async (c, seat, card, revealState) => {
        const hand = revealState.state.cards.hand;
        if (!humanSeats.has(seat) || hand.length < cards.MAX_HAND) return false;
        if (!cards.isDefense(card) || ctx.capTested) return false;
        let idx = c.inbox.length;
        c.send('ludo_card_save', {});
        const err1 = await c.waitForNew((m) => m.type === 'error', idx, 5000);
        assert.match(err1.message, /Tangan sudah penuh/);
        const notHeld = cards.CARD_IDS.find((id) => id !== card && !hand.includes(id));
        idx = c.inbox.length;
        c.send('ludo_card_discard', { card: notHeld });
        const err2 = await c.waitForNew((m) => m.type === 'error', idx, 5000);
        assert.match(err2.message, /tidak ada di tanganmu/);
        idx = c.inbox.length;
        c.send('ludo_card_discard', { card });
        const after = await waitForState(c,
          (s) => s.state.cards && !s.state.cards.pendingReveal, 5000, idx);
        assert.equal(after.state.cards.hand.length, 3, 'hand stays full after discarding the new card');
        assert.deepEqual(
          after.state.cards.hand.slice().sort(), hand.slice().sort(),
          'the original 3 cards are kept');
        assert.ok(['roll', 'next'].includes(after.state.phase), 'the move flow resumes after the discard');
        ctx.capTested = true;
        ctx.capSeat = seat;
        ctx.capClient = c;
        return true;
      };

      const res = await driveUntil(clients,
        (states, cx) => (cx.capTested ? 'cap' : null), 240000, ctx);
      if (res.over) {
        // The game ended before the hand filled — retry once in a fresh room.
        assert.equal(attempt, 1, 'game ended before the cap could be tested on both attempts');
        c1.close();
        c2.close();
        continue;
      }
      assert.equal(res.done, 'cap');
      // Only the two expected forgery errors; everything else was clean.
      const capClient = ctx.capClient || c1;
      const otherClient = capClient === c1 ? c2 : c1;
      const unexpected = capClient.errors().filter((e) => !/Tangan sudah penuh|tidak ada di tanganmu/.test(e.message));
      assert.deepEqual(unexpected, [], 'no unexpected errors for the drawer');
      assert.deepEqual(otherClient.errors(), [], 'no unexpected errors for the other player');
      // The deck never runs out: further draws keep working (recycle).
      assert.ok(ctx.resolutions.length >= 4, 'at least 4 draws resolved in this game');
      c1.close();
      c2.close();
      return;
    } catch (e) {
      c1.close();
      c2.close();
      // A thrown failure is real (timeout, resolver error, assertion)
      // — only a finished game retries, via the res.over branch above.
      if (ctx && ctx.error && ctx.error !== e) throw ctx.error;
      throw e;
    }
  }
}, { timeout: 540000 });
