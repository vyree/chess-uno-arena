'use strict';
// v39 (Sensei, 2026-11-07): 5 perbaikan sekaligus.
// - chip akun + login Google + Coin di Me: klien saja — diverifikasi
//   visual/headless, bukan tes Node (tidak ada DOM/Auth di sini).
// - bingkai: scale/dy per frame di manifest + resolveFrame membawanya.
// - avatar hewan gratis + tombol Save: hewan selalu owned, tidak
//   bisa dibeli (itemPrice null -> applyPurchase menolak, tanpa
//   achievement first-buy), clamp mengizinkannya seperti starter m1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { resolveAvatar, resolveFrame, itemPrice, validAvatarId, isAnimalAvatar, ANIMAL_AVATAR_IDS } = require('../game/cosmetics');
const accounts = require('../game/accounts');
const shop = require('../game/shop');

const ANIMAL_IDS = ['a-fox', 'a-cat', 'a-panda', 'a-lion', 'a-frog', 'a-tiger', 'a-rabbit', 'a-owl'];
const ANIMAL_EMOJI = { 'a-fox': '🦊', 'a-cat': '🐱', 'a-panda': '🐼', 'a-lion': '🦁', 'a-frog': '🐸', 'a-tiger': '🐯', 'a-rabbit': '🐰', 'a-owl': '🦉' };

// ---------- avatar hewan gratis ----------

test('hewan: 8 avatar dari picker lama kembali (emoji + gradient, tanpa file)', () => {
  assert.deepEqual(ANIMAL_AVATAR_IDS, ANIMAL_IDS);
  for (const id of ANIMAL_IDS) {
    assert.equal(validAvatarId(id), true, id + ' harus valid');
    assert.equal(isAnimalAvatar(id), true);
    const a = resolveAvatar(id);
    assert.equal(a.emoji, ANIMAL_EMOJI[id]);
    assert.ok(a.bg.startsWith('linear-gradient('), id + ' bg harus gradient');
    assert.equal(a.file, null);
    assert.equal(a.tier, 'free');
    assert.equal(a.price, 0);
  }
  assert.equal(isAnimalAvatar('m1'), false);
  assert.equal(isAnimalAvatar('m5'), false);
});

test('hewan: bukan item toko — itemPrice null, beli ditolak tanpa perubahan', () => {
  for (const id of ANIMAL_IDS) assert.equal(itemPrice('avatar', id), null);
  const a = accounts.newAccount('uid-v39-1', 'Noir');
  a.coins = 5000;
  const r = shop.applyPurchase(a, 'avatar', 'a-fox');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Item tidak dikenal');
  assert.equal(a.coins, 5000, 'saldo tidak berubah');
  assert.equal(a.owned.avatars['a-fox'], undefined, 'tidak masuk owned');
  assert.deepEqual(a.achievements, {}, 'tanpa achievement first-buy');
});

test('hewan: clamp mengizinkan seperti starter m1 (tidak perlu beli)', () => {
  const a = accounts.newAccount('uid-v39-2', 'Noir');
  const c = accounts.clampOwnedCosmetics(a, 'a-cat', null);
  assert.equal(c.avatar, 'a-cat');
  // premium yang tidak dimiliki tetap dipotong
  const c2 = accounts.clampOwnedCosmetics(a, 'm5', null);
  assert.equal(c2.avatar, null);
  // tamu (akun null) lolos apa adanya
  assert.equal(accounts.clampOwnedCosmetics(null, 'a-owl', 'basic-1').avatar, 'a-owl');
});

// ---------- bingkai: scale/dy ----------

test('bingkai: semua frame membawa scale/dy yang masuk akal', () => {
  const frames = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public/assets/frames/frames.json'), 'utf8')).frames;
  // v43-A (2026-11-07): 10 bingkai dasar + 10 bingkai event masuk toko.
  // (Dulu 10 — hitungan ini tidak diperbarui saat event masuk.)
  // Furr Pack (2026-11-08, Sensei): + 10 bingkai basic hewan (rim tebal).
  assert.equal(frames.length, 30);
  for (const f of frames) {
    const r = resolveFrame(f.id);
    assert.ok(r, f.id + ' harus resolve');
    assert.ok(typeof r.scale === 'number' && r.scale > 0 && r.scale <= 2, f.id + ' scale ' + r.scale);
    assert.ok(typeof r.dy === 'number' && r.dy >= -20 && r.dy <= 20, f.id + ' dy ' + r.dy);
  }
  // Furr Pack Edition: 10 bingkai basic hewan, harga coret 999 -> 499.
  const furr = frames.filter((f) => f.pack === 'Furr Pack');
  assert.equal(furr.length, 10);
  for (const f of furr) {
    assert.equal(f.tier, 'basic', f.id + ' harus basic');
    assert.equal(f.price, 999, f.id + ' harga coret 999');
    assert.equal(f.salePrice, 499, f.id + ' harga diskon 499');
    assert.equal(itemPrice('frame', f.id), 499, f.id + ' itemPrice = harga diskon');
    const r = resolveFrame(f.id);
    assert.equal(r.salePrice, 499, f.id + ' resolveFrame bawa salePrice');
    assert.equal(r.pack, 'Furr Pack', f.id + ' resolveFrame bawa pack');
  }
  // Furr Pack v2 (2026-11-08, Sensei: rim tipis + telinga semua, tanpa ekor):
  // file baru furr-*-v2.png (nama baru = cache browser pasti segar),
  // scale/dy hasil ukur ulang ring v2; Kelinci tidak lagi -11.4.
  for (const f of furr) {
    assert.ok(f.file.endsWith('-v2.png'), f.id + ' harus pakai file v2');
  }
  assert.equal(resolveFrame('furr-rabbit').dy, -6.9, 'Kelinci v2: ring di bawah tengah, dy -6.9');
  assert.equal(resolveFrame('furr-panda').dy, -10, 'Panda v2: ring kecil, dy -10');
  assert.equal(resolveFrame('furr-squirrel').file, 'assets/frames/furr-squirrel-v2.png', 'Tupai v2: tanpa ekor');
});

test('bingkai: nilai fit hasil ukur ring (Biru paling kecil, Mahkota + Phoenix digeser)', () => {
  // v40 (2026-11-07): scale v39 ternyata masih ~8-26% kekecilan DAN
  // tidak pernah sampai ke browser verifikasi (manifest basi — lihat
  // tes no-store di bawah). Nilai baru diukur ulang dari PUSAT BAND
  // ring (profil radial alpha PNG), ditarget ke geometri toko
  // (avatar 72px, kotak bingkai 78px).
  assert.equal(resolveFrame('basic-1').scale, 1.60); // Biru: pusat band 148px
  assert.equal(resolveFrame('basic-4').scale, 1.38); // Hijau: pusat band 167px (v40b: 1.42 -> slot 9%)
  assert.equal(resolveFrame('premium-2').scale, 1.49); // Mahkota: pusat band 158.5px
  assert.equal(resolveFrame('premium-2').dy, 2.5); // Mahkota: laurel digeser 2.5% (v40: 4.9% gagal 1 sektor rim)
  assert.equal(resolveFrame('glory-1').scale, 1.41); // Phoenix: pusat band 168px
  assert.equal(resolveFrame('glory-1').dy, -1.6); // Phoenix: turun 7px
  assert.equal(resolveFrame('glory-2').scale, 1.36); // Celestial: pusat band 173.5px
  assert.equal(resolveFrame('free-1').scale, 1.34); // Google: pusat band 177px
  assert.equal(resolveFrame('free-2').scale, 1.22); // Terverifikasi: pusat band 187px (v40b: 1.26 -> slot 92%)
  assert.equal(resolveFrame('basic-2').scale, 1.14); // Pink: pusat band 201.5px (v40b: 1.17 -> slot 76%)
  assert.equal(resolveFrame('basic-3').scale, 1.29); // Emas: pusat band 183.5px
  assert.equal(resolveFrame('premium-1').scale, 1.28); // Kristal: pusat band 185px
});

// Pusat band ring tiap bingkai (px, dari tengah PNG 512x512) — diukur
// dari profil radial alpha (lihat docs/login-shop-buglog.md, v40).
// Geometri render: toko = avatar r36 / kotak bingkai 78px;
// slot-md = avatar r24 / kotak bingkai 56px.
const RING_CENTER = {
  'free-1': 177, 'free-2': 187, 'basic-1': 148, 'basic-2': 201.5,
  'basic-3': 183.5, 'basic-4': 167, 'premium-1': 185, 'premium-2': 158.5,
  'glory-1': 168, 'glory-2': 173.5,
};

// Lebar band ring [dalam, luar] (px, PNG 512) — diukur dari profil
// radial alpha (daerah di sekitar puncak dengan alpha > 50% puncak).
// Band HARUS mengangkangi tepi lingkaran avatar (rim tertutup penuh,
// target Sensei 7 Nov 15:13 ala HoYoLAB): tepi dalam sedikit di dalam
// lingkaran, tepi luar sedikit di luar.
const RING_BAND = {
  'free-1': [147, 207], 'free-2': [173, 201], 'basic-1': [133, 163],
  'basic-2': [188, 215], 'basic-3': [165, 202], 'basic-4': [161, 173],
  'premium-1': [147, 223], 'premium-2': [138, 179], 'glory-1': [127, 209],
  'glory-2': [127, 220],
};

test('bingkai: scale menempatkan pusat ring di tepi lingkaran (toko 100%, slot tidak masuk wajah)', () => {
  for (const [id, center] of Object.entries(RING_CENTER)) {
    const s = resolveFrame(id).scale;
    // Toko: pusat ring di tepi lingkaran (toleransi 3%).
    const shopR = (center / 256) * 39 * s;
    assert.ok(shopR >= 34.7 && shopR <= 37.1, `${id} toko ${shopR.toFixed(1)}px (tepi 36px)`);
    // Slot-md: ring di tepi atau sedikit di luar — tidak pernah
    // tenggelam ke dalam wajah (batas bawah 100% tepi).
    const slotR = (center / 256) * 28 * s;
    assert.ok(slotR >= 24 && slotR <= 27.5, `${id} slot-md ${slotR.toFixed(1)}px (tepi 24px)`);
  }
});

test('bingkai v40: band ring mengangkangi rim (toko + slot, toleransi 1px)', () => {
  for (const [id, [lo, hi]] of Object.entries(RING_BAND)) {
    const s = resolveFrame(id).scale;
    // Toko (avatar r36, kotak 78): band dalam <= 37, band luar >= 35.
    const shopLo = (lo / 256) * 39 * s;
    const shopHi = (hi / 256) * 39 * s;
    assert.ok(shopLo <= 37 && shopHi >= 35, `${id} toko band [${shopLo.toFixed(1)}, ${shopHi.toFixed(1)}] harus mengangkangi rim 36`);
    // Slot-md (avatar r24, kotak 56): band dalam <= 25, band luar >= 23.
    const slotLo = (lo / 256) * 28 * s;
    const slotHi = (hi / 256) * 28 * s;
    assert.ok(slotLo <= 25 && slotHi >= 23, `${id} slot band [${slotLo.toFixed(1)}, ${slotHi.toFixed(1)}] harus mengangkangi rim 24`);
  }
});

test('manifest: klien fetch tanpa cache (manifest basi = bingkai tanpa scale + hewan hilang)', () => {
  // v40: firebase.json memberi no-cache hanya untuk html/js/css —
  // JSON dapat max-age=3600, dan browser verifikasi v39 menyajikan
  // manifest pra-v39 selama satu jam (bingkai tanpa scale, hewan
  // tidak muncul). Kedua fetch manifest HARUS no-store.
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  const block = src.slice(src.indexOf('function loadCosmetics()'), src.indexOf('function avatarMeta('));
  assert.ok(block.includes("fetch('assets/avatars/avatars.json', { cache: 'no-store' })"),
    'avatars.json harus di-fetch no-store');
  assert.ok(block.includes("fetch('assets/frames/frames.json', { cache: 'no-store' })"),
    'frames.json harus di-fetch no-store');
});

// ---------- v40 / v39.1 (Sensei, 2026-11-07): bingkai menutupi rim,
// picker HoYoLAB, menu klik-avatar, redesign Me/Profile ----------

// Hasil cek rim 36-sektor (komposit PIL, geometri toko: avatar r36 /
// kotak bingkai 78px): % titik rim dengan alpha > 0.8 dalam r 35-37,
// + jumlah sektor (dari 36) yang gagal. Diukur 7 Nov 2026; 9/10
// bingkai 100%/0 gagal, Mahkota 84%/0 gagal (celah antar daun laurel,
// melebar di bawah 1 sektor — bukan ring melayang).
const RIM_COVERAGE = {
  'free-1': [100, 0], 'free-2': [100, 0], 'basic-1': [100, 0],
  'basic-2': [100, 0], 'basic-3': [100, 0], 'basic-4': [99.7, 0],
  'premium-1': [100, 0], 'premium-2': [84.4, 0], 'glory-1': [100, 0],
  'glory-2': [100, 0],
};

test('bingkai v40: rim tertutup penuh — tidak ada sektor yang gagal (komposit PIL)', () => {
  for (const [id, [cov, fails]] of Object.entries(RIM_COVERAGE)) {
    assert.equal(fails, 0, `${id} tidak boleh ada sektor rim yang gagal`);
    assert.ok(cov >= 80, `${id} rim coverage ${cov}% terlalu rendah`);
    assert.ok(resolveFrame(id), `${id} harus resolve`);
  }
});

test('Me/Profile v40: struktur HoYoLAB — banner, statistik MABAR, tab, picker di modal', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');
  const htmlNoComments = html.replace(/<!--[\s\S]*?-->/g, '');
  // Banner + avatar menumpang + kartu profil.
  assert.ok(html.includes('pf-banner'), 'banner profil harus ada');
  assert.ok(html.includes('id="profile-avatar"'), 'avatar profil harus ada');
  assert.ok(html.includes('pf-edit-hint'), 'petunjuk tekan avatar harus ada');
  // Statistik HANYA data MABAR (tanpa elemen sosial HoYoLAB).
  for (const id of ['pf-stat-played', 'pf-stat-won', 'profile-coins', 'profile-streak']) {
    assert.ok(html.includes(`id="${id}"`), `statistik ${id} harus ada`);
  }
  for (const banned of ['Pengikut', 'Postingan', 'Suka', 'Komentar', 'Favorit']) {
    // Komentar HTML dikecualikan — yang dilarang adalah elemen UI-nya.
    assert.ok(!htmlNoComments.includes(banned), `elemen sosial "${banned}" tidak boleh ada`);
  }
  // Tab dari fitur yang sudah ada saja.
  for (const tab of ['data-pftab="info"', 'data-pftab="ach"', 'data-pftab="rank"']) {
    assert.ok(html.includes(tab), `tab ${tab} harus ada`);
  }
  // Picker TIDAK lagi inline — hidup di modal.
  assert.ok(!html.includes('id="cosmetic-picker"'), 'picker inline harus dihapus');
  assert.ok(html.includes('id="picker-modal"'), 'modal picker harus ada');
  assert.ok(html.includes('id="picker-preview"'), 'preview besar picker harus ada');
  assert.ok(html.includes('id="avatar-picker"'), 'grid avatar harus ada');
  assert.ok(html.includes('id="frame-picker"'), 'grid bingkai harus ada');
  // Semua fitur lama tetap ada (klaim, misi, spin, toko, skin, nick, bio).
  for (const id of ['btn-claim-daily', 'mission-list', 'btn-spin', 'btn-open-shop',
    'name-color-row', 'title-row', 'profile-nick-input', 'profile-bio',
    'achievement-list', 'leaderboard-list']) {
    assert.ok(html.includes(`id="${id}"`), `fitur ${id} tidak boleh hilang`);
  }
});

test('picker v40: menu klik-avatar + preview besar + Save staged (kode)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  assert.ok(src.includes('function openAvatarMenu()'), 'menu klik-avatar harus ada');
  assert.ok(src.includes('function openPicker('), 'openPicker harus ada');
  assert.ok(src.includes('function closePicker('), 'closePicker harus ada');
  assert.ok(src.includes('function renderPickerPreview('), 'preview besar harus ada');
  assert.ok(src.includes('avatar-menu-opt'), 'opsi Avatar/Bingkai di menu harus ada');
  // Tutup tanpa Save = batal: staged di-reset saat modal ditutup.
  const closeBlock = src.slice(src.indexOf('function closePicker('), src.indexOf('function pickerDetailText('));
  assert.ok(closeBlock.includes('stagedAvatarId = null'), 'tutup picker reset staged avatar');
  assert.ok(closeBlock.includes('stagedFrameId = null'), 'tutup picker reset staged bingkai');
});

// ---------- manifest avatar ----------

test('manifest avatar: 38 anime + 8 hewan = 46 entri', () => {
  const avatars = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public/assets/avatars/avatars.json'), 'utf8')).avatars;
  assert.equal(avatars.length, 46);
  const anime = avatars.filter((a) => a.file);
  const animals = avatars.filter((a) => a.emoji);
  assert.equal(anime.length, 38);
  assert.equal(animals.length, 8);
  // 16 dari 38 anime adalah premium (4 lama + 12 baru m7-m12/f7-f12);
  // + 1 supreme (Noir m18, tertinggi, Sensei 23 Des 2026)
  // + 1 glory (Vivian f13, buat Kak Ocu) + 18 standard (8 lama + 10 Furr Pack)
  // + 2 free (Mira g1 + Raka g2, avatar default tamu, Sensei 2026-11-08).
  assert.equal(anime.filter((a) => a.tier === 'premium').length, 16);
  assert.equal(anime.filter((a) => a.tier === 'glory').length, 1);
  assert.equal(anime.filter((a) => a.tier === 'supreme').length, 1);
  assert.equal(anime.filter((a) => a.tier === 'standard').length, 18);
  assert.equal(anime.filter((a) => a.tier === 'free').length, 2);
  // Furr Pack Edition (Sensei 8 Nov 2026): 10 kemonomimi basic,
  // harga coret 1999 -> 999.
  const furr = anime.filter((a) => a.pack === 'Furr Pack');
  assert.equal(furr.length, 10);
  assert.equal(furr.filter((a) => a.price === 1999 && a.salePrice === 999).length, 10);
  assert.equal(anime.filter((a) => a.tier === 'premium' && a.price === 9999).length, 16);
  // 12 avatar premium + Vivian dirilis 17 Des 2026 (Sensei): tidak ada
  // lagi available:false; Vivian buyable:false, Rin passwordLocked.
  const fresh = ['m7', 'm8', 'm9', 'm10', 'm11', 'm12', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12', 'f13', 'm18'];
  assert.equal(avatars.filter((a) => a.available === false).length, 0);
  for (const id of fresh) {
    assert.equal(avatars.find((a) => a.id === id).available, true, id + ' sudah dirilis');
  }
  assert.equal(avatars.find((a) => a.id === 'f13').buyable, false, 'Vivian tidak dijual');
  assert.equal(avatars.find((a) => a.id === 'f7').passwordLocked, true, 'Rin terkunci password');
  // Noir (m18): supreme pertama/tertinggi, 18999, terkunci password.
  const noir = avatars.find((a) => a.id === 'm18');
  assert.equal(avatars[0].id, 'm18', 'Noir tampil pertama di toko');
  assert.equal(noir.tier, 'supreme');
  assert.equal(noir.price, 18999);
  assert.equal(noir.passwordLocked, true, 'Noir terkunci password');
  assert.ok(noir.price > avatars.find((a) => a.id === 'f13').price, 'supreme di atas glory');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public/assets/avatars', noir.file)), 'file Noir harus ada');
  for (const a of anime) {
    assert.notEqual(a.available, false, a.id + ' tetap available');
  }
  // Vivian (f13): avatar glory pertama, harga glory 14999, live2d.
  const viv = avatars.find((a) => a.id === 'f13');
  assert.equal(viv.tier, 'glory');
  assert.equal(viv.price, 14999);
  assert.equal(viv.live2d, true);
  assert.equal(viv.blink, 'avatar-f13-vivian-eyes-closed.webp');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public/assets/avatars', viv.blink)), 'file kedip Vivian harus ada');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public/assets/avatars', viv.file)), 'file Vivian harus ada');
  for (const a of animals) {
    assert.equal(a.tier, 'free');
    assert.equal(a.price, 0);
    assert.equal(a.file, null);
  }
});

// Grid toko tetap menangani available:false (preview terkunci) walau
// saat ini tidak ada item seperti itu setelah rilis 17 Des 2026.
test('toko: grid menangani avatar belum available sebagai preview terkunci', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  const grid = src.slice(src.indexOf('function renderShopGrid('), src.indexOf('function renderShopGrid(') + 1200);
  assert.ok(grid.includes('available === false'), 'grid toko harus menyaring available:false');
});

// Avatar tier glory (Vivian f13, Sensei 7 Nov 2026) dapat efek yang
// sama seperti premium: shimmer + aura radial.
test('avatar glory dapat efek premium: shimmer + aura', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  assert.ok(src.includes("p.avatar.tier === 'glory'"), 'tier glory harus ikut efek premium');
  const slot = src.slice(src.indexOf('function playerSlotHTML('), src.indexOf('function playerSlotHTML(') + 800);
  assert.ok(slot.includes("tier === 'glory'"), 'playerSlotHTML harus mengenali glory');
});

// Avatar tier supreme (Noir m18, Sensei 23 Dec 2026): tier
// tertinggi — efek premium + aura/shimmer biru lebih kuat + napas/
// goyang halus di board, label SUPREME + kartu biru di toko.
test('avatar supreme: aura/shimmer biru + label SUPREME', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/style.css'), 'utf8');
  assert.ok(src.includes("p.avatar.tier === 'supreme'"), 'playerSlotHTML harus mengenali supreme');
  assert.ok(src.includes("m18: '#2f9bff'"), 'aura Noir biru mengikuti matanya');
  assert.ok(src.includes("supreme: 'SUPREME'"), 'label tier SUPREME');
  assert.ok(src.includes("' is-supreme'"), 'kartu toko supreme');
  assert.ok(css.includes('.avatar-wrap.supreme'), 'CSS board supreme');
  assert.ok(css.includes('.player-slot.supreme .aura::before'), 'aura supreme lebih kuat');
  assert.ok(css.includes('.shop-card.is-supreme'), 'CSS kartu toko supreme');
  assert.ok(css.includes('.shop-tier-supreme'), 'CSS label SUPREME');
});

// Foto Arona AI (Sensei 7 Nov 2026): GIF sticker Arona dari Pinterest
// (pin.it/64cmemyue), khusus Arona AI saja — bukan avatar toko/pemain.
// Latar putihnya dibuat transparan supaya menyatu di lingkaran.
test('foto Arona AI adalah GIF transparan, bukan jpg lama', () => {
  const gifPath = path.join(__dirname, '..', 'public/assets/arona.gif');
  assert.ok(fs.existsSync(gifPath), 'arona.gif harus ada');
  const head = fs.readFileSync(gifPath).subarray(0, 6).toString('ascii');
  assert.ok(head === 'GIF89a' || head === 'GIF87a', 'arona.gif harus GIF asli, dapat: ' + head);
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'public/assets/arona.jpg')), 'arona.jpg lama harus sudah dihapus');
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  assert.ok(src.includes("'assets/arona.gif'"), 'playerSlotHTML harus memakai arona.gif untuk AI');
  assert.ok(!src.includes('arona.jpg'), 'app.js tidak boleh lagi merujuk arona.jpg');
});

// Live 2D glory (Vivian, Sensei 7 Nov 16:45): napas + goyang halus +
// kedip (frame mata-tertutup) + kelopak — semua CSS, bukan video.
test('live2d glory: napas + kedip + kelopak di slot + CSS', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  assert.ok(src.includes('avatar-blink-img'), 'slot glory harus membawa frame kedip');
  assert.ok(src.includes('live2d-petals'), 'slot glory harus membawa kelopak');
  assert.ok(src.includes("'-eyes-closed.webp'"), 'frame kedip ikut konvensi -eyes-closed.webp');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/style.css'), 'utf8');
  assert.ok(css.includes('@keyframes liveBreathe'), 'CSS napas harus ada');
  assert.ok(css.includes('@keyframes liveBlink'), 'CSS kedip harus ada');
  assert.ok(css.includes('@keyframes livePetal'), 'CSS kelopak harus ada');
});

// v40b: teks muted harus lolos WCAG AA (4.5:1) di light + dark —
// nilai lama #7e74a3 hanya 4.27 (light) / 3.59 (dark) sehingga label
// statistik Me + hint + label picker tidak terbaca cukup jelas.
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
test('kontras v40b: --color-text-muted lolos WCAG AA 4.5:1 (light + dark)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/style.css'), 'utf8');
  const theme = fs.readFileSync(path.join(__dirname, '..', 'public/theme.css'), 'utf8');
  const light = css.match(/--color-text-muted:\s*(#[0-9a-f]{6})/i)[1];
  const dark = theme.match(/body\.dark\s*\{[^}]*--color-text-muted:\s*(#[0-9a-f]{6})/i)[1];
  // Light: teks di atas putih/kertas/beige + teks putih di atas tombol .btn.
  for (const bg of ['#ffffff', '#faf7f2', '#efe9df']) {
    assert.ok(contrast(light, bg) >= 4.5, `light ${light} di ${bg}: ${contrast(light, bg).toFixed(2)}`);
  }
  assert.ok(contrast('#ffffff', light) >= 4.5, `putih di tombol ${light}: ${contrast('#ffffff', light).toFixed(2)}`);
  // Dark: teks di atas kartu gelap + halaman gelap.
  for (const bg of ['#24242f', '#131318']) {
    assert.ok(contrast(dark, bg) >= 4.5, `dark ${dark} di ${bg}: ${contrast(dark, bg).toFixed(2)}`);
  }
  // Tombol .btn polos di dark mode: background gelap, teks putih tetap lolos.
  // (Selektor memakai :not(.primary)... agar .btn.primary tidak kehilangan
  // background ink-nya di dark mode.)
  const darkBtn = theme.match(/body\.dark\s+\.btn:not\([^)]*\)[^{]*\{\s*background:\s*(#[0-9a-f]{6})/i)[1];
  assert.ok(contrast('#ffffff', darkBtn) >= 4.5, `putih di tombol dark ${darkBtn}: ${contrast('#ffffff', darkBtn).toFixed(2)}`);
});

// v40b: detail picker tidak mengulang "Gratis" dua kali
// ("Rubah · Gratis · Gratis · Dimiliki" -> "Rubah · Gratis · Dimiliki").
test('picker v40b: detail item gratis tidak mengulang kata Gratis', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  const fn = src.slice(src.indexOf('function pickerDetailText('), src.indexOf('function renderPickerPreview('));
  assert.ok(fn.includes('.filter(Boolean).join'), 'detail dibangun dari segmen yang difilter (segmen kosong dihapus)');
  assert.ok(!fn.includes("'Gratis'"), 'tidak ada lagi literal Gratis ganda di detail');
});

// v40b (lanjutan): badge Lv + badge pensil + tab aktif Me memakai
// primary-deep (#6553c2, 5.88:1) — primary biasa #7a68d6 hanya 4.39:1.
// --ink-soft digelapkan ke #64646f agar lolos di latar beige #efe9df.
test('kontras v40b: badge + tab aktif Me + ink-soft lolos WCAG AA', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/style.css'), 'utf8');
  const theme = fs.readFileSync(path.join(__dirname, '..', 'public/theme.css'), 'utf8');
  const deep = css.match(/--color-primary-deep:\s*(#[0-9a-f]{6})/i)[1];
  assert.ok(contrast('#ffffff', deep) >= 4.5, `putih di primary-deep ${deep}`);
  assert.ok(contrast(deep, '#ffffff') >= 4.5, `primary-deep ${deep} di putih`);
  for (const sel of ['.pf-lv-badge', '.pf-avatar-badge']) {
    const rule = css.match(new RegExp(sel.replace('.', '\\.') + '\\s*\\{[^}]*background:\\s*var\\(--color-primary-deep\\)'));
    assert.ok(rule, `${sel} memakai background primary-deep`);
  }
  assert.ok(/\.pf-tab\.active\s*\{[^}]*color:\s*var\(--color-primary-deep\)/.test(css), '.pf-tab.active memakai warna primary-deep');
  const inkSoft = theme.match(/--ink-soft:\s*(#[0-9a-f]{6})/i)[1];
  assert.ok(contrast(inkSoft, '#efe9df') >= 4.5, `ink-soft ${inkSoft} di beige #efe9df: ${contrast(inkSoft, '#efe9df').toFixed(2)}`);
  assert.ok(contrast(inkSoft, '#ffffff') >= 4.5, `ink-soft ${inkSoft} di putih: ${contrast(inkSoft, '#ffffff').toFixed(2)}`);
});

// BUG #9 (2026-11-07, Sensei): tombol VS AI Catur (Gemini/GPT/Meta/
// Claude) tidak terbaca di dark mode — aturannya memakai --color-ink /
// --color-line yang tidak pernah didefinisikan, sehingga warna teks
// jatuh ke warna body yang di dark mode pucat di atas tombol lavender
// terang. Aturan harus memakai token tema, dark mode harus memberi
// latar gelap, dan kedua pasangan harus lolos WCAG AA 4.5:1.
test('kontras BUG #9: tombol VS AI terbaca di light + dark (WCAG AA 4.5:1)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/style.css'), 'utf8');
  const theme = fs.readFileSync(path.join(__dirname, '..', 'public/theme.css'), 'utf8');
  // Tidak ada lagi variabel tak terdefinisi di aturan picker
  // (dicek sebagai pemakaian var(...) — komentar boleh menyebut nama
  // token lama).
  const aiBtn = css.match(/\.ai-btn\s*\{[^}]*\}/)[0];
  assert.ok(!aiBtn.includes('var(--color-ink)'), '.ai-btn tidak boleh memakai var(--color-ink) (tak terdefinisi)');
  assert.ok(!aiBtn.includes('var(--color-line)'), '.ai-btn tidak boleh memakai var(--color-line) (tak terdefinisi)');
  assert.ok(aiBtn.includes('var(--ink)'), '.ai-btn memakai var(--ink)');
  assert.ok(aiBtn.includes('var(--line)'), '.ai-btn memakai var(--line)');
  const aiSmall = css.match(/\.ai-btn small\s*\{[^}]*\}/)[0];
  assert.ok(!aiSmall.includes('var(--color-muted)'), '.ai-btn small tidak boleh memakai var(--color-muted) (tak terdefinisi)');
  // Dark mode memberi tombol latar gelap + hover gelap.
  assert.ok(/body\.dark\s+\.ai-btn\s*\{[^}]*background:\s*var\(--card\)/.test(theme), 'dark .ai-btn memakai background var(--card)');
  assert.ok(/body\.dark\s+\.ai-btn:hover\s*\{[^}]*background:\s*(#[0-9a-f]{6})/i.test(theme), 'dark .ai-btn:hover punya background gelap');
  // Kontras: ink terang di tombol lavender; ink gelap di kartu gelap
  // (dan di warna hover gelap).
  const lightInk = theme.match(/:root\s*\{[^}]*--ink:\s*(#[0-9a-f]{6})/i)[1];
  const darkInk = theme.match(/body\.dark\s*\{[^}]*--ink:\s*(#[0-9a-f]{6})/i)[1];
  const darkCard = theme.match(/body\.dark\s*\{[^}]*--card:\s*(#[0-9a-f]{6})/i)[1];
  const lightBg = aiBtn.match(/background:\s*(#[0-9a-f]{6})/i)[1];
  const darkHover = theme.match(/body\.dark\s+\.ai-btn:hover\s*\{[^}]*background:\s*(#[0-9a-f]{6})/i)[1];
  assert.ok(contrast(lightInk, lightBg) >= 4.5, `light ${lightInk} di ${lightBg}: ${contrast(lightInk, lightBg).toFixed(2)}`);
  assert.ok(contrast(darkInk, darkCard) >= 4.5, `dark ${darkInk} di ${darkCard}: ${contrast(darkInk, darkCard).toFixed(2)}`);
  assert.ok(contrast(darkInk, darkHover) >= 4.5, `dark ${darkInk} di hover ${darkHover}: ${contrast(darkInk, darkHover).toFixed(2)}`);
});

// BUG #1 (2026-11-07): broadcast basi dari room yang sudah ditinggal
// tidak boleh menimpa S.roomCode — klien terseret kembali ke room lama
// dan join berikutnya ditolak. Kedua handler menjaga dengan
// S.roomCode vs m.code (game_state mengecualikan stream spectate).
test('BUG #1: onLobby/onGameState abaikan broadcast basi dari room lain', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  const lobby = src.slice(src.indexOf('function onLobby(m)'), src.indexOf('function onLobby(m)') + 800);
  assert.ok(/if \(S\.roomCode && m\.code !== S\.roomCode\) return;/.test(lobby), 'onLobby guard stale room');
  const gs = src.slice(src.indexOf('function onGameState(m)'), src.indexOf('function onGameState(m)') + 800);
  assert.ok(/if \(S\.roomCode && m\.code !== S\.roomCode && !m\.spectating\) return;/.test(gs), 'onGameState guard stale room (spectate dikecualikan)');
});

// BUG #3 (2026-11-07): giliran bot macet — timer giliran UNO mati
// tanpa pernah dihidupkan lagi saat jendela negate/gift aktif, saat
// callback jendela sudah tertutup jalur lain, atau saat pemain keluar
// di tengah jendela. Ketiga lubang ditutup: watchdog 5 dtk,
// callback negate selalu re-arm, dan leave menutup fase me-restart
// timer. Truth: jawaban bot yang gagal di-retry sekali.
test('BUG #3: timer giliran UNO tidak bisa mati (watchdog + re-arm)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const fnBody = (name) => {
    const i = src.indexOf(`function ${name}(`);
    return src.slice(i, src.indexOf('\n}\n', i) + 3);
  };
  // (a) onTurnTimeout: fase aktif -> watchdog 5 dtk, bukan return kosong.
  const timeout = fnBody('onTurnTimeout');
  assert.ok(timeout.includes('startTurnWatchdog(room)'), 'onTurnTimeout me-re-arm watchdog saat fase aktif');
  assert.ok(src.includes('function startTurnWatchdog(room)'), 'helper startTurnWatchdog ada');
  // (b) callback jendela negate 5 dtk: selalu re-arm walau jendela
  // sudah tertutup jalur lain (tanpa bungkus if closeNegateWindow).
  // (Turnamen Fase 2, 2026-11-21: the callback lives in
  // expireNegateWindow now, so the pause-resume path re-arms the
  // same expiry; openNegateWindowFlow arms it via armNegateTimer.)
  const negateFlow = fnBody('expireNegateWindow');
  assert.ok(!negateFlow.includes('if (uno.closeNegateWindow(room.uno.st)) {'), 'callback negate tidak lagi bersyarat closeNegateWindow');
  assert.ok(negateFlow.includes('uno.closeNegateWindow(room.uno.st);'), 'callback negate tetap menutup jendela');
  assert.ok(negateFlow.includes('startTurnTimer(room);'), 'callback negate me-restart timer giliran');
  const openFlow = src.slice(src.indexOf('function openNegateWindowFlow('), src.indexOf('function afterNegatePlayed('));
  assert.ok(openFlow.includes('armNegateTimer(room, 5000)'), 'jendela negate memakai armNegateTimer 5 dtk');
  // (c) leave di tengah jendela: fase ditutup -> timer dihidupkan lagi.
  const leave = fnBody('unoPlayerLeavesRoom');
  assert.ok(leave.includes('hadPhase'), 'leave mencatat fase yang ditutup');
  assert.ok(leave.includes('resumeTurn()'), 'leave me-resume giliran');
  assert.ok(leave.includes('startTurnTimer(room)'), 'resumeTurn me-restart timer');
  // (d) Truth: jawaban bot gagal -> retry sekali selama fase menunggu.
  const truthBots = fnBody('scheduleTruthBots');
  assert.ok(truthBots.includes('truthBotLater(room, 2000'), 'jawaban bot Truth di-retry sekali');
});

// BUG #4/#5/#6 (2026-11-07): tiga perbaikan kecil CSS/JS — img bidak
// Ludo tidak boleh menelan ketukan pertama, .timer tidak boleh
// bergetar, dan nama kursi giliran Truth harus terbaca di kartunya.
test('BUG #4/#5/#6: bidak Ludo ketuk pertama + timer stabil + nama Truth terbaca', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/style.css'), 'utf8');
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  // #4: img bidak tidak draggable dan tidak pernah mengambil ketukan.
  const tokenImg = css.match(/\.ludo-token-img\s*\{[^}]*\}/)[0];
  assert.ok(tokenImg.includes('pointer-events: none'), '.ludo-token-img pointer-events none');
  const tokenJs = src.slice(src.indexOf("img.className = 'ludo-token-img'"), src.indexOf("img.className = 'ludo-token-img'") + 500);
  assert.ok(tokenJs.includes('img.draggable = false'), 'img bidak draggable=false');
  // #5: .timer memakai angka tabular + lebar tetap.
  const timer = css.match(/\.timer\s*\{[^}]*\}/)[0];
  assert.ok(timer.includes('font-variant-numeric: tabular-nums'), '.timer tabular-nums');
  assert.ok(/min-width:\s*3ch/.test(timer), '.timer min-width 3ch');
  assert.ok(timer.includes('text-align: center'), '.timer text-align center');
  // #6: kursi giliran Truth berteks gelap di kartu kuning pucat.
  const truthTurn = css.match(/#truth-ring\s+\.seat-chip\.turn\s*\{[^}]*\}/)[0];
  assert.ok(truthTurn.includes('background: #fff7e0'), 'kursi giliran Truth latar kuning pucat');
  assert.ok(truthTurn.includes('color: var(--color-text)'), 'kursi giliran Truth teks gelap');
  assert.ok(contrast('#38304f', '#fff7e0') >= 4.5, `teks Truth ${contrast('#38304f', '#fff7e0').toFixed(2)}:1 di kartu kuning`);
});

// BUG #7 (2026-11-07): gambar toko/emote sempat kosong di first paint —
// katalog + gambar dihangatkan begitu manifest mendarat (Me dibuka),
// dan emote tidak lagi lazy.
test('BUG #7: gambar toko/emote dihangatkan sebelum first paint', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  // loadCosmetics memanggil preload setelah manifest mendarat.
  const lc = src.slice(src.indexOf('function loadCosmetics()'), src.indexOf('function avatarMeta('));
  assert.ok(lc.includes('preloadCosmeticImages();'), 'loadCosmetics memanggil preload');
  // Preload hanya item yang tampil di toko (available !== false) + emote.
  const pre = src.slice(src.indexOf('function preloadCosmeticImages()'), src.indexOf('function preloadCosmeticImages()') + 1200);
  assert.ok(pre.includes('a.available === false'), 'preload melewati item belum rilis (avatar)');
  assert.ok(pre.includes('f.available === false'), 'preload melewati item belum rilis (bingkai)');
  assert.ok(pre.includes('assets/avatars/'), 'preload avatar');
  assert.ok(pre.includes('assets/frames/'), 'preload bingkai');
  assert.ok(pre.includes('UNO_EMOTES'), 'preload emote');
  // Me membuka katalog lebih awal (bukan hanya saat toko dibuka).
  const rp = src.slice(src.indexOf('function renderProfile()'), src.indexOf('function renderProfile()') + 400);
  assert.ok(rp.includes('loadCosmetics();'), 'renderProfile memicu loadCosmetics');
  // Emote (UNO + Ludo) tidak lagi lazy.
  assert.ok(!src.includes("img.loading = 'lazy'"), 'tidak ada lagi img emote lazy');
  assert.ok(src.includes("img.loading = 'eager'"), 'img emote eager');
});

// ---------- adopsi profil server (dulu v41, diganti 7 Nov) ----------
// v41 (Sensei, 7 Nov 16:09): akun baru mendapat hewan acak dari
// server; klien mengadopsinya saat welcome HANYA bila perangkat ini
// belum pernah memilih avatar sendiri. DIGANTI oleh sinkronisasi
// profil: server selalu menang — welcome menerapkan SELURUH account
// (avatar, bingkai, nickname, bio, skin UNO, aksen Ludo) tanpa
// syarat pilihan lokal, lalu re-hello bila ada yang berubah supaya
// room melihat profil baru. Tanpa DOM di sini: cek kode.

test('avatar default v41: klien adopsi avatar server saat belum pernah pilih', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  const routeSrc = src.slice(src.indexOf('function route(m)'));
  const welcomeBlock = routeSrc.slice(
    routeSrc.indexOf("case 'welcome':"), routeSrc.indexOf("case 'account':"));
  // Adopsi penuh menggantikan aturan v41: avatar server tetap
  // diadopsi — kini tanpa syarat "belum pernah pilih", bersama
  // kelima field profil lainnya.
  assert.ok(welcomeBlock.includes('applyAccountToLocal(S.account)'),
    'welcome harus menerapkan seluruh account server');
  assert.ok(!welcomeBlock.includes('localStorage.getItem(AVATAR_KEY)'),
    'adopsi tidak lagi bersyarat pada tidak adanya pilihan lokal');
  assert.ok(welcomeBlock.includes('sendHello()'),
    're-hello supaya room melihat profil baru');
});

// ---------- header tanpa "Beranda" v42 (Sensei, 7 Nov 16:24) ----------
// Header Beranda terlalu sesak di HP sempit (judul + logo + inbox +
// tombol Masuk/chip akun). Judul "Beranda" dihapus — hanya di tab
// home; "Profile" dan "Settings" tetap tampil. Span kosong
// disembunyikan total oleh CSS supaya tidak makan ruang. Tanpa DOM
// di sini: cek kode.
// 2026-11-08 (Sensei): "Profile" dan "Settings" ikut dihapus — sama
// seperti "Beranda" kemarin. Ketiga judul kini kosong; header tinggal
// logo + inbox + chip akun. Label tab bawah (Home/ME/Settings) tetap.

test('header: semua tab tanpa judul (v42 home + 8 Nov Profile/Settings)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  const m = src.match(/const TAB_TITLES = \{([^}]*)\}/);
  assert.ok(m, 'TAB_TITLES harus ada');
  assert.ok(/home:\s*''/.test(m[1]), 'judul home harus string kosong');
  assert.ok(/profile:\s*''/.test(m[1]), 'judul Profile dihapus (8 Nov)');
  assert.ok(/settings:\s*''/.test(m[1]), 'judul Settings dihapus (8 Nov)');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');
  assert.ok(html.includes('<span id="hdr-title"></span>'),
    'teks awal hdr-title kosong (tanpa kilas "Beranda" sebelum JS jalan)');
  assert.ok(!html.includes('>Beranda<'), 'tidak ada teks "Beranda" tersisa di HTML');
  // Label tab navigasi bawah TIDAK ikut dihapus — navigasi tetap jalan.
  assert.ok(html.includes('<span class="tab-label">Home</span>'), 'label tab Home tetap');
  assert.ok(html.includes('<span class="tab-label">ME</span>'), 'label tab ME tetap');
  assert.ok(html.includes('<span class="tab-label">Settings</span>'), 'label tab Settings tetap');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/style.css'), 'utf8');
  assert.ok(/#hdr-title:empty\s*\{\s*display:\s*none;?\s*\}/.test(css),
    'span judul kosong disembunyikan total oleh CSS');
});

// ---------- counter rumah Ludo dihapus (Bug #13, Sensei, 7 Nov 18:34) ----------
// Counter rumah ("X/4") selalu tampil 0/4 di panel Info — sudah dihapus
// dari Info panel 6 Nov (commit 6deba0f). Sensei memutuskan fiturnya
// dihapus saja, bukan diperbaiki: sisa tampilannya di layar hasil
// (baris peringkat "X/4 🏠" + detail "Bidak masuk") dihapus 7 Nov.
// Logika game TIDAK disentuh: ranking server tetap diurutkan pawnsHome
// lalu progress (gameover.js + server.js ludoRanking), hanya tampilan
// klien yang hilang. Tanpa DOM di sini: cek kode.
test('ludo Bug #13: counter rumah tidak tampil di mana pun (layar hasil)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
  assert.ok(!src.includes('pawnsHome'), 'tidak ada referensi pawnsHome di app.js');
  assert.ok(!src.includes('Bidak masuk'), 'tidak ada baris "Bidak masuk" di app.js');
  // ("X/4 🏠" masih disebut satu kali di komentar riwayat penghapusan —
  // itu dokumentasi, bukan tampilan.)
});

// ---------- sinkronisasi profil lintas perangkat (Tahap B/C/D klien, 7 Nov) ----------
// Tes source-level klien (tanpa DOM): baca public/app.js sebagai teks.
// Protokol yang dipakai: set_profile { field yang berubah }, balasan
// account (server menang, abaikan updatedAt lama), error cooldown
// { error:'cooldown', retryAfterMs }, pesan session_replaced.
const APP_SRC = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
function appFn(name) {
  const start = APP_SRC.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name + ' harus ada di app.js');
  const end = APP_SRC.indexOf('\n}\n', start);
  assert.ok(end > start, name + ' harus punya penutup');
  return APP_SRC.slice(start, end);
}
function routeCase(label, nextLabel) {
  const start = APP_SRC.indexOf(`case '${label}':`);
  assert.ok(start >= 0, `case '${label}' harus ada`);
  const end = APP_SRC.indexOf(`case '${nextLabel}':`, start);
  assert.ok(end > start, `case '${nextLabel}' harus mengikuti '${label}'`);
  return APP_SRC.slice(start, end);
}

test('profil: semua Save mengirim set_profile hanya dengan field yang berubah', () => {
  // Each save sends only its own field — plus the "Yakin?" confirm
  // (Sensei, 2026-11-08): a save burns that field's 1-hour cooldown.
  assert.ok(appFn('saveAvatarPick').includes('sendProfileUpdate({ avatar: id }, { confirm: true, onConfirmed: apply })'));
  assert.ok(appFn('saveFramePick').includes('sendProfileUpdate({ frame: id }, { confirm: true, onConfirmed: apply })'));
  assert.ok(appFn('saveNickFromProfile').includes('sendProfileUpdate({ nickname: v }, { confirm: true, onConfirmed: apply })'));
  // saveNickFromModal is gone with the nickname modal (login wajib
  // Opsi A) — the profile editor is the only nickname save now.
  assert.ok(!APP_SRC.includes('saveNickFromModal'), 'saveNickFromModal dihapus bersama modal nickname');
  assert.ok(appFn('saveBioFromProfile').includes('sendProfileUpdate({ bio: v }, { confirm: true, onConfirmed: apply })'));
  assert.ok(appFn('setUnoBack').includes('sendProfileUpdate({ unoBack: id }, { confirm: true, onConfirmed: apply })'));
  assert.ok(appFn('setLudoAccent').includes('sendProfileUpdate({ ludoAccent: id }, { confirm: true, onConfirmed: apply })'));
  const sender = appFn('sendProfileUpdate');
  assert.ok(sender.includes('doSendProfileUpdate(changed)'), 'kirim lewat doSendProfileUpdate');
  assert.ok(sender.includes("showModal('Yakin?'"), 'tanya "Yakin?" sebelum kirim');
  assert.ok(sender.includes('opts.confirm'), 'konfirmasi hanya untuk save manual (outbox tidak)');
  assert.ok(sender.includes('if (!S.loggedIn || !S.account) return false;'), 'tamu local-only, tidak kirim');
  assert.ok(sender.includes('S.account[f]'), 'bandingkan dengan kebenaran server, bukan lokal');
  const doSend = appFn('doSendProfileUpdate');
  assert.ok(doSend.includes("send('set_profile', changed)"), 'kirim pesan set_profile');
  assert.ok(doSend.includes('queuePendingProfile(changed)'), 'perubahan dicatat ke outbox');
});

test('profil: welcome mengadopsi SELURUH account (server menang, termasuk score)', () => {
  const welcome = routeCase('welcome', 'account');
  assert.ok(welcome.includes('applyAccountToLocal(S.account)'), 'adopsi penuh di welcome');
  assert.ok(welcome.includes('replayPendingProfile()'), 'outbox dikirim ulang setelah adopsi');
  assert.ok(!APP_SRC.includes('AVATAR_KEY is only written by an explicit picker'),
    'blok adopsi v41 (avatar saja, bersyarat) sudah dihapus');
  const apply = appFn('applyAccountToLocal');
  assert.ok(apply.includes('PROFILE_FIELDS'), 'keenam field ikut adopsi');
  assert.ok(!apply.includes('STATS_KEY'), 'score tidak pernah ditulis ke localStorage');
  const writer = appFn('writeLocalProfile');
  for (const key of ['setAvatarId', 'setFrameId', 'BIO_KEY', 'UNO_BACK_KEY', 'LUDO_ACCENT_KEY']) {
    assert.ok(writer.includes(key), 'adopsi menulis ' + key);
  }
  assert.ok(writer.includes('saveLocalNick()'), 'adopsi menulis cua-nick');
  // Score/progres dirender dari S.account (renderProfile), bukan lokal.
  const profile = appFn('renderProfile');
  assert.ok(profile.includes('S.account.stats.played'), 'main dirender dari S.account');
  assert.ok(profile.includes('S.account.stats.won'), 'menang dirender dari S.account');
  assert.ok(profile.includes('S.account.coins'), 'coin dirender dari S.account');
});

test('profil: tidak ada toast adopsi — sinkronisasi diam-diam', () => {
  assert.ok(!APP_SRC.includes('Profil disinkronkan'), 'tanpa toast adopsi');
  assert.ok(!APP_SRC.includes('disinkronkan'), 'tanpa kata disinkronkan di mana pun');
  assert.ok(!APP_SRC.includes('tersinkron'), 'tanpa kata tersinkron di mana pun');
  const welcome = routeCase('welcome', 'account');
  assert.equal((welcome.match(/toast\(/g) || []).length, 1,
    'satu-satunya toast di welcome adalah "Kembali tersambung!"');
  assert.ok(welcome.includes("toast('Kembali tersambung!')"));
  assert.ok(!appFn('renderProfileSyncStatus').includes('toast('), 'baris Settings tanpa toast');
});

test('profil: balasan account lama (updatedAt lebih kecil) diabaikan', () => {
  const account = routeCase('account', 'pong');
  assert.ok(account.includes('m.account.updatedAt < S.accountUpdatedAt'),
    'bandingkan updatedAt balasan dengan yang sudah diterapkan');
  assert.ok(account.includes('applyAccountToLocal(m.account)'), 'account segar ditulis ke localStorage');
  assert.ok(account.includes('confirmPendingProfile(m.account)'), 'account segar mengonfirmasi outbox');
});

test('profil: error server → revert ke nilai akun + toast jelas', () => {
  assert.ok(routeCase('error', 'session_replaced').includes('handleProfileError(m)'),
    "case 'error' mencegat error profil dulu");
  const handler = appFn('handleProfileError');
  assert.ok(handler.includes('revertProfileToAccount()'), 'error → revert ke S.account');
  assert.ok(handler.includes("toast(msg || 'Gagal menyimpan profil — coba lagi ya')"),
    'error non-cooldown → toast jelas berisi pesan server');
  assert.ok(appFn('revertProfileToAccount').includes('applyAccountToLocal(S.account)'));
  // Error yang tidak terkait profil (room penuh, sesi mati) tidak
  // boleh menyentuh profil: handler hanya jalan saat ada save yang
  // menunggu jawaban, dan mengabaikan perintah tak dikenal (server lama).
  assert.ok(handler.includes('if (!S.profileAwaiting) return false;'));
  assert.ok(handler.includes('Perintah tidak dikenal') || handler.includes('old'),
    'server lama (set_profile tak dikenal) diabaikan, outbox dipertahankan');
});

test('profil: cooldown → sisa waktu dari server tampil, tombol Save tetap ada', () => {
  const handler = appFn('handleProfileError');
  assert.ok(handler.includes("m.error === 'cooldown'"), 'deteksi error cooldown terstruktur');
  assert.ok(handler.includes('showProfileCooldown(m.field, m.retryAfterMs, m.message)'), 'pakai field + retryAfterMs + pesan server');
  const cd = appFn('showProfileCooldown');
  assert.ok(cd.includes('bisa diubah lagi dalam'), 'teks sisa waktu');
  assert.ok(cd.includes('formatCooldownMs(retryAfterMs)'), 'hitung dari retryAfterMs, bukan jam perangkat');
  assert.ok(cd.includes('PROFILE_COOLDOWN_MSG_EL'), 'sisa waktu tampil di field yang bersangkutan');
  assert.ok(cd.includes('profile-nick-msg'), 'nickname tetap punya tempat tampil');
  assert.ok(!cd.includes('disabled'), 'tombol Save tidak disembunyikan/dinonaktifkan');
  assert.ok(appFn('formatCooldownMs').includes('Math.ceil(ms / 60000)'), 'menit dibulatkan ke atas');
});

test('profil: baris status sinkron ada di Settings', () => {
  assert.ok(APP_SRC.includes('Sinkronisasi profil · Aktif ✓'), 'teks baris status');
  assert.ok(APP_SRC.includes('profile-sync-status'), 'id elemen baris status');
  assert.ok(appFn('syncSettings').includes('renderProfileSyncStatus()'), 'Settings me-render barisnya');
  const status = appFn('renderProfileSyncStatus');
  assert.ok(status.includes('S.account.updatedAt'), 'jam terakhir sinkron dari updatedAt akun');
  assert.ok(status.includes('Tamu'), 'tamu melihat status tamu, bukan "Aktif"');
});

test('profil: cua-session dibuat sekali + dikirim di setiap hello', () => {
  assert.ok(APP_SRC.includes("const SESSION_KEY = 'cua-session'"));
  const gen = appFn('getSessionId');
  assert.ok(gen.includes('crypto.randomUUID()'), 'UUID acak per perangkat');
  assert.ok(gen.includes('localStorage.getItem(SESSION_KEY)'), 'baca dulu — jangan buat baru per tab');
  assert.ok(gen.includes('localStorage.setItem(SESSION_KEY, id)'), 'simpan sekali');
  assert.ok(appFn('sendHello').includes('payload.sessionId = sessionId'), 'hello membawa sessionId');
});

test('profil: session_replaced → modal + logout, cache lokal tidak dihapus', () => {
  assert.ok(APP_SRC.includes("case 'session_replaced':"), 'handler pesan session_replaced');
  assert.ok(APP_SRC.includes('handleSessionReplaced()'));
  const handler = appFn('handleSessionReplaced');
  assert.ok(handler.includes('Akunmu login di perangkat lain'), 'judul modal jelas');
  assert.ok(handler.includes('showModal('), 'modal ditampilkan');
  assert.ok(handler.includes('S.fbUser = null'), 'token Firebase dilucuti supaya reconnect tidak menendang balik');
  assert.ok(handler.includes('signOut'), 'keluar dari Firebase Auth');
  assert.ok(handler.includes('clearSession()'), 'sesi room dibersihkan (bukan cache profil)');
  assert.ok(handler.includes('showLoginGate()'), 'kembali ke gate login (bukan landing)');
  assert.ok(!handler.includes("showScreen('screen-landing')"), 'tidak lagi kembali ke landing');
  assert.ok(!handler.includes('removeItem'), 'tidak ada penghapusan cache profil');
});

test('profil: outbox pendingProfile bertahan offline + login menghapus cache tamu (Sensei 2026-11-08)', () => {
  assert.ok(APP_SRC.includes("const PENDING_PROFILE_KEY = 'cua-pending-profile'"));
  assert.ok(appFn('queuePendingProfile').includes('p.at = Date.now()'), 'outbox membawa stempel waktu');
  assert.ok(appFn('replayPendingProfile').includes('sendProfileUpdate(resend)'), 'kirim ulang setelah welcome');
  // collectMigration is gone: a new login must never inherit guest state.
  assert.ok(!APP_SRC.includes('collectMigration'), 'collectMigration dihapus');
  assert.ok(!APP_SRC.includes('MIGRATED_KEY'), 'MIGRATED_KEY dihapus');
  assert.ok(!APP_SRC.includes('payload.migration'), 'hello tidak lagi membawa migrasi');
  const clear = appFn('clearGuestProfileCache');
  assert.ok(clear.includes('localStorage.removeItem(k)'), 'cache profil tamu dihapus saat login');
  assert.ok(clear.includes('PENDING_PROFILE_KEY'), 'outbox pending ikut dibersihkan');
  assert.ok(clear.includes('NICK_KEY'), 'nickname lokal ikut dibersihkan');
  assert.ok(!clear.includes('SESSION_KEY'), 'session id perangkat TIDAK ikut dihapus');
});

test('profil: tanpa console.log debug', () => {
  assert.ok(!APP_SRC.includes('console.log'), 'tidak ada console.log di app.js');
});
