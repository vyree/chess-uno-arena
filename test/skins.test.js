'use strict';
// Fase 6: name colors + titles (allowlist, level/achievement-gated)
// + dark mode toggle + victory confetti (client, static checks).
// Anything other players see is an allowlist id validated
// server-side — never free text, never a client-sent hex/class.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const accounts = require('../game/accounts.js');
const skins = require('../game/skins.js');
const { createRtdb } = require('../game/rtdb.js');
const { validateMessage } = require('../game/validate.js');

const ROOT = path.join(__dirname, '..');
const readClient = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function seededAccount(rtdb, uid, patch) {
  const account = accounts.newAccount(uid, uid);
  Object.assign(account, patch || {});
  account.level = accounts.levelForXp(account.xp);
  return rtdb.write(accounts.accountPath(uid), account).then(() => account);
}
async function readAccount(rtdb, uid) {
  return accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(uid)));
}

// ---------- allowlists ----------

test('allowlist: 6 warna nama + 6 gelar, id unik', () => {
  assert.equal(skins.NAME_COLORS.length, 6);
  assert.equal(skins.TITLES.length, 6);
  assert.equal(new Set(skins.NAME_COLORS.map((c) => c.id)).size, 6);
  assert.equal(new Set(skins.TITLES.map((t) => t.id)).size, 6);
  assert.ok(skins.validNameColorId('merah'));
  assert.ok(!skins.validNameColorId('pink-neon'));
  assert.ok(!skins.validNameColorId('#ff0000')); // hex bebas ditolak
  assert.ok(!skins.validNameColorId('MERAH')); // case-sensitive
  assert.ok(skins.validTitleId('juara'));
  assert.ok(!skins.validTitleId('Raja')); // teks bebas ditolak
  assert.ok(!skins.validTitleId('<script>alert(1)</script>'));
});

// ---------- level gates (warna) ----------

test('nameColorUnlocked: default/merah/biru level 1; hijau/ungu level 3; emas level 5', () => {
  assert.ok(skins.nameColorUnlocked(1, 'default'));
  assert.ok(skins.nameColorUnlocked(1, 'merah'));
  assert.ok(skins.nameColorUnlocked(1, 'biru'));
  assert.ok(!skins.nameColorUnlocked(1, 'hijau'));
  assert.ok(!skins.nameColorUnlocked(2, 'ungu'));
  assert.ok(skins.nameColorUnlocked(3, 'hijau'));
  assert.ok(skins.nameColorUnlocked(3, 'ungu'));
  assert.ok(!skins.nameColorUnlocked(3, 'emas'));
  assert.ok(!skins.nameColorUnlocked(4, 'emas'));
  assert.ok(skins.nameColorUnlocked(5, 'emas'));
  assert.ok(!skins.nameColorUnlocked(99, 'tidak-ada'));
});

// ---------- achievement / level gates (gelar) ----------

test('titleUnlocked: pemula selalu; juara butuh first-win; legenda butuh level 5; rajin butuh streak-7', () => {
  const base = { level: 1, achievements: {} };
  assert.ok(skins.titleUnlocked(base, 'pemula'));
  assert.ok(!skins.titleUnlocked(base, 'juara'));
  assert.ok(!skins.titleUnlocked(base, 'legenda'));
  assert.ok(!skins.titleUnlocked(base, 'rajin'));
  assert.ok(skins.titleUnlocked({ level: 1, achievements: { 'first-win': true } }, 'juara'));
  assert.ok(skins.titleUnlocked({ level: 5, achievements: {} }, 'legenda'));
  assert.ok(!skins.titleUnlocked({ level: 4, achievements: {} }, 'legenda'));
  assert.ok(skins.titleUnlocked({ level: 1, achievements: { 'streak-7': true } }, 'rajin'));
  assert.ok(skins.titleUnlocked({ level: 1, achievements: { 'games-10': true } }, 'veteran'));
  assert.ok(skins.titleUnlocked({ level: 1, achievements: { 'first-buy': true } }, 'sultan'));
  assert.ok(!skins.titleUnlocked(base, 'tidak-ada'));
  assert.ok(!skins.titleUnlocked(null, 'pemula'));
});

// ---------- applySkins (murni) ----------

test('applySkins: warna terkunci ditolak; gelar belum diraih ditolak; yang valid diterapkan', () => {
  const a = accounts.newAccount('u1', 'Noir');
  a.level = 1;
  let r = skins.applySkins(a, 'emas', undefined);
  assert.equal(r.ok, false);
  assert.match(r.error, /belum terbuka/);
  assert.equal(a.profile.nameColor, 'default');
  r = skins.applySkins(a, undefined, 'juara');
  assert.equal(r.ok, false);
  assert.equal(a.profile.title, null);
  r = skins.applySkins(a, 'merah', 'pemula');
  assert.equal(r.ok, true);
  assert.equal(a.profile.nameColor, 'merah');
  assert.equal(a.profile.title, 'pemula');
  // Gelar bisa dilepas (null) tanpa error.
  r = skins.applySkins(a, undefined, null);
  assert.equal(r.ok, true);
  assert.equal(a.profile.title, null);
  // Id tak dikenal ditolak (bukan dibersihkan diam-diam).
  r = skins.applySkins(a, '"><img src=x onerror=alert(1)>', undefined);
  assert.equal(r.ok, false);
  assert.equal(a.profile.nameColor, 'merah');
});

// ---------- sanitizeAccount: nilai tersimpan yang rusak dibersihkan ----------

test('sanitizeAccount: warna/gelar palsu atau terkunci jatuh ke default/null', () => {
  const raw = accounts.newAccount('u1', 'Noir');
  raw.profile.nameColor = 'pink-neon';
  raw.profile.title = 'Raja';
  const clean = accounts.sanitizeAccount(raw);
  assert.equal(clean.profile.nameColor, 'default');
  assert.equal(clean.profile.title, null);

  const locked = accounts.newAccount('u2', 'Noir');
  locked.xp = 0; // level 1
  locked.profile.nameColor = 'emas'; // butuh level 5
  locked.profile.title = 'juara'; // butuh first-win
  const clean2 = accounts.sanitizeAccount(locked);
  assert.equal(clean2.profile.nameColor, 'default');
  assert.equal(clean2.profile.title, null);

  const open = accounts.newAccount('u3', 'Noir');
  open.xp = 2000; // level 5
  open.achievements = { 'first-win': true };
  open.profile.nameColor = 'emas';
  open.profile.title = 'juara';
  const clean3 = accounts.sanitizeAccount(open);
  assert.equal(clean3.profile.nameColor, 'emas');
  assert.equal(clean3.profile.title, 'juara');
});

test('publicAccount: mengekspos nameColor + title (id allowlist saja)', () => {
  const a = accounts.newAccount('u1', 'Noir');
  a.profile.nameColor = 'biru';
  a.profile.title = 'pemula';
  const pub = accounts.publicAccount(a);
  assert.equal(pub.nameColor, 'biru');
  assert.equal(pub.title, 'pemula');
  const fresh = accounts.publicAccount(accounts.newAccount('u2', 'Noir'));
  assert.equal(fresh.nameColor, 'default');
  assert.equal(fresh.title, null);
});

// ---------- setSkins (persistensi, stub RTDB) ----------

test('setSkins: menyimpan warna+gelar yang terbuka; menolak yang terkunci tanpa menulis', async () => {
  const rtdb = createRtdb({});
  await seededAccount(rtdb, 'u1', { xp: 1000 }); // level 3
  let r = await skins.setSkins(rtdb, 'u1', 'hijau', 'pemula');
  assert.equal(r.ok, true);
  assert.equal(r.account.nameColor, 'hijau');
  assert.equal(r.account.title, 'pemula');
  let stored = await readAccount(rtdb, 'u1');
  assert.equal(stored.profile.nameColor, 'hijau');
  assert.equal(stored.profile.title, 'pemula');

  r = await skins.setSkins(rtdb, 'u1', 'emas', undefined); // butuh level 5
  assert.equal(r.ok, false);
  stored = await readAccount(rtdb, 'u1');
  assert.equal(stored.profile.nameColor, 'hijau'); // tidak berubah

  r = await skins.setSkins(rtdb, 'u1', undefined, 'juara'); // belum diraih
  assert.equal(r.ok, false);
  stored = await readAccount(rtdb, 'u1');
  assert.equal(stored.profile.title, 'pemula'); // tidak berubah
});

test('setSkins: akun tidak ada ditolak; uid tidak valid ditolak', async () => {
  const rtdb = createRtdb({});
  const r = await skins.setSkins(rtdb, 'tidak-ada', 'merah', null);
  assert.equal(r.ok, false);
  const bad = await skins.setSkins(rtdb, 'uid/dengan/slash', 'merah', null);
  assert.equal(bad.ok, false);
});

// ---------- validator WS ----------

test('validateMessage set_skins: id dikenal lolos; id bebas/hex ditolak; field ekstra dibuang', () => {
  let m = validateMessage(JSON.stringify({ type: 'set_skins', data: { nameColor: 'biru', title: 'pemula' } }));
  assert.equal(m.ok, true);
  assert.deepEqual(m.data, { nameColor: 'biru', title: 'pemula' });
  m = validateMessage(JSON.stringify({ type: 'set_skins', data: { nameColor: '#ff0000' } }));
  assert.equal(m.ok, false);
  m = validateMessage(JSON.stringify({ type: 'set_skins', data: { title: 'Raja Segala Raja' } }));
  assert.equal(m.ok, false);
  m = validateMessage(JSON.stringify({ type: 'set_skins', data: { nameColor: 'merah', hex: '#ff0000', css: 'color:red' } }));
  assert.equal(m.ok, true);
  assert.deepEqual(m.data, { nameColor: 'merah' }); // hex/css dibuang
  m = validateMessage(JSON.stringify({ type: 'set_skins', data: { title: null } }));
  assert.equal(m.ok, true);
  assert.deepEqual(m.data, { title: null });
  m = validateMessage(JSON.stringify({ type: 'set_skins', data: {} }));
  assert.equal(m.ok, true); // tidak ada perubahan = valid (no-op)
});

// ---------- klien (cek statis: dark mode, confetti, skin lokal) ----------

test('klien: dark mode ada (variabel body.dark + toggle Settings)', () => {
  const css = readClient('public/theme.css');
  assert.ok(css.includes('body.dark'), 'theme.css harus punya blok body.dark');
  assert.ok(css.includes('--paper: #1b1b22'), 'dark mode harus membalik kertas');
  assert.ok(css.includes('--ink: #f0ede6'), 'dark mode harus membalik tinta');
  assert.ok(css.includes('--card: #24242f'), 'dark mode harus membalik kartu/panel');
  const html = readClient('public/index.html');
  assert.ok(html.includes('id="set-dark"'), 'Settings harus punya toggle mode gelap');
  const app = readClient('public/app.js');
  assert.ok(app.includes("localStorage.getItem(DARK_KEY)"), 'preferensi dark mode di localStorage');
  assert.ok(app.includes("document.body.classList.toggle('dark'"), 'toggle harus pasang class dark');
});

test('klien: confetti hanya saat menang (didIWin: winner/rank-1 + bukan penonton)', () => {
  const css = readClient('public/theme.css');
  assert.ok(css.includes('@keyframes confetti-fall'), 'harus ada animasi confetti');
  assert.ok(css.includes('.confetti-layer'), 'harus ada layer confetti');
  const app = readClient('public/app.js');
  assert.ok(app.includes('function didIWin(m)'), 'harus ada penentu menang');
  assert.ok(app.includes('if (S.ngintip) return false'), 'penonton tidak dapat confetti');
  assert.ok(app.includes('m.winnerNickname === S.nickname'), 'menang = winnerNickname cocok');
  assert.ok(app.includes('showConfettiIfWon(m)'), 'confetti dipanggil dari onGameOver');
  assert.ok(app.includes("gfxMode() === 'low'"), 'low-gfx mematikan confetti');
});

test('klien: warna nama + gelar dirender dari manifest lokal (bukan teks server mentah)', () => {
  const app = readClient('public/app.js');
  assert.ok(app.includes('NAME_COLORS.some((c) => c.id === p.nameColor)'), 'warna hanya dari allowlist');
  assert.ok(app.includes('titleMeta(p.title)'), 'gelar hanya dari manifest lokal');
  assert.ok(app.includes("send('set_skins'"), 'picker kirim set_skins');
  const html = readClient('public/index.html');
  assert.ok(html.includes('id="name-color-row"'), 'Me harus punya baris warna nama');
  assert.ok(html.includes('id="title-row"'), 'Me harus punya baris gelar');
  assert.ok(html.includes('id="skin-guest-note"'), 'tamu harus lihat ajakan login');
});

test('klien: skin lokal UNO/Ludo ada (3 punggung + 3 aksen, localStorage saja)', () => {
  assert.equal(skins.UNO_BACKS.length, 3);
  assert.equal(skins.LUDO_ACCENTS.length, 3);
  const css = readClient('public/theme.css');
  assert.ok(css.includes('.uno-back-bintang'), 'harus ada punggung bintang');
  assert.ok(css.includes('.uno-back-pelangi'), 'harus ada punggung pelangi');
  assert.ok(css.includes('.ludo-accent-pink'), 'harus ada aksen pink');
  assert.ok(css.includes('.ludo-accent-laut'), 'harus ada aksen laut');
  const app = readClient('public/app.js');
  assert.ok(app.includes('storedSkin(UNO_BACK_KEY, UNO_BACKS)'), 'punggung UNO dibaca dari localStorage');
  assert.ok(app.includes('storedSkin(LUDO_ACCENT_KEY, LUDO_ACCENTS)'), 'aksen Ludo dibaca dari localStorage');
  const html = readClient('public/index.html');
  assert.ok(html.includes('id="set-uno-back"'), 'Settings harus punya pilih punggung UNO');
  assert.ok(html.includes('id="set-ludo-accent"'), 'Settings harus punya pilih aksen Ludo');
});
