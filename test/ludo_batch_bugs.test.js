'use strict';
// Batch Ludo (Sensei 2026-11-11): regression tests for the bug fixes.
// B1 — lobby hint "minimal 2 pemain" (Bug #3, notif saja).
// B3 — overlay AFK hilang segera setelah reclaim (fix BUG #7 sudah ada
//   di renderLudo — tes ini mengunci perilakunya).
// B4 — info panel: label + nilai tidak lagi menempel tanpa pemisah.
// B2 (Bug #8, Ready hilang sendiri): akar = identitas ganda (hello baru
// dengan uid sama mencetak playerId baru; Ready hidup di id lama).
// Hardening server (join_room menolak identitas kedua uid sama) dites di
// test/spectate_dedupe.test.js ('B2: join_room identitas kedua ...').
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const appJs = read('public/app.js');
const indexHtml = read('public/index.html');

function extractFn(name, params, prelude) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return new Function(`${prelude || ''}\n${m[0]};\nreturn ${name};`)();
}

// ---------- B1: hint minimal 2 pemain (Ludo MP saja) ----------
test('B1: hint #lobby-min-players-hint ada di lobby (bukan kartu solo) + menyebut minimal 2 pemain', () => {
  const hintAt = indexHtml.indexOf('id="lobby-min-players-hint"');
  assert.ok(hintAt > 0, '#lobby-min-players-hint missing in index.html');
  // Kartu solo (#ludo-card) ada di home screen — sebelum #screen-lobby.
  // Hint harus ada di dalam section lobby, bukan di kartu solo.
  const lobbyAt = indexHtml.indexOf('id="screen-lobby"');
  const soloAt = indexHtml.indexOf('id="ludo-card"');
  assert.ok(soloAt > 0 && lobbyAt > 0 && soloAt < lobbyAt, 'precondition: solo card is before the lobby section');
  assert.ok(hintAt > lobbyAt, 'hint must live in the lobby section, not the solo card');
  // Teks hint menyebut minimal 2 pemain.
  const window = indexHtml.slice(hintAt, hintAt + 300).replace(/<[^>]*>/g, ' ');
  assert.match(window, /minimal\s+2\s+pemain/i, 'hint text must say "minimal 2 pemain"');
});

// ---------- B3: overlay AFK hilang segera setelah reclaim ----------
// Tiny fake DOM: enough for ludoRenderAfkOverlay ($ + createElement +
// classList.toggle). Mirrors the FakeEl pattern in
// test/ludo_cards_announce.test.js.
class FakeEl {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.id = '';
    this._classes = new Set();
    this.children = [];
    this._html = '';
    this.onclick = null;
  }
  get className() { return [...this._classes].join(' '); }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get classList() {
    const self = this;
    return {
      toggle(cls, force) {
        if (force === undefined) force = !self._classes.has(cls);
        if (force) self._classes.add(cls); else self._classes.delete(cls);
        return force;
      },
      contains(cls) { return self._classes.has(cls); },
      add(cls) { self._classes.add(cls); },
      remove(cls) { self._classes.delete(cls); },
    };
  }
  set innerHTML(v) { this._html = v; this.children = []; }
  get innerHTML() { return this._html; }
  appendChild(ch) { this.children.push(ch); return ch; }
}

function buildAfkHarness() {
  const board = new FakeEl('div');
  board.id = 'ludo-board';
  const prelude = `
const board = __board;
let S = { spectating: false };
function $(id) {
  if (id === 'ludo-board') return board;
  if (id === 'ludo-afk-overlay') return board.children.find((ch) => ch.id === 'ludo-afk-overlay') || null;
  if (id === 'btn-ludo-reclaim') {
    if (!reclaimBtn) { reclaimBtn = new FakeEl('button'); reclaimBtn.id = 'btn-ludo-reclaim'; }
    return reclaimBtn;
  }
  return null;
}
const document = { createElement: (tag) => new FakeEl(tag) };
`;
  const ludoPlayerBySeat = extractFn('ludoPlayerBySeat', 'm, seat');
  const api = new Function('__board', 'FakeEl', `
    let reclaimBtn = null;
    ${prelude}
    const ludoPlayerBySeat = ${ludoPlayerBySeat.toString()};
    ${appJs.match(/function ludoRenderAfkOverlay\(m, mySeat\) \{[\s\S]*?\n\}/)[0]}
    return {
      render: (m, mySeat) => ludoRenderAfkOverlay(m, mySeat),
      overlay: () => board.children.find((ch) => ch.id === 'ludo-afk-overlay') || null,
      setSpectating: (v) => { S.spectating = v; },
    };
  `)(board, FakeEl);
  return api;
}

function afkState(takenOver, leftPermanently) {
  return {
    spectating: false,
    players: [
      { seat: 0, nickname: 'Kuroneko', takenOver, leftPermanently: !!leftPermanently },
      { seat: 1, nickname: 'Bot', isBot: true },
    ],
  };
}

test('B3: overlay AFK hilang segera setelah reclaim (takenOver=false → hidden)', () => {
  const h = buildAfkHarness();
  // AFK: bot mengambil alih — overlay tampil.
  h.render(afkState(true), 0);
  const ov = h.overlay();
  assert.ok(ov, 'overlay created on AFK');
  assert.ok(!ov.classList.contains('hidden'), 'overlay visible while AFK');
  // Reclaim: game_state pasca-reclaim membawa takenOver=false — overlay
  // harus hilang DI state ini juga, tanpa menunggu refresh input lain
  // (BUG #7: dulu overlay nyangkut ~20 detik sampai input refresh).
  h.render(afkState(false), 0);
  assert.ok(ov.classList.contains('hidden'), 'overlay hidden right after reclaim');
  // AFK lagi → tampil lagi (bukan sekali-hilang-selamanya).
  h.render(afkState(true), 0);
  assert.ok(!ov.classList.contains('hidden'), 'overlay shows again on a new AFK');
});

test('B3: overlay tetap hidden bila sudah keluar permanen / sedang menonton', () => {
  const h = buildAfkHarness();
  h.render(afkState(true, true), 0);
  assert.ok(h.overlay().classList.contains('hidden'), 'leftPermanently -> hidden');
  h.setSpectating(true);
  h.render(afkState(true), 0);
  assert.ok(h.overlay().classList.contains('hidden'), 'spectating -> hidden');
});

test('B3: renderLudo me-refresh overlay AFK di setiap game_state', () => {
  const renderSrc = appJs.slice(appJs.indexOf('function renderLudo(m)'));
  assert.match(renderSrc, /ludoRenderAfkOverlay\(m, mySeat\);/,
    'renderLudo refreshes the AFK overlay on every game_state');
  assert.match(appJs, /BUG #7 \(2026-11-05\): the AFK overlay was only refreshed from/,
    'BUG #7 fix comment present');
});

// ---------- B4: label + nilai tidak menempel ----------
// ludoEffectsHTML dirender dengan efek lengkap; setiap hitungan "(N)"
// harus didahului spasi — "beku(3)" / "stun(2)" tidak boleh lolos.
test('B4: ludoEffectsHTML — setiap baris memisahkan label dan nilai dengan spasi', () => {
  const prelude = `
${appJs.match(/function escapeHtml\(s\) \{[\s\S]*?\n\}/)[0]}
${appJs.match(/function fmtPlayTime\(ms\) \{[\s\S]*?\n\}/)[0]}
${appJs.match(/function ludoPlayerBySeat\(m, seat\) \{[\s\S]*?\n\}/)[0]}
`;
  const ludoEffectsHTML = extractFn('ludoEffectsHTML', 'st, m, playMs', prelude);
  const st = {
    effects: {
      poisoned: [0, 3, 0, 0], poisonHalved: [0, 3, 0, 0], stunned: [0, 0, 2, 0],
      boltLuck: [0, 0, 0, 0],
      frozen: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [4, 0, 0, 0]],
      burning: [[0, 0, 0, 0], [2, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
      chill: [[0, 0, 0, 0], [0, 2, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
    },
    effectTurns: { poison: 3, freeze: 4, stun: 2, boltLuck: 2, boltLuckBonusPct: 10, burning: 2, chill: 2 },
  };
  const m = {
    players: [
      { seat: 0, nickname: 'Merah', isBot: true },
      { seat: 1, nickname: 'Hijau', isBot: false },
      { seat: 2, nickname: 'Kuning', isBot: false },
      { seat: 3, nickname: 'Biru', isBot: false },
    ],
  };
  const html = ludoEffectsHTML(st, m, 65000);
  // Baris burning + chill ikut dirender (bukan hanya racun/stun/beku).
  const fxSrc = appJs.match(/function ludoEffectsHTML\(st, m, playMs\) \{[\s\S]*?\n\}/)[0];
  assert.match(fxSrc, /eff\.burning/, 'info panel has a burning row');
  assert.match(fxSrc, /eff\.chill/, 'info panel has a chill row');
  // Lima baris efek → lima hitungan "(N)": racun, stun, beku, burning, chill.
  const counts = html.match(/\(\d+\)/g) || [];
  assert.equal(counts.length, 5, `expected 5 effect counts, got ${counts.length}: ${html}`);
  // Tidak ada hitungan yang menempel pada label: "(N)" selalu didahului spasi.
  assert.ok(!/\S\(\d+\)/.test(html), `stuck label+value in info panel: ${html}`);
  // Label dipisah dari nilainya (B4: "Mode:" + "Waktu:" eksplisit).
  assert.match(html, /<span>Mode: /, 'mode label separated from its value');
  assert.match(html, /⏱ Waktu: <strong id="ludo-playtime">/, 'playtime label separated from its value');
  assert.match(html, /<\/span> · ⏱ /, 'mode label separated from the playtime');
});

test('B4: info game lain — baris hasil (catur/UNO/Ludo) memisahkan label dan nilai', () => {
  // Baris-baris ini sudah memakai ": " — tes mengunci aturan itu supaya
  // tidak ada lagi label+nilai yang menempel di panel info game lain.
  for (const row of [
    'Durasi game: <strong>',
    'Memakan bidak musuh: <strong>',
    'Progres total: <strong>',
    'Waktu bermain: <strong>',
    'Total turn: <strong>',
    'Pemenang: <strong>',
    'Terakhir: <strong>',
  ]) assert.ok(appJs.includes(row), `missing separated row: ${row}`);
});
