'use strict';
// Lobby phone fix (Sensei 2026-11-19, screenshot Red Room 3F9CC5):
// (1) the UNO 8-seat grid overflowed horizontally on phones — the 3rd
// column was cut off, "Menunggu pe..." clipped; (2) the floating Arona
// covered the "Undang Arona AI" button; (3) Keluar answered "Kamu
// tidak di room mana pun" on a stale lobby (server restart / idle-kick
// / grace expiry removes the seat without the client ever learning
// it); (4) the Ludo bot-fill card layout was still broken (v109 fix
// failed: the global `input { width: 100% }` crushed the label).
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const css = read('public/style.css');
const appJs = read('public/app.js');
const serverJs = read('server.js');

// ---------- Bug #1: grid blowout guard ----------

test('grid lobby: li + nama punya min-width 0 (tidak ada grid blowout)', () => {
  const li = css.match(/#lobby-players li \{([^}]*)\}/);
  assert.ok(li, '#lobby-players li ada');
  assert.match(li[1], /min-width:\s*0/, 'grid item boleh menyusut di bawah min-content');
  const name = css.match(/#lobby-players \.player-name \{([^}]*)\}/);
  assert.ok(name, '#lobby-players .player-name ada');
  assert.match(name[1], /min-width:\s*0/, 'nama boleh menyusut agar elipsis bekerja');
  // The nowrap label is the min-content source — it must stay nowrap
  // (ellipsis design) AND the items must be allowed to shrink under it.
  assert.match(css, /\.player-name \{[^}]*white-space:\s*nowrap/, 'label tetap nowrap + elipsis');
});

test('grid UNO 3x3 muat di HP 360px (hitung dari angka CSS)', () => {
  // Container: 360px viewport - 12px body padding each side
  // - 18px card padding each side = 300px.
  const bodyPad = 12; const cardPad = 18;
  const container = 360 - 2 * bodyPad - 2 * cardPad;
  assert.equal(container, 300);
  const mq = css.slice(css.indexOf('@media (max-width: 480px)'));
  assert.ok(mq.length > 0, 'ada media query <=480px');
  // The overrides MUST carry the grid class: the old <=380px shrink
  // (1,1,0) lost to .lobby-grid-3x3 (1,2,0), so phones kept 72px.
  const av = mq.match(/#lobby-players\.lobby-grid-3x3 \.avatar-wrap \{[^}]*width: (\d+)px/);
  assert.ok(av, 'override avatar 3x3 dengan grid class ada');
  const avatar = parseInt(av[1], 10);
  assert.ok(avatar <= 60, `avatar HP ${avatar}px <= 60px`);
  const gap = mq.match(/#lobby-players\.lobby-grid-3x3 \{[^}]*gap: (\d+)px/);
  assert.ok(gap, 'override gap 3x3 ada');
  const gapPx = parseInt(gap[1], 10);
  const pad = mq.match(/#lobby-players\.lobby-grid-3x3 li \{[^}]*padding: \d+px (\d+)px/);
  assert.ok(pad, 'override padding li 3x3 ada');
  const padX = parseInt(pad[1], 10);
  // 3 columns of (avatar + horizontal padding) + 2 gaps must fit.
  const needed = 3 * (avatar + 2 * padX) + 2 * gapPx;
  assert.ok(needed <= container, `grid 3x3 butuh ${needed}px <= ${container}px di HP 360px`);
  // Desktop sizes untouched (72px UNO, 88px Ludo/Chess).
  assert.match(css, /#lobby-players\.lobby-grid-3x3 \.avatar-wrap \{[^}]*width: 72px/,
    'avatar desktop UNO tetap 72px');
});

test('layar lobby tidak pernah overflow-x + padding bawah melewati action bar', () => {
  const lobby = css.match(/#screen-lobby \{([^}]*)\}/);
  assert.ok(lobby, '#screen-lobby ada');
  assert.match(lobby[1], /overflow-x:\s*(hidden|clip)/, 'penjaga overflow-x');
  const pad = lobby[1].match(/padding-bottom:\s*(\d+)px/);
  assert.ok(pad, 'padding-bottom ada');
  // Action bar ~84px measured on a phone; padding must clear it.
  assert.ok(parseInt(pad[1], 10) >= 110, `padding-bottom ${pad[1]}px >= 110px`);
});

// ---------- Bug #1a: Arona tidak menutupi tombol ----------

test('Arona lobby di kanan atas FAB (bukan kiri menutupi tombol Undang)', () => {
  const arona = css.match(/\.lobby-arona \{([^}]*)\}/);
  assert.ok(arona, '.lobby-arona ada');
  assert.match(arona[1], /right:\s*16px/, 'Arona di kanan');
  assert.doesNotMatch(arona[1], /left:\s*16px/, 'bukan lagi di kiri');
  // FAB top edge ~144px (88px + ~56px FAB) — Arona must sit above it.
  const bottom = arona[1].match(/bottom:\s*calc\((\d+)px \+ env\(safe-area-inset-bottom\)\)/);
  assert.ok(bottom, 'bottom Arona ada');
  assert.ok(parseInt(bottom[1], 10) >= 144, `Arona di ${bottom[1]}px >= 144px (di atas FAB)`);
  // Bubble flips to her left (DOM order is [button, bubble]).
  assert.match(arona[1], /flex-direction:\s*row-reverse/, 'bubble di kiri Arona');
});

// ---------- Bug #1c: kartu bot-fill Ludo ----------

test('checkbox bot-fill lebar auto (bukan 100% yang menjepit label)', () => {
  const rule = css.match(/\.lobby-card \.extreme-toggle input\[type="checkbox"\] \{([^}]*)\}/);
  assert.ok(rule, 'override checkbox ada');
  assert.match(rule[1], /width:\s*auto/, 'checkbox tidak memakai width 100% global');
  assert.match(rule[1], /flex:\s*0 0 auto/, 'checkbox slot tetap');
});

// ---------- Bug #2: Keluar idempoten + lobby usang ----------

test('server leave_room idempoten (kode): tanpa needRoom, selalu left_room', () => {
  const start = serverJs.indexOf("case 'leave_room':");
  assert.ok(start >= 0, 'case leave_room ada');
  const block = serverJs.slice(start, serverJs.indexOf("case 'chat':", start));
  // Strip // comments first: the explanation above mentions needRoom.
  const code = block.replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /needRoom\(\)/, 'leave tidak memakai needRoom (tidak error saat tak di room)');
  assert.match(code, /send\(ws, \{ type: 'left_room' \}\)/, 'selalu menjawab left_room');
  assert.match(code, /detachFromRoom\(player\)/, 'tetap detach bila memang di room');
});

test('klien: pemulihan sesi mati meninggalkan lobby usang', () => {
  const err = appJs.slice(appJs.indexOf("case 'error':"), appJs.indexOf("case 'session_replaced':"));
  const branch = err.slice(err.indexOf('/Sesi tidak ditemukan/'));
  assert.ok(branch.length > 0, 'cabang Sesi tidak ditemukan ada');
  // After the silent session recovery, a visible lobby must be exited.
  assert.match(branch, /ensureHelloQuiet\(\);[\s\S]{0,800}screen-lobby/,
    'pemulihan memeriksa lobby yang tampil');
  assert.match(branch, /openGameMenu\(\)/, 'pemulihan keluar ke menu game');
  assert.match(branch, /S\.roomCode = null/, 'roomCode usang dibersihkan');
});

test('klien: error "tidak di room mana pun" di lobby = keluar dengan anggun', () => {
  const err = appJs.slice(appJs.indexOf("case 'error':"), appJs.indexOf("case 'session_replaced':"));
  assert.match(err, /m\.message === 'Kamu tidak di room mana pun'/,
    'penjaga string persis ada');
  const guard = err.slice(err.indexOf("m.message === 'Kamu tidak di room mana pun'"));
  assert.match(guard.slice(0, 400), /screen-lobby/, 'penjaga hanya saat lobby tampil');
  assert.match(guard.slice(0, 400), /openGameMenu\(\)/, 'penjaga keluar ke menu game');
});

// ---------- Live: leave_room idempoten di server ----------

const PORT = 3299;
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;
const liveClients = new Set();

function startServer() {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), TEST_RUN_ID: RUN_ID, COUNTDOWN_MS: '300' },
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

before(async () => { server = startServer(); await waitHealthy(); });
after(() => { if (server) server.kill('SIGKILL'); });
afterEach(() => { for (const c of liveClients) c.close(); liveClients.clear(); });

class TClient {
  constructor(nickname) {
    this.nickname = nickname;
    this.inbox = [];
    this.waiters = [];
  }
  async connect() {
    liveClients.add(this);
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      this.inbox.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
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
  errors() { return this.inbox.filter((m) => m.type === 'error'); }
  async joinPoolRoom(game) {
    this.inbox.length = 0;
    this.send('list_rooms');
    const list = await this.waitFor((m) => m.type === 'room_list');
    const room = list.rooms.find((r) => r.game === game
      && r.status === 'lobby' && r.players.length === 0);
    assert.ok(room, `tidak ada pool room ${game} yang kosong`);
    this.send('join_room', { code: room.code });
    await this.waitFor((m) => m.type === 'lobby_update');
    return room.code;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

test('live: leave_room tanpa room apa pun -> left_room, tanpa error', async () => {
  const c = await new TClient('Solo').connect();
  const from = c.inbox.length;
  c.send('leave_room');
  const left = await c.waitFor((m) => m.type === 'left_room');
  assert.ok(left, 'server menjawab left_room');
  const errs = c.inbox.slice(from).filter((m) => m.type === 'error');
  assert.equal(errs.length, 0, `tidak ada error, dapat: ${JSON.stringify(errs)}`);
});

test('live: Keluar dua kali berturut-turut -> dua left_room, tanpa error', async () => {
  const c = await new TClient('Dobel').connect();
  await c.joinPoolRoom('uno');
  const from = c.inbox.length;
  c.send('leave_room');
  await c.waitFor((m) => m.type === 'left_room');
  // Second leave: the exact tap that used to answer
  // 'Kamu tidak di room mana pun' on a stale lobby.
  const from2 = c.inbox.length;
  c.send('leave_room');
  const left2 = await c.waitFrom(from2, (m) => m.type === 'left_room');
  assert.ok(left2, 'Keluar kedua juga menjawab left_room');
  const errs = c.inbox.slice(from).filter((m) => m.type === 'error');
  assert.equal(errs.length, 0, `tidak ada error, dapat: ${JSON.stringify(errs)}`);
});
