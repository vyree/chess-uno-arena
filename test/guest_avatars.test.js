'use strict';
// Avatar default tamu baru + bingkai Arona AI (Sensei, 2026-11-08):
// Mira (g1, cewe) + Raka (g2, cowo) — chibi seragam sekolah, gratis,
// selalu dimiliki seperti hewan. Default tamu/akun baru diacak
// antara keduanya (bukan Kaito m1 lagi — item berbayar 1999).
// Arona AI memakai bingkai biru muda + background biru gelap
// keabu-abuan di sekeliling GIF-nya (GIF tidak diganti).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');
const accounts = require('../game/accounts.js');
const {
  resolveAvatar, validAvatarId, itemPrice, isAnimalAvatar,
  ANIMAL_AVATAR_IDS, GUEST_AVATAR_IDS, starterGuestAvatar,
  starterAnimalAvatar,
} = require('../game/cosmetics');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

// ---------- katalog server: g1/g2 ----------
test('guest avatars: terdaftar di manifest sebagai gratis (harga 0, available)', () => {
  const manifest = JSON.parse(read('public/assets/avatars/avatars.json'));
  for (const [id, name, file, gender] of [
    ['g1', 'Mira', 'avatar-g1-mira.webp', 'female'],
    ['g2', 'Raka', 'avatar-g2-raka.webp', 'male'],
  ]) {
    const e = manifest.avatars.find((a) => a.id === id);
    assert.ok(e, id + ' harus ada di manifest');
    assert.equal(e.name, name);
    assert.equal(e.file, file);
    assert.equal(e.gender, gender);
    assert.equal(e.tier, 'free');
    assert.equal(e.price, 0);
    assert.equal(e.available, true);
    assert.ok(fs.existsSync(path.join(ROOT, 'public/assets/avatars', file)),
      file + ' harus ada di disk');
  }
});

test('guest avatars: resolve + valid, tapi BUKAN item toko (itemPrice null)', () => {
  for (const id of ['g1', 'g2']) {
    const r = resolveAvatar(id);
    assert.ok(r, id + ' harus resolve');
    assert.equal(r.tier, 'free');
    assert.equal(r.price, 0);
    assert.equal(r.available, true);
    assert.equal(validAvatarId(id), true);
    // Gratis untuk semua, bukan item toko — seperti hewan: beli
    // 0-coin tidak boleh memicu achievement first-buy.
    assert.equal(itemPrice('avatar', id), null);
  }
  // Bingkai gratis tetap harga 0 (tidak berubah).
  assert.equal(itemPrice('frame', 'free-1'), 0);
  assert.equal(itemPrice('frame', 'free-2'), 0);
  // Kaito tetap berbayar 1999 — hanya bukan default lagi.
  assert.equal(itemPrice('avatar', 'm1'), 1999);
});

test('starterGuestAvatar: deterministik per uid, menyebar g1/g2, bukan m1', () => {
  assert.deepEqual(GUEST_AVATAR_IDS, ['g1', 'g2']);
  for (const uid of ['uid-1', 'uid-2', 'uid-3', 'firebase-uid-abc123']) {
    const a = starterGuestAvatar(uid);
    assert.ok(GUEST_AVATAR_IDS.includes(a), uid + ' harus dapat avatar tamu: ' + a);
    assert.notEqual(a, 'm1');
    assert.equal(starterGuestAvatar(uid), a, 'uid yang sama selalu avatar yang sama');
    assert.equal(starterAnimalAvatar(uid), a, 'nama lama mendelegasikan ke starter baru');
  }
  const seen = new Set(Array.from({ length: 20 }, (_, i) => starterGuestAvatar('uid-sebar-' + i)));
  assert.ok(seen.size >= 2, 'avatar tamu harus menyebar, bukan satu saja: ' + [...seen].join(','));
  assert.equal(starterGuestAvatar(''), null);
  assert.equal(starterGuestAvatar(null), null);
  assert.equal(starterGuestAvatar(123), null);
});

test('guest avatars: selalu boleh dipakai (clamp) seperti hewan; hewan tetap 8', () => {
  assert.deepEqual(ANIMAL_AVATAR_IDS, ['a-fox', 'a-cat', 'a-panda', 'a-lion', 'a-frog', 'a-tiger', 'a-rabbit', 'a-owl']);
  for (const id of ['g1', 'g2']) assert.equal(isAnimalAvatar(id), true, id + ' selalu boleh dipakai');
  for (const id of ANIMAL_AVATAR_IDS) assert.equal(isAnimalAvatar(id), true);
  assert.equal(isAnimalAvatar('m1'), false);
  assert.equal(isAnimalAvatar('m5'), false);
  // Akun baru yang starter-nya g1/g2 tidak di-strip clamp saat hello.
  const acc = accounts.newAccount('uid-tamu-1', 'Tamu');
  assert.ok(GUEST_AVATAR_IDS.includes(acc.profile.avatar));
  assert.equal(accounts.clampOwnedCosmetics(acc, 'g1', null).avatar, 'g1');
  assert.equal(accounts.clampOwnedCosmetics(acc, 'g2', null).avatar, 'g2');
  assert.equal(accounts.clampOwnedCosmetics(acc, acc.profile.avatar, null).avatar, acc.profile.avatar);
});

// ---------- klien (source-level): default + picker ----------
test('app.js: default tamu acak g1/g2 + disimpan, bukan m1', () => {
  const src = read('public/app.js');
  assert.match(src, /const GUEST_AVATAR_IDS = \['g1', 'g2'\];/);
  const owned = src.slice(src.indexOf('function ownedAvatarIds'), src.indexOf('function ownedFrameIds'));
  assert.match(owned, /GUEST_AVATAR_IDS/, 'owned harus selalu menyertakan avatar tamu');
  const fn = src.slice(src.indexOf('function getAvatarId()'), src.indexOf('function getFrameId()'));
  assert.match(fn, /GUEST_AVATAR_IDS/, 'fallback harus pilih dari avatar tamu');
  assert.match(fn, /setAvatarId\(guestDefaultPick\)/, 'pilihan harus disimpan');
  assert.doesNotMatch(fn, /return 'm1'/, 'fallback tidak boleh lagi Kaito');
});

test('app.js: slot Arona AI memakai class arona-ai', () => {
  const src = read('public/app.js');
  assert.match(src, /p\.isAI \? ' arona-ai' : ''/, 'playerSlotHTML harus menandai slot Arona AI');
  assert.match(src, /assets\/arona\.gif/, 'avatar Arona tetap GIF yang sudah ada');
});

test('style.css: bingkai Arona — rim biru muda + background biru gelap keabu-abuan', () => {
  const css = read('public/style.css');
  assert.match(css, /\.avatar-wrap\.arona-ai \{[^}]*#7ec8f7/);
  assert.match(css, /\.avatar-wrap\.arona-ai \.avatar-clip \{[^}]*#46586a/);
  assert.match(css, /#lobby-players li\.is-ready \.avatar-wrap\.arona-ai \{[^}]*#7ec8f7[^}]*#22c55e/);
});

// ---------- Kaito dihapus dari tamu (Sensei, 2026-11-08) ----------
// Laporan Sensei (screenshot HP): picker tamu menampilkan Kaito
// ("Kaito · Standar · 1.999 Coin · Dimiliki") — harusnya tidak ada.
// Akar: ownedAvatarIds() memaksa m1 ke daftar owned SEMUA orang
// (default ['m1'] + unshift paksa), padahal perbaikan Mira/Raka
// (9fa65b3) hanya mengubah default getAvatarId(). Fix: tamu tidak
// lagi memiliki m1; akun login TIDAK diubah.
test('guest avatars: Kaito (m1) dihapus dari owned TAMU, login tidak berubah', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function ownedAvatarIds'), src.indexOf('function ownedFrameIds'));
  // Jalur tamu: default [] (bukan ['m1']) + buang 'm1' yang tersimpan.
  assert.match(fn, /readIdList\(OWNED_AVATARS_KEY, \[\]\)/, 'default daftar owned tamu harus kosong');
  assert.match(fn, /\.filter\(\(x\) => x !== 'm1'\)/, 'daftar owned tamu harus membuang m1 yang tersimpan');
  // m1 hanya dipaksa masuk SEKALI, dan itu di cabang login (bukan tamu).
  const unshifts = fn.match(/ids\.unshift\('m1'\)/g) || [];
  assert.equal(unshifts.length, 1, 'm1 hanya dipaksa masuk sekali (cabang login)');
  const loginIdx = fn.indexOf('S.loggedIn && S.account');
  const unshiftIdx = fn.indexOf("ids.unshift('m1')");
  const elseIdx = fn.indexOf('} else {');
  assert.ok(loginIdx !== -1 && unshiftIdx !== -1 && elseIdx !== -1, 'cabang login/tamu harus ada');
  assert.ok(loginIdx < unshiftIdx && unshiftIdx < elseIdx, 'unshift m1 harus di cabang login, bukan tamu');
  // Hewan + Mira/Raka tetap selalu dimiliki tamu.
  assert.match(fn, /for \(const a of animalAvatarIds\(\)\) if \(!ids\.includes\(a\)\) ids\.push\(a\);/);
  assert.match(fn, /for \(const a of GUEST_AVATAR_IDS\) if \(!ids\.includes\(a\)\) ids\.push\(a\);/);
});

test('guest avatars: picker menampilkan owned saja — tanpa m1, Kaito hilang dari picker tamu', () => {
  const src = read('public/app.js');
  const picker = src.slice(src.indexOf('function renderAvatarPicker()'), src.indexOf('function renderAvatarSection'));
  assert.match(picker, /const owned = ownedAvatarIds\(\);/, 'picker harus memakai daftar owned');
  assert.match(picker, /renderAvatarSection\(box, owned\.filter\(\(id\) => !\(avatarMeta\(id\) \|\| \{\}\)\.emoji\), '🎨 Anime', cur\);/,
    'seksi Anime dirender dari daftar owned (tanpa m1 => tanpa Kaito)');
});

test('guest avatars: tamu yang avatar tersimpannya m1 jatuh ke g1/g2', () => {
  const src = read('public/app.js');
  const fn = src.slice(src.indexOf('function getAvatarId()'), src.indexOf('function getFrameId()'));
  assert.match(fn, /if \(typeof id === 'string' && ownedAvatarIds\(\)\.includes\(id\)\) return id;/,
    'avatar tersimpan hanya dipakai bila masih di owned');
  assert.match(fn, /setAvatarId\(guestDefaultPick\)/,
    'bila tidak di owned (m1 untuk tamu), jatuh ke Mira/Raka lalu disimpan');
});

test('guest avatars: akun login TIDAK berubah — m1 tetap starter gratis server', () => {
  const serverSrc = read('game/accounts.js');
  assert.match(serverSrc, /const STARTER_AVATAR_ID = 'm1';/, 'server tetap anggap m1 starter');
  const acc = accounts.newAccount('uid-login-1', 'Login');
  // Clamp server tetap mengizinkan m1 untuk akun (starter gratis).
  assert.equal(accounts.clampOwnedCosmetics(acc, 'm1', null).avatar, 'm1');
  // Kaito tetap item toko 1999 (bukan gratisan).
  assert.equal(itemPrice('avatar', 'm1'), 1999);
});
