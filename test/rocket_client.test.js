'use strict';
// Rocket & Black Holes client (Sensei, 2026-12-27): home card, board
// geometry, portal badges, POV camera clamp, anim-event dedup.
// Pure functions are extracted from public/app.js (the repo's usual
// client-test pattern); the rest is source/HTML/CSS wiring checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const html = read('public/index.html');
const appJs = read('public/app.js');
const styleCss = read('public/style.css');
const backguard = read('public/backguard.js');
const uiShell = read('public/ui-shell.js');

function extractSrc(name, params) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return m[0];
}
// Optional variant for the 2026-12-28 camera fix: on the OLD code the
// new helpers are absent and the new tests must FAIL one by one
// (negative control), not crash the whole file at load.
function extractOpt(name, params) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  return m ? m[0] : '';
}
const purePrelude = [
  'const ROCKET_DEFAULT_DIMS = { cols: 6, rows: 40, tiles: 240 };',
  extractSrc('escapeHtml', 's'),
  extractSrc('rocketBoardDims', 'board'),
  extractSrc('rocketTilePos', 'tile, cols, tiles'),
  extractSrc('rocketZone', 'tile, tiles'),
  extractSrc('rocketClampScale', 'scale, viewH, tilePx'),
  extractSrc('rocketVisibleRows', 'viewH, scale, tilePx'),
  extractSrc('rocketCamCenterRow', 'camY, scale, viewH, tilePx, rows'),
  extractOpt('rocketCamEnsureTarget', 'camX, camY, scale, viewW, viewH, tile, cols, rows, tiles, tilePx'),
  extractOpt('rocketCamTweenMs', 'distancePx, reduced'),
  extractOpt('rocketCamEase', 't'),
  extractOpt('rocketCamResizeTarget', 'camX, camY, scale, oldW, oldH, newW, newH, cols, rows, tilePx'),
  extractOpt('rocketPawnFanOffset', 'index, count, col, cols, tilePx'),
  extractSrc('rocketOffscreenHint', 'camX, camY, scale, viewW, viewH, tile, cols, rows, tiles, tilePx'),
  extractSrc('rocketFreshEvents', 'events, seenIds'),
  extractSrc('rocketPortalBadgeHTML', 'kind, id, role'),
  extractSrc('rocketPortalHTML', 'kind, portal, role'),
  extractSrc('rocketSparklesHTML', 'tile, tiles'),
  extractSrc('rocketBoardHTML', 'board'),
  extractSrc('rocketDiceHTML', 'value'),
  extractSrc('rocketDicePair', 'dice, total'),
  extractSrc('rocketDicePairHTML', 'pair'),
  extractSrc('rocketAnimSeedPos', 'events'),
].join('\n');
const pure = new Function(`${purePrelude}
  const opt = (name) => { try { const f = eval(name); return typeof f === 'function' ? f : null; } catch { return null; } };
  return { rocketBoardDims, rocketTilePos, rocketZone, rocketClampScale, rocketVisibleRows,
    rocketCamCenterRow, rocketOffscreenHint,
    rocketCamEnsureTarget: opt('rocketCamEnsureTarget'),
    rocketCamTweenMs: opt('rocketCamTweenMs'),
    rocketCamEase: opt('rocketCamEase'),
    rocketCamResizeTarget: opt('rocketCamResizeTarget'),
    rocketPawnFanOffset: opt('rocketPawnFanOffset'),
    rocketFreshEvents, rocketBoardHTML, rocketDiceHTML, rocketDicePair,
    rocketDicePairHTML, rocketAnimSeedPos };`)();

test('home card: Rocket & Black Holes di grid utama, tombol Main, bukan coming-soon', () => {
  const start = html.indexOf('id="pick-rocket"');
  assert.ok(start >= 0, 'kartu pick-rocket ada');
  const card = html.slice(start, html.indexOf('</button>', start));
  assert.match(card, /data-game="rocket"/);
  assert.match(card, /Rocket &amp; Black Holes/);
  assert.match(card, /2–8 pemain/);
  assert.match(card, /<span class="gc-go">Main →<\/span>/);
  assert.ok(!/is-uc/.test(card), 'kartu Rocket tidak is-uc (sudah bisa dimainkan)');
  const main = html.slice(html.indexOf('id="home-grid-main"'), html.indexOf('id="home-grid-more"'));
  assert.ok(main.includes('id="pick-rocket"'), 'kartu Rocket di grid utama');
  assert.ok(!/rocket:/.test(appJs.match(/const COMING_SOON_GAMES = \{[\s\S]*?\n\};/)[0]),
    'rocket BUKAN coming-soon');
  assert.match(appJs, /rocket: \['Rocket & Black Holes'/, 'GAME_MENU memuat rocket');
  assert.match(card, /Classic/, 'label mode Classic di kartu home');
  assert.ok(!/Galactic/.test(html), 'mode Galactic belum ada di UI (rencana nanti)');
});

test('geometri papan: boustrophedon 6x40=240 dari bawah, finish 240 di kiri atas', () => {
  assert.deepEqual(pure.rocketTilePos(1), { row: 0, col: 0 });
  assert.deepEqual(pure.rocketTilePos(6), { row: 0, col: 5 });
  assert.deepEqual(pure.rocketTilePos(7), { row: 1, col: 5 });
  assert.deepEqual(pure.rocketTilePos(12), { row: 1, col: 0 });
  assert.deepEqual(pure.rocketTilePos(13), { row: 2, col: 0 });
  assert.deepEqual(pure.rocketTilePos(240), { row: 39, col: 0 });
  assert.deepEqual(pure.rocketTilePos(235), { row: 39, col: 5 });
  assert.deepEqual(pure.rocketTilePos(234), { row: 38, col: 5 });
  // Clamp di luar rentang tidak meledak.
  assert.deepEqual(pure.rocketTilePos(0), { row: 0, col: 0 });
  assert.deepEqual(pure.rocketTilePos(999), { row: 39, col: 0 });
  // Zona: 4 zona x 60 kotak mengikuti pita pemandangan puzzle.
  assert.equal(pure.rocketZone(1), 'bumi');
  assert.equal(pure.rocketZone(60), 'bumi');
  assert.equal(pure.rocketZone(61), 'awan');
  assert.equal(pure.rocketZone(120), 'awan');
  assert.equal(pure.rocketZone(121), 'orbit');
  assert.equal(pure.rocketZone(180), 'orbit');
  assert.equal(pure.rocketZone(181), 'galaksi');
  assert.equal(pure.rocketZone(240), 'galaksi');
  // Dims dibaca dari board server, fallback 6x40, tiles=cols*rows.
  assert.deepEqual(pure.rocketBoardDims({ cols: 6, rows: 40, tiles: 240 }),
    { cols: 6, rows: 40, tiles: 240 });
  assert.deepEqual(pure.rocketBoardDims(null), { cols: 6, rows: 40, tiles: 240 });
  assert.deepEqual(pure.rocketBoardDims({ cols: 'x', rows: -3 }),
    { cols: 6, rows: 40, tiles: 240 }, 'dims rusak -> fallback');
  assert.ok(!/120 kotak|kotak 120/.test(html + appJs), 'tidak ada teks 120 kotak tersisa');
  assert.match(html, /balapan ke kotak 240/, 'kartu home 240');
  assert.match(appJs, /balapan menara 240 kotak/, 'menu 240');
});

// Final portal pairs (Sensei mockup 2026-12-27 23:54; the engine
// serves these, the client only renders them).
const BOARD = {
  cols: 6, rows: 40, tiles: 240, startTile: 1, finishTile: 240,
  rockets: [3, 18, 37, 55, 74, 93, 112, 131, 150, 169, 188, 207]
    .map((from, i) => ({ id: `R${i + 1}`, from, to: [31, 46, 66, 84, 103, 122, 141, 160, 179, 198, 217, 233][i] })),
  blackHoles: [26, 45, 64, 83, 102, 121, 140, 159, 178, 197, 216, 232]
    .map((from, i) => ({ id: `B${i + 1}`, from, to: [9, 24, 43, 60, 81, 98, 119, 136, 157, 174, 195, 205][i] })),
};

test('papan: 240 kotak, zona pastel 60/zona, bendera start, mahkota finish', () => {
  const out = pure.rocketBoardHTML(BOARD);
  assert.equal((out.match(/class="rk-tile /g) || []).length, 240, '240 kotak');
  for (const zone of ['zone-bumi', 'zone-awan', 'zone-orbit', 'zone-galaksi']) {
    assert.equal((out.match(new RegExp(zone, 'g')) || []).length, 60, `${zone} 60 kotak`);
  }
  assert.match(out, /data-tile="1"[^>]*>.*rk-flag/, 'kotak 1 berbendera merah');
  assert.match(out, /data-tile="240"[^>]*>.*rk-crown/, 'kotak 240 bermahkota emas');
  // Kotak 240 di kiri atas (col 0 -> left 0%, row 39 -> top 0%).
  assert.match(out, /data-tile="240" style="left:0%;top:0%/);
  // Kotak 7 di kanan (col 5), baris kedua dari bawah.
  assert.match(out, /data-tile="7" style="left:83\.33/);
});

test('portal: 12 rocket + 12 black hole seragam, badge R/B di from dan to', () => {
  const out = pure.rocketBoardHTML(BOARD);
  assert.equal((out.match(/assets\/rocket\/rocket\.webp/g) || []).length, 12, '12 gambar rocket seragam');
  assert.equal((out.match(/assets\/rocket\/blackhole\.webp/g) || []).length, 12, '12 gambar black hole seragam');
  assert.equal((out.match(/rk-ring-gold/g) || []).length, 12, '12 landasan emas');
  assert.equal((out.match(/rk-ring-purple/g) || []).length, 12, '12 portal ungu');
  for (let i = 1; i <= 12; i++) {
    assert.equal((out.match(new RegExp(`>R${i}<`, 'g')) || []).length, 2, `badge R${i} di from+to`);
    assert.equal((out.match(new RegExp(`>B${i}<`, 'g')) || []).length, 2, `badge B${i} di from+to`);
  }
  // Pasangan final: badge duduk di kotak from DAN to yang persis.
  const tileChunk = (n) => out.split(`data-tile="${n}"`)[1].split('data-tile=')[0];
  for (const p of [...BOARD.rockets, ...BOARD.blackHoles]) {
    assert.ok(tileChunk(p.from).includes(`>${p.id}<`), `${p.id} di kotak ${p.from}`);
    assert.ok(tileChunk(p.to).includes(`>${p.id}<`), `${p.id} di kotak ${p.to}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'public/assets/rocket/rocket.webp')), 'asset rocket.webp ada');
  assert.ok(fs.existsSync(path.join(ROOT, 'public/assets/rocket/blackhole.webp')), 'asset blackhole.webp ada');
  assert.ok(!fs.existsSync(path.join(ROOT, 'public/assets/rocket/rocket.png')), 'rocket.png lama dihapus');
  assert.ok(!fs.existsSync(path.join(ROOT, 'public/assets/rocket/blackhole.png')), 'blackhole.png lama dihapus');
  // Id portal jahat tidak lolos ke HTML (SEC: validasi allowlist).
  const evil = pure.rocketBoardHTML({
    rockets: [{ id: '"><script>alert(1)</script>', from: 3, to: 22 }],
    blackHoles: [],
  });
  assert.ok(!evil.includes('<script>'), 'id portal tidak bisa injeksi HTML');
});

test('kamera POV: zoom-out maksimum ~12 baris, tidak pernah 40 baris', () => {
  for (const viewH of [320, 480, 640, 900, 1200]) {
    const minScale = pure.rocketClampScale(0.01, viewH, 92);
    const rows = pure.rocketVisibleRows(viewH, minScale, 92);
    assert.ok(rows <= 12.01, `viewH ${viewH}: maks ~12 baris terlihat (dapat ${rows.toFixed(2)})`);
    assert.ok(rows < 40, `viewH ${viewH}: papan utuh tidak pernah terlihat`);
  }
  assert.equal(pure.rocketClampScale(99, 640, 92), 2.6, 'zoom-in maksimum dibatasi');
  assert.ok(pure.rocketClampScale(1, 640, 92) >= 640 / (12 * 92), 'skala normal di atas minimum');
  // Input rusak tidak menghasilkan NaN.
  assert.ok(Number.isFinite(pure.rocketClampScale(NaN, 640, 92)));
});

test('dedup animEvents: id yang sudah dimainkan tidak diulang', () => {
  const seen = new Set([1, 2, 3]);
  const fresh = pure.rocketFreshEvents(
    [{ id: 2, kind: 'roll' }, { id: 3, kind: 'move' }, { id: 4, kind: 'rocket' }, { id: 5, kind: 'turn' }],
    seen);
  assert.deepEqual(fresh.map((e) => e.id), [4, 5]);
  assert.deepEqual(pure.rocketFreshEvents(null, seen), []);
  assert.deepEqual(pure.rocketFreshEvents([{ kind: 'roll' }], seen), [], 'event tanpa id numerik dibuang');
});

test('dadu: pip sesuai nilai 1-6, nilai rusak jadi wajah kosong', () => {
  for (let v = 1; v <= 6; v++) {
    assert.equal((pure.rocketDiceHTML(v).match(/rk-pip on/g) || []).length, v, `dadu ${v}`);
  }
  assert.equal((pure.rocketDiceHTML(0).match(/rk-pip on/g) || []).length, 0);
  assert.equal((pure.rocketDiceHTML(99).match(/rk-pip on/g) || []).length, 0);
});

test('layar game + lobby + menu: elemen lengkap dan ter-wire ke protokol server', () => {
  for (const id of ['screen-rocket', 'rocket-viewport', 'rocket-world', 'rocket-tiles',
    'rocket-pawns', 'rocket-players', 'rocket-log', 'rocket-dice', 'btn-rocket-roll',
    'btn-rocket-focus', 'btn-rocket-zoom-in', 'btn-rocket-zoom-out', 'rocket-quick-emotes',
    'fab-chat-rocket', 'chat-panel-rocket', 'chat-box-rocket', 'rocket-card',
    'btn-rocket-next', 'rocket-next-count', 'rocket-next-bar-fill',
    'btn-rocket-bot', 'rocket-bot-size', 'rocket-size-row', 'lobby-rocket-size',
    'rocket-bot-row', 'rocket-bot-fill', 'btn-leavegame-rocket', 'btn-surrender-rocket']) {
    assert.ok(html.includes(`id="${id}"`), `index.html punya #${id}`);
  }
  assert.match(html, /Rocket &amp; Black Holes/, 'nama tampil persis');
  for (const msg of ['create_rocket_bot_room', 'set_rocket_size', 'rocket_roll',
    'rocket_reclaim', 'rocket_next', 'rocket_emote']) {
    assert.ok(appJs.includes(`send('${msg}'`), `client mengirim ${msg}`);
  }
  assert.match(appJs, /case 'rocket_emote': showRocketEmote/, 'emote rocket diterima');
  assert.match(appJs, /m\.game === 'rocket'/, 'game_state rocket dirutekan');
  assert.match(appJs, /wireChat\('chat-input-rocket'/, 'chat rocket ter-wire');
  assert.ok(backguard.includes("'screen-rocket'"), 'back guard mengenal layar rocket');
  assert.ok(uiShell.includes("'fab-chat-rocket'"), 'chat FAB rocket di ui-shell');
});

test('animasi + kamera: antrean berurutan, pinch/wheel/drag, reduced-motion', () => {
  assert.match(appJs, /async function rocketPlayQueue\(\)/, 'antrean animasi ada');
  assert.match(appJs, /RK\.queue\.push\(\.\.\.fresh\)/, 'event segar masuk antrean');
  for (const kind of ['roll', 'move', 'rocket', 'blackhole', 'bump', 'finish', 'extraTurn', 'turn']) {
    assert.ok(appJs.includes(`ev.kind === '${kind}'`), `animasi event ${kind}`);
  }
  assert.match(appJs, /addEventListener\('wheel'/, 'zoom scroll wheel');
  assert.match(appJs, /pointerdown/, 'pan drag + pinch pointer events');
  assert.match(appJs, /Fokus bidakku/, 'tombol fokus bidakku');
  assert.match(styleCss, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.rk-rocket-img/,
    'reduced-motion mematikan animasi rocket');
  assert.match(styleCss, /\.rk-tile\.zone-galaksi::before/, 'zona galaksi ungu gelap');
  assert.match(styleCss, /touch-action: none/, 'viewport menangkap gestur kamera');
});

test('REGRESI bug teleport portal: displayPos di-seed dari `from` PERTAMA, bukan entrance/tujuan', () => {
  // Batch persis laporan Sensei 27 Des 23:41 — dadu membawa bidak ke
  // rocket: roll -> move(10->17) -> rocket(17->40) -> turn.
  const batch = [
    { id: 1, kind: 'roll', seat: 0, dice: [3, 4], value: 7 },
    { id: 2, kind: 'move', seat: 0, from: 10, to: 17, path: [11, 12, 13, 14, 15, 16, 17] },
    { id: 3, kind: 'rocket', seat: 0, portalId: 'R5', from: 17, to: 40 },
    { id: 4, kind: 'turn', from: 0, to: 1 },
  ];
  const seed = pure.rocketAnimSeedPos(batch);
  assert.equal(seed[0], 10, 'seed = kotak sebelum lempar, BUKAN entrance 17 / tujuan 40');
  // Urutan displayPos selama antrean dimainkan: jalan kotak demi
  // kotak sampai entrance dulu, tujuan 40 hanya setelah event portal.
  const shown = [seed[0], ...batch[1].path, batch[2].to];
  assert.deepEqual(shown, [10, 11, 12, 13, 14, 15, 16, 17, 40]);
  assert.ok(shown.indexOf(40) > shown.indexOf(17), 'tujuan muncul sesudah entrance');
  // Varian black hole + bump korban: first-from per seat masing-masing.
  const bh = pure.rocketAnimSeedPos([
    { id: 5, kind: 'roll', seat: 1, dice: [6, 6], value: 12 },
    { id: 6, kind: 'move', seat: 1, from: 24, to: 36, path: [25, 36] },
    { id: 7, kind: 'blackhole', seat: 1, portalId: 'B3', from: 36, to: 34 },
    { id: 8, kind: 'bump', seat: 2, by: 1, from: 34, to: 33 },
    { id: 9, kind: 'extraTurn', seat: 1 },
  ]);
  assert.equal(bh[1], 24, 'black hole: seed kotak awal, bukan entrance 36');
  assert.equal(bh[2], 34, 'korban bump: seed kotak tempat ia berdiri');
  assert.deepEqual(pure.rocketAnimSeedPos([]), {});
  assert.deepEqual(pure.rocketAnimSeedPos(null), {});
  // Wiring: render tidak men-snap transisi saat animasi jalan, dan
  // sync ke posisi final server dilarang selama antrean belum kosong.
  assert.match(appJs, /const seed = rocketAnimSeedPos\(freshEvents\)/);
  assert.match(appJs, /rocketPlacePawns\(0, true\)/, 'mid-anim: hanya bidak baru yang ditempatkan');
  assert.match(appJs, /function rocketSyncPawnsToServer\(\) \{[\s\S]*?if \(RK\.playing \|\| RK\.queue\.length\) return;/,
    'sync final diblokir selama animasi/antrean aktif');
});

test('dadu dua: pair dari kontrak dice:[a,b]+value, yard tampil dua muka + total', () => {
  assert.deepEqual(pure.rocketDicePair([5, 6], 11), { a: 5, b: 6, total: 11 });
  assert.deepEqual(pure.rocketDicePair([6, 6], 12), { a: 6, b: 6, total: 12 });
  assert.deepEqual(pure.rocketDicePair(null, 4), { a: 4, b: null, total: 4 }, 'payload lama satu dadu tetap jalan');
  assert.equal(pure.rocketDicePair(null, null), null);
  assert.equal(pure.rocketDicePair([0, 9], 99), null, 'nilai rusak tidak lolos');
  const yard = pure.rocketDicePairHTML(pure.rocketDicePair([5, 6], 11));
  assert.equal((yard.match(/rk-die-face/g) || []).length, 2, 'dua muka dadu di yard');
  assert.equal((yard.match(/rk-pip on/g) || []).length, 11, 'pip 5+6');
  assert.match(yard, /rk-dice-sum">= 11</, 'total tampil di yard');
  assert.match(appJs, /rocketDicePair\(st\.dice, st\.lastRoll\)/, 'yard dari st.dice array + lastRoll');
  assert.match(appJs, /Double enam!/, 'teks giliran lagi = double enam');
});

test('overlay dadu tengah layar: dua dadu besar, total, tidak menghalangi tombol', () => {
  for (const id of ['rocket-dice-overlay', 'rk-die-a', 'rk-die-b', 'rk-dice-total']) {
    assert.ok(html.includes(`id="${id}"`), `index.html punya #${id}`);
  }
  assert.match(styleCss, /\.rk-dice-overlay \{[^}]*position: fixed;[^}]*pointer-events: none;/,
    'overlay fixed tengah layar + pointer-events none');
  assert.match(styleCss, /@keyframes rk-tumble-a/, 'animasi menggelinding dadu A');
  assert.match(styleCss, /@keyframes rk-tumble-b/, 'animasi menggelinding dadu B');
  assert.match(styleCss, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.rk-big-die\.rk-tumble-a/,
    'reduced-motion mematikan tumble dadu besar');
  // Event roll memainkan overlay SEBELUM event move berikutnya
  // (antrean berurutan) dan memakai dice:[a,b] dari server.
  assert.match(appJs, /const pair = rocketDicePair\(ev\.dice, ev\.value\)/);
  assert.match(appJs, /await rocketAnimDiceOverlay\(pair, gen\)/);
  assert.match(appJs, /rocketHideDiceOverlay\(\);[\s\S]*?RK\.camTween|function rocketStopAnims\(\) \{[\s\S]*?rocketHideDiceOverlay\(\);/,
    'overlay disembunyikan saat animasi dihentikan/keluar layar');
});

test('pemandangan puzzle: satu gambar utuh di belakang grid semi-transparan', () => {
  // Layer tunggal membentang penuh di dalam world, sebelum tiles.
  const world = html.slice(html.indexOf('id="rocket-world"'));
  assert.ok(world.indexOf('id="rocket-scenery"') >= 0
    && world.indexOf('id="rocket-scenery"') < world.indexOf('id="rocket-tiles"')
    && world.indexOf('id="rocket-tiles"') < world.indexOf('id="rocket-pawns"'),
    'urutan layer: scenery -> tiles -> pawns');
  assert.match(styleCss, /\.rocket-scenery \{[\s\S]*?background: url\('assets\/rocket\/scenery\.webp'\) center \/ 100% 100% no-repeat;/,
    'scenery gambar generate Sensei 100%x100% papan');
  assert.ok(!/\.rocket-scenery \{[^}]*opacity:/.test(styleCss),
    'scenery opacity penuh (bukan SVG tipis lama)');
  assert.ok(!(html + appJs + styleCss).includes('scenery.svg'), 'tidak ada referensi scenery.svg tersisa');
  assert.match(styleCss, /\.rocket-world \{[\s\S]*?width: 552px; height: 3680px;/, 'world 6x40 kotak');
  assert.match(styleCss, /\.rk-tile \{[\s\S]*?height: 2\.5%;/, 'tinggi kotak 1/40');
  // Kotak alpha ~30% di semua zona (mockup 78/255) supaya gambar
  // pemandangan terlihat jelas terpotong puzzle.
  for (const zone of ['bumi', 'awan', 'orbit', 'galaksi']) {
    assert.match(styleCss, new RegExp(`\\.rk-tile\\.zone-${zone}::before \\{ background: rgba\\(\\d+, \\d+, \\d+, \\.14\\); \\}`),
      `zona ${zone} alpha .14`);
    assert.match(styleCss, new RegExp(`\\.rk-tile\\.zone-${zone}\\.alt::before \\{ background: rgba\\(\\d+, \\d+, \\d+, \\.14\\); \\}`),
      `zona ${zone} alt alpha .14`);
  }
  // Nomor di chip putih lembut (mockup putih alpha 120/255, rounded).
  assert.match(styleCss, /\.rk-num \{[^}]*background: rgba\(255, 255, 255, \.47\);/,
    'chip nomor putih alpha .47');
  assert.match(styleCss, /\.rk-num \{[^}]*border-radius: 999px;/, 'chip nomor rounded');
  const webpPath = path.join(ROOT, 'public/assets/rocket/scenery.webp');
  assert.ok(fs.existsSync(webpPath), 'asset scenery.webp ada');
  assert.ok(fs.statSync(webpPath).size < 64 * 1024, 'asset scenery < 64KB (diet 2026-12-28)');
  const head = fs.readFileSync(webpPath).subarray(0, 12);
  assert.equal(head.toString('ascii', 0, 4), 'RIFF', 'file WebP asli');
  assert.equal(head.toString('ascii', 8, 12), 'WEBP', 'file WebP asli');
  assert.ok(!fs.existsSync(path.join(ROOT, 'public/assets/rocket/scenery.svg')),
    'scenery.svg prosedural sudah dihapus');
});

test('asset diet: total 3 asset Rocket < 150KB, semua WebP asli', () => {
  let total = 0;
  for (const name of ['scenery.webp', 'rocket.webp', 'blackhole.webp']) {
    const fp = path.join(ROOT, 'public/assets/rocket', name);
    const buf = fs.readFileSync(fp);
    total += buf.length;
    assert.equal(buf.toString('ascii', 0, 4), 'RIFF', `${name} WebP asli`);
    assert.equal(buf.toString('ascii', 8, 12), 'WEBP', `${name} WebP asli`);
  }
  assert.ok(total < 150 * 1024, `total asset ${total}B < 150KB`);
});

test('animasi diet: kotak tidak bergetar, bintang statis, sisa transform/opacity', () => {
  assert.ok(!styleCss.includes('rk-tile-wave'), 'keyframes getar kotak dicabut');
  assert.ok(!/\.rk-tile \{[^}]*animation:/.test(styleCss), 'kotak tanpa animasi idle');
  assert.ok(!appJs.includes('animation-delay:${((pos.row'), 'delay wave kotak dicabut dari board HTML');
  assert.ok(!/\.rk-star \{[^}]*animation:/.test(styleCss), 'bintang statis (bukan ~540 animasi)');
  assert.ok(!/\.rk-portal-img \{[^}]*filter:/.test(styleCss), 'portal tanpa filter drop-shadow berulang');
  const rollPulse = styleCss.match(/@keyframes rk-roll-pulse \{[\s\S]*?\n\}/)[0];
  assert.ok(!rollPulse.includes('box-shadow'), 'pulse tombol roll transform saja');
  for (const kf of ['rk-float', 'rk-spin', 'rk-ring-pulse', 'rk-bob']) {
    assert.ok(styleCss.includes(`@keyframes ${kf}`), `animasi ${kf} tetap ada`);
  }
  assert.match(styleCss, /body\.low-gfx[\s\S]*?\.rk-rocket-img/, 'low-gfx mematikan animasi rocket');
});

test('kamera ensure-visible: zona nyaman = nol geseran di semua skala (Sensei 2026-12-28)', () => {
  assert.ok(pure.rocketCamEnsureTarget, 'rocketCamEnsureTarget ada');
  const ensure = pure.rocketCamEnsureTarget;
  // Tile 63: row 10, col 2. Camera centred on it at every zoom level:
  // the pawn sits mid-viewport, inside the comfort margins
  // (top 72 / bottom 88 / sides 48), so the camera must not move.
  for (const scale of [0.51, 0.71, 1, 1.6, 2.6]) {
    const camX = 195 - 2.5 * 92 * scale;
    const camY = 280 - 29.5 * 92 * scale;
    const r = ensure(camX, camY, scale, 390, 560, 63, 6, 40, 240, 92);
    assert.equal(r.moved, false, `skala ${scale}: diam`);
    assert.equal(r.x, camX, `skala ${scale}: x persis`);
    assert.equal(r.y, camY, `skala ${scale}: y persis`);
  }
  // Exactly on the comfort boundary is still comfort (tile 106:
  // row 17, col 2 -> px 48, py 72).
  const edge = ensure(-182, -1998, 1, 390, 560, 106, 6, 40, 240, 92);
  assert.equal(edge.moved, false, 'tepat di batas zona nyaman: diam');
  // Comfort holds even when zoomed fully out (old dead-zone shifted
  // the camera here) and zoomed fully in (old dead-zone left the
  // pawn off-screen): covered by the 0.51 / 2.6 cases above.
  assert.ok(!appJs.includes('rocketCamShouldFollow'), 'dead-zone 3 baris dicabut');
  assert.ok(!appJs.includes('rocketFocusTile'), 'focus menengahkan bidak dicabut');
});

test('kamera ensure-visible: keluar zona = satu geseran minimal ke batas zona, bukan tengah', () => {
  const ensure = pure.rocketCamEnsureTarget;
  assert.ok(ensure, 'rocketCamEnsureTarget ada');
  // Above the viewport: tile 106 at py -200, px centred (195).
  const up = ensure(-35, -2270, 1, 390, 560, 106, 6, 40, 240, 92);
  assert.equal(up.moved, true);
  assert.equal(up.x, -35, 'sumbu x yang nyaman tidak ikut bergeser');
  assert.equal(up.y + 22.5 * 92, 0.30 * 560, 'py mendarat di 0,30 viewH, bukan tengah 280');
  // Below the comfort zone: py 700 -> target py 0,70 viewH.
  const down = ensure(-35, -1370, 1, 390, 560, 106, 6, 40, 240, 92);
  assert.equal(down.x, -35, 'x tetap');
  assert.equal(down.y + 22.5 * 92, 0.70 * 560, 'py mendarat di 0,70 viewH');
  // Left edge at max zoom: tile 61 (row 10, col 0) px 10 -> 0,22 viewW.
  const camY = 280 - 29.5 * 92 * 2.6;
  const left = ensure(10 - 46 * 2.6, camY, 2.6, 390, 560, 61, 6, 40, 240, 92);
  assert.equal(left.y, camY, 'sumbu y yang nyaman tidak ikut bergeser');
  assert.ok(Math.abs(left.x + 46 * 2.6 - 0.22 * 390) < 0.001, 'px mendarat di 0,22 viewW');
  // Right edge: tile 66 (row 10, col 5) px 380 -> 0,78 viewW.
  const right = ensure(380 - 5.5 * 92 * 2.6, camY, 2.6, 390, 560, 66, 6, 40, 240, 92);
  assert.ok(Math.abs(right.x + 5.5 * 92 * 2.6 - 0.78 * 390) < 0.001, 'px mendarat di 0,78 viewW');
  // A pawn already clamped at the board edge cannot be centred and
  // must not tween to the same place: tile 1, camera at the corner.
  const corner = ensure(0, 560 - 3680, 1, 390, 560, 1, 6, 40, 240, 92);
  assert.equal(corner.moved, false, 'bidak kotak 1 di pojok clamp: diam');
});

test('tween kamera: durasi proporsional jarak, ease-in-out-cubic, reduced-motion 140ms', () => {
  assert.ok(pure.rocketCamTweenMs && pure.rocketCamEase, 'helper tween ada');
  assert.equal(pure.rocketCamTweenMs(55, false), 349.5, 'geseran kecil tidak lagi 520ms');
  assert.equal(pure.rocketCamTweenMs(342, false), 607.8);
  assert.equal(pure.rocketCamTweenMs(1094, false), 760, 'geseran jauh dibatasi 760ms');
  assert.equal(pure.rocketCamTweenMs(10, false), 340, 'lantai 340ms');
  assert.equal(pure.rocketCamTweenMs(1094, true), 140, 'reduced-motion: 140ms, bukan teleport');
  assert.equal(pure.rocketCamEase(0), 0);
  assert.equal(pure.rocketCamEase(0.5), 0.5);
  assert.equal(pure.rocketCamEase(1), 1);
  assert.ok(pure.rocketCamEase(0.25) < 0.1, 'awal lambat (ease-in), bukan puncak kecepatan di awal');
  // rocketCamTo behaviour with a fake rAF clock: cancelling resolves
  // the promise, and a new target within 8px of the running target
  // does not restart the easing (kills the Next->roll stutter).
  const camToSrc = extractOpt('rocketCamTo', 'tx, ty');
  const cancelSrc = extractOpt('rocketCancelCamTween', '');
  assert.ok(camToSrc && cancelSrc, 'rocketCamTo(tx, ty) + rocketCancelCamTween ada');
  const sim = new Function(`
    const RK = { cam: { x: 0, y: 0, scale: 1 }, camTween: null };
    let rafCb = null; let rafCount = 0; let now = 1000;
    const performance = { now: () => now };
    function requestAnimationFrame(cb) { rafCount += 1; rafCb = cb; return rafCount; }
    function cancelAnimationFrame() { rafCb = null; }
    function rocketReduced() { return false; }
    function rocketApplyCam() {}
    ${extractOpt('rocketCamTweenMs', 'distancePx, reduced')}
    ${extractOpt('rocketCamEase', 't')}
    ${cancelSrc}
    ${camToSrc}
    return { RK, rocketCamTo, rocketCancelCamTween,
      frame: (t) => { now = t; const cb = rafCb; rafCb = null; if (cb) cb(t); },
      rafCount: () => rafCount };`)();
  const p1 = sim.rocketCamTo(0, -500);
  const p2 = sim.rocketCamTo(3, -504); // within 8px of running target
  assert.equal(p2, p1, 'target baru <=8px: tween berjalan diteruskan, easing tidak restart');
  assert.equal(sim.rafCount(), 1, 'tidak ada rAF baru untuk target yang sama');
  let resolved = false;
  p1.then(() => { resolved = true; });
  sim.rocketCancelCamTween();
  return Promise.resolve().then(() => {
    assert.equal(resolved, true, 'pembatalan tween me-resolve promise (tidak menggantung)');
    assert.equal(sim.RK.camTween, null);
  });
});

test('tombol Next: ensure-visible, pemain terlihat = nol geseran, pan manual tidak ditimpa', () => {
  assert.match(appJs, /const ROCKET_NEXT_MS = 4000;/, 'jeda Next 4 detik (pacing tidak berubah)');
  assert.match(appJs, /if \(ev\.kind === 'turn'\) \{ rocketArmNext\(ev\.to\); break; \}/,
    'antrean berhenti di event turn untuk Next');
  const turnBlock = appJs.match(/ev\.kind === 'turn'\) \{[\s\S]*?\n  \}/)[0];
  assert.ok(!turnBlock.includes('rocketEnsure'), 'event turn TIDAK menggerakkan kamera');
  const resolveSrc = extractSrc('rocketResolveNext', '');
  assert.match(resolveSrc, /rocketEnsureSeat\(seat\)/, 'Next memakai ensure-visible');
  assert.ok(!resolveSrc.includes('RK.userHoldUntil = 0'),
    'Next TIDAK menghapus userHoldUntil (pan manual user dihormati)');
  assert.match(resolveSrc, /send\('rocket_next'\)/, 'Next tetap ack server');
  assert.match(appJs, /\$\('btn-rocket-next'\)\.onclick = \(\) => rocketResolveNext\(\);/,
    'tombol Next ter-wire');
  assert.match(appJs, /RK\.nextDeadline = Date\.now\(\) \+ ROCKET_NEXT_MS;/, 'deadline auto-Next');
  assert.match(appJs, /if \(leftMs <= 0\) rocketResolveNext\(\);/, 'auto-Next saat hitung mundur habis');
  assert.match(appJs, /&& !RK\.playing && RK\.nextSeat == null;/,
    'tombol roll terkunci selama Next pending');
  assert.match(styleCss, /\.rocket-next-bar i\.rk-next-counting \{ animation: rk-next-count 4s linear forwards; \}/,
    'indikator hitung mundur bar transform 4 detik');
  assert.match(html, /id="btn-rocket-next" class="rocket-next-btn hidden"/, 'tombol Next mulai tersembunyi');
  // Manual pan/zoom hold: 10s, refreshed by interaction.
  assert.match(appJs, /const ROCKET_USER_HOLD_MS = 10000;/, 'hold pan manual 10 detik');
  assert.ok(!appJs.includes('Date.now() + 3000'), 'hold 3 detik lama dicabut');
});

test('REGRESI kamera effect: rocket/blackhole kamera beku persis, indikator tepi margin radius bidak', () => {
  // rocketEnsureVisible behaviour with stubs: automatic ensure is
  // frozen during the effect hold and during a manual-pan hold
  // (unless the pawn is fully outside the viewport); an explicit
  // user focus still works; Next to a visible player = no tween.
  const ensureSrc = extractOpt('rocketEnsureVisible', 'tile, explicit');
  assert.ok(ensureSrc, 'rocketEnsureVisible(tile, explicit) ada');
  const sim = new Function(`
    const ROCKET_TILE_PX = 92;
    const RK = { userHoldUntil: 0, holdSeat: 0,
      dims: { cols: 6, rows: 40, tiles: 240 },
      cam: { x: -35, y: -2270, scale: 1 } };
    function rocketViewport() { return { clientWidth: 390, clientHeight: 560 }; }
    const camToCalls = [];
    function rocketCamTo(tx, ty) { camToCalls.push([tx, ty]); RK.cam.x = tx; RK.cam.y = ty; return Promise.resolve(); }
    ${extractSrc('rocketTilePos', 'tile, cols, tiles')}
    ${extractOpt('rocketCamEnsureTarget', 'camX, camY, scale, viewW, viewH, tile, cols, rows, tiles, tilePx')}
    ${ensureSrc}
    return { RK, rocketEnsureVisible, camToCalls };`)();
  // Tile 106 is above the viewport (py -200); effect hold = frozen.
  sim.rocketEnsureVisible(106);
  assert.deepEqual(sim.camToCalls, [], 'selama effect: kamera tidak bergeser sama sekali');
  assert.deepEqual(sim.RK.cam, { x: -35, y: -2270, scale: 1 }, 'posisi kamera persis sama');
  // Explicit user focus during the hold still ensures visibility.
  sim.rocketEnsureVisible(106, true);
  assert.equal(sim.camToCalls.length, 1, 'fokus eksplisit user tetap jalan');
  // Hold released, pawn now comfortable: Next = zero tween.
  sim.RK.holdSeat = null;
  sim.rocketEnsureVisible(106);
  assert.equal(sim.camToCalls.length, 1, 'Next ke pemain terlihat: nol tween');
  // Manual-pan hold: pawn outside comfort but still on screen = no
  // automatic shift; pawn fully outside the viewport = one shift.
  sim.RK.userHoldUntil = Date.now() + 10000;
  sim.RK.cam.y = -1998; // tile 106 py = 72, on the comfort edge
  sim.rocketEnsureVisible(106);
  assert.equal(sim.camToCalls.length, 1, 'hold pan + bidak terlihat: diam');
  sim.RK.cam.y = -2060; // py = 10, outside comfort, still visible
  sim.rocketEnsureVisible(106);
  assert.equal(sim.camToCalls.length, 1, 'hold pan + bidak terlihat sebagian: tetap diam');
  sim.RK.cam.y = -2270; // py = -200, fully outside
  sim.rocketEnsureVisible(106);
  assert.equal(sim.camToCalls.length, 2, 'hold pan + bidak sepenuhnya di luar: satu geseran');

  // Effect animations never call ensure/follow and arm the hold.
  for (const fn of ['rocketAnimRocket', 'rocketAnimBlackHole']) {
    const body = extractSrc(fn, 'ev');
    assert.ok(!body.includes('rocketEnsure'), `${fn} tanpa ensure kamera`);
    assert.ok(body.includes('rocketBeginEffectHold(ev.seat)'), `${fn} memasang hold`);
    assert.ok(body.includes('RK.holdLanded = true'), `${fn} menandai mendarat`);
  }
  assert.match(appJs, /function rocketBeginEffectHold\(seat\) \{[\s\S]*?rocketCancelCamTween\(\)/,
    'hold membatalkan tween jalan (promise ter-resolve)');
  assert.match(appJs, /function rocketResolveNext\(\) \{[\s\S]*?rocketEndEffectHold\(\);[\s\S]*?rocketEnsureSeat/,
    'Next melepas hold sebelum ensure pemain berikutnya');
  assert.match(appJs, /rocketEndEffectHold\(\);[\s\S]{0,80}?rocketEnsureVisible\(RK\.displayPos\[ev\.seat\]/,
    'roll baru (termasuk extra turn) melepas hold lalu ensure');

  // Edge hint: margin = pawn radius (29px at scale 1), so a pawn
  // whose centre is 32px from the edge is visible = no false hint
  // (the old fixed 36px margin flagged it and covered the pawn).
  const hintAt = (px) => pure.rocketOffscreenHint(px - 2.5 * 92, 280 - 29.5 * 92,
    1, 390, 560, 63, 6, 40, 240, 92);
  assert.equal(hintAt(32), null, 'px 32 terlihat: tanpa indikator palsu');
  assert.equal(hintAt(195), null, 'bidak di tengah layar: tanpa indikator');
  const leftHint = hintAt(10);
  assert.equal(leftHint.dir, 'left', 'px 10 di luar radius bidak: indikator kiri');
  const up = pure.rocketOffscreenHint(-35, -2270, 1, 390, 560, 106, 6, 40, 240, 92);
  assert.equal(up.dir, 'up', 'mendarat jauh di atas: panah atas');
  assert.equal(up.tile, 106);
  const down = pure.rocketOffscreenHint(-35, -1370, 1, 390, 560, 106, 6, 40, 240, 92);
  assert.equal(down.dir, 'down', 'tersedot jauh ke bawah: panah bawah');
  assert.equal(down.y, 560 - 96, 'indikator bawah bebas dari tombol Next');
  assert.ok(html.includes('id="rocket-offscreen"'), 'tombol indikator ada di viewport');
  assert.match(styleCss, /\.rocket-offscreen-btn \{[^}]*position: absolute;/, 'indikator pill tepi layar');
  assert.match(appJs, /\$\('rocket-offscreen'\)\.onclick = \(\) => \{[\s\S]*?rocketEnsureSeat\(seat, true\);/,
    'ketuk indikator = ensure eksplisit ke bidak');
  assert.match(appJs, /closest\('\.rocket-cam-tools, \.rocket-next-btn, \.rocket-offscreen-btn'\)/,
    'ketuk indikator tidak memulai pan kamera');
});

test('bump: tanpa follow korban, indikator tepi untuk korban di luar layar', () => {
  const bumpBlock = appJs.match(/ev\.kind === 'bump'\) \{[\s\S]*?\n  \} else if \(ev\.kind === 'finish'\)/)[0];
  assert.ok(!bumpBlock.includes('rocketEnsure'), 'bump tidak menggeser kamera ke korban');
  assert.ok(!bumpBlock.includes('rocketFollow'), 'bump tanpa follow lama');
  assert.match(bumpBlock, /RK\.bumpSeat = ev\.seat;/, 'korban bump ditandai untuk indikator');
  assert.match(bumpBlock, /rocketRenderOffscreenHint\(\);/, 'indikator korban dirender');
  const hintSrc = extractSrc('rocketRenderOffscreenHint', '');
  assert.match(hintSrc, /RK\.bumpSeat/, 'indikator membaca korban bump');
  // Walk / roll / finish are the automatic ensure paths.
  assert.match(appJs, /ev\.kind === 'move'\) \{[\s\S]*?rocketEnsureVisible\(tile\);/,
    'jalan: ensure per langkah');
  assert.match(appJs, /ev\.kind === 'finish'\) \{[\s\S]*?rocketEnsureVisible\(RK\.dims\.tiles\);/,
    'finish: ensure');
});

test('resize/orientasi: skala tidak berubah sendiri, anchor titik dunia tengah viewport', () => {
  assert.ok(pure.rocketCamResizeTarget, 'rocketCamResizeTarget ada');
  const r = pure.rocketCamResizeTarget(-500, -4000, 2, 390, 560, 560, 390, 6, 40, 92);
  assert.equal(r.x, -415, 'x anchor tengah dunia');
  assert.equal(r.y, -4085, 'y anchor tengah dunia');
  assert.ok(!('scale' in r), 'resize tidak menyentuh skala');
  // World point at the viewport centre is identical before/after.
  const before = [(390 / 2 + 500) / 2, (560 / 2 + 4000) / 2];
  const after = [(560 / 2 - r.x) / 2, (390 / 2 - r.y) / 2];
  assert.deepEqual(after, before, 'titik dunia tengah persis sama');
  // Scale clamp only at init + user zoom: definition + zoom + init.
  assert.equal((appJs.match(/rocketClampScale\(/g) || []).length, 3,
    'rocketClampScale hanya definisi + zoom user + init');
  const applySrc = extractSrc('rocketApplyCam', '');
  assert.ok(!applySrc.includes('rocketClampScale'), 'apply kamera tidak mengubah skala');
  assert.match(appJs, /addEventListener\('resize',[\s\S]*?rocketCamResizeTarget\(/,
    'handler resize memakai anchor, bukan clamp skala');
});

test('mobile 390px: header tidak bertumpuk, bidak kotak 1 tidak terpotong tepi', () => {
  const media = styleCss.match(/@media \(max-width: 560px\) \{([\s\S]*?)\n\}/)[1];
  assert.match(media, /#screen-rocket \.game-bar \{ flex-wrap: wrap;/,
    'header rocket membungkus dua baris di mobile');
  assert.match(media, /#screen-rocket \.game-bar-right \{[^}]*width: 100%;/,
    'timer + Keluar + Menyerah di baris sendiri, tidak menimpa judul');
  assert.match(media, /#screen-rocket \.game-bar > div:first-child \{[^}]*flex: 1 1 100%;/,
    'judul + badge Classic + badge giliran di baris sendiri');
  // Fan offset clamp: 8 pawns on tile 1 (col 0) stay inside the
  // board (pawn half-width 29, tile centre 46 -> offset >= -17).
  assert.ok(pure.rocketPawnFanOffset, 'rocketPawnFanOffset ada');
  const offsets = Array.from({ length: 8 }, (_, i) => pure.rocketPawnFanOffset(i, 8, 0, 6, 92));
  assert.ok(Math.min(...offsets) >= -17, `offset kiri ter-clamp (${Math.min(...offsets)})`);
  const right = Array.from({ length: 8 }, (_, i) => pure.rocketPawnFanOffset(i, 8, 5, 6, 92));
  assert.ok(Math.max(...right) <= 17, `offset kanan ter-clamp (${Math.max(...right)})`);
  // Mid-board fan spacing is unchanged (17px steps).
  assert.equal(pure.rocketPawnFanOffset(0, 3, 2, 6, 92), -17);
  assert.equal(pure.rocketPawnFanOffset(2, 3, 2, 6, 92), 17);
  assert.match(appJs, /rocketPawnFanOffset\(i, seats\.length, pos\.col, RK\.dims\.cols, ROCKET_TILE_PX\)/,
    'penempatan bidak memakai fan offset ter-clamp');
});

test('cache-busting: versi file client yang berubah naik', () => {
  assert.match(html, /style\.css\?v=116/);
  assert.match(html, /app\.js\?v=163/);
  assert.match(html, /backguard\.js\?v=2/);
  assert.match(html, /ui-shell\.js\?v=23/);
});
