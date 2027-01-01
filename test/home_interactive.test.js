'use strict';
// Home interaktif (Sensei, 2026-11-19, desain ACC):
// - Grid max 4 kartu (UNO, Ludo, Catur, See more game); 5 game lain
//   di grid lipat #home-grid-more, default ciut.
// - Strip status pemain (avatar + nama, Coin, Streak, bar XP) dari
//   S.account NYATA — bukan data palsu.
// - Kartu Login Harian di home memakai SATU alur claim_daily yang
//   sama dengan layar Me; kedua tombol selaras via renderDaily().
// - Arona mengambang (arona.gif, ukuran dikunci CSS) di pojok kanan
//   bawah, di ATAS tab bar mobile, hanya tampil di home.
// - Interaksi game-feel: entrance berjenjang, hover miring, animasi
//   idle per ikon, goyang + balon untuk kartu dalam pengembangan.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const html = read('public/index.html');
const style = read('public/style.css');
const appJs = read('public/app.js');

// The home CSS block (from its header comment to end of file).
const homeCss = style.slice(style.indexOf('/* ---------- Home interaktif'));

test('see more: kartu ke-4 netral slate + pill Lihat, grid lipat default ciut', () => {
  const start = html.indexOf('id="pick-seemore"');
  assert.ok(start >= 0, 'kartu pick-seemore ada');
  const card = html.slice(start, html.indexOf('</button>', start));
  assert.match(card, /class="game-card g-slate see-more-card"/, 'kartu See more: game-card g-slate');
  assert.match(card, /data-game="seemore"/, 'data-game=seemore');
  assert.match(card, /aria-expanded="false"/, 'default tertutup (aria-expanded=false)');
  assert.match(card, /<span class="gc-name">See more game<\/span>/, 'nama See more game');
  assert.match(card, /Semua game lainnya/, 'sub Semua game lainnya');
  assert.match(card, /<span class="gc-go" id="seemore-go">Lihat ↓<\/span>/, 'pill Lihat ↓');
  assert.match(html, /<div class="game-grid hidden" id="home-grid-more">/,
    'grid lipat #home-grid-more default hidden (ciut)');
  assert.match(html, /<button id="btn-hide-more" class="btn secondary hidden"[^>]*>Sembunyikan ↑<\/button>/,
    'tombol Sembunyikan ada + default hidden');
});

test('see more: enterGame merutekan seemore SEBELUM cek coming-soon', () => {
  const fn = appJs.slice(appJs.indexOf('function enterGame(game)'), appJs.indexOf('const GAME_MENU'));
  assert.match(fn, /if \(game === 'seemore'\) \{ toggleHomeMore\(\); return; \}/,
    "enterGame('seemore') -> toggleHomeMore + return");
  assert.ok(fn.indexOf("game === 'seemore'") < fn.indexOf('COMING_SOON_GAMES[game]'),
    'rute seemore dicek sebelum coming-soon');
});

test('see more: toggleHomeMore membalik hidden + aria + pill', () => {
  const fn = appJs.slice(appJs.indexOf('function toggleHomeMore'), appJs.indexOf('function homeComingSoon'));
  assert.match(fn, /\$\('home-grid-more'\)\.classList\.toggle\('hidden', !homeMoreOpen\)/,
    'grid lipat di-toggle');
  assert.match(fn, /\$\('btn-hide-more'\)\.classList\.toggle\('hidden', !homeMoreOpen\)/,
    'tombol Sembunyikan di-toggle');
  assert.match(fn, /setAttribute\('aria-expanded', homeMoreOpen \? 'true' : 'false'\)/,
    'aria-expanded dibalik');
  assert.match(fn, /homeMoreOpen \? 'Sembunyikan ↑' : 'Lihat ↓'/, 'pill dibalik');
});

test('strip status: markup ada + data NYATA dari S.account (bukan palsu)', () => {
  for (const id of ['home-status', 'home-avatar', 'home-name', 'home-level',
    'home-xp-bar', 'home-xp-text', 'home-coins', 'home-streak']) {
    assert.ok(html.includes(`id="${id}"`), `strip memuat #${id}`);
  }
  assert.match(html, /<div id="home-status" class="home-status hidden">/,
    'strip default hidden (muncul setelah login)');
  const fn = appJs.slice(appJs.indexOf('function renderHomeStatus'), appJs.indexOf('function renderHomeStatus') + 3000);
  assert.match(fn, /if \(!S\.loggedIn \|\| !S\.account\)/, 'strip sembunyi tanpa akun login');
  assert.match(fn, /S\.account\.coins/, 'Coin dari S.account');
  assert.match(fn, /S\.account\.streak/, 'Streak dari S.account');
  assert.match(fn, /S\.account\.xp % 500/, 'XP dari S.account (500 XP/level)');
  assert.match(fn, /S\.account\.level/, 'Level dari S.account');
  assert.match(fn, /\$\('home-name'\)\.textContent = currentNick\(\)/, 'nama via textContent (aman XSS)');
  assert.doesNotMatch(fn, /home-name.*innerHTML/, 'nama TIDAK via innerHTML');
  assert.match(fn, /avatarMeta\(getAvatarId\(\)\)/, 'avatar dari katalog yang sama dengan Me');
  // Dipanggil dari renderDaily (setiap render akun) + showScreen (home tampil).
  assert.match(appJs, /function renderDaily\(\) \{[^}]*renderHomeStatus\(\);/s,
    'renderDaily memanggil renderHomeStatus');
  assert.match(appJs, /if \(id === 'screen-landing'\) renderHomeStatus\(\);/,
    'showScreen landing memanggil renderHomeStatus');
});

test('klaim harian: tombol home selaras dengan Me via renderDaily, satu alur claim_daily', () => {
  assert.match(html, /<div id="home-daily" class="home-daily hidden">/, 'kartu harian home ada + default hidden');
  assert.match(html, /id="btn-claim-daily-home"/, 'tombol klaim home ada');
  assert.match(html, /id="home-daily-reward"/, 'reward harian home ada');
  const fn = appJs.slice(appJs.indexOf('function renderDaily()'), appJs.indexOf('function renderDaily()') + 2500);
  assert.match(fn, /\$\('btn-claim-daily-home'\)/, 'renderDaily menyentuh tombol home');
  assert.match(fn, /homeBtn\.disabled = true;\s*homeBtn\.textContent = 'Diklaim ✓'/,
    'tombol home jadi "Diklaim ✓" saat claimedToday');
  // Satu alur: kedua onclick mengirim claim_daily yang sama + menonaktifkan
  // tombol dulu (anti double-tap), lalu renderProfile() me-refresh keduanya.
  const meBtn = appJs.slice(appJs.indexOf("$('btn-claim-daily').onclick"), appJs.indexOf("$('btn-claim-daily-home').onclick"));
  const homeBtn = appJs.slice(appJs.indexOf("$('btn-claim-daily-home').onclick"), appJs.indexOf("$('btn-claim-daily-home').onclick") + 300);
  for (const [label, block] of [['Me', meBtn], ['home', homeBtn]]) {
    assert.match(block, /b\.disabled = true;/, `tombol ${label}: nonaktif dulu (anti double-tap)`);
    assert.match(block, /send\('claim_daily', \{\}\)/, `tombol ${label}: kirim claim_daily`);
    assert.match(block, /setTimeout\(\(\) => renderProfile\(\), 1500\)/, `tombol ${label}: refresh via renderProfile`);
  }
});

test('arona: gif tanpa atribut width/height, ukuran dikunci CSS, di atas tab bar, hanya di home', () => {
  const img = html.match(/<img class="home-arona-img"[^>]*>/);
  assert.ok(img, 'img .home-arona-img ada');
  assert.match(img[0], /src="assets\/arona\.gif"/, 'sumber arona.gif (aset yang sudah ada)');
  assert.doesNotMatch(img[0], /width=|height=/, 'TANPA atribut width/height (pernah menggepengkannya)');
  assert.match(html, /<div id="home-arona" class="home-arona hidden">/, 'companion default hidden');
  assert.match(homeCss, /\.home-arona-img \{[^}]*width: 64px; height: 64px; aspect-ratio: 1 \/ 1; object-fit: contain;/,
    'CSS mengunci 64x64 + aspect-ratio + object-fit (mobile)');
  assert.match(homeCss, /\.home-arona-img \{ width: 88px; height: 88px; \}/,
    'desktop 88x88');
  assert.match(homeCss, /\.home-arona \{[^}]*position: fixed;/, 'position fixed');
  // Tab bar mobile 84px (body.on-tabs padding-bottom) — Arona di atasnya.
  assert.match(homeCss, /\.home-arona \{[^}]*bottom: calc\(96px \+ env\(safe-area-inset-bottom\)\)/,
    'bottom 96px = di atas tab bar 84px + jeda');
  assert.match(homeCss, /\.home-arona \{[^}]*z-index: 55/, 'z-index 55 (di bawah FAB 60, modal 110, toast 120)');
  assert.match(appJs, /homeArona\.classList\.toggle\('hidden', id !== 'screen-landing'\)/,
    'showScreen hanya menampilkan Arona di home');
  assert.match(appJs, /\$\('home-arona-btn'\)\.onclick = tapHomeArona;/, 'ketuk Arona -> tapHomeArona');
  const tips = appJs.match(/const HOME_ARONA_TIPS = \[([\s\S]*?)\];/);
  assert.ok(tips, 'HOME_ARONA_TIPS ada');
  assert.ok(tips[1].split('\n').filter((l) => l.includes("'")).length >= 3, 'minimal 3 tips');
  assert.doesNotMatch(tips[1], /</, 'tips teks polos (tanpa HTML — dirender via textContent)');
});

test('interaksi: entrance berjenjang + hover miring + idle per ikon + goyang + pop', () => {
  assert.match(homeCss, /#screen-landing \.game-card:nth-child\(2\) \{ animation-delay: \.06s; \}/,
    'entrance berjenjang 60ms');
  assert.match(homeCss, /@keyframes homeCardIn \{ from \{ opacity: 0; transform: translateY\(10px\) scale\(\.97\); \}/,
    'keyframes entrance ada');
  assert.match(homeCss, /animation: homeCardIn [^;]* backwards;/,
    'fill backwards (hover tetap jalan setelah entrance)');
  assert.match(homeCss, /@media \(hover: hover\) \{\s*#screen-landing \.game-card:hover \{ transform: translateY\(-4px\) rotate\(-1deg\);/,
    'hover naik + miring (perangkat hover saja)');
  for (const [card, anim] of [['pick-chess', 'homeNod'], ['pick-uno', 'homeFan'],
    ['pick-ludo', 'homeSpin'], ['pick-truth', 'homeWobble']]) {
    assert.match(homeCss, new RegExp(`#${card} \\.gicon \\{ animation: ${anim} `),
      `ikon ${card} punya animasi idle ${anim}`);
    assert.match(homeCss, new RegExp(`@keyframes ${anim} \\{`), `keyframes ${anim} ada`);
  }
  assert.match(homeCss, /#screen-landing \.game-card\.uc-shake \{ animation: homeShake \.4s ease; \}/,
    'goyang kartu dalam pengembangan');
  assert.match(homeCss, /\.coin-pop \{[^}]*animation: coinPop \.5s ease;/, 'pop Coin saat bertambah');
  assert.match(homeCss, /@media \(prefers-reduced-motion: reduce\) \{[^}]*animation: none !important;/,
    'prefers-reduced-motion dihormati');
});

test('tema: elemen home baru memakai var() theme.css (dark mode otomatis, tanpa warna hardcode)', () => {
  assert.match(homeCss, /\.home-status[^{]*\{[^}]*background: var\(--card\)/,
    'strip memakai var(--card)');
  assert.match(homeCss, /\.home-xp-bar \{[^}]*background: var\(--m-purple\)/,
    'bar XP memakai var(--m-purple)');
  assert.doesNotMatch(homeCss, /#[0-9a-f]{6}/i, 'blok CSS home tanpa hex 6-digit (semua lewat var)');
});

test('satu layar: pemadatan mobile + layar pendek', () => {
  assert.match(homeCss, /@media \(max-width: 1023px\) \{\s*#home-grid-main \.game-card \{ min-height: 152px;/,
    'kartu utama dipadatkan di mobile');
  assert.match(homeCss, /@media \(max-height: 700px\) \{\s*#screen-landing \.landing-note \{ display: none; \}/,
    'layar pendek: footnote disembunyikan');
});

test('floating toko: pill nempel di bawah Arona penjaga toko, SVG + label, default hidden', () => {
  const start = html.indexOf('id="btn-shop-fab"');
  assert.ok(start >= 0, 'tombol #btn-shop-fab ada');
  const fab = html.slice(start, html.indexOf('</button>', start));
  assert.match(fab, /class="shop-fab hidden"/, 'default hidden (muncul setelah login di home)');
  assert.match(fab, /aria-label="Buka toko avatar dan bingkai"/, 'aria-label jelas');
  assert.match(fab, /<svg class="shop-fab-ic"/, 'ikon SVG (bukan emoji)');
  assert.match(fab, /<span>Toko<\/span>/, 'label Toko');
  // Satu kluster: pill di DALAM #home-arona, sesudah baris Arona
  // (bubble + tombol), sebelum layar profil.
  const cluster = html.slice(html.indexOf('id="home-arona"'), html.indexOf('id="screen-profile"'));
  assert.ok(cluster.indexOf('class="home-arona-row"') >= 0, 'baris Arona ada di kluster');
  assert.ok(cluster.indexOf('id="home-arona-btn"') < cluster.indexOf('id="btn-shop-fab"'),
    'pill sesudah Arona (di bawahnya)');
  assert.match(html, /app\.js\?v=124/, 'app.js bump 116 -> 117 (kamera Rocket ensure-visible)');
  assert.match(html, /style\.css\?v=95/, 'style.css bump 88 -> 89 (header Rocket mobile)');
  assert.match(html, /theme\.css\?v=46/, 'theme.css v46');
});

test('floating toko: CSS kluster nempel, layer Arona di bawah pill, biru-putih Arona', () => {
  assert.match(homeCss, /\.home-arona \{[^}]*position: fixed; right: max\(16px, env\(safe-area-inset-right\)\); bottom: calc\(96px \+ env\(safe-area-inset-bottom\)\); z-index: 55; display: flex; flex-direction: column; align-items: flex-end;/,
    'kluster fixed kanan bawah di atas tab bar + safe-area, kolom rata kanan');
  assert.match(homeCss, /\.home-arona-row \{[^}]*z-index: 1;/, 'baris Arona layer 1');
  assert.match(homeCss, /\.shop-fab \{[^}]*position: relative; z-index: 2; margin-top: -10px;/,
    'pill layer 2 di atas Arona, nempel 10px di bawah kakinya');
  assert.match(homeCss, /\.shop-fab \{[^}]*width: 92px; height: 52px;/,
    'ukuran tetap (teks tidak mengubah ukuran)');
  assert.match(homeCss, /\.shop-fab \{[^}]*border: 2px solid var\(--arona-blue\); background: var\(--arona-soft\); color: var\(--arona-ink\);/,
    'biru muda + putih khas Arona lewat var theme');
  assert.doesNotMatch(homeCss, /\.shop-fab \{[^}]*--m-pink/, 'pink lama hilang');
  assert.match(homeCss, /\.home-arona-bubble \{[^}]*pointer-events: none;/,
    'bubble dialog tidak menghalangi sentuhan');
  assert.match(homeCss, /@media \(min-width: 1024px\) \{\s*\.shop-fab \{ width: 100px; height: 56px; font-size: 16px; margin-top: -12px;/,
    'desktop: pill lebih besar, nempel 12px');
  assert.match(homeCss, /@keyframes shopFabIn/, 'animasi masuk halus');
  assert.match(homeCss, /prefers-reduced-motion: reduce\) \{[^}]*\.shop-fab \{ animation: none !important;/,
    'reduced-motion dihormati');
  assert.match(homeCss, /prefers-reduced-motion: reduce\) \{[\s\S]*?\.home-arona-bubble \{ transition: none;/,
    'fade bubble mati di reduced-motion');
});

test('floating toko: visibilitas hanya home + login, dialog penjaga toko hidup/mati ikut pill (fake DOM)', () => {
  // Extract syncShopFab + shopkeeper dialog block (lines, state, fns).
  const fnStart = appJs.indexOf('function syncShopFab()');
  assert.ok(fnStart >= 0, 'syncShopFab ada');
  const fnText = appJs.slice(fnStart, appJs.indexOf('function escapeHtml('));
  const mkEl = () => {
    const classes = new Set(['hidden']);
    return {
      classes, textContent: '',
      classList: {
        toggle: (c, force) => { force ? classes.add(c) : classes.delete(c); },
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
      },
    };
  };
  const els = { 'btn-shop-fab': mkEl(), 'home-arona-bubble': mkEl() };
  const tips = [];
  let intervalCb = null, intervalMs = null, cleared = 0;
  // One closure, mutable S: rotation state persists across syncs
  // exactly like the real client.
  const S = { screen: 'screen-landing', loggedIn: false, account: null };
  const api = new Function('S', '$', 'showHomeAronaTip', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
    fnText + '\nreturn { syncShopFab, lines: HOME_ARONA_SHOP_LINES };')(
    S, (id) => els[id],
    (text, sticky) => tips.push([text, sticky]),
    (cb, ms) => { intervalCb = cb; intervalMs = ms; return 7; },
    () => { cleared++; intervalCb = null; },
    () => 9, () => {});
  assert.equal(api.lines.length, 3, '3 kalimat penjaga toko');
  for (const line of api.lines) assert.doesNotMatch(line, /password/i, 'tanpa sebut password');
  const run = (fields) => {
    Object.assign(S, fields);
    api.syncShopFab();
    return !els['btn-shop-fab'].classes.has('hidden');
  };
  assert.equal(run({ screen: 'screen-landing', loggedIn: true, account: {} }), true,
    'home + login: tampil');
  assert.ok(intervalCb, 'rotasi dialog penjaga toko mulai');
  assert.equal(intervalMs, 6500, 'ganti kalimat tiap 6,5 dtk');
  assert.deepEqual(tips[tips.length - 1], [api.lines[0], true],
    'sapaan toko pertama tampil sticky (tanpa auto-hide)');
  // Sinkron ulang saat pill tetap tampil: rotasi tidak restart.
  const tipCount = tips.length;
  assert.equal(run({ screen: 'screen-landing', loggedIn: true, account: {} }), true,
    'home + login lagi: tetap tampil');
  assert.equal(tips.length, tipCount, 'sapaan tidak diulang saat sinkron ulang');
  assert.equal(run({ screen: 'screen-landing', loggedIn: false, account: null }), false,
    'home sebelum login: hilang');
  assert.equal(intervalCb, null, 'rotasi berhenti saat pill hilang (timer dibersihkan)');
  assert.ok(cleared > 0, 'clearInterval benar-benar dipanggil');
  assert.ok(els['home-arona-bubble'].classes.has('hidden'), 'bubble ikut sembunyi');
  assert.equal(run({ screen: 'screen-login-gate', loggedIn: false, account: null }), false,
    'gate login: hilang');
  for (const g of ['screen-uno', 'screen-chess', 'screen-ludo', 'screen-truth', 'screen-lobby', 'screen-profile', 'screen-shop']) {
    assert.equal(run({ screen: g, loggedIn: true, account: {} }), false, `${g}: hilang`);
  }
  assert.match(appJs, /syncShopFab\(\);\n  \/\/ Lobby interaktif/, 'showScreen menyinkronkan tiap ganti layar');
  assert.match(appJs, /function renderHomeStatus\(\) \{\n  syncShopFab\(\);/,
    'akun tiba saat home tampil: ikut sinkron');
});

test('floating toko: klik membuka toko yang sama, kembali ke asal', () => {
  assert.match(appJs, /\$\('btn-shop-fab'\)\.onclick = \(\) => openShop\('screen-landing'\);/,
    'FAB -> openShop dari menu utama');
  assert.match(appJs, /\$\('btn-open-shop'\)\.onclick = \(\) => openShop\('screen-profile'\);/,
    'entri profil tetap ada');
  assert.match(appJs, /\$\('btn-back-shop'\)\.onclick = \(\) => showScreen\(shopReturnScreen\);/,
    'kembali ke layar asal');
  const fn = appJs.slice(appJs.indexOf('function openShop('), appJs.indexOf('function renderShop()'));
  assert.match(fn, /shopReturnScreen = fromScreen === 'screen-landing' \? 'screen-landing' : 'screen-profile';/,
    'asal hanya landing/profile (default profile)');
  assert.match(fn, /showScreen\('screen-shop'\);\s*renderShop\(\);/, 'toko yang sama, tanpa duplikasi logika');
});
