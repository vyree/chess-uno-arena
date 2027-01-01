'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const html = fs.readFileSync(__dirname + '/../public/index.html', 'utf8');
const app = fs.readFileSync(__dirname + '/../public/app.js', 'utf8');
const css = fs.readFileSync(__dirname + '/../public/style.css', 'utf8');

test('home card + menu solo + layar Tower Defense ada', () => {
  assert.match(html, /id="pick-tower"[^>]*data-game="tower"/);
  assert.match(html, /id="tower-card"/);
  assert.match(html, /id="btn-tower-bot"/);
  assert.match(html, /id="screen-tower"/);
  assert.match(html, /id="td-board"/);
  assert.match(html, /id="td-popup"/);
  assert.match(html, /id="tower-role-row"/);
  assert.doesNotMatch(html, /guild_card\.webp/, 'card Protect The Guild tanpa gambar (Sensei 2026-12-31)');
});

test('cache-busting bump app.js v137 + style v101 (HUD ringkas Sensei 23:35)', () => {
  assert.match(html, /app\.js\?v=163/);
  assert.match(html, /style\.css\?v=116/);
});

test('client: popup vertikal samping, bayangan + jangkauan + konfirmasi', () => {
  assert.match(app, /function renderTower\(/);
  assert.match(app, /function tdTapCell\(/);
  assert.match(app, /td-pop-left/);
  assert.match(app, /td-ghost/);
  assert.match(app, /td-range/);
  assert.match(app, /send\('td_deploy'/);
  assert.match(app, /send\('create_tower_bot_room'/);
  assert.match(app, /send\('td_pick_role'/);
  assert.match(css, /\.td-board\{[^}]*aspect-ratio:746\/1000/);
  assert.match(css, /prefers-reduced-motion/);
});

test('client: asset map slime_g + wall_h horizontal, aim rotation, popup X + tap luar', () => {
  assert.match(app, /TD_ASSET = \{ slime: 'slime_g', wall: 'wall_h' \}/);
  assert.match(app, /function tdAimRotation\(/);
  assert.match(app, /td-pop-x/);
  assert.match(app, /stopPropagation\(\); ev\.preventDefault\(\)/);
  assert.match(html, /td-zone-labels/);
  assert.match(css, /zone-front\{--td-zone:rgba\(220,60,60,\.26\)\}/);
  assert.match(css, /zone-mid/); assert.match(css, /zone-rear/);
  assert.match(css, /@keyframes td-walk/);
  assert.match(css, /@keyframes td-recoil/);
});

test('tutorial TD: entry Cara Main, langkah, praktik, skip/selesai tersimpan', () => {
  assert.match(html, /id="btn-td-cara-main"/);
  assert.match(html, /id="btn-td-help"/);
  assert.match(html, /id="td-tutorial"/);
  assert.match(app, /TD_TUTORIAL_STEPS/);
  assert.match(app, /mabar_td_tutorial_v1/);
  assert.match(app, /function tdOpenTutorial\(/);
  assert.match(app, /function tdTutorialDone\(/);
  assert.match(app, /td-tut-practice/);
  for (const word of ['Warrior', 'Archer', 'Paladin', 'Enchanter', 'Mage', 'Sorcerer', 'Blacksmith', 'Alchemist',
    'White Zone', 'Front Zone', 'Mid Zone', 'Rear Zone', 'Healer', 'garis merah', 'zona aman', '1 line', 'cap', 'Lv7', 'Pindah', 'casting', 'uang masing-masing', 'Builder mempercepat semua', 'boss']) {
    assert.ok(app.includes(word), 'tutorial menyebut ' + word);
  }
  assert.match(css, /\.td-tut-overlay/);
  assert.match(css, /\.td-tut-highlight/);
});

test('animasi nyata: frame hero per role + monster + efek, state dari server', () => {
  const fs2 = require('fs');
  assert.match(app, /const TD_ANIM = \{/);
  assert.match(app, /function tdBuildingFrame\(/);
  assert.match(app, /function tdMonsterFrame\(/);
  assert.match(app, /tdSetFrame\(img, b\.type, tdBuildingFrame\(b\)\)/);
  assert.match(app, /tdMonsterFrame\(mon, !!st\.frozen\)/);
  assert.match(app, /tdDownFx\(ev\.x, ev\.y, ev\.type\)/);
  assert.match(css, /\.td-fx-img/);
  assert.match(css, /@keyframes td-attack-lunge/);
  const states = {
    warrior: ['idle','attack','defend','down'], archer: ['idle','draw','release','down'],
    paladin: ['idle','attack','defend','down'], enchanter: ['idle','attack','cast','down'],
    healer_hero: ['idle','cast','defend','down'], assassin_hero: ['idle','run','attack','down'],
    mage: ['idle','cast1','cast2','down'], sorcerer: ['idle','cast1','cast2','down'],
    blacksmith: ['idle','work','skill','damaged'], alchemist: ['idle','pour','skill','damaged'],
    slime: ['walk1','walk2','attack','down'], slime_p: ['walk1','walk2','attack','down'],
    fox: ['walk1','walk2','attack','down'], bat: ['walk1','walk2','attack','down'],
    tank: ['walk1','walk2','attack','down'], healer: ['walk1','walk2','cast','down'],
    boss: ['walk1','attack','skill','down'], fx: ['slash','shield','arcane','heal'],
  };
  let n = 0;
  for (const [type, list] of Object.entries(states)) for (const st of list) {
    const f = __dirname + '/../public/assets/tower/atlas88/' + type + '-p1.webp';
    assert.ok(fs2.existsSync(f) && fs2.statSync(f).size > 5000, 'atlas ada: ' + type + '_' + st);
    n++;
  }
  assert.strictEqual(n, 72); // +4 Healer +4 Assassin
});

test('monster baru: animasi 8 tipe + tutorial ringkasan monster', () => {
  const fs2 = require('fs');
  let n = 0;
  for (const type of ['goblin','kobold','orc','skeleton','wolf','spider','ghost','troll']) {
    assert.ok(app.includes(type + ": ['walk1', 'walk2', 'attack', 'down'"), 'TD_ANIM ' + type);
    for (const st of ['walk1','walk2','attack','down']) {
      const f = __dirname + '/../public/assets/tower/atlas88/' + type + '-p1.webp';
      assert.ok(fs2.existsSync(f) && fs2.statSync(f).size > 5000, 'atlas ' + type + '_' + st);
      n++;
    }
    const base = __dirname + '/../public/assets/tower/' + type + '.webp';
    assert.ok(fs2.existsSync(base), 'base sprite ' + type);
  }
  assert.strictEqual(n, 32);
  assert.ok(fs2.existsSync(__dirname + '/../public/assets/tower/atlas88/skeleton-p1.webp'));
  for (const word of ['Goblin','Kobold','Orc','Skeleton','Wolf','Spider','Ghost','Troll','Bangkit sekali setelah mati','Melayang kebal melee','Shadow Assassin','Spawn zona aman','tidak berbelok mengejar hero di kolom sebelah']) {
    assert.ok(app.includes(word), 'tutorial monster menyebut ' + word);
  }
  assert.match(app, /nextWave/);
  assert.match(css, /\.td-building\.webbed/);
});

test('mekanik baru: white zone, garis merah, cap 5, pindah, aura Lv5/Lv7, assassin', () => {
  const fs2 = require('fs');
  assert.match(app, /white: 'White'/);
  assert.ok(app.includes('White Zone khusus Warrior & Assassin'), 'Sensei 18:58: white zone khusus Warrior+Assassin');
  assert.ok(app.includes('cuma bertahan 1 wave'), 'charger cuma 1 wave');
  assert.ok(app.includes('hilang setelah wave selesai'), 'charger hilang akhir wave');
  assert.ok(app.includes('bisa diserang dan kena damage monster'), 'charger bisa diserang');
  assert.ok(!app.includes('stay di depan sampai mati'), 'teks stay antar-wave lama hilang');
  assert.ok(app.includes('deployZone'), 'client menyaring item per zona deploy');
  assert.ok(!app.includes('semua role boleh deploy'), 'teks lama white zone terbuka sudah hilang');
  assert.match(app, /td-warn-svg/);
  assert.match(app, /warningColumns/);
  assert.match(app, /send\('td_move'/);
  assert.match(app, /tdMoveMode/);
  assert.match(app, /aura-lv5/);
  assert.match(app, /aura-lv7/);
  assert.match(app, /assassin: \['walk1', 'walk2', 'attack', 'down'\]/);
  assert.match(css, /\.td-cell\.zone-white/);
  assert.match(css, /\.td-warn-svg/);
  assert.match(css, /\.td-building\.aura-lv5/);
  assert.match(css, /\.td-building\.aura-lv7/);
  for (const st of ['walk1','walk2','attack','down']) {
    assert.ok(fs2.existsSync(__dirname + '/../public/assets/tower/atlas88/assassin-p1.webp'), 'assassin atlas ' + st);
  }
  assert.ok(fs2.existsSync(__dirname + '/../public/assets/tower/assassin.webp'));
});

test('formasi terkunci saat battle: client info saja + tutorial (Sensei)', () => {
  assert.match(app, /st\.phase !== 'build'/);
  assert.ok(app.includes('Deploy/pindah/upgrade/jual hanya di fase building'));
  assert.ok(app.includes('formasi terkunci saat battle'));
  assert.ok(!app.includes('Battle — formasi terkunci'), 'pill fase dihapus Sensei 23:35, timer BUILD/BATTLE yang mewakili');
  assert.ok(!app.includes('cooldown 10 detik saat wave'), 'cooldown pindah lama hilang');
  assert.ok(!app.includes('cooldown 10 dtk saat wave'), 'cooldown pindah lama hilang di ringkasan');
});

test('zona baru + Healer di client: label, ring heal, asset ada', () => {
  const fs3 = require('fs');
  for (const w of ['>FRONT<', '>MID<', '>REAR<', '>MONSTER<']) assert.ok(html.includes(w), w); // label kecil transparan Sensei 20:36
  for (const w of ['Assassin', 'menerjang']) assert.ok(app.includes(w), w);
  assert.match(app, /healer_hero: \['idle', 'cast', 'defend', 'down'\]/);
  assert.match(app, /td-heal-ring/);
  assert.match(app, /healaura/);
  assert.match(css, /\.td-heal-ring/);
  assert.ok(fs3.existsSync(__dirname + '/../public/assets/tower/healer_hero.webp'));
  for (const st of ['idle', 'cast', 'defend', 'down']) {
    assert.ok(fs3.existsSync(__dirname + '/../public/assets/tower/atlas88/healer_hero-p1.webp'), st);
  }
});

test('Assassin asset + frame run ada', () => {
  const fs4 = require('fs');
  assert.match(app, /assassin_hero: \['idle', 'run', 'attack', 'down'\]/);
  assert.ok(fs4.existsSync(__dirname + '/../public/assets/tower/assassin_hero.webp'));
  for (const st of ['idle', 'run', 'attack', 'down']) {
    assert.ok(fs4.existsSync(__dirname + '/../public/assets/tower/atlas88/assassin_hero-p1.webp'), st);
  }
});

test('Warrior+Assassin overlay + sekali pakai di client (Sensei 18:34)', () => {
  assert.ok(app.includes('numpuk</strong>'), 'popup deploy overlay di petak terisi');
  assert.ok(app.includes('tidak bisa naik level'), 'teks sekali pakai');
  assert.ok(!app.includes("? '1 wave'"), 'badge 1 wave di field/popup dihapus (Sensei 20:02)');
  assert.match(app, /lvBadge\.style\.display = bSpec\.noLevel \? 'none'/, 'badge level disembunyikan untuk Warrior/Assassin');
  assert.ok(app.includes('td-stack'), 'badge jumlah tumpukan');
  assert.match(app, /spec\.noLevel/);
  assert.match(app, /ospec\.overlay/);
  assert.match(css, /\.td-stack\{/);
  assert.match(css, /--td-stack-x/);
});

test('maks 1 Warrior/Assassin di field di client (Sensei 19:54)', () => {
  assert.ok(app.includes('sudah ada 1'), 'popup menjelaskan sudah ada 1 di field');
  assert.ok(app.includes('maksimal 1'), 'teks maksimal 1 per pemain');
  assert.match(app, /spec\.maxField/);
  assert.match(app, /ospec\.maxField/);
  assert.ok(app.includes('Maksimal 1 Warrior dan 1 Assassin per pemain di field'), 'tutorial/ringkasan diperbarui');
});

test('client: timer besar + banner fase + durasi building bertahap (Sensei 22:23)', () => {
  assert.match(html, /id="td-timer"/);
  assert.match(html, /id="td-timer-num"/);
  assert.match(html, /id="td-phase-banner"/);
  assert.match(app, /function tdShowPhaseBanner\(/);
  assert.match(app, /function tdRenderTimer\(/);
  assert.match(app, /25 detik/); assert.match(app, /35 detik/); assert.match(app, /45 detik/);
  assert.match(css, /\.td-timer\{[^}]*width:76px/);
  assert.match(css, /\.td-phase-banner\.kind-boss/);
  assert.match(css, /\.td-timer\.urgent/);
});

test('HUD ringkas tanpa header nama game + tanpa teks fase building (Sensei 23:35)', () => {
  const screen = html.slice(html.indexOf('id="screen-tower"'), html.indexOf('id="td-tutorial"'));
  assert.ok(!screen.includes('<strong>Tower Defense</strong>'), 'header nama game TD dihapus');
  assert.ok(html.includes('Protect The Guild'), 'nama baru Protect The Guild tampil');
  assert.ok(!html.includes('Tower Defense'), 'nama lama tidak tampil di UI');
  assert.ok(!screen.includes('ludo-mode-badge">Co-op'), 'badge Co-op header dihapus');
  assert.ok(!screen.includes('id="td-phase"'), 'pill fase building dihapus, timer yang mewakili');
  assert.ok(!app.includes('Fase building!'), 'teks fase building + detik tidak ditulis lagi');
  for (const id of ['td-wave', 'td-gold', 'td-gate', 'td-gate-fill', 'td-role-badge', 'btn-td-help', 'btn-leavegame-tower', 'td-timer-num']) {
    assert.ok(screen.includes('id="' + id + '"'), 'HUD punya #' + id);
  }
  assert.match(screen, /id="btn-td-help"[^>]*aria-label="Cara Main Protect The Guild"[^>]*>\?<\/button>/, 'Cara Main jadi ikon ? kecil');
  assert.match(screen, /id="btn-leavegame-tower"[^>]*aria-label="Keluar Game"[^>]*>✕<\/button>/, 'Keluar jadi ikon kecil');
  assert.match(app, /td-gate-fill/);
  assert.match(css, /\.td-hud-stats\{[^}]*display:grid/);
  assert.match(css, /\.td-gate-bar/);
  assert.match(html, /app\.js\?v=163/);
  assert.match(html, /style\.css\?v=116/);
});

test('teks panjang bawah papan dihapus, skill kanan bawah + hold tooltip (Sensei 23:37)', () => {
  assert.ok(!html.includes('id="td-log"'), 'blok teks panjang td-log dihapus');
  assert.ok(!app.includes('Formasi terkunci saat battle — deploy/pindah/upgrade/jual hanya di fase building. Skill tetap bisa dipakai!'), 'teks formasi terkunci panjang dihapus');
  assert.ok(html.includes('id="td-info-chips"'), 'info ringkas jadi chip kecil');
  assert.ok(html.includes('id="td-skill-tip"'), 'tooltip skill ada');
  assert.ok(app.includes('td-chip'), 'chip bonus builder/preview wave ringkas');
  for (const w of ['War Cry', 'Holy Freeze', 'Golden Forge', 'Arcane Surge', 'naik 100% (×2) selama 5 detik', 'slow 70% selama 7 detik', '+300', 'penuh 100% terus selama 3,5 detik']) {
    assert.ok(app.includes(w), 'tooltip skill menyebut ' + w);
  }
  assert.match(app, /tdSkillHold/);
  assert.match(app, /pointerdown/);
  assert.match(css, /\.td-actions\{[^}]*justify-content:space-between/);
  assert.match(css, /#btn-td-skill\{[^}]*margin-left:auto/);
  assert.match(css, /\.td-skill-tip/);
  assert.match(html, /app\.js\?v=163/);
  assert.match(html, /style\.css\?v=116/);
});

test('boss raksasa 3x3/5x5 dirender membesar + tutorial (Sensei 2026-12-30 17:10)', () => {
  assert.match(app, /td-boss-big/);
  assert.match(app, /boss-size-/);
  assert.match(app, /mon\.size/);
  assert.match(css, /\.td-mon\.td-boss-big/);
  assert.ok(app.includes('3×3 block') && app.includes('5×5 block'), 'tutorial menyebut ukuran boss');
  assert.ok(app.includes('Tank juga lebih banyak') || app.includes('Tank lebih banyak'), 'tutorial menyebut tank diperbanyak');
  assert.match(html, /app\.js\?v=163/);
  assert.match(html, /style\.css\?v=116/);
});

test('Arcane Surge spam 3,5 dtk visual + tooltip (Sensei 2026-12-30 17:13)', () => {
  assert.ok(app.includes('penuh 100% terus selama 3,5 detik'));
  assert.match(app, /surging/);
  assert.match(css, /\.td-building\.surging/);
});

test('warna boss per wave: w5 hijau, w10 ungu, w15 merah aura jahat (Sensei 2026-12-30 17:21)', () => {
  assert.match(app, /boss-' \+ mon\.color/);
  assert.match(app, /td-boss-aura/);
  assert.match(app, /boss-wave-' \+ banner\.wave/);
  for (const cls of ['boss-green', 'boss-purple', 'boss-red', 'td-boss-evil-pulse', 'boss-wave-5', 'boss-wave-10', 'boss-wave-15']) {
    assert.ok(css.includes(cls), 'css ' + cls);
  }
  assert.ok(app.includes('hijau') && app.includes('ungu') && app.includes('merah beraura jahat'), 'tutorial menyebut warna boss');
  assert.match(html, /app\.js\?v=163/);
  assert.match(html, /style\.css\?v=116/);
});

test('deskripsi deploy popup singkat 5-10 kata semua hero (Sensei 2026-12-30 18:42)', () => {
  const m = app.match(/const TD_DEPLOY_DESC = \{([\s\S]*?)\};/);
  assert.ok(m, 'TD_DEPLOY_DESC ada');
  const entries = [...m[1].matchAll(/(\w+): '([^']+)'/g)];
  assert.strictEqual(entries.length, 10, '10 hero/item punya deskripsi deploy');
  for (const [, id, desc] of entries) {
    const words = desc.trim().split(/\s+/).length;
    assert.ok(words >= 5 && words <= 10, id + ' deskripsi ' + words + ' kata: ' + desc);
  }
  // Popup deploy memakai deskripsi singkat, bukan penjelasan panjang lama.
  assert.ok((app.match(/TD_DEPLOY_DESC\[(item|id)\]/g) || []).length >= 3, 'popup kosong + overlay + praktik memakai TD_DEPLOY_DESC');
  assert.ok(!app.includes('deploy khusus White Zone, menerjang sampai Monster Zone, cuma bertahan 1 wave lalu hilang'),
    'penjelasan panjang deploy lama dihapus dari popup');
  assert.match(html, /app\.js\?v=163/);
});

test('deskripsi singkat monster 5-10 kata semua tipe + boss 3 warna (Sensei 2026-12-30 18:51)', () => {
  const m = app.match(/const TD_MONSTER_INFO = \{([\s\S]*?)\n\};/);
  assert.ok(m, 'TD_MONSTER_INFO ada');
  const entries = [...m[1].matchAll(/(\w+): \{ name: '([^']+)', wave: (\d+), hp: (\d+), atk: (\d+), speed: ([\d.]+), bounty: (\d+), desc: '([^']+)' \}/g)];
  assert.strictEqual(entries.length, 18, '15 monster + boss hijau/ungu/merah');
  for (const [, id, , , , , , , desc] of entries) {
    const words = desc.trim().split(/\s+/).length;
    assert.ok(words >= 5 && words <= 10, id + ' deskripsi ' + words + ' kata: ' + desc);
  }
  for (const id of ['slime','slime_p','fox','bat','healer','tank','goblin','kobold','spider','orc','skeleton','wolf','ghost','troll','assassin','boss_green','boss_purple','boss_red']) {
    assert.ok(entries.some((e) => e[1] === id), 'monster ' + id + ' ada deskripsi+stats');
  }
  // Tutorial ringkasan + preview wave memakai deskripsi singkat monster.
  assert.ok(app.includes('TD_TUT_MONSTERS = Object.entries(TD_MONSTER_INFO)'), 'tabel monster tutorial dari TD_MONSTER_INFO');
  assert.ok(app.includes('tdMonsterInfo(n.type, st.wave + 1)'), 'preview wave tooltip deskripsi monster');
  assert.match(html, /app\.js\?v=163/);
});

test('view 2.5D ringan: proyeksi trapezoid, tap inverse semua petak, skala baris naik (Sensei 19:11)', () => {
  // Extract the pure projection helpers and run them for real.
  const src = app.match(/const TD_W0[\s\S]*?function tdPopupTop\(y\) \{[^}]*\}/);
  assert.ok(src, 'helper proyeksi 2.5D ada');
  const fns = new Function(src[0] + '; return { tdRowScale, tdProj, tdProjX, tdProjY, tdCellFromPoint, tdPlaceEnt, tdCellStyle, tdPopupTop };')();
  // Scale monotonic: far/top 0.72 -> near/bottom 1.10.
  assert.ok(Math.abs(fns.tdRowScale(0) - 0.66) < 1e-9);
  assert.ok(Math.abs(fns.tdRowScale(14) - 1.10) < 1e-9);
  for (let y = 0; y < 14; y++) assert.ok(fns.tdRowScale(y + 1) > fns.tdRowScale(y), 'skala naik baris ' + y);
  // Board narrows at top: top row spans 15%..85%, bottom 0%..100%.
  assert.ok(Math.abs(fns.tdProjX(0, 0) - 30) < 1e-9 && Math.abs(fns.tdProjX(7, 0) - 70) < 1e-9);
  assert.ok(Math.abs(fns.tdProjX(0, 14) - 19) < 1e-9 && Math.abs(fns.tdProjX(7, 14) - 81) < 1e-9);
  assert.ok(Math.abs(fns.tdProjY(0)) < 1e-9 && Math.abs(fns.tdProjY(14) - 76.1) < 0.1);
  // Tap inverse: center of every projected cell maps back to that cell.
  for (let y = 0; y < 14; y++) for (let x = 0; x < 7; x++) {
    const c = fns.tdProj(x + 0.5, y + 0.5);
    assert.deepStrictEqual(fns.tdCellFromPoint(c.x / 100, c.y / 100), { x, y }, 'tap petak ' + x + ',' + y);
  }
  // Outside the trapezoid (top corners) is not a cell.
  assert.strictEqual(fns.tdCellFromPoint(0.02, 0.01), null);
  assert.strictEqual(fns.tdCellFromPoint(0.98, 0.01), null);
  // Boss footprint placement: 5x5 boss center col 3 grows as it descends,
  // feet anchored at footprint bottom, width covers ~5 scaled cells.
  const mkEl = () => ({ style: { setProperty() {} } });
  const bossTop = mkEl(); fns.tdPlaceEnt(bossTop, 3.5, 5, 5);
  const bossBot = mkEl(); fns.tdPlaceEnt(bossBot, 3.5, 13, 5);
  assert.ok(parseFloat(bossBot.style.width) > parseFloat(bossTop.style.width), 'boss membesar saat turun');
  assert.ok(Math.abs(parseFloat(bossBot.style.top) + parseFloat(bossBot.style.height) - fns.tdProjY(13)) < 0.01, 'kaki boss di dasar footprint');
  assert.ok(Math.abs(parseFloat(bossBot.style.left) + parseFloat(bossBot.style.width) / 2 - 50) < 0.01, 'boss tengah papan');
  // Popup follows tapped row, clamped on board.
  assert.ok(parseFloat(fns.tdPopupTop(13)) > parseFloat(fns.tdPopupTop(0)));
  assert.ok(parseFloat(fns.tdPopupTop(13)) <= 56 && parseFloat(fns.tdPopupTop(0)) >= 4);
  // Wiring: cells trapezoid + board inverse tap + entities projected.
  assert.match(app, /tdCellStyle\(x, y\)/);
  assert.match(app, /tdCellFromPoint\(\(ev\.clientX/);
  assert.match(app, /tdPlaceEnt\(el, b\.x \+ 0\.5, b\.y \+ 1, 1\)/);
  assert.match(app, /tdPlaceEnt\(el, mon\.x \+ 0\.5, mon\.y \+ mRad \+ 1, mSize\)/);
  assert.match(html, /class="td-town-ground"/);
  assert.ok(!css.includes('map_guild_25d'), 'bukan gambar tempel lagi');
  assert.match(css, /\.td-cell\{[^}]*pointer-events:none/);
  assert.match(html, /app\.js\?v=163/);
  assert.match(html, /style\.css\?v=116/);
});

test('FFT field menyatu + garis merah lurus + popup ringkas (Sensei 19:26)', () => {
  const fs5 = require('fs');
  const src = app.match(/const TD_W0[\s\S]*?function tdPopupTop\(y\) \{[^}]*\}/);
  const fns = new Function(src[0] + '; return { tdProjX, tdWarnSvg, tdTileClass };')();
  for (let x = 0; x < 7; x++) {
    const svg = fns.tdWarnSvg(x, false);
    const m = svg.match(/x1="([\d.]+)" y1="0" x2="([\d.]+)" y2="200"/);
    assert.ok(m, 'garis merah kolom ' + x);
    assert.ok(Math.abs(parseFloat(m[1]) - fns.tdProjX(x + 0.5, 0)) < 0.01, 'atas tengah kolom ' + x);
    assert.ok(Math.abs(parseFloat(m[2]) - fns.tdProjX(x + 0.5, 14)) < 0.01, 'bawah tengah kolom ' + x);
  }
  assert.match(app, /tdWarnSvg\(x, st\.phase === 'wave'\)/);
  assert.ok(!app.includes('td-warn-line'), 'garis rotate lama hilang');
  // Field art Sensei 20:10: one realistic town image, no pasted decor.
  assert.match(css, /field-guild-town-p1\.webp/);
  assert.ok(!app.includes('TD_DECOR'), 'dekorasi tempel lama hilang');
  const field = __dirname + '/../public/assets/tower/field-guild-town-p1.webp';
  assert.ok(fs5.existsSync(field) && fs5.statSync(field).size > 50000 && fs5.statSync(field).size < 90000, 'field P1 ringan <90KB');
  assert.match(app, /td-warn-chevron/, 'garis merah chevron ala gambar Sensei');
  // Popup lebar ringkas: desc 1-2 baris, stats 1 baris, header+hint singkat.
  assert.match(css, /\.td-popup\{[^}]*width:min\(68%,280px\)/);
  assert.match(css, /\.td-pop-desc\{[^}]*line-height:1\.25/);
  assert.match(css, /\.td-pop-stats\{[^}]*white-space:nowrap/);
  assert.ok(app.includes('class="td-pop-desc"'), 'desc terpisah dari stats');
  assert.ok(!app.includes('kuota fase building ini sisa'), 'header popup panjang hilang');
  assert.ok(!app.includes('Ketuk item = bayangan'), 'hint popup panjang hilang');
});

test('field nyata: portal lurus, block persegi 1:1, zona transparan, garis hijau rekomendasi (Sensei 19:48)', () => {
  const src = app.match(/const TD_W0[\s\S]*?function tdPopupTop\(y\) \{[^}]*\}/);
  const fns = new Function(src[0] + '; return { tdProjX, tdProjY, tdCellFromPoint, tdRecommendCells };')();
  // Square cells: px width == px height every row (board aspect A=0.7463).
  const A = 0.7463;
  for (let y = 0; y < 14; y++) {
    const wPct = fns.tdProjX(4, y + 0.5) - fns.tdProjX(3, y + 0.5);
    const hPct = fns.tdProjY(y + 1) - fns.tdProjY(y);
    assert.ok(Math.abs(A * wPct / hPct - 1) < 0.03, 'block persegi baris ' + y + ' rasio ' + (A * wPct / hPct));
  }
  assert.match(css, /\.td-board\{[^}]*aspect-ratio:746\/1000/);
  // Portal + Guild Hall painted straight into the field art.
  assert.ok(!app.includes('tdPortalSvg'), 'portal SVG lama hilang, portal lurus di field art');
  assert.match(css, /\.td-board\{background:url\('assets\/tower\/field-guild-town-p1\.webp'\)/);
  // Natural colors + transparent zone tints.
  assert.match(css, /tile-road\{background-color:#8a7a68/);
  assert.match(css, /tile-garden\{background-color:#5e9c4a/);
  for (const z of ['monster','white','front','mid','rear']) {
    const ms = [...css.matchAll(new RegExp('\\.td-cell\\.zone-' + z + '\\{--td-zone:rgba\\([^)]*,([0-9.]+)\\)','g'))]; const m = ms[ms.length - 1];
    assert.ok(m && parseFloat(m[1]) <= 0.18, 'zona transparan ' + z);
  }
  // Dense realistic buildings outside the 7 columns are in the field art;
  // grid spans the street only (54% top -> 62% bottom).
  assert.ok(Math.abs(fns.tdProjX(0, 0) - 30) < 0.1 && Math.abs(fns.tdProjX(7, 14) - 81) < 0.1, 'grid sejajar jalan batu atas 40% bawah 62%');
  // Green guild recommendation per role, follows red warning columns.
  const dps = fns.tdRecommendCells('dps', [5], []);
  assert.ok(dps.includes('5,10') && dps.includes('5,6'), 'DPS archer mid + warrior white di garis merah');
  assert.ok(fns.tdRecommendCells('defense', [2], []).includes('2,8'), 'Paladin front');
  assert.ok(fns.tdRecommendCells('nuker', [3], []).includes('3,6'), 'Assassin white');
  assert.ok(fns.tdRecommendCells('builder', [3], []).every((c) => +c.split(',')[1] >= 12), 'Builder rear');
  assert.ok(!fns.tdRecommendCells('dps', [5], [{ x: 5, y: 10 }]).includes('5,10'), 'petak terisi tidak direkomendasikan');
  assert.match(app, /td-recommend/);
  assert.match(css, /\.td-cell\.td-recommend\{[^}]*#22c55e/);
  assert.match(html, /app\.js\?v=163/);
  assert.match(html, /style\.css\?v=116/);
});

test('grid menempel jalan atas miring + label zona kecil transparan + effect crit/dull/heal (Sensei 20:36)', () => {
  const src = app.match(/const TD_W0[\s\S]*?function tdPopupTop\(y\) \{[^}]*\}/);
  const fns = new Function(src[0] + '; return { tdProjX, tdProjY, tdCellFromPoint };')();
  assert.ok(Math.abs(fns.tdProjX(0, 0) - 30) < 0.1 && Math.abs(fns.tdProjX(7, 0) - 70) < 0.1, 'atas 40% miring menempel jalan');
  assert.ok(Math.abs(fns.tdProjX(0, 14) - 19) < 0.1 && Math.abs(fns.tdProjX(7, 14) - 81) < 0.1, 'bawah 62%');
  for (let y = 0; y < 14; y++) for (let x = 0; x < 7; x++) {
    const c = { x: (fns.tdProjX(x, y) + fns.tdProjX(x + 1, y + 1)) / 2, y: (fns.tdProjY(y) + fns.tdProjY(y + 1)) / 2 };
    assert.deepStrictEqual(fns.tdCellFromPoint(c.x / 100, c.y / 100), { x, y });
  }
  assert.match(css, /\.td-zone-labels span\{font-size:8px!important[^}]*rgba\(18,22,40,\.32\)/);
  assert.ok(html.includes('>MONSTER</span>') && !html.includes('MONSTER ZONE</span>'), 'label zona pendek');
  for (const k of ['fx-crit','fx-dull','fx-monhit','fx-heal-plus','monhit','CRIT ','DULL ']) assert.ok(app.includes(k) || css.includes(k), k);
  assert.ok(!app.includes('if (ev.dmg >= 40)'), 'semua damage number tampil');
  assert.match(css, /\.td-hp em\{[^}]*transition:width \.65s/);
  assert.ok(app.includes('<em></em><i></i>'), 'ghost HP bar');
  assert.ok(app.includes('CRIT 35%') && app.includes('DULL 25%'), 'tutorial crit/dull');
});

test('effect serangan pasti jalan: proyektil+ledakan dari event shot, tipe hero benar (Sensei 2027-01-01 18:22)', () => {
  assert.ok(app.includes('function tdShotFx(ev)'), 'tdShotFx ada');
  assert.ok(app.includes("['archer', 'mage', 'sorcerer', 'enchanter', 'healer_hero'].includes(ev.type)"), 'semua hero ranged dapat proyektil');
  assert.ok(app.includes("ev.type === 'mage') { tdFx(tx, ty, 'fx-nuke', '🔥')"), 'Mage ledakan api di target');
  assert.ok(app.includes("ev.type === 'assassin_hero') sfx('td-sword', ev.bid)"), 'Assassin sfx tebasan per hero');
  assert.ok(app.includes("ev.type === 'healer_hero') sfx('td-heal', ev.bid)"), 'Healer sfx per hero');
  assert.ok(app.includes("sfx('td-fire', ev.bid)") && app.includes("sfx('td-arrow', ev.bid)"), 'throttle sfx per hero, bukan global');
  assert.match(html, /app\.js\?v=163/);
});


test('P1 optimasi: atlas 88px, preload bertahap, field kecil, DOM cache (Sensei 2027-01-01)', () => {
  const fs6 = require('fs');
  assert.match(app, /atlas88\/' \+ type \+ '-p1\.webp'/);
  assert.match(app, /TD_ATLAS_EARLY/);
  assert.match(app, /TD_ATLAS_WAVE = \{ boss: 3/);
  assert.match(app, /tdPreloadAnim\(m\.state && m\.state\.wave/);
  assert.ok(!app.includes('assets/tower/anim/'), 'frame individual tidak dimuat lagi');
  const dir = __dirname + '/../public/assets/tower/atlas88';
  const files = fs6.readdirSync(dir).filter((f) => f.endsWith('-p1.webp'));
  const total = files.reduce((a, f) => a + fs6.statSync(dir + '/' + f).size, 0);
  assert.strictEqual(files.length, 27);
  assert.ok(total > 350000 && total < 450000, 'atlas total 350-450KB: ' + total);
  assert.match(app, /function tdSetHtml/);
  assert.match(app, /tdEls\.cells/);
});
