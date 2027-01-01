'use strict';
// Fase 1: account model (plan §2) + ekonomi COIN (Sensei, 7 Nov 12:40).
// Currency is COIN everywhere; Score stays a separate local/game
// concept and is never mixed with coins. A new account is never
// seeded from client data (Sensei, 2026-11-08).
const test = require('node:test');
const assert = require('node:assert/strict');
const accounts = require('../game/accounts.js');
const { starterAnimalAvatar, ANIMAL_AVATAR_IDS, isAnimalAvatar, GUEST_AVATAR_IDS } = require('../game/cosmetics');
const { createRtdb } = require('../game/rtdb.js');
const { validateMessage } = require('../game/validate.js');

test('newAccount: default sesuai model plan §2 (coins, bukan points)', () => {
  const a = accounts.newAccount('uid-1', 'Noir', new Date('2026-11-07T05:00:00Z'));
  assert.equal(a.coins, 0);
  assert.equal('points' in a, false);
  assert.equal(a.xp, 0);
  assert.equal(a.level, 1);
  assert.deepEqual(a.owned, { avatars: {}, frames: {}, cards: {} });
  assert.deepEqual(a.stats, { played: 0, won: 0, lost: 0, drawn: 0 });
  assert.deepEqual(a.achievements, {});
  assert.equal(a.profile.nickname, 'Noir');
  assert.equal(a.missions.date, '2026-11-07'); // 05:00 UTC = 12:00 WIB
  assert.equal(a.missions.list.length, 3);
  assert.equal(a.daily.streak, 0);
  assert.equal(a.daily.lastClaimDate, null);
});

test('levelForXp: floor(totalXP / 500) + 1', () => {
  assert.equal(accounts.levelForXp(0), 1);
  assert.equal(accounts.levelForXp(499), 1);
  assert.equal(accounts.levelForXp(500), 2);
  assert.equal(accounts.levelForXp(999), 2);
  assert.equal(accounts.levelForXp(1000), 3);
  assert.equal(accounts.levelForXp(-5), 1);
});

test('todayWIB: tanggal kalender WIB (UTC+7)', () => {
  assert.equal(accounts.todayWIB(new Date('2026-11-06T17:00:00Z')), '2026-11-07');
  assert.equal(accounts.todayWIB(new Date('2026-11-06T16:59:00Z')), '2026-11-06');
});

test('ekonomi COIN: hadiah posisi game (Fase 2)', () => {
  assert.equal(accounts.gameCoinsForPosition(1), 200);
  assert.equal(accounts.gameCoinsForPosition(2), 150);
  assert.equal(accounts.gameCoinsForPosition(3), 100);
  assert.equal(accounts.gameCoinsForPosition(4), 50);
  assert.equal(accounts.gameCoinsForPosition(8), 50);
  assert.equal(accounts.gameCoinsForPosition(0), 0);
  assert.equal(accounts.gameCoinsForPosition('1'), 0);
});

test('ekonomi COIN: login harian ikut hari WIB (Fase 3)', () => {
  // 2026-11-07 = Sabtu, 2026-11-08 = Minggu, 2026-11-09 = Senin.
  assert.equal(accounts.dailyCoinsFor('2026-11-07'), 350);
  assert.equal(accounts.dailyCoinsFor('2026-11-08'), 350);
  assert.equal(accounts.dailyCoinsFor('2026-11-09'), 200);
  assert.equal(accounts.dailyCoinsFor('2026-11-13'), 200); // Jumat
  assert.equal(accounts.dailyCoinsFor('bukan-tanggal'), 0);
  assert.equal(accounts.MISSION_COIN_REWARD, 100);
  assert.equal(accounts.MISSION_ALL_CLEAR_BONUS, 200);
  assert.equal(accounts.LEVEL_UP_COIN_REWARD, 200);
  assert.equal(accounts.SPIN_COIN_MIN, 20);
  assert.equal(accounts.SPIN_COIN_MAX, 200);
});

test('sanitizeAccount: rusak -> default aman; saldo legacy stats.points -> coins', () => {
  assert.equal(accounts.sanitizeAccount(null), null);
  assert.equal(accounts.sanitizeAccount('rusak'), null);
  const a = accounts.sanitizeAccount({
    profile: { nickname: '  Noir  ', avatar: 'tidak-ada', frame: 'free-1' },
    coins: -50,
    stats: { played: 3, points: 777 },
    xp: 1200,
  });
  assert.equal(a.coins, 777); // stats.points lama pindah ke coins
  assert.equal(a.profile.nickname, 'Noir');
  assert.equal(a.profile.avatar, null);
  assert.equal(a.profile.frame, 'free-1');
  assert.equal(a.level, 3); // 1200 XP -> level 3
  assert.deepEqual(a.stats, { played: 3, won: 0, lost: 0, drawn: 0 });
  const b = accounts.sanitizeAccount({ coins: 40, stats: { points: 999 } });
  assert.equal(b.coins, 40); // coins menang atas legacy
});

test('loadOrCreate (stub RTDB): buat sekali bersih, muat lagi utuh, data klien diabaikan', async () => {
  const rtdb = createRtdb({});
  assert.equal(rtdb.mode, 'stub');
  // Sensei 2026-11-08: a new account is NEVER seeded from client
  // data — it is built only from newAccount (+ free frames).
  const created = await accounts.loadOrCreate(rtdb, 'uid-9', 'Noir');
  assert.equal(created.profile.nickname, 'Noir');
  assert.equal(created.coins, 0);
  assert.equal(created.profile.avatar, starterAnimalAvatar('uid-9'));
  assert.equal(created.profile.frame, null);
  assert.equal(created.profile.bio, null);
  assert.equal(created.profile.unoBack, 'klasik');
  assert.equal(created.profile.ludoAccent, 'klasik');
  assert.deepEqual(created.owned.avatars, {});
  assert.equal(created.owned.frames['free-1'], true);
  assert.equal(created.owned.frames['free-2'], true);
  // Second load: same data back, nothing from the client applied.
  const again = await accounts.loadOrCreate(rtdb, 'uid-9', 'NamaLain');
  assert.equal(again.profile.nickname, 'Noir'); // stored nickname wins
  assert.deepEqual(again.owned.avatars, {});
  // Concurrent first-logins create the account exactly once.
  const rtdb2 = createRtdb({});
  const [c1, c2] = await Promise.all([
    accounts.loadOrCreate(rtdb2, 'uid-10', 'A'),
    accounts.loadOrCreate(rtdb2, 'uid-10', 'A'),
  ]);
  assert.equal(c1.profile.nickname, 'A');
  assert.equal(c2.profile.nickname, 'A');
  const stored = await rtdb2.read('users/uid-10');
  assert.deepEqual(stored.owned.avatars, {});
  await assert.rejects(() => accounts.loadOrCreate(rtdb, 'uid/buruk', 'Noir'), /uid tidak valid/);
});

test('publicAccount: hanya data pemilik; kini memuat nickname + bio + skin + stempel (Tahap A)', () => {
  const a = accounts.newAccount('uid-1', 'Noir');
  a.coins = 250;
  a.xp = 600;
  a.level = 2;
  a.profile.bio = 'Penyair malam';
  a.profile.unoBack = 'pelangi';
  a.profile.ludoAccent = 'pink';
  a.profile.updatedAt = 12345;
  a.profile.lastNicknameChangeAt = 12340;
  const pub = accounts.publicAccount(a);
  assert.equal(pub.coins, 250);
  assert.equal(pub.level, 2);
  assert.equal('points' in pub, false);
  assert.equal('email' in pub, false);
  assert.equal(pub.nickname, 'Noir');
  assert.equal(pub.bio, 'Penyair malam');
  assert.equal(pub.unoBack, 'pelangi');
  assert.equal(pub.ludoAccent, 'pink');
  assert.equal(pub.updatedAt, 12345);
  assert.deepEqual(pub.cooldowns, {
    nickname: 12340, avatar: null, frame: null, card: null, bio: null, unoBack: null, ludoAccent: null,
  });
  assert.equal(accounts.publicAccount(null), null);
});

test('publicAccount: field baru default aman untuk akun lama (tanpa bio/skin/stempel)', () => {
  const a = accounts.newAccount('uid-1', 'Noir');
  delete a.profile.bio;
  delete a.profile.unoBack;
  delete a.profile.ludoAccent;
  delete a.profile.updatedAt;
  delete a.profile.lastNicknameChangeAt;
  delete a.profile.lastAvatarChangeAt;
  delete a.profile.lastFrameChangeAt;
  delete a.profile.lastBioChangeAt;
  delete a.profile.lastUnoBackChangeAt;
  delete a.profile.lastLudoAccentChangeAt;
  const pub = accounts.publicAccount(a);
  assert.equal(pub.bio, null);
  assert.equal(pub.unoBack, 'klasik');
  assert.equal(pub.ludoAccent, 'klasik');
  assert.equal(pub.updatedAt, 0);
  assert.deepEqual(pub.cooldowns, {
    nickname: null, avatar: null, frame: null, card: null, bio: null, unoBack: null, ludoAccent: null,
  });
});

test('hello validator: field migrasi klien dibuang (Sensei 2026-11-08)', () => {
  const ok = validateMessage(JSON.stringify({
    type: 'hello',
    data: {
      nickname: 'Noir',
      migration: { avatars: ['m1', 'palsu'], frames: ['free-1'], avatar: 'm1', frame: 'x' },
    },
  }));
  assert.equal(ok.ok, true);
  assert.equal(ok.data.migration, undefined, 'validator membuang field migrasi');
  // Even a malformed migration payload is ignored, not rejected —
  // an old client must keep working.
  const bad = validateMessage(JSON.stringify({
    type: 'hello',
    data: { nickname: 'Noir', migration: { avatars: 'bukan-array' } },
  }));
  assert.equal(bad.ok, true);
  assert.equal(bad.data.migration, undefined);
});

// ---------- starter avatar akun baru v41 (Sensei, 7 Nov 16:09) ----------
// Akun baru TIDAK lagi default Kaito (m1 — avatar Sensei), melainkan
// avatar default tamu (Mira g1 / Raka g2) acak deterministik dari uid
// (stabil di semua perangkat). Sejak 2026-11-08, bukan hewan lagi.

test('starterAnimalAvatar: deterministik per uid, menyebar g1/g2, bukan m1', () => {
  for (const uid of ['uid-1', 'uid-2', 'uid-3', 'firebase-uid-abc123']) {
    const a = starterAnimalAvatar(uid);
    assert.ok(GUEST_AVATAR_IDS.includes(a), uid + ' harus dapat avatar tamu: ' + a);
    assert.notEqual(a, 'm1');
    assert.equal(starterAnimalAvatar(uid), a, 'uid yang sama selalu avatar yang sama');
  }
  const seen = new Set(Array.from({ length: 20 }, (_, i) => starterAnimalAvatar('uid-sebar-' + i)));
  assert.ok(seen.size >= 2, 'avatar tamu harus menyebar, bukan satu saja: ' + [...seen].join(','));
  assert.equal(starterAnimalAvatar(''), null);
  assert.equal(starterAnimalAvatar(null), null);
  assert.equal(starterAnimalAvatar(123), null);
});

test('newAccount: avatar awal tamu (bukan m1); Kaito tetap gratis/valid', () => {
  const a = accounts.newAccount('uid-baru-1', 'Noir');
  assert.ok(isAnimalAvatar(a.profile.avatar), 'akun baru default avatar tamu: ' + a.profile.avatar);
  assert.notEqual(a.profile.avatar, 'm1');
  assert.equal(a.profile.avatar, starterAnimalAvatar('uid-baru-1'));
  // Kaito tetap diizinkan clamp (gratis untuk semua) — hanya bukan default.
  assert.equal(accounts.clampOwnedCosmetics(a, 'm1', null).avatar, 'm1');
  assert.equal(accounts.clampOwnedCosmetics(a, a.profile.avatar, null).avatar, a.profile.avatar);
});

test('loadOrCreate: akun baru dapat avatar tamu (bukan m1); akun lama utuh', async () => {
  const rtdb = createRtdb({});
  const created = await accounts.loadOrCreate(rtdb, 'uid-baru-2', 'Noir');
  assert.ok(isAnimalAvatar(created.profile.avatar), 'akun baru: ' + created.profile.avatar);
  assert.notEqual(created.profile.avatar, 'm1');
  assert.deepEqual(created.owned.avatars, {}, 'tidak ada avatar di-seed dari klien');
  // Kaito tetap bisa dipakai semua orang (clamp) walau belum dibeli.
  assert.equal(accounts.clampOwnedCosmetics(created, 'm1', null).avatar, 'm1');
  // Muat lagi: avatar tamu bertahan.
  const again = await accounts.loadOrCreate(rtdb, 'uid-baru-2', 'Noir');
  assert.equal(again.profile.avatar, created.profile.avatar);
  // Akun lama yang avatarnya m1 TIDAK berubah.
  const old = accounts.newAccount('uid-lama-1', 'Lama');
  old.profile.avatar = 'm1';
  await rtdb.write('users/uid-lama-1', old);
  const loaded = await accounts.loadOrCreate(rtdb, 'uid-lama-1', 'Lama');
  assert.equal(loaded.profile.avatar, 'm1', 'akun lama tetap Kaito');
});

// ---------- setProfile (profile sync, Tahap A) ----------
// Unit tests for the server-side profile writer: validation, one
// PATCH, updatedAt/per-field cooldown stamps, 1-hour cooldown per field.
// Each test uses a fresh uid so the cooldown never leaks across tests.

async function seededProfileAccount(rtdb, uid) {
  const a = accounts.newAccount(uid, 'Noir');
  a.owned.frames['free-1'] = true;
  await rtdb.write(accounts.accountPath(uid), a);
  return a;
}

async function readProfile(rtdb, uid) {
  const a = accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(uid)));
  return a.profile;
}

test('setProfile: simpan avatar + nickname + bio + skin + aksen; updatedAt + stempel per-field naik', async () => {
  const rtdb = createRtdb({});
  await seededProfileAccount(rtdb, 'uid-prof-1');
  const before = await readProfile(rtdb, 'uid-prof-1');
  assert.equal(before.lastAvatarChangeAt, null, 'perubahan pertama: belum ada stempel');
  const r = await accounts.setProfile(rtdb, 'uid-prof-1', {
    avatar: 'm1', nickname: 'Baru', bio: 'Halo dunia', unoBack: 'pelangi', ludoAccent: 'pink',
  }, false);
  assert.equal(r.ok, true);
  assert.equal(r.account.nickname, 'Baru');
  assert.equal(r.account.avatar, 'm1');
  assert.equal(r.account.bio, 'Halo dunia');
  assert.equal(r.account.unoBack, 'pelangi');
  assert.equal(r.account.ludoAccent, 'pink');
  assert.ok(r.account.updatedAt > 0);
  assert.ok(r.account.cooldowns.avatar > 0 && r.account.cooldowns.nickname > 0
    && r.account.cooldowns.bio > 0 && r.account.cooldowns.unoBack > 0 && r.account.cooldowns.ludoAccent > 0);
  assert.equal(r.account.cooldowns.frame, null, 'field yang tidak diubah tidak ikut di-stempel');
  assert.ok(r.account.updatedAt >= before.updatedAt);
  const stored = await readProfile(rtdb, 'uid-prof-1');
  assert.equal(stored.nickname, 'Baru');
  assert.equal(stored.avatar, 'm1');
  assert.equal(stored.bio, 'Halo dunia');
  assert.equal(stored.lastAvatarChangeAt, r.account.cooldowns.avatar);
});

test('setProfile: frame dimiliki tersimpan; frame kosong/null melepas bingkai', async () => {
  const rtdb = createRtdb({});
  await seededProfileAccount(rtdb, 'uid-prof-2');
  const r1 = await accounts.setProfile(rtdb, 'uid-prof-2', { frame: 'free-1' }, false);
  assert.equal(r1.ok, true);
  assert.equal(r1.account.frame, 'free-1');
  // Second write needs the FRAME cooldown aged away (see the cooldown test).
  const stored = await rtdb.read(accounts.accountPath('uid-prof-2'));
  stored.profile.lastFrameChangeAt = Date.now() - accounts.cooldownMsFor('frame') - 1000;
  await rtdb.write(accounts.accountPath('uid-prof-2'), stored);
  const r2 = await accounts.setProfile(rtdb, 'uid-prof-2', { frame: '' }, false);
  assert.equal(r2.ok, true);
  assert.equal(r2.account.frame, null);
  assert.equal((await readProfile(rtdb, 'uid-prof-2')).frame, null);
});

test('setProfile: tanpa field / field tak dikenal -> ditolak, akun utuh', async () => {
  const rtdb = createRtdb({});
  await seededProfileAccount(rtdb, 'uid-prof-3');
  for (const fields of [{}, { harga: 999 }, null, 'teks']) {
    const r = await accounts.setProfile(rtdb, 'uid-prof-3', fields, false);
    assert.equal(r.ok, false, JSON.stringify(fields) + ' harus ditolak');
  }
  const stored = await readProfile(rtdb, 'uid-prof-3');
  assert.equal(stored.nickname, 'Noir');
  assert.equal(stored.lastNicknameChangeAt, null, 'penolakan tidak menulis stempel');
  assert.equal(stored.lastAvatarChangeAt, null);
});

test('setProfile: avatar belum rilis yang DIMILIKI bisa dipakai; yang tidak dimiliki tetap ditolak (Sensei 2026-11-08)', async () => {
  const rtdb = createRtdb({});
  const a = accounts.newAccount('uid-prof-d1', 'Noir');
  a.owned.avatars.m7 = true; // premium belum rilis, dihadiahkan
  await rtdb.write(accounts.accountPath('uid-prof-d1'), a);
  // Dimiliki -> boleh dipakai meski belum available di toko.
  const r1 = await accounts.setProfile(rtdb, 'uid-prof-d1', { avatar: 'm7' }, false);
  assert.equal(r1.ok, true);
  assert.equal((await readProfile(rtdb, 'uid-prof-d1')).avatar, 'm7', 'avatar belum rilis yang dimiliki bertahan di sanitize');
  // Tidak dimiliki -> tetap ditolak (kepemilikan, bukan availability).
  // Akun berbeda: avatar yang sama baru saja diganti di akun pertama,
  // jadi cooldown per-field akan menutupi error kepemilikan.
  const b = accounts.newAccount('uid-prof-d2', 'Noir');
  await rtdb.write(accounts.accountPath('uid-prof-d2'), b);
  const r2 = await accounts.setProfile(rtdb, 'uid-prof-d2', { avatar: 'f13' }, false);
  assert.equal(r2.ok, false);
  assert.match(r2.error, /belum kamu miliki/);
  // Validator set_profile meloloskan id yang ada di katalog (kepemilikan
  // dicek di applyProfile, bukan di validator).
  assert.equal(validateMessage(JSON.stringify({ type: 'set_profile', data: { avatar: 'm7' } })).ok, true);
  assert.equal(validateMessage(JSON.stringify({ type: 'set_profile', data: { avatar: 'tidak-ada' } })).ok, false);
});

test('setProfile: avatar/frame tak dimiliki ditolak, nilai lama bertahan', async () => {
  const rtdb = createRtdb({});
  await seededProfileAccount(rtdb, 'uid-prof-4');
  // 'm2' is a real catalog avatar the account never bought; a frame
  // id outside the owned set is rejected the same way.
  const r1 = await accounts.setProfile(rtdb, 'uid-prof-4', { avatar: 'm2' }, false);
  assert.equal(r1.ok, false);
  assert.match(r1.error, /belum kamu miliki/);
  const r2 = await accounts.setProfile(rtdb, 'uid-prof-4', { frame: 'basic-1' }, false);
  assert.equal(r2.ok, false);
  const stored = await readProfile(rtdb, 'uid-prof-4');
  assert.notEqual(stored.avatar, 'm2');
  assert.equal(stored.frame, null);
  assert.equal(stored.lastAvatarChangeAt, null);
  assert.equal(stored.lastFrameChangeAt, null);
});

test('nickname baku (Sensei 2026-11-08): Google -> nama depan maks 8, spesial dibuang; fallback email/Tamu', () => {
  // Nama depan saja, dipotong 8 karakter.
  assert.equal(accounts.googleDisplayNickname('Noir Aldika', 'noir@gmail.com'), 'Noir');
  assert.equal(accounts.googleDisplayNickname('Alexander Agung', 'alex@gmail.com'), 'Alexande');
  // Karakter spesial dibuang sebelum dipotong.
  assert.equal(accounts.googleDisplayNickname('Noir!@#', 'noir@gmail.com'), 'Noir');
  assert.equal(accounts.googleDisplayNickname('!!!', 'noir.aldika@gmail.com'), 'noiraldi');
  // Tanpa nama -> prefix email; tanpa keduanya -> Tamu.
  assert.equal(accounts.googleDisplayNickname(null, 'budi.santoso@gmail.com'), 'budisant');
  assert.equal(accounts.googleDisplayNickname(null, null), 'Tamu');
  assert.equal(accounts.googleDisplayNickname('', ''), 'Tamu');
  // Nama depan = kata pertama saja (spasi memisahkan kata).
  assert.equal(accounts.googleDisplayNickname('A B', 'ab@gmail.com'), 'A');
});

test('nickname baku: sanitizer TIDAK me-rename akun lama yang panjang/berkarakter spesial', () => {
  const a = accounts.sanitizeAccount({
    profile: { nickname: 'Noir Aldika', avatar: 'm1' },
    coins: 0,
  });
  assert.equal(a.profile.nickname, 'Noir Aldika', 'akun lama 11 karakter tetap');
  const b = accounts.sanitizeAccount({
    profile: { nickname: 'Ocu_88!', avatar: 'm1' },
    coins: 0,
  });
  assert.equal(b.profile.nickname, 'Ocu_88!', 'akun lama berkarakter spesial tetap');
  // Hanya nilai kosong/bukan string yang fallback.
  const c = accounts.sanitizeAccount({ profile: { nickname: '   ' }, coins: 0 });
  assert.equal(c.profile.nickname, 'Tamu');
});

test('nickname baku: setProfile tolak >8 karakter + karakter spesial', async () => {
  const rtdb = createRtdb({});
  await seededProfileAccount(rtdb, 'uid-prof-nick');
  assert.equal((await accounts.setProfile(rtdb, 'uid-prof-nick', { nickname: 'Sembilann' }, false)).ok, false, '9 karakter ditolak');
  assert.match((await accounts.setProfile(rtdb, 'uid-prof-nick', { nickname: 'Noir!' }, false)).error, /huruf, angka, dan spasi/);
  const ok = await accounts.setProfile(rtdb, 'uid-prof-nick', { nickname: 'Noir 88' }, false);
  assert.equal(ok.ok, true, 'huruf + angka + spasi, 7 karakter lolos');
  assert.equal(ok.account.nickname, 'Noir 88');
});

test('setProfile: nickname "Arona" ditolak untuk manusia, diizinkan untuk AI; nickname/bio/skin tak valid ditolak', async () => {
  const rtdb = createRtdb({});
  await seededProfileAccount(rtdb, 'uid-prof-5');
  const r1 = await accounts.setProfile(rtdb, 'uid-prof-5', { nickname: 'Arona' }, false);
  assert.equal(r1.ok, false);
  assert.match(r1.error, /Arona/);
  const r2 = await accounts.setProfile(rtdb, 'uid-prof-5', { nickname: 'arona' }, false);
  assert.equal(r2.ok, false, 'case-insensitive');
  for (const bad of ['', '   ', 'a'.repeat(9), 'Noir!', 'A-B_C', 'Noir@x']) {
    const r = await accounts.setProfile(rtdb, 'uid-prof-5', { nickname: bad }, false);
    assert.equal(r.ok, false, JSON.stringify(bad) + ' harus ditolak');
  }
  // Plan §3.2: bio maks 140 karakter — enforced here on the decoded
  // length, exactly like the validator (see applyProfile).
  assert.equal((await accounts.setProfile(rtdb, 'uid-prof-5', { bio: 'x'.repeat(141) }, false)).ok, false);
  assert.equal((await accounts.setProfile(rtdb, 'uid-prof-5', { unoBack: 'emas' }, false)).ok, false);
  assert.equal((await accounts.setProfile(rtdb, 'uid-prof-5', { ludoAccent: 'neon' }, false)).ok, false);
  assert.equal((await accounts.setProfile(rtdb, 'uid-prof-5', { avatar: 'tidak-ada' }, false)).ok, false);
  // AI may wear the name (route only ever passes isAI for the agent).
  const r3 = await accounts.setProfile(rtdb, 'uid-prof-5', { nickname: 'Arona' }, true);
  assert.equal(r3.ok, true);
  assert.equal(r3.account.nickname, 'Arona');
});

test('setProfile: bio 140 karakter DENGAN & lolos (nilai ter-escape diukur setelah decode)', async () => {
  const rtdb = createRtdb({});
  // The route hands setProfile the validator-escaped bio: 100 '&'
  // + 40 'x' is 140 raw chars but 540 escaped — it must still pass,
  // because the 140-char limit is on the raw text (plan §3.2).
  await seededProfileAccount(rtdb, 'uid-prof-7');
  const raw140 = '&'.repeat(100) + 'x'.repeat(40);
  assert.equal(raw140.length, 140);
  const escaped140 = raw140.replace(/&/g, '&amp;');
  assert.ok(escaped140.length > 140);
  const ok = await accounts.setProfile(rtdb, 'uid-prof-7', { bio: escaped140 }, false);
  assert.equal(ok.ok, true, 'bio 140 karakter mentah harus lolos walau bentuk escape-nya >140');
  assert.equal(ok.account.bio, escaped140);
  // ...and 141 raw chars are refused even when escaped.
  await seededProfileAccount(rtdb, 'uid-prof-8');
  const raw141 = '&'.repeat(100) + 'x'.repeat(41);
  const denied = await accounts.setProfile(rtdb, 'uid-prof-8', { bio: raw141.replace(/&/g, '&amp;') }, false);
  assert.equal(denied.ok, false);
  assert.match(denied.error, /140 karakter/);
});

test('setProfile: cooldown 1 jam PER FIELD — field sama ditolak, field lain lolos, setelah 1 jam diizinkan, per akun', async () => {
  const rtdb = createRtdb({});
  await seededProfileAccount(rtdb, 'uid-prof-6');
  const first = await accounts.setProfile(rtdb, 'uid-prof-6', { nickname: 'Satu' }, false);
  assert.equal(first.ok, true, 'perubahan pertama (stempel null) diizinkan');
  const second = await accounts.setProfile(rtdb, 'uid-prof-6', { nickname: 'Dua' }, false);
  assert.equal(second.ok, false);
  assert.equal(second.error, 'cooldown');
  assert.equal(second.field, 'nickname', 'error membawa field yang terkunci');
  assert.ok(second.retryAfterMs > 0 && second.retryAfterMs <= accounts.PROFILE_COOLDOWN_MS);
  assert.equal((await readProfile(rtdb, 'uid-prof-6')).nickname, 'Satu');
  // A different field is NOT locked by the nickname change — this is
  // the whole point of the per-field cooldown (Sensei, 2026-11-08).
  const otherField = await accounts.setProfile(rtdb, 'uid-prof-6', { bio: 'dari B' }, false);
  assert.equal(otherField.ok, true, 'field lain tetap bisa diubah walau nickname cooldown');
  assert.equal(otherField.account.bio, 'dari B');
  // Same account, "second device": the nickname cooldown is per
  // account, not per socket — a different caller with the same uid
  // is refused too.
  const otherDevice = await accounts.setProfile(rtdb, 'uid-prof-6', { nickname: 'Dua' }, false);
  assert.equal(otherDevice.ok, false);
  assert.equal(otherDevice.error, 'cooldown');
  assert.equal(otherDevice.field, 'nickname');
  // Simulate 1 hour passing by ageing the NICKNAME stamp only, then retry.
  const stored = await rtdb.read(accounts.accountPath('uid-prof-6'));
  stored.profile.lastNicknameChangeAt = Date.now() - accounts.PROFILE_COOLDOWN_MS - 1000;
  await rtdb.write(accounts.accountPath('uid-prof-6'), stored);
  const third = await accounts.setProfile(rtdb, 'uid-prof-6', { nickname: 'Tiga' }, false);
  assert.equal(third.ok, true, 'setelah 1 jam diizinkan lagi');
  assert.equal(third.account.nickname, 'Tiga');
  // ...but the bio stamp is still fresh, so changing bio again is refused.
  const bioAgain = await accounts.setProfile(rtdb, 'uid-prof-6', { bio: 'lagi' }, false);
  assert.equal(bioAgain.ok, false, 'stempel bio yang belum berumur tetap mengunci bio');
  assert.equal(bioAgain.field, 'bio');
});

test('setProfile cooldown: nickname 1 jam, field lain 5 menit (Sensei 2026-11-10)', async () => {
  assert.equal(accounts.cooldownMsFor('nickname'), 3_600_000, 'nama tetap 1 jam');
  for (const f of ['avatar', 'frame', 'bio', 'unoBack', 'ludoAccent']) {
    assert.equal(accounts.cooldownMsFor(f), 300_000, `${f} jadi 5 menit`);
  }
  const rtdb = createRtdb({});
  await seededProfileAccount(rtdb, 'uid-prof-cd');
  // Avatar: retry langsung ditolak, tapi 6 menit kemudian bebas lagi.
  const a1 = await accounts.setProfile(rtdb, 'uid-prof-cd', { avatar: 'm1' }, false);
  assert.equal(a1.ok, true);
  const a2 = await accounts.setProfile(rtdb, 'uid-prof-cd', { avatar: 'm1' }, false);
  assert.equal(a2.ok, false);
  assert.equal(a2.error, 'cooldown');
  assert.ok(a2.retryAfterMs > 0 && a2.retryAfterMs <= 300_000, 'sisa avatar <= 5 menit');
  const stored = await rtdb.read(accounts.accountPath('uid-prof-cd'));
  stored.profile.lastAvatarChangeAt = Date.now() - 6 * 60 * 1000;
  await rtdb.write(accounts.accountPath('uid-prof-cd'), stored);
  const a3 = await accounts.setProfile(rtdb, 'uid-prof-cd', { avatar: 'm1' }, false);
  assert.equal(a3.ok, true, 'avatar bebas lagi setelah 5 menit');
  // Nickname: 6 menit kemudian MASIH terkunci, sisa ~54 menit.
  const n1 = await accounts.setProfile(rtdb, 'uid-prof-cd', { nickname: 'Baru' }, false);
  assert.equal(n1.ok, true);
  const stored2 = await rtdb.read(accounts.accountPath('uid-prof-cd'));
  stored2.profile.lastNicknameChangeAt = Date.now() - 6 * 60 * 1000;
  await rtdb.write(accounts.accountPath('uid-prof-cd'), stored2);
  const n2 = await accounts.setProfile(rtdb, 'uid-prof-cd', { nickname: 'Lagi' }, false);
  assert.equal(n2.ok, false);
  assert.equal(n2.error, 'cooldown');
  assert.equal(n2.field, 'nickname');
  assert.ok(n2.retryAfterMs > 50 * 60 * 1000 && n2.retryAfterMs <= 3_600_000, 'sisa nickname ~54 menit');
});

test('setProfile: ganti avatar tidak men-stempel nickname/bingkai — hanya field yang diubah', async () => {
  const rtdb = createRtdb({});
  await seededProfileAccount(rtdb, 'uid-prof-9');
  const r = await accounts.setProfile(rtdb, 'uid-prof-9', { avatar: 'm1' }, false);
  assert.equal(r.ok, true);
  assert.ok(r.account.cooldowns.avatar > 0);
  assert.equal(r.account.cooldowns.nickname, null);
  assert.equal(r.account.cooldowns.frame, null);
  const stored = await readProfile(rtdb, 'uid-prof-9');
  assert.ok(stored.lastAvatarChangeAt > 0);
  assert.equal(stored.lastNicknameChangeAt, null);
  assert.equal(stored.lastFrameChangeAt, null);
});

test('setProfile: akun tidak ada / uid tak valid ditolak', async () => {
  const rtdb = createRtdb({});
  const r = await accounts.setProfile(rtdb, 'uid-belum-ada', { nickname: 'X' }, false);
  assert.equal(r.ok, false);
  assert.match(r.error, /tidak ditemukan/);
  assert.equal((await accounts.setProfile(rtdb, 'uid/buruk', { nickname: 'X' }, false)).ok, false);
});

// ---------- akun baru BERSIH NOL (Sensei, 2026-11-08) ----------
// Seeding dari klien DIHAPUS: akun baru TIDAK PERNAH di-seed dari
// data klien — hanya newAccount (+ frame gratis). Akun lama juga
// tidak berubah oleh data klien.

test('loadOrCreate (Sensei 2026-11-08): akun baru bersih nol; akun lama tidak berubah oleh data klien', async () => {
  const rtdb = createRtdb({});
  const created = await accounts.loadOrCreate(rtdb, 'uid-bersih-1', 'Baru');
  assert.equal(created.profile.nickname, 'Baru');
  assert.equal(created.profile.avatar, starterAnimalAvatar('uid-bersih-1'));
  assert.equal(created.profile.frame, null);
  assert.equal(created.profile.bio, null);
  assert.equal(created.profile.unoBack, 'klasik');
  assert.equal(created.profile.ludoAccent, 'klasik');
  assert.deepEqual(created.owned.avatars, {});
  assert.equal(created.coins, 0);
  // An existing account keeps its stored profile on later logins.
  const old = accounts.newAccount('uid-bersih-2', 'Lama');
  old.profile.frame = 'free-1';
  old.profile.bio = 'Bio lama';
  await rtdb.write(accounts.accountPath('uid-bersih-2'), old);
  const loaded = await accounts.loadOrCreate(rtdb, 'uid-bersih-2', 'Lama');
  assert.equal(loaded.profile.frame, 'free-1');
  assert.equal(loaded.profile.bio, 'Bio lama');
  assert.equal(loaded.profile.avatar, starterAnimalAvatar('uid-bersih-2'));
});

test('sanitizeAccount (Tahap A): field profil baru bertahan; rusak -> default aman', () => {
  const a = accounts.sanitizeAccount({
    profile: { nickname: 'Noir', bio: 'Halo', unoBack: 'pelangi', ludoAccent: 'laut', updatedAt: 777, lastProfileChangeAt: 666 },
  });
  assert.equal(a.profile.bio, 'Halo');
  assert.equal(a.profile.unoBack, 'pelangi');
  assert.equal(a.profile.ludoAccent, 'laut');
  assert.equal(a.profile.updatedAt, 777);
  assert.equal(a.profile.lastNicknameChangeAt, 666, 'stempel lama men-seed semua field');
  assert.equal(a.profile.lastAvatarChangeAt, 666);
  assert.equal(a.profile.lastFrameChangeAt, 666);
  assert.equal(a.profile.lastBioChangeAt, 666);
  assert.equal(a.profile.lastUnoBackChangeAt, 666);
  assert.equal(a.profile.lastLudoAccentChangeAt, 666);
  const b = accounts.sanitizeAccount({
    profile: { nickname: 'Noir', bio: 123, unoBack: 'emas', ludoAccent: 'neon', updatedAt: -5, lastProfileChangeAt: 'kemarin' },
  });
  assert.equal(b.profile.bio, null);
  assert.equal(b.profile.unoBack, null);
  assert.equal(b.profile.ludoAccent, null);
  assert.ok(b.profile.updatedAt > 0);
  assert.equal(b.profile.lastNicknameChangeAt, null);
  assert.equal(b.profile.lastAvatarChangeAt, null);
});

test('sanitizeAccount: stempel per-field yang sudah ada tidak ditimpa stempel lama', () => {
  const a = accounts.sanitizeAccount({
    profile: { nickname: 'Noir', lastProfileChangeAt: 666, lastNicknameChangeAt: 999 },
  });
  assert.equal(a.profile.lastNicknameChangeAt, 999, 'stempel per-field menang atas stempel lama');
  assert.equal(a.profile.lastAvatarChangeAt, 666, 'field tanpa stempel di-seed dari stempel lama');
});
