'use strict';
// Rilis avatar tertunda (Sensei 2026-12-17):
// - 12 premium (m7-m12, f7-f12) available + bisa dibeli 9999
// - Rin (f7) passwordLocked: beli wajib password (hash scrypt
//   server-side; tes memakai kredensial dummy yang di-inject,
//   BUKAN password asli), salah/tanpa password = ditolak + saldo
//   utuh, tebakan salah di-rate-limit per akun, gift tidak dikunci
// - Vivian (f13) available tapi buyable:false: tampil eksklusif,
//   beli langsung ditolak server, gift + equip tetap bekerja
// - Noir (m18, Sensei 2026-12-23): tier SUPREME pertama (tertinggi,
//   di atas glory) 18999, tampil pertama di toko, passwordLocked
//   dengan password BERBEDA dari Rin — tes silang membuktikan
//   password satu avatar tidak membuka avatar lain
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const accounts = require('../game/accounts.js');
const shop = require('../game/shop.js');
const inbox = require('../game/inbox.js');
const { createRtdb } = require('../game/rtdb.js');
const { validateMessage } = require('../game/validate.js');
const { itemPrice, itemExclusive, itemPasswordLocked, resolveAvatar } = require('../game/cosmetics.js');

const DUMMY_PASSWORD = 'dummy-test-password';
const DUMMY_CRED = (() => {
  const salt = 'test-salt';
  return { salt, hash: crypto.scryptSync(DUMMY_PASSWORD, salt, 64).toString('hex') };
})();
const DUMMY_NOIR_PASSWORD = 'dummy-noir-password';
const DUMMY_NOIR_CRED = (() => {
  const salt = 'test-salt-noir';
  return { salt, hash: crypto.scryptSync(DUMMY_NOIR_PASSWORD, salt, 64).toString('hex') };
})();
// Per-item dummy credential map, mirroring production PASSWORD_CREDS.
const DUMMY_CREDS = { 'avatar:f7': DUMMY_CRED, 'avatar:m18': DUMMY_NOIR_CRED };

let uidSeq = 0;
async function seedAccount(rtdb, coins) {
  const uid = 'uid-release-' + (++uidSeq);
  const a = accounts.newAccount(uid, 'Noir');
  a.coins = coins;
  await rtdb.write(accounts.accountPath(uid), a);
  return uid;
}
async function readAccount(rtdb, uid) {
  return rtdb.read(accounts.accountPath(uid));
}

test('katalog: 12 premium dirilis, Rin passwordLocked, Vivian eksklusif', () => {
  for (const id of ['m7', 'm8', 'm9', 'm10', 'm11', 'm12', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12']) {
    assert.equal(resolveAvatar(id).available, true, id);
    assert.equal(itemPrice('avatar', id), 9999, id);
    assert.equal(itemExclusive('avatar', id), false, id);
  }
  assert.equal(itemPasswordLocked('avatar', 'f7'), true, 'Rin terkunci password');
  // Noir (m18): SUPREME tertinggi, 18999, terkunci password sendiri.
  const noir = resolveAvatar('m18');
  assert.equal(noir.tier, 'supreme', 'Noir tier supreme');
  assert.equal(noir.price, 18999, 'Noir harga supreme 18999');
  assert.equal(noir.available, true, 'Noir dirilis');
  assert.equal(noir.buyable, true, 'Noir bisa dibeli (dengan password)');
  assert.equal(itemPrice('avatar', 'm18'), 18999);
  assert.ok(itemPrice('avatar', 'm18') > itemPrice('avatar', 'f7'), 'supreme di atas premium');
  assert.equal(itemPasswordLocked('avatar', 'm18'), true, 'Noir terkunci password');
  const manifest = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'public/assets/avatars/avatars.json'), 'utf8'));
  assert.equal(manifest.avatars[0].id, 'm18', 'Noir tampil pertama/tertinggi di toko');
  assert.equal(manifest.avatars[0].name, 'Noir');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public/assets/avatars', manifest.avatars[0].file)),
    'file gambar Noir harus ada');
  assert.equal(itemPasswordLocked('avatar', 'f8'), false);
  assert.equal(itemPasswordLocked('avatar', 'm7'), false);
  const viv = resolveAvatar('f13');
  assert.equal(viv.available, true, 'Vivian dirilis tampil');
  assert.equal(viv.buyable, false, 'Vivian tidak dijual');
  assert.equal(viv.price, 14999, 'harga manifest Vivian tidak diubah');
  assert.equal(itemPrice('avatar', 'f13'), null, 'Vivian tidak bisa dibeli');
  assert.equal(itemExclusive('avatar', 'f13'), true);
});

test('beli avatar rilis biasa: sukses saldo cukup, ditolak saldo kurang', async () => {
  const rtdb = createRtdb({});
  const uid = await seedAccount(rtdb, 15000);
  const r = await shop.buyItem(rtdb, uid, 'avatar', 'm7');
  assert.equal(r.ok, true);
  assert.equal(r.price, 9999);
  const after = await readAccount(rtdb, uid);
  assert.equal(after.coins, 5101, "15000 - 9999 + 100 achievement first-buy");
  assert.equal(after.owned.avatars.m7, true);

  const uid2 = await seedAccount(rtdb, 9998);
  const r2 = await shop.buyItem(rtdb, uid2, 'avatar', 'f12');
  assert.equal(r2.ok, false);
  assert.equal(r2.error, 'Coin tidak cukup');
  const after2 = await readAccount(rtdb, uid2);
  assert.equal(after2.coins, 9998);
  assert.equal(after2.owned.avatars.f12, undefined);
});

test('Rin: password benar + saldo cukup = berhasil', async () => {
  const rtdb = createRtdb({});
  const uid = await seedAccount(rtdb, 20000);
  const r = await shop.buyItem(rtdb, uid, 'avatar', 'f7', { password: DUMMY_PASSWORD, passwordCred: DUMMY_CRED });
  assert.equal(r.ok, true);
  const after = await readAccount(rtdb, uid);
  assert.equal(after.coins, 10101, "20000 - 9999 + 100 achievement first-buy");
  assert.equal(after.owned.avatars.f7, true);
});

test('Rin: password salah / tanpa password = ditolak, saldo utuh', async () => {
  const rtdb = createRtdb({});
  const uid = await seedAccount(rtdb, 20000);
  const wrong = await shop.buyItem(rtdb, uid, 'avatar', 'f7', { password: 'bukan-passwordnya', passwordCred: DUMMY_CRED });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /Password salah/);
  const missing = await shop.buyItem(rtdb, uid, 'avatar', 'f7', { passwordCred: DUMMY_CRED });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /butuh password/);
  const after = await readAccount(rtdb, uid);
  assert.equal(after.coins, 20000, 'saldo tidak terpotong');
  assert.equal(after.owned.avatars.f7, undefined, 'Rin tidak dimiliki');
});

test('Rin: password benar tapi saldo kurang = ditolak coin, bukan password', async () => {
  const rtdb = createRtdb({});
  const uid = await seedAccount(rtdb, 100);
  const r = await shop.buyItem(rtdb, uid, 'avatar', 'f7', { password: DUMMY_PASSWORD, passwordCred: DUMMY_CRED });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Coin tidak cukup');
  assert.equal((await readAccount(rtdb, uid)).coins, 100);
});

test('Rin: rate-limit terkunci setelah 5 password salah', async () => {
  const rtdb = createRtdb({});
  const uid = await seedAccount(rtdb, 20000);
  const now = 1700000000000;
  for (let i = 0; i < shop.PASSWORD_MAX_FAILS; i++) {
    const r = await shop.buyItem(rtdb, uid, 'avatar', 'f7', { password: 'salah-' + i, passwordCred: DUMMY_CRED, now });
    assert.equal(r.ok, false);
    assert.match(r.error, /Password salah/);
  }
  // Even the correct password is refused while locked.
  const locked = await shop.buyItem(rtdb, uid, 'avatar', 'f7', { password: DUMMY_PASSWORD, passwordCred: DUMMY_CRED, now: now + 1000 });
  assert.equal(locked.ok, false);
  assert.match(locked.error, /Terlalu banyak percobaan/);
  assert.equal((await readAccount(rtdb, uid)).coins, 20000);
  // After the lock window the correct password works again.
  const after = await shop.buyItem(rtdb, uid, 'avatar', 'f7', {
    password: DUMMY_PASSWORD, passwordCred: DUMMY_CRED, now: now + shop.PASSWORD_LOCK_MS + 1,
  });
  assert.equal(after.ok, true);
});

test('Noir supreme: password benar + saldo cukup = berhasil di 18999', async () => {
  const rtdb = createRtdb({});
  const uid = await seedAccount(rtdb, 30000);
  const r = await shop.buyItem(rtdb, uid, 'avatar', 'm18', { password: DUMMY_NOIR_PASSWORD, passwordCred: DUMMY_CREDS });
  assert.equal(r.ok, true);
  assert.equal(r.price, 18999);
  const after = await readAccount(rtdb, uid);
  assert.equal(after.coins, 11101, '30000 - 18999 + 100 achievement first-buy');
  assert.equal(after.owned.avatars.m18, true);
  // Equip after purchase (ownership-based).
  const prof = accounts.applyProfile(after, { avatar: 'm18' }, false);
  assert.equal(prof.ok, true, 'Noir hasil beli bisa dipakai');
  assert.equal(after.profile.avatar, 'm18');
});

test('Noir supreme: password salah / tanpa password = ditolak, saldo utuh', async () => {
  const rtdb = createRtdb({});
  const uid = await seedAccount(rtdb, 30000);
  const wrong = await shop.buyItem(rtdb, uid, 'avatar', 'm18', { password: 'bukan-passwordnya', passwordCred: DUMMY_CREDS });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /Password salah/);
  const missing = await shop.buyItem(rtdb, uid, 'avatar', 'm18', { passwordCred: DUMMY_CREDS });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /butuh password/);
  const after = await readAccount(rtdb, uid);
  assert.equal(after.coins, 30000, 'saldo tidak terpotong');
  assert.equal(after.owned.avatars.m18, undefined, 'Noir tidak dimiliki');
});

test('password silang: password Rin tidak membuka Noir, sebaliknya juga tidak', async () => {
  const rtdb = createRtdb({});
  const uid = await seedAccount(rtdb, 50000);
  const rinPwOnNoir = await shop.buyItem(rtdb, uid, 'avatar', 'm18', { password: DUMMY_PASSWORD, passwordCred: DUMMY_CREDS });
  assert.equal(rinPwOnNoir.ok, false, 'password Rin ditolak untuk Noir');
  assert.match(rinPwOnNoir.error, /Password salah/);
  const noirPwOnRin = await shop.buyItem(rtdb, uid, 'avatar', 'f7', { password: DUMMY_NOIR_PASSWORD, passwordCred: DUMMY_CREDS });
  assert.equal(noirPwOnRin.ok, false, 'password Noir ditolak untuk Rin');
  assert.match(noirPwOnRin.error, /Password salah/);
  const after = await readAccount(rtdb, uid);
  assert.equal(after.coins, 50000, 'saldo utuh setelah dua percobaan silang');
  assert.equal(after.owned.avatars.m18, undefined);
  assert.equal(after.owned.avatars.f7, undefined);
  // Each correct password still opens its own avatar afterwards.
  const noirOk = await shop.buyItem(rtdb, uid, 'avatar', 'm18', { password: DUMMY_NOIR_PASSWORD, passwordCred: DUMMY_CREDS });
  assert.equal(noirOk.ok, true, 'password Noir membuka Noir');
  const rinOk = await shop.buyItem(rtdb, uid, 'avatar', 'f7', { password: DUMMY_PASSWORD, passwordCred: DUMMY_CREDS });
  assert.equal(rinOk.ok, true, 'password Rin membuka Rin');
});

test('Noir supreme: rate-limit terkunci setelah 5 password salah', async () => {
  const rtdb = createRtdb({});
  const uid = await seedAccount(rtdb, 30000);
  const now = 1700000000000;
  for (let i = 0; i < shop.PASSWORD_MAX_FAILS; i++) {
    const r = await shop.buyItem(rtdb, uid, 'avatar', 'm18', { password: 'salah-' + i, passwordCred: DUMMY_CREDS, now });
    assert.equal(r.ok, false);
    assert.match(r.error, /Password salah/);
  }
  const locked = await shop.buyItem(rtdb, uid, 'avatar', 'm18', { password: DUMMY_NOIR_PASSWORD, passwordCred: DUMMY_CREDS, now: now + 1000 });
  assert.equal(locked.ok, false);
  assert.match(locked.error, /Terlalu banyak percobaan/);
  assert.equal((await readAccount(rtdb, uid)).coins, 30000);
  const after = await shop.buyItem(rtdb, uid, 'avatar', 'm18', {
    password: DUMMY_NOIR_PASSWORD, passwordCred: DUMMY_CREDS, now: now + shop.PASSWORD_LOCK_MS + 1,
  });
  assert.equal(after.ok, true);
});

test('validator buy_item meneruskan password, membuang price palsu', () => {
  const v = validateMessage(JSON.stringify({
    type: 'buy_item',
    data: { kind: 'avatar', id: 'f7', password: DUMMY_PASSWORD, price: 1 },
  }));
  assert.equal(v.ok, true);
  assert.equal(v.data.password, DUMMY_PASSWORD, 'password diteruskan utuh');
  assert.equal(v.data.price, undefined, 'price palsu dibuang');
  const bad = validateMessage(JSON.stringify({
    type: 'buy_item', data: { kind: 'avatar', id: 'f7', password: 123456 },
  }));
  assert.equal(bad.ok, false, 'password bukan teks ditolak');
});

test('gift Rin + Vivian + Noir tanpa password berhasil; bisa diequip', async () => {
  const now = Date.now();
  const gift = (avatarId) => ({
    id: 'm-' + avatarId, type: 'gift', title: 'Hadiah', body: 'Untukmu',
    gift: { coins: 0, avatarId, frameId: null },
    createdAt: now - 1000, expiresAt: now + 86400000,
  });
  const account = accounts.newAccount('uid-release-gift', 'Noir');
  assert.equal(inbox.applyClaim(account, gift('f7'), now).ok, true, 'gift Rin tanpa password');
  assert.equal(account.owned.avatars.f7, true);
  assert.equal(inbox.applyClaim(account, gift('f13'), now).ok, true, 'gift Vivian');
  assert.equal(account.owned.avatars.f13, true);
  // Equip after gift (ownership-based, buyable:false does not block).
  const r = accounts.applyProfile(account, { avatar: 'f13' }, false);
  assert.equal(r.ok, true, 'Vivian hasil gift bisa dipakai');
  assert.equal(account.profile.avatar, 'f13');
  assert.equal(inbox.applyClaim(account, gift('m18'), now).ok, true, 'gift Noir tanpa password');
  assert.equal(account.owned.avatars.m18, true);
  const r2 = accounts.applyProfile(account, { avatar: 'm18' }, false);
  assert.equal(r2.ok, true, 'Noir hasil gift bisa dipakai');
  assert.equal(account.profile.avatar, 'm18');
});

test('Vivian: beli langsung ditolak server walau saldo cukup', async () => {
  const rtdb = createRtdb({});
  const uid = await seedAccount(rtdb, 99999);
  const r = await shop.buyItem(rtdb, uid, 'avatar', 'f13');
  assert.equal(r.ok, false);
  assert.match(r.error, /eksklusif/);
  const after = await readAccount(rtdb, uid);
  assert.equal(after.coins, 99999);
  assert.equal(after.owned.avatars.f13, undefined);
});

// ---------- client grid (fake DOM, repo pattern) ----------

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
function extractSource(name, params) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return m[0];
}
class FakeEl {
  constructor() {
    this.children = [];
    this.innerHTML = '';
    this.className = '';
    this.textContent = '';
    this.disabled = false;
    this.onclick = null;
    this.classList = {
      add: (...cls) => {
        for (const c of cls) {
          if (!this.className.split(' ').includes(c)) {
            this.className = (this.className + ' ' + c).trim();
          }
        }
      },
    };
  }
  appendChild(c) { this.children.push(c); return c; }
  append(...cs) { for (const c of cs) this.children.push(c); }
}

test('klien: Noir supreme + Rin memunculkan prompt password, Vivian eksklusif tanpa handler beli', () => {
  const items = [
    { id: 'm18', name: 'Noir', tier: 'supreme', price: 18999, file: 'm18.webp', available: true, passwordLocked: true },
    { id: 'm7', name: 'Kazuki', tier: 'premium', price: 9999, file: 'm7.webp', available: true },
    { id: 'f7', name: 'Rin', tier: 'premium', price: 9999, file: 'f7.webp', available: true, passwordLocked: true },
    { id: 'f13', name: 'Vivian', tier: 'glory', price: 14999, file: 'f13.webp', available: true, buyable: false },
  ];
  const S = { loggedIn: true, account: { coins: 100000 } };
  const COSMETICS = { avatars: items, frames: [] };
  const sent = [];
  const modals = [];
  const fn = new Function('S', 'COSMETICS', 'ownedAvatarIds', 'ownedFrameIds',
    'getAvatarId', 'getFrameId', 'frameStyle', 'document', 'send', 'renderShop', 'showModal', '$',
    extractSource('avatarMeta', 'id') + '\n'
    + extractSource('frameMeta', 'id') + '\n'
    + extractSource('tierLabel', 'tier') + '\n'
    + extractSource('escapeHtml', 's') + '\n'
    + extractSource('avatarBaseHtml', 'ameta') + '\n'
    + extractSource('openPasswordBuy', 'kind, meta, charge') + '\n'
    + 'const SHOP_TIER_RANK = { free: 0, standard: 1, basic: 1, premium: 2, glory: 3, supreme: 4 };\n'
    + extractSource('shopSection', 'kind, meta') + '\n'
    + extractSource('renderShopGrid', 'kind, box, items') + '\n'
    + 'return renderShopGrid;');
  const input = { value: DUMMY_PASSWORD, focus() {}, addEventListener() {} };
  const render = fn(S, COSMETICS,
    () => [], () => [], () => 'm1', () => '', () => '',
    { createElement: () => new FakeEl() },
    (type, data) => sent.push({ type, data }),
    () => {},
    (title, body, actions) => modals.push({ title, body, actions }),
    (id) => (id === 'shop-password-input' ? input : null));
  const box = new FakeEl();
  render('avatar', box, items);
  const [kazuki, rin, vivian, noir] = box.children.filter((c) => c.className.includes('shop-card'));
  assert.match(noir.className, /is-supreme/, 'kartu Noir supreme');
  assert.equal(noir.children[2].textContent, 'SUPREME', 'label tier SUPREME');
  assert.match(noir.children[2].className, /shop-tier-supreme/);
  assert.equal(noir.children[4].textContent, 'Beli · 18.999', 'Noir tampil harga supreme');
  assert.equal(kazuki.children[4].textContent, 'Beli · 9.999', 'premium rilis bisa dibeli');
  assert.equal(rin.children[4].textContent, 'Beli · 9.999', 'Rin tampil harga premium');
  assert.equal(vivian.children[4].textContent, 'Eksklusif — tidak dijual');
  assert.equal(vivian.children[4].disabled, true);
  assert.equal(vivian.children[4].onclick, null, 'Vivian tanpa handler beli');
  // Noir: tap Beli -> password modal, nothing sent yet.
  noir.children[4].onclick();
  assert.equal(sent.length, 0, 'belum ada buy_item sebelum password dimasukkan');
  assert.equal(modals.length, 1, 'modal password Noir muncul');
  assert.match(modals[0].body, /type="password"/);
  modals[0].actions[modals[0].actions.length - 1].onClick();
  assert.deepEqual(sent, [{ type: 'buy_item', data: { kind: 'avatar', id: 'm18', password: DUMMY_PASSWORD } }]);
  // Rin: same prompt flow, its own id.
  rin.children[4].onclick();
  assert.equal(modals.length, 2, 'modal password Rin muncul');
  modals[1].actions[modals[1].actions.length - 1].onClick();
  assert.deepEqual(sent[1], { type: 'buy_item', data: { kind: 'avatar', id: 'f7', password: DUMMY_PASSWORD } });
});
