'use strict';
// Profile sync (Tahap A + D-server + E, plan §6) — server + route:
// set_profile stores the six profile fields on the account, the
// 1-hour cooldown is enforced PER FIELD, a new account is NEVER
// seeded from client data (Sensei, 2026-11-08), and a fresh account
// is pushed to every socket of the same uid (same-device tabs).
//
// The live tests log in with a VERIFIED uid: the spawned server runs
// with FIREBASE_PROJECT_ID + TEST_AUTH_PUBKEY (a test-only seam in
// server.js — the verifier trusts tokens signed by the test keypair
// instead of Google's certs; signature + iss/aud/exp still checked).
// No real Firebase account is needed, and no token is ever trusted
// blindly. Ports: 3261 (3260 is claim_abuse.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('node:fs');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const accounts = require('../game/accounts.js');
const { starterAnimalAvatar } = require('../game/cosmetics.js');
const { createRtdb } = require('../game/rtdb.js');
const { validateMessage } = require('../game/validate.js');

let seq = 0;
const uid = (tag) => `uid-prof-${tag}-${++seq}`;

async function seedAccount(rtdb, id) {
  const a = accounts.newAccount(id, 'Noir');
  a.owned.frames['free-1'] = true;
  await rtdb.write(accounts.accountPath(id), a);
  return a;
}

async function readProfile(rtdb, id) {
  return (await accounts.sanitizeAccount(await rtdb.read(accounts.accountPath(id)))).profile;
}

// Age every per-field cooldown stamp so the next write is allowed
// again (this is how the tests simulate "1 hour passed" — the
// stamps are server data).
async function ageCooldown(rtdb, id) {
  const stored = await rtdb.read(accounts.accountPath(id));
  const past = Date.now() - accounts.PROFILE_COOLDOWN_MS - 1000;
  for (const stamp of Object.values(accounts.PROFILE_COOLDOWN_FIELDS)) {
    stored.profile[stamp] = past;
  }
  await rtdb.write(accounts.accountPath(id), stored);
}

// ---------- (1) avatar dimiliki tersimpan ----------

test('profile_sync (1): set_profile menyimpan avatar dimiliki; updatedAt + stempel avatar naik; balasan account memuat nilai baru', async () => {
  const rtdb = createRtdb({});
  const id = uid('satu');
  await seedAccount(rtdb, id);
  const before = await readProfile(rtdb, id);
  assert.equal(before.lastAvatarChangeAt, null);
  const r = await accounts.setProfile(rtdb, id, { avatar: 'm1' }, false);
  assert.equal(r.ok, true);
  assert.equal(r.account.avatar, 'm1');
  assert.ok(r.account.updatedAt > 0);
  assert.ok(r.account.cooldowns.avatar > 0);
  assert.equal(r.account.cooldowns.nickname, null, 'field yang tidak diubah tidak di-stempel');
  assert.ok(r.account.updatedAt >= before.updatedAt);
  assert.equal((await readProfile(rtdb, id)).avatar, 'm1');
});

// ---------- (2) bingkai dimiliki; '' melepas ----------

test('profile_sync (2): set_profile menyimpan bingkai dimiliki; frame kosong melepas bingkai', async () => {
  const rtdb = createRtdb({});
  const id = uid('dua');
  await seedAccount(rtdb, id);
  const r1 = await accounts.setProfile(rtdb, id, { frame: 'free-1' }, false);
  assert.equal(r1.ok, true);
  assert.equal(r1.account.frame, 'free-1');
  await ageCooldown(rtdb, id);
  const r2 = await accounts.setProfile(rtdb, id, { frame: '' }, false);
  assert.equal(r2.ok, true);
  assert.equal(r2.account.frame, null);
  assert.equal((await readProfile(rtdb, id)).frame, null);
});

// ---------- (3) nickname valid ----------

test('profile_sync (3): set_profile menyimpan nickname valid 1-8 karakter', async () => {
  const rtdb = createRtdb({});
  const id = uid('tiga');
  await seedAccount(rtdb, id);
  const r = await accounts.setProfile(rtdb, id, { nickname: 'NamaBaru' }, false);
  assert.equal(r.ok, true);
  assert.equal(r.account.nickname, 'NamaBaru');
  assert.equal((await readProfile(rtdb, id)).nickname, 'NamaBaru');
});

// ---------- (4) bio / skin UNO / aksen Ludo ----------

test('profile_sync (4): set_profile menyimpan bio, skin UNO, dan aksen Ludo', async () => {
  const rtdb = createRtdb({});
  const id = uid('empat');
  await seedAccount(rtdb, id);
  const r = await accounts.setProfile(rtdb, id, { bio: 'Penyair malam', unoBack: 'bintang', ludoAccent: 'laut' }, false);
  assert.equal(r.ok, true);
  assert.equal(r.account.bio, 'Penyair malam');
  assert.equal(r.account.unoBack, 'bintang');
  assert.equal(r.account.ludoAccent, 'laut');
  const stored = await readProfile(rtdb, id);
  assert.equal(stored.bio, 'Penyair malam');
  assert.equal(stored.unoBack, 'bintang');
  assert.equal(stored.ludoAccent, 'laut');
  // Empty bio clears it (unlike nickname, which can never be empty).
  await ageCooldown(rtdb, id);
  const cleared = await accounts.setProfile(rtdb, id, { bio: '' }, false);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.account.bio, null);
});

// ---------- (6) avatar/frame tak dimiliki ditolak ----------

test('profile_sync (6): avatar/frame tak dimiliki ditolak, nilai lama bertahan', async () => {
  const rtdb = createRtdb({});
  const id = uid('enam');
  const seeded = await seedAccount(rtdb, id);
  const oldAvatar = seeded.profile.avatar;
  const r1 = await accounts.setProfile(rtdb, id, { avatar: 'm2' }, false);
  assert.equal(r1.ok, false);
  assert.match(r1.error, /belum kamu miliki/);
  const r2 = await accounts.setProfile(rtdb, id, { frame: 'basic-1' }, false);
  assert.equal(r2.ok, false);
  const stored = await readProfile(rtdb, id);
  assert.equal(stored.avatar, oldAvatar);
  assert.equal(stored.frame, null);
  assert.equal(stored.lastAvatarChangeAt, null, 'penolakan tidak memicu cooldown');
});

// ---------- (7) penolakan validasi ----------

test('profile_sync (7): nickname Arona ditolak untuk manusia; nickname/bio/skin tak valid ditolak', async () => {
  const rtdb = createRtdb({});
  const id = uid('tujuh');
  await seedAccount(rtdb, id);
  const arona = await accounts.setProfile(rtdb, id, { nickname: 'Arona' }, false);
  assert.equal(arona.ok, false);
  assert.match(arona.error, /Arona/);
  assert.equal((await readProfile(rtdb, id)).nickname, 'Noir');
  // The rest are rejected by the validator (the route's choke point).
  const bad = [
    [{ nickname: '' }, /nickname/],
    [{ nickname: 'a'.repeat(9) }, /nickname/],
    [{ nickname: 'Noir!' }, /nickname/],
    [{ bio: 'x'.repeat(141) }, /bio/],
    [{ unoBack: 'emas' }, /UNO/],
    [{ ludoAccent: 'neon' }, /Ludo/],
    [{ avatar: 'tidak-ada' }, /avatar/],
    [{ frame: 'tidak-ada' }, /bingkai/],
    [{}, /tidak ada perubahan/],
  ];
  for (const [data, pattern] of bad) {
    const v = validateMessage(JSON.stringify({ type: 'set_profile', data }));
    assert.equal(v.ok, false, JSON.stringify(data) + ' harus ditolak validator');
    assert.match(v.error, pattern);
  }
});

// ---------- (8) last-write-wins ----------

test('profile_sync (8): dua tulis berurutan -> tulis terakhir menang penuh (dengan cooldown dilewati 1 jam)', async () => {
  const rtdb = createRtdb({});
  const id = uid('delapan');
  const seeded = await seedAccount(rtdb, id);
  const w1 = await accounts.setProfile(rtdb, id, {
    avatar: 'm1', nickname: 'Satu', bio: 'bio satu', unoBack: 'bintang', ludoAccent: 'laut', frame: 'free-1',
  }, false);
  assert.equal(w1.ok, true);
  // The cooldown would refuse a second write within the hour — that
  // refusal is covered by test (11). Here the hour is simulated so
  // the last-write-wins rule itself can be checked.
  await ageCooldown(rtdb, id);
  const w2 = await accounts.setProfile(rtdb, id, {
    avatar: seeded.profile.avatar, nickname: 'Dua', bio: 'bio dua',
    unoBack: 'pelangi', ludoAccent: 'pink', frame: '',
  }, false);
  assert.equal(w2.ok, true);
  const stored = await readProfile(rtdb, id);
  assert.equal(stored.nickname, 'Dua');
  assert.equal(stored.bio, 'bio dua');
  assert.equal(stored.unoBack, 'pelangi');
  assert.equal(stored.ludoAccent, 'pink');
  assert.equal(stored.frame, null);
  assert.equal(stored.avatar, seeded.profile.avatar);
  assert.ok(!Object.values(stored).includes('Satu'), 'tidak ada sisa tulis pertama');
});

// ---------- (9) publicAccount ----------

test('profile_sync (9): publicAccount memuat nickname + bio + unoBack + ludoAccent + updatedAt + cooldowns', async () => {
  const rtdb = createRtdb({});
  const id = uid('sembilan');
  await seedAccount(rtdb, id);
  const r = await accounts.setProfile(rtdb, id, { nickname: 'Profil', bio: 'Bio', unoBack: 'pelangi', ludoAccent: 'pink' }, false);
  assert.equal(r.ok, true);
  for (const key of ['nickname', 'bio', 'unoBack', 'ludoAccent', 'updatedAt', 'cooldowns']) {
    assert.ok(key in r.account, 'publicAccount harus memuat ' + key);
  }
  assert.equal(r.account.nickname, 'Profil');
  assert.equal(r.account.bio, 'Bio');
  assert.equal(r.account.unoBack, 'pelangi');
  assert.equal(r.account.ludoAccent, 'pink');
  assert.ok(r.account.updatedAt > 0);
  assert.ok(r.account.cooldowns.nickname > 0);
  assert.ok(r.account.cooldowns.bio > 0);
  assert.ok(r.account.cooldowns.unoBack > 0);
  assert.ok(r.account.cooldowns.ludoAccent > 0);
  assert.equal(r.account.cooldowns.avatar, null, 'field yang tidak diubah tidak di-stempel');
});

// ---------- (10) tidak ada seeding dari klien (Sensei, 2026-11-08) ----------

test('profile_sync (10): data klien TIDAK pernah di-seed — akun baru bersih, akun lama tidak berubah', async () => {
  const rtdb = createRtdb({});
  // The validator drops the migration field an old client still sends.
  const v = validateMessage(JSON.stringify({
    type: 'hello',
    data: {
      nickname: 'Lama',
      migration: {
        avatars: [], frames: ['free-1'], avatar: null, frame: 'free-1',
        bio: 'Bio lama', unoBack: 'bintang', ludoAccent: 'laut',
      },
    },
  }));
  assert.equal(v.ok, true);
  assert.equal(v.data.migration, undefined, 'validator membuang field migrasi');
  // A new account is built only from newAccount — nothing seeded.
  const created = await accounts.loadOrCreate(rtdb, 'uid-mig-10', 'Lama');
  assert.equal(created.profile.frame, null);
  assert.equal(created.profile.bio, null);
  assert.equal(created.profile.unoBack, 'klasik');
  assert.equal(created.profile.ludoAccent, 'klasik');
  assert.deepEqual(created.owned.avatars, {});
  // An old account (no bio/skin fields yet) is NOT seeded either —
  // sanitize fills safe defaults, the client payload never does.
  const old = accounts.newAccount('uid-mig-11', 'Lama');
  delete old.profile.bio;
  delete old.profile.unoBack;
  delete old.profile.ludoAccent;
  old.profile.frame = null;
  await rtdb.write(accounts.accountPath('uid-mig-11'), old);
  const loaded = await accounts.loadOrCreate(rtdb, 'uid-mig-11', 'Lama');
  assert.equal(loaded.profile.frame, null);
  assert.equal(loaded.profile.bio, null);
  assert.equal(loaded.profile.unoBack, null);
  assert.equal(loaded.profile.ludoAccent, null);
  // A later login from another device changes nothing either.
  const again = await accounts.loadOrCreate(rtdb, 'uid-mig-11', 'Lama');
  assert.equal(again.profile.frame, null);
  assert.equal(again.profile.bio, null);
  assert.equal(again.profile.unoBack, null);
  assert.equal(again.profile.ludoAccent, null);
});

// ---------- (11) cooldown ----------

test('profile_sync (11): cooldown 1 jam PER FIELD — field sama ditolak, field lain lolos, setelah 1 jam diizinkan, perangkat kedua juga ditolak', async () => {
  const rtdb = createRtdb({});
  const id = uid('sebelas');
  await seedAccount(rtdb, id);
  const first = await accounts.setProfile(rtdb, id, { nickname: 'Satu' }, false);
  assert.equal(first.ok, true, 'perubahan pertama (stempel null) diizinkan');
  const second = await accounts.setProfile(rtdb, id, { nickname: 'Dua' }, false);
  assert.equal(second.ok, false);
  assert.equal(second.error, 'cooldown');
  assert.equal(second.field, 'nickname', 'error membawa field yang terkunci');
  assert.ok(second.retryAfterMs > 0);
  assert.ok(second.retryAfterMs <= accounts.PROFILE_COOLDOWN_MS);
  // A different field is free even while the nickname is cooling down.
  const otherField = await accounts.setProfile(rtdb, id, { bio: 'dari perangkat B' }, false);
  assert.equal(otherField.ok, true, 'field lain tidak ikut terkunci');
  // Same field from a "second device" is still refused (per account).
  const otherDevice = await accounts.setProfile(rtdb, id, { nickname: 'Dua' }, false);
  assert.equal(otherDevice.ok, false);
  assert.equal(otherDevice.error, 'cooldown', 'cooldown berlaku per akun, bukan per perangkat');
  await ageCooldown(rtdb, id);
  const third = await accounts.setProfile(rtdb, id, { nickname: 'Tiga' }, false);
  assert.equal(third.ok, true, 'setelah 1 jam diizinkan lagi');
  assert.equal(third.account.nickname, 'Tiga');
});

// ---------- live: (5) tamu ditolak, (12) push multi-tab ----------

const PORT = 3261;
const PROJECT = 'arena-test-project';
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

// A real RS256 Firebase-style ID token, signed by the test keypair
// the spawned server trusts (kid 'testkid', see server.js seam).
// `name` mints the verified Google display-name claim (Sensei
// 2026-11-08: a new account's nickname comes from this claim).
function makeToken(sub, name) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: 'testkid', typ: 'JWT' };
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT, sub, iat: now, exp: now + 3600,
  };
  if (name) payload.name = name;
  const body = `${b64(header)}.${b64(payload)}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  return `${body}.${sig}`;
}

let server = null;
function startServer() {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), TEST_RUN_ID: RUN_ID, COUNTDOWN_MS: '300',
      FIREBASE_PROJECT_ID: PROJECT, TEST_AUTH_PUBKEY: pubPem,
    },
    stdio: 'ignore',
  });
}
async function waitHealthy() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (res.ok && (await res.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server tidak sehat di port ${PORT} (mungkin dipakai server lain)`);
}

class LiveClient {
  constructor() { this.inbox = []; this.waiters = []; this.closed = false; }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
      this.ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString());
        this.inbox.push(m);
        this.waiters = this.waiters.filter((w) => !w(m));
      });
      this.ws.on('close', () => { this.closed = true; });
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
    });
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  waitFor(fn, timeout = 8000) {
    const hit = this.inbox.find(fn);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout menunggu pesan')), timeout);
      this.waiters.push((m) => {
        if (fn(m)) { clearTimeout(timer); resolve(m); return true; }
        return false;
      });
    });
  }
  async hello({ nickname, uid: sub, sessionId, tokenName } = {}) {
    const data = { nickname: nickname || 'Pemain' };
    if (sub) data.idToken = makeToken(sub, tokenName);
    if (sessionId) data.sessionId = sessionId;
    this.send('hello', data);
    return this.waitFor((m) => m.type === 'welcome');
  }
  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

test('profile_sync (5) live: hello tanpa token DITOLAK di gate — set_profile sesudahnya ditolak "Kirim hello dulu ya"', { timeout: 30000 }, async () => {
  server = startServer();
  await waitHealthy();
  const guest = new LiveClient();
  try {
    await guest.connect();
    // Tanpa token: bukan lagi tamu yang bisa set_profile — ditolak
    // di gate, lalu set_profile ditolak karena belum pernah hello.
    guest.send('hello', { nickname: 'TamuSync' });
    const gateErr = await guest.waitFor((m) => m.type === 'error');
    assert.equal(gateErr.message, 'Masuk dengan Google dulu untuk main');
    guest.inbox = [];
    guest.send('set_profile', { avatar: 'm1' });
    const err = await guest.waitFor((m) => m.type === 'error');
    assert.match(err.message, /Kirim hello dulu ya/);
    assert.ok(!guest.inbox.some((m) => m.type === 'account'), 'tanpa hello, tidak ada account');
  } finally {
    guest.close();
    server.kill();
    server = null;
  }
});

test('profile_sync (12) live: dua tab satu uid + sessionId SAMA — tulis dari A, B terima account segar', { timeout: 30000 }, async () => {
  server = startServer();
  await waitHealthy();
  const a = new LiveClient();
  const b = new LiveClient();
  try {
    await a.connect();
    await b.connect();
    const sharedUid = 'uid-tab-1';
    const wa = await a.hello({ nickname: 'TabA', uid: sharedUid, sessionId: 'sess-sama-1', tokenName: 'TabA' });
    assert.equal(wa.loggedIn, true, 'A login terverifikasi');
    const wb = await b.hello({ nickname: 'TabA', uid: sharedUid, sessionId: 'sess-sama-1', tokenName: 'TabA' });
    assert.equal(wb.loggedIn, true, 'B login terverifikasi (tab yang sama, tidak ditendang)');
    assert.equal(a.closed, false, 'A tidak tertutup oleh hello B (sessionId sama)');
    a.send('set_profile', { avatar: 'm1' });
    const accA = await a.waitFor((m) => m.type === 'account' && m.account.avatar === 'm1');
    assert.equal(accA.account.avatar, 'm1', 'A menerima konfirmasi account');
    const accB = await b.waitFor((m) => m.type === 'account' && m.account.avatar === 'm1');
    assert.equal(accB.account.avatar, 'm1', 'B (tab lain, perangkat sama) ikut menerima account segar');
    assert.equal(accB.account.nickname, 'TabA');
  } finally {
    a.close();
    b.close();
    server.kill();
    server = null;
  }
});

test('profile_sync (17) live: error cooldown membawa field + pesan Sensei; field lain tetap lolos', { timeout: 30000 }, async () => {
  server = startServer();
  await waitHealthy();
  const c = new LiveClient();
  try {
    await c.connect();
    await c.hello({ nickname: 'Cool', uid: 'uid-cool-1', sessionId: 'sess-cool-1', tokenName: 'Cool' });
    c.send('set_profile', { nickname: 'Satu' });
    await c.waitFor((m) => m.type === 'account' && m.account.nickname === 'Satu');
    c.send('set_profile', { nickname: 'Dua' });
    const err = await c.waitFor((m) => m.type === 'error' && m.error === 'cooldown');
    assert.equal(err.field, 'nickname', 'error membawa field yang terkunci');
    assert.ok(err.retryAfterMs > 0);
    assert.match(err.message, /Anda hanya bisa merubah tiap 1 jam sekali/);
    assert.match(err.message, /Nama bisa diubah lagi dalam/);
    // A different field is not locked by the nickname cooldown.
    c.send('set_profile', { avatar: 'm1' });
    const acc = await c.waitFor((m) => m.type === 'account' && m.account.avatar === 'm1');
    assert.equal(acc.account.avatar, 'm1', 'avatar tetap bisa diubah walau nickname cooldown');
  } finally {
    c.close();
    server.kill();
    server = null;
  }
});

// ---------- (13) loadOrCreate tidak pernah menimpa akun yang sudah ada ----------

test('profile_sync (13): loadOrCreate tidak pernah menimpa akun yang sudah ada (Cacat 2) — login kedua dengan nilai berbeda diabaikan', async () => {
  const rtdb = createRtdb({});
  const id = uid('tigabelas');
  const first = await accounts.loadOrCreate(rtdb, id, 'Satu');
  // New account: nickname from hello; avatar is the deterministic
  // starter animal (never Kaito); frame null, bio null, skins at
  // their 'klasik' default — nothing is ever seeded from the client
  // (Sensei 2026-11-08).
  assert.equal(first.profile.nickname, 'Satu');
  assert.equal(first.profile.avatar, starterAnimalAvatar(id));
  assert.equal(first.profile.frame, null);
  assert.equal(first.profile.bio, null);
  assert.equal(first.profile.unoBack, 'klasik');
  assert.equal(first.profile.ludoAccent, 'klasik');
  const createdAt = first.profile.createdAt;
  assert.ok(createdAt > 0, 'createdAt terisi saat akun dibuat');
  // Give the account real values through the legitimate writer.
  const set = await accounts.setProfile(rtdb, id, { frame: 'free-1', bio: 'Bio satu' }, false);
  assert.equal(set.ok, true);
  // A second login with a different nickname must NOT touch it.
  const second = await accounts.loadOrCreate(rtdb, id, 'Dua');
  assert.equal(second.profile.nickname, 'Satu', 'nickname tidak ditimpa');
  assert.equal(second.profile.avatar, first.profile.avatar, 'avatar tidak ditimpa');
  assert.equal(second.profile.frame, 'free-1', 'frame tidak ditimpa');
  assert.equal(second.profile.bio, 'Bio satu', 'bio tidak ditimpa');
  assert.equal(second.profile.unoBack, 'klasik', 'unoBack tidak ditimpa');
  assert.equal(second.profile.ludoAccent, 'klasik', 'ludoAccent tidak ditimpa');
  assert.equal(second.profile.createdAt, createdAt, 'createdAt tidak bergerak');
});

// ---------- (14) read gagal -> tidak ada akun baru ----------

test('profile_sync (14): rtdb.read melempar -> loadOrCreate menolak dan TIDAK menulis akun baru (Cacat 2)', async () => {
  const id = uid('empatbelas');
  let writes = 0;
  const throwingRtdb = {
    read: async () => { throw new Error('RTDB down'); },
    write: async () => { writes++; },
    patch: async () => { writes++; },
    runLocked: async (_key, fn) => fn(),
  };
  await assert.rejects(
    accounts.loadOrCreate(throwingRtdb, id, 'Gagal', null),
    /RTDB down/,
    'loadOrCreate harus menolak saat read gagal',
  );
  assert.equal(writes, 0, 'tidak ada write saat read gagal (tidak ada akun baru dibuat)');
});

// ---------- (15) publicAccount memuat createdAt ----------

test('profile_sync (15): publicAccount memuat createdAt (identitas akun untuk deteksi ganti akun klien)', async () => {
  const rtdb = createRtdb({});
  const id = uid('limabelas');
  await seedAccount(rtdb, id);
  const before = await readProfile(rtdb, id);
  assert.ok(before.createdAt > 0, 'createdAt tersimpan di profil');
  const r = await accounts.setProfile(rtdb, id, { nickname: 'LimaBls' }, false);
  assert.equal(r.ok, true);
  assert.ok('createdAt' in r.account, 'publicAccount harus memuat createdAt');
  assert.equal(r.account.createdAt, before.createdAt, 'createdAt tidak berubah oleh set_profile');
  assert.ok(r.account.createdAt > 0);
});

// ---------- (16) deteksi ganti akun di klien (source-level) ----------

test('profile_sync (16): handler welcome mendeteksi ganti akun (sidik jari + clearCooldownMessage + console.warn), hanya saat createdAt berubah', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  // The welcome handler computes the fingerprint and stores it.
  assert.match(src, /S\._accountSig\s*=\s*sig/);
  assert.match(src, /\[S\.account\.createdAt \|\| S\.account\.updatedAt, S\.account\.nickname, S\.account\.avatar\]\.join\('\|'\)/);
  // The warning fires only when createdAt provably changed (not on
  // a legitimate set_profile that moves nickname/avatar/updatedAt).
  assert.match(src, /prevCreated !== newCreated/);
  assert.match(src, /clearCooldownMessage\(\)/);
  assert.match(src, /console\.warn\('\[account\] akun berganti saat welcome'\)/);
  // clearCooldownMessage clears BOTH the persistent text and the toast,
  // and only when the message shown IS a cooldown message.
  assert.match(src, /function clearCooldownMessage\(\)/);
  assert.match(src, /\$\('profile-nick-msg'\)/);
  assert.match(src, /\$\('toast'\)/);
  assert.match(src, /Bisa diubah lagi\|Profil belum bisa diubah/);
  // The client actually reads createdAt (the discriminator).
  assert.match(src, /S\.account\.createdAt/);
});
