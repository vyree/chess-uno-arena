'use strict';
// 4 kartu game baru "dalam pengembangan" (Sensei, 2026-11-09, minor
// produksi): Get Broke, Ular Tangga, Tower Defense, "???".
// - Status sama seperti Truth: tombol "Info" (BUKAN "Main →") + label
//   tegas "⚠️ Dalam Pengembangan" + class is-uc (desaturasi).
// - HANYA kartu marketing (perencanaan jangka panjang): klik kartu
//   menggoyang kartu + balon Arona "Segera hadir~!" (Sensei 2026-11-19;
//   modal "sedang dibuat" dihapus) — TIDAK memulai game, TIDAK membuat
//   room, TIDAK menyentuh server/logika game.
// - Warna baru yang berbeda dari keempat kartu yang sudah ada
//   (Catur ungu, UNO merah, Ludo hijau, Truth biru).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const html = read('public/index.html');
const theme = read('public/theme.css');
const appJs = read('public/app.js');

function cardBlock(id) {
  const start = html.indexOf(`id="${id}"`);
  assert.ok(start >= 0, `kartu ${id} ada di index.html`);
  const end = html.indexOf('</button>', start);
  assert.ok(end > start, `kartu ${id} ditutup </button>`);
  return html.slice(start, end);
}

const NEW_CARDS = [
  { id: 'pick-getbroke', cls: 'g-orange', game: 'getbroke', name: 'Get Broke', sub: 'Monopoli unik' },
  { id: 'pick-ular', cls: 'g-teal', game: 'ular', name: 'Ular Tangga', sub: 'Ular tangga' },
  { id: 'pick-tower', cls: 'g-pink', game: 'tower', name: 'Tower Defense', sub: 'Tower defense' },
  { id: 'pick-mystery', cls: 'g-slate', game: 'mystery', name: '???', sub: 'Masih dirahasiakan' },
];

test('kartu baru: 4 kartu tampil — is-uc + badge Dalam Pengembangan + tombol Info', () => {
  for (const c of NEW_CARDS) {
    const card = cardBlock(c.id);
    assert.ok(new RegExp(`class="game-card ${c.cls} is-uc"`).test(card),
      `kartu ${c.id}: class game-card ${c.cls} is-uc`);
    assert.ok(new RegExp(`data-game="${c.game}"`).test(card), `kartu ${c.id}: data-game=${c.game}`);
    assert.ok(/<span class="gc-badge uc">⚠️ Dalam Pengembangan<\/span>/.test(card),
      `kartu ${c.id}: badge tegas Dalam Pengembangan`);
    assert.ok(/<span class="gc-go">Info<\/span>/.test(card), `kartu ${c.id}: tombol Info (bukan Main)`);
    assert.ok(!/<span class="gc-go">Main →<\/span>/.test(card), `kartu ${c.id}: bukan Main →`);
    assert.ok(new RegExp(`<span class="gc-name">${c.name.replace(/\?/g, '\\?')}</span>`).test(card),
      `kartu ${c.id}: nama ${c.name}`);
    assert.ok(new RegExp(c.sub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(card),
      `kartu ${c.id}: subtitle mengandung "${c.sub}"`);
    assert.ok(/<span class="gicon"/.test(card), `kartu ${c.id}: punya ikon`);
  }
});

test('kartu baru: 9 kartu di beranda — 4 utama + See more + 5 di grid lipat', () => {
  const count = (html.match(/class="game-card/g) || []).length;
  assert.equal(count, 9, 'beranda berisi 9 kartu (8 game + See more)');
  for (const id of ['pick-chess', 'pick-uno', 'pick-ludo', 'pick-truth',
    'pick-getbroke', 'pick-ular', 'pick-tower', 'pick-mystery', 'pick-seemore']) {
    assert.ok(html.includes(`id="${id}"`), `kartu ${id} ada`);
  }
  // Urutan TETAP (Sensei 2026-11-19): UNO, Ludo, Catur, See more.
  const order = ['pick-uno', 'pick-ludo', 'pick-chess', 'pick-seemore',
    'pick-truth', 'pick-getbroke', 'pick-ular', 'pick-tower', 'pick-mystery'];
  const pos = order.map((id) => html.indexOf(`id="${id}"`));
  for (let i = 1; i < pos.length; i++) {
    assert.ok(pos[i] > pos[i - 1], `${order[i]} setelah ${order[i - 1]}`);
  }
  // 4 kartu utama di #home-grid-main, 5 sisanya di #home-grid-more (ciut).
  const main = html.slice(html.indexOf('id="home-grid-main"'), html.indexOf('id="home-grid-more"'));
  for (const id of ['pick-uno', 'pick-ludo', 'pick-chess', 'pick-seemore']) {
    assert.ok(main.includes(`id="${id}"`), `grid utama memuat ${id}`);
  }
  assert.match(html, /<div class="game-grid hidden" id="home-grid-more">/,
    'grid lipat default tersembunyi (ciut)');
  const more = html.slice(html.indexOf('id="home-grid-more"'), html.indexOf('id="btn-hide-more"'));
  for (const id of ['pick-truth', 'pick-getbroke', 'pick-ular', 'pick-tower', 'pick-mystery']) {
    assert.ok(more.includes(`id="${id}"`), `grid lipat memuat ${id}`);
  }
});

test('kartu baru: warna baru di theme.css (beda dari 4 warna lama)', () => {
  for (const c of NEW_CARDS) {
    assert.match(theme, new RegExp(`\\.game-card\\.${c.cls} \\{ background: var\\(--m-${c.cls.slice(2)}\\)`),
      `theme.css: aturan .game-card.${c.cls}`);
  }
  // Variabel warnanya didefinisikan di :root.
  for (const v of ['--m-orange', '--m-teal', '--m-pink', '--m-slate']) {
    assert.match(theme, new RegExp(`${v}: #[0-9a-f]{6}`), `theme.css: var ${v} ada`);
  }
  // Warna lama tidak berubah.
  for (const c of ['g-purple', 'g-red', 'g-green', 'g-blue']) {
    assert.match(theme, new RegExp(`\\.game-card\\.${c} \\{ background: var\\(--m-${c.slice(2)}\\)`),
      `theme.css: warna lama .${c} utuh`);
  }
});

test('kartu baru: COMING_SOON_GAMES berisi 4 game + deskripsi', () => {
  const m = appJs.match(/const COMING_SOON_GAMES = \{[\s\S]*?\n\};/);
  assert.ok(m, 'COMING_SOON_GAMES ada di app.js');
  const block = m[0];
  for (const c of NEW_CARDS) {
    assert.ok(block.includes(`${c.game}:`), `COMING_SOON_GAMES memuat ${c.game}`);
  }
  assert.match(block, /jadi bangkrut/, 'Get Broke: tujuannya jadi bangkrut');
  assert.match(block, /setelah Ludo selesai/, 'Get Broke: dirancang setelah Ludo selesai');
  assert.match(block, /keunikannya sendiri/, 'Ular Tangga / Tower Defense: keunikan sendiri');
  assert.match(block, /belum ditentukan/, '???: belum ditentukan');
});

test('kartu baru: enterGame mencegat coming-soon SEBELUM set S.game (goyang + balon, tidak buka menu/room)', () => {
  const fn = appJs.slice(appJs.indexOf('function enterGame(game)'), appJs.indexOf('const GAME_MENU'));
  assert.match(fn, /const cs = COMING_SOON_GAMES\[game\];/);
  assert.match(fn, /if \(cs\) \{ homeComingSoon\(game\); return; \}/,
    'coming-soon → goyang + balon Arona, sebelum S.game diset');
  assert.ok(fn.indexOf('homeComingSoon') < fn.indexOf('S.game = game'),
    'cegatan terjadi SEBELUM S.game = game (tidak ada menu/room terbuka)');
  // Cabang coming-soon-nya sendiri tidak memanggil openGameMenu
  // (menu hanya dibuka untuk game sungguhan, di akhir enterGame).
  const branch = fn.slice(fn.indexOf('if (cs)'), fn.indexOf('S.game = game'));
  assert.doesNotMatch(branch, /openGameMenu\(\)/, 'cabang coming-soon tidak memanggil openGameMenu');
  assert.ok(fn.indexOf('openGameMenu()') > fn.indexOf('S.game = game'),
    'openGameMenu hanya di jalur game sungguhan (setelah S.game diset)');
  // Modal "sedang dibuat" sudah diganti balon Arona (Sensei 2026-11-19).
  assert.doesNotMatch(appJs, /showComingSoonModal/, 'showComingSoonModal sudah dihapus');
});

test('kartu baru: ketuk coming-soon = goyang kartu + balon "Segera hadir~!" (bukan game/room)', () => {
  const fn = appJs.slice(appJs.indexOf('function homeComingSoon'), appJs.indexOf('const HOME_ARONA_TIPS'));
  assert.match(fn, /classList\.add\('uc-shake'\)/, 'kartu digoyang (class uc-shake)');
  assert.match(fn, /showHomeAronaTip\('Segera hadir~!'\)/, 'balon Arona "Segera hadir~!"');
  assert.doesNotMatch(fn, /enterGame|openGameMenu|create_|send\(/, 'tidak memulai game/room');
});

test('kartu lama tidak berubah: Catur/UNO/Ludo Main, Truth Info + Dalam Pengembangan', () => {
  for (const id of ['pick-chess', 'pick-uno', 'pick-ludo']) {
    const card = cardBlock(id);
    assert.ok(/<span class="gc-go">Main →<\/span>/.test(card), `kartu ${id} tetap Main →`);
  }
  const truth = cardBlock('pick-truth');
  assert.ok(/<span class="gc-go">Info<\/span>/.test(truth), 'Truth tetap Info');
  assert.ok(/Dalam Pengembangan/.test(truth), 'Truth tetap Dalam Pengembangan');
  // GAME_MENU hanya berisi 4 game yang bisa dimainkan (kartu baru tidak masuk).
  const menu = appJs.slice(appJs.indexOf('const GAME_MENU'), appJs.indexOf('function openGameMenu'));
  for (const g of ['chess', 'uno', 'truth', 'ludo']) {
    assert.ok(menu.includes(`${g}:`), `GAME_MENU memuat ${g}`);
  }
  for (const g of ['getbroke', 'ular', 'tower', 'mystery']) {
    assert.ok(!menu.includes(`${g}:`), `GAME_MENU TIDAK memuat ${g} (bukan game yang bisa dimainkan)`);
  }
});

test('grid beranda: 4 kartu utama + 5 lipat (desktop 4 kolom, mobile 2 kolom)', () => {
  assert.match(theme, /\.game-grid \{[^}]*grid-template-columns: repeat\(4, 1fr\)/,
    'desktop: grid 4 kolom (4 kartu utama = 1 baris)');
  const style = read('public/style.css');
  assert.match(style, /\.game-grid \{[^}]*grid-template-columns: 1fr 1fr;/,
    'mobile: grid 2 kolom (4 kartu utama = 2x2)');
});
