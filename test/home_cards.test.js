'use strict';
// 2026-11-09 (Sensei, minor): kartu game di beranda.
// - Ludo sudah rilis: label "Beta test" + tombol "Info" dibuang,
//   diganti tombol "Main →" seperti Catur/UNO. Kartu Ludo TIDAK
//   lagi is-uc (saturasi penuh). Klik kartu sudah membuka menu
//   Ludo sejak dulu (semua .game-card di-wire ke enterGame via
//   data-game) — "Info" selama ini hanya label, bukan modal, jadi
//   tidak ada akses info yang hilang. Info skill tetap ada di
//   subtitle menu Ludo + kartu skill di dalam game.
// - Truth masih under construction: tombol "Info" dipertahankan,
//   tapi labelnya dibuat TEGAS — badge "Dalam Pengembangan"
//   (bar amber solid, teks gelap, kontras tinggi), bukan bar
//   putih samar "Beta test" seperti dulu.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');
const theme = fs.readFileSync(path.join(__dirname, '..', 'public/theme.css'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');

function cardBlock(id) {
  const start = html.indexOf(`id="${id}"`);
  assert.ok(start >= 0, `kartu ${id} ada di index.html`);
  const end = html.indexOf('</button>', start);
  assert.ok(end > start, `kartu ${id} ditutup </button>`);
  return html.slice(start, end);
}

function relLum(hex) {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [la, lb] = [relLum(a), relLum(b)].sort((x, y) => y - x);
  return (la + 0.05) / (lb + 0.05);
}

test('home cards: Ludo rilis — tombol Main, tanpa Beta test, tanpa is-uc', () => {
  const ludo = cardBlock('pick-ludo');
  assert.ok(!/is-uc/.test(ludo), 'kartu Ludo tidak lagi is-uc (saturasi penuh, sudah rilis)');
  assert.ok(!/Beta test/.test(ludo), 'kartu Ludo tidak lagi menampilkan label Beta test');
  assert.ok(/<span class="gc-go">Main →<\/span>/.test(ludo), 'kartu Ludo bertombol Main →');
  assert.ok(!/<span class="gc-go">Info<\/span>/.test(ludo), 'kartu Ludo tidak lagi bertombol Info');
});

test('home cards: Truth under construction — Info tetap + label tegas Dalam Pengembangan', () => {
  const truth = cardBlock('pick-truth');
  assert.ok(/is-uc/.test(truth), 'kartu Truth tetap is-uc (desaturasi, masih dalam pengembangan)');
  assert.ok(/<span class="gc-go">Info<\/span>/.test(truth), 'kartu Truth tetap bertombol Info');
  assert.ok(/<span class="gc-badge uc">/.test(truth), 'kartu Truth memakai badge uc (bukan beta)');
  assert.ok(/Dalam Pengembangan/.test(truth), 'kartu Truth berlabel Dalam Pengembangan');
  assert.ok(!/Beta test/.test(truth), 'kartu Truth tidak lagi berlabel Beta test yang samar');
});

test('home cards: Catur + UNO tidak berubah', () => {
  for (const id of ['pick-chess', 'pick-uno']) {
    const card = cardBlock(id);
    assert.ok(/<span class="gc-go">Main →<\/span>/.test(card), `kartu ${id} tetap bertombol Main →`);
    assert.ok(!/Beta test/.test(card), `kartu ${id} tanpa label Beta test`);
    assert.ok(!/gc-badge/.test(card), `kartu ${id} tanpa badge`);
  }
});

test('home cards: badge uc tegas — bar amber solid, teks gelap, kontras >= 4.5', () => {
  assert.ok(!/\.gc-badge\.beta/.test(theme), 'aturan .gc-badge.beta yang samar sudah dihapus');
  const m = theme.match(/\.gc-badge\.uc\s*\{[^}]*background:\s*(#[0-9a-f]{6})[^}]*color:\s*(#[0-9a-f]{6})/i);
  assert.ok(m, 'aturan .gc-badge.uc punya background + color hex eksplisit');
  const [, bg, fg] = m;
  assert.ok(contrast(fg, bg) >= 4.5,
    `teks ${fg} di bar ${bg}: ${contrast(fg, bg).toFixed(2)} (harus >= 4.5)`);
  // Background bar solid (bukan rgba samar): nilai background-nya
  // hex penuh — border boleh rgba, itu hanya garis tepi.
  assert.ok(!/\.gc-badge\.uc\s*\{[^}]*background:\s*rgba\(/i.test(theme), 'background badge uc solid, bukan rgba samar');
});

test('home cards: tombol Main Ludo benar-benar membuka menu Ludo', () => {
  // Semua .game-card di-wire ke enterGame via data-game, jadi
  // kartu Ludo (data-game="ludo") membuka menu Ludo — label
  // "Main →" bukan sekadar pajangan.
  assert.ok(/document\.querySelectorAll\('\.game-card'\)/.test(appJs),
    'semua .game-card di-wire');
  assert.ok(/b\.onclick = \(\) => enterGame\(b\.dataset\.game\)/.test(appJs),
    'klik kartu memanggil enterGame(data-game)');
  assert.ok(/ludo: \['Ludo Jahat'/.test(appJs), 'menu game Ludo terdaftar di GAME_MENU');
});
