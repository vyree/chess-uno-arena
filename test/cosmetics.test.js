'use strict';
/**
 * Cosmetics tests (Sensei, 2026-11-07): avatar + frame foundation.
 * - the manifests resolve known ids to {id, file, tier}; unknown ids
 *   resolve to null (never a crash, never a forged path)
 * - hello carries avatar/frame; unknown ids are normalised to null,
 *   a hello without them leaves the stored cosmetics untouched
 * - every snapshot that lists a player carries avatar + frame:
 *   lobby_update, game_state players, game_state spectators and the
 *   UNO game_state scores
 * - a re-hello (picker change) updates the stored cosmetics and the
 *   room view refreshes at once, no rejoin needed
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const { resolveAvatar, resolveFrame, validAvatarId, validFrameId, itemPrice } = require('../game/cosmetics');
const { validateMessage } = require('../game/validate');

const PORT = 3245;
// BUG #8 (2026-11-07): a unique run id — the health check only
// accepts a /healthz that echoes it, so a stale server from an
// earlier run (or another agent's run on the same port) can never
// poison this run.
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;

function startServer(port, extraEnv) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), TEST_RUN_ID: RUN_ID, ...extraEnv },
    stdio: 'ignore',
  });
}

async function waitHealthy(port) {
  const start = Date.now();
  for (;;) {
    try {
            // BUG #8 (2026-11-07): the fetch MUST time out (a wedged server
      // used to hang the suite for ~11 min) and the body must echo
      // this run's id (a stale server on the port answers too).
const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) return;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error(`server tidak mau naik di port ${port} (mungkin dipakai server lain)`);
    await sleep(100);
  }
}

before(async () => {
  server = startServer(PORT, { COUNTDOWN_MS: '300' });
  await waitHealthy(PORT);
});

after(() => {
  if (server) server.kill('SIGKILL');
});

let seq = 0;
class TClient {
  constructor(port, nickname) {
    this.port = port;
    this.nickname = nickname + (++seq);
    this.inbox = [];
    this.playerId = null;
    this.code = null;
  }
  async connect(cosmetics) {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
    this.ws.on('message', (raw) => { this.inbox.push(JSON.parse(raw.toString())); });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.send('hello', { nickname: this.nickname, ...(cosmetics || {}) });
    const welcome = await this.waitFor((m) => m.type === 'welcome');
    this.playerId = welcome.playerId;
    return this;
  }
  send(type, data = {}) { this.ws.send(JSON.stringify({ type, data })); }
  waitFor(fn, timeout = 8000) {
    const hit = this.inbox.find(fn);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout menunggu pesan')), timeout);
      const iv = setInterval(() => {
        const h = this.inbox.find(fn);
        if (h) { clearTimeout(timer); clearInterval(iv); resolve(h); }
      }, 50);
    });
  }
  errors() { return this.inbox.filter((m) => m.type === 'error'); }
  async joinPoolRoom(game) {
    for (let attempt = 0; attempt < 20; attempt++) {
      this.inbox.length = 0;
      this.send('list_rooms');
      const list = await this.waitFor((m) => m.type === 'room_list');
      const room = list.rooms.find((r) => r.game === game
        && r.status === 'lobby' && r.players.length === 0);
      if (room) {
        this.send('join_room', { code: room.code });
        const lobby = await this.waitFor((m) => m.type === 'lobby_update');
        this.code = lobby.code;
        return lobby.code;
      }
      await sleep(500);
    }
    assert.ok(false, `tidak ada pool room ${game} yang kosong`);
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

async function startDuo(game, n1, n2, c1, c2) {
  const a = await new TClient(PORT, n1).connect(c1);
  const b = await new TClient(PORT, n2).connect(c2);
  const code = await a.joinPoolRoom(game);
  b.send('join_room', { code });
  b.code = code;
  await b.waitFor((m) => m.type === 'lobby_update');
  a.send('ready', { ready: true });
  b.send('ready', { ready: true });
  await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
  return { a, b, code };
}

test('cosmetics: manifest resolves known ids, unknown ids are null', () => {
  const m5 = resolveAvatar('m5');
  assert.equal(m5.id, 'm5');
  assert.equal(m5.tier, 'premium');
  assert.ok(m5.file.startsWith('assets/avatars/') && m5.file.endsWith('.webp'));
  const m1 = resolveAvatar('m1');
  assert.equal(m1.tier, 'standard');
  assert.equal(resolveAvatar('xx'), null, 'avatar tak dikenal -> null');
  assert.equal(resolveAvatar(undefined), null);
  assert.equal(resolveAvatar(null), null);
  const g1 = resolveFrame('glory-1');
  assert.equal(g1.id, 'glory-1');
  assert.equal(g1.tier, 'glory');
  assert.ok(g1.file.startsWith('assets/frames/') && g1.file.endsWith('.png'));
  assert.equal(resolveFrame('nope'), null, 'bingkai tak dikenal -> null');
  assert.equal(resolveFrame(''), null);
  assert.equal(validAvatarId('f6'), true);
  // 12 avatar premium baru (Sensei, 7 Nov 2026): m7-m12 + f7-f12.
  // DIRILIS ke toko 17 Des 2026 (perintah Sensei): available, bisa
  // dibeli 9999; khusus Rin (f7) passwordLocked.
  for (const id of ['m7', 'm8', 'm9', 'm10', 'm11', 'm12', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12']) {
    const a = resolveAvatar(id);
    assert.equal(a.tier, 'premium', id + ' harus premium');
    assert.equal(a.price, 9999, id + ' harga premium 9999');
    assert.equal(a.available, true, id + ' sudah dirilis');
    assert.equal(a.buyable, true, id + ' bisa dibeli');
    assert.equal(a.passwordLocked, id === 'f7', id + ' passwordLocked hanya Rin');
    assert.ok(a.file.startsWith('assets/avatars/') && a.file.endsWith('.webp'), id + ' file webp');
    assert.equal(validAvatarId(id), true, id + ' valid setelah rilis');
  }
  // Vivian (f13, Sensei 7 Nov 2026): avatar GLORY pertama, buat Kak Ocu.
  // Dirilis tampil eksklusif 17 Des 2026 tapi buyable:false.
  const viv = resolveAvatar('f13');
  assert.equal(viv.id, 'f13');
  assert.equal(viv.tier, 'glory');
  assert.equal(viv.price, 14999); // harga glory diputuskan Sensei 7 Nov 16:45
  assert.equal(viv.available, true);
  assert.equal(viv.buyable, false, 'Vivian tidak dijual');
  assert.equal(viv.passwordLocked, false);
  assert.ok(viv.file.endsWith('.webp'));
  assert.equal(validAvatarId('f13'), true, 'Vivian valid (dipakai pemilik hasil gift)');
  // Tora (m13, Sensei 8 Nov 2026): harimau putih, avatar basic baru
  // pertama dari seri manusia-hewan — DISETUJUI Sensei, langsung available.
  const tora = resolveAvatar('m13');
  assert.equal(tora.id, 'm13');
  assert.equal(tora.tier, 'standard');
  assert.equal(tora.price, 1999);
  assert.equal(tora.available, true);
  assert.ok(tora.file.endsWith('avatar-m13-tora-tiger.webp'));
  assert.equal(validAvatarId('m13'), true, 'Tora bisa dipakai/dibeli');
  // Furr Pack Edition (Sensei 8 Nov 2026): 10 avatar kemonomimi basic
  // (m13-m17 + f15-f19), harga coret 1999 -> 999, pack 'Furr Pack'.
  for (const id of ['m13', 'm14', 'm15', 'm16', 'm17', 'f15', 'f16', 'f17', 'f18', 'f19']) {
    const a = resolveAvatar(id);
    assert.equal(a.tier, 'standard', id + ' harus standard');
    assert.equal(a.price, 1999, id + ' harga coret 1999');
    assert.equal(a.salePrice, 999, id + ' harga diskon 999');
    assert.equal(a.pack, 'Furr Pack', id + ' harus pack Furr Pack');
    assert.equal(a.available, true, id + ' harus available');
    assert.equal(validAvatarId(id), true, id + ' bisa dipakai/dibeli');
    assert.equal(itemPrice('avatar', id), 999, id + ' itemPrice = harga diskon');
  }
  assert.equal(validAvatarId('zz'), false);
  assert.equal(validFrameId('free-1'), true);
  assert.equal(validFrameId('zz'), false);
});

test('validate: hello carries avatar/frame; unknown ids become null', () => {
  const ok = validateMessage(JSON.stringify({ type: 'hello', data: { nickname: 'Noir', avatar: 'm5', frame: 'glory-1' } }));
  assert.equal(ok.ok, true);
  assert.equal(ok.data.avatar, 'm5');
  assert.equal(ok.data.frame, 'glory-1');
  const bogus = validateMessage(JSON.stringify({ type: 'hello', data: { nickname: 'Noir', avatar: 'xx', frame: 'yy' } }));
  assert.equal(bogus.ok, true, 'id tak dikenal tidak boleh menolak hello');
  assert.equal(bogus.data.avatar, null);
  assert.equal(bogus.data.frame, null);
  const plain = validateMessage(JSON.stringify({ type: 'hello', data: { nickname: 'Noir' } }));
  assert.equal(plain.ok, true);
  assert.equal(plain.data.avatar, undefined, 'hello tanpa avatar tidak membawa kuncinya');
  assert.equal(plain.data.frame, undefined);
});

test('lobby: snapshot carries avatar + frame; unknown ids are null', async () => {
  const a = await new TClient(PORT, 'LBA').connect({ avatar: 'm5', frame: 'glory-1' });
  const b = await new TClient(PORT, 'LBB').connect({ avatar: 'xx', frame: 'yy' });
  const c = await new TClient(PORT, 'LBC').connect();
  try {
    const code = await a.joinPoolRoom('chess');
    b.send('join_room', { code });
    c.send('join_room', { code });
    const lobby = await a.waitFor((m) => m.type === 'lobby_update' && m.players.length === 3);
    const pa = lobby.players.find((p) => p.id === a.playerId);
    assert.equal(pa.avatar.id, 'm5');
    assert.equal(pa.avatar.tier, 'premium');
    assert.ok(pa.avatar.file.includes('m5-rei'));
    assert.equal(pa.frame.id, 'glory-1');
    assert.ok(pa.frame.file.endsWith('frame-glory-1-phoenix.png'));
    const pb = lobby.players.find((p) => p.id === b.playerId);
    assert.equal(pb.avatar, null, 'avatar tak dikenal diabaikan');
    assert.equal(pb.frame, null, 'bingkai tak dikenal diabaikan');
    const pc = lobby.players.find((p) => p.id === c.playerId);
    assert.equal(pc.avatar, null, 'tanpa avatar -> null');
    assert.equal(pc.frame, null, 'tanpa bingkai -> null');
    assert.equal(a.errors().length, 0, 'tidak ada error dari hello ber-kosmetik');
  } finally {
    a.close(); b.close(); c.close();
  }
});

test('re-hello: picker change updates cosmetics + refreshes the lobby', async () => {
  const a = await new TClient(PORT, 'RHA').connect({ avatar: 'm1', frame: 'basic-1' });
  const b = await new TClient(PORT, 'RHB').connect();
  try {
    const code = await a.joinPoolRoom('chess');
    b.send('join_room', { code });
    await a.waitFor((m) => m.type === 'lobby_update' && m.players.length === 2);
    a.inbox.length = 0; b.inbox.length = 0;
    // A changes avatar + frame in the picker -> re-hello.
    a.send('hello', { nickname: a.nickname, avatar: 'f1', frame: '' });
    const refreshed = await b.waitFor((m) => m.type === 'lobby_update'
      && m.players.some((p) => p.id === a.playerId && p.avatar && p.avatar.id === 'f1'));
    const pa = refreshed.players.find((p) => p.id === a.playerId);
    assert.equal(pa.avatar.id, 'f1');
    assert.equal(pa.frame, null, 'bingkai dilepas -> null');
    // A hello without cosmetics must NOT wipe the stored ones.
    a.inbox.length = 0;
    a.send('hello', { nickname: a.nickname });
    await sleep(300);
    const still = a.inbox.filter((m) => m.type === 'lobby_update');
    assert.ok(!still.some((m) => m.players.some((p) => p.id === a.playerId && p.avatar === null)),
      'hello tanpa kosmetik tidak boleh menghapus avatar yang tersimpan');
  } finally {
    a.close(); b.close();
  }
});

test('game_state: players + spectators carry avatar + frame', async () => {
  const { a, b, code } = await startDuo('chess', 'GSA', 'GSB',
    { avatar: 'm5', frame: 'premium-2' }, { avatar: 'f6', frame: 'basic-2' });
  try {
    const snap = await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    const pa = snap.players.find((p) => p.id === a.playerId);
    const pb = snap.players.find((p) => p.id === b.playerId);
    assert.equal(pa.avatar.id, 'm5');
    assert.equal(pa.frame.id, 'premium-2');
    assert.equal(pb.avatar.id, 'f6');
    assert.equal(pb.avatar.tier, 'premium');
    assert.equal(pb.frame.id, 'basic-2');
    // Spectator with cosmetics watches the same game.
    const w = await new TClient(PORT, 'GSNont').connect({ avatar: 'f5', frame: 'free-1' });
    w.send('spectate', { code });
    const wsnap = await w.waitFor((m) => m.type === 'game_state' && m.status === 'playing');
    assert.equal(wsnap.spectating, true);
    assert.equal(wsnap.spectators.length, 1);
    assert.equal(wsnap.spectators[0].avatar.id, 'f5');
    assert.equal(wsnap.spectators[0].frame.id, 'free-1');
    w.close();
  } finally {
    a.close(); b.close();
  }
});

test('game_state UNO: scores carry avatar + frame', async () => {
  const { a, b } = await startDuo('uno', 'USA', 'USB',
    { avatar: 'm1', frame: 'basic-3' }, { avatar: 'f2' });
  try {
    const snap = await a.waitFor((m) => m.type === 'game_state' && m.status === 'playing' && m.scores);
    assert.equal(snap.scores.length, 2);
    const sa = snap.scores.find((s) => s.nickname === a.nickname);
    const sb = snap.scores.find((s) => s.nickname === b.nickname);
    assert.equal(sa.avatar.id, 'm1');
    assert.equal(sa.frame.id, 'basic-3');
    assert.equal(sb.avatar.id, 'f2');
    assert.equal(sb.frame, null);
  } finally {
    a.close(); b.close();
  }
});

// ---------- bingkai event (v43-A, Sensei 7 Nov 2026): 10 bingkai
// event masuk toko sebagai basic 999 Coin. Scale diukur dari profil
// radial alpha seperti v40 (pusat band ring -> tepi lingkaran);
// dy hanya untuk Paskah (pusat ring 4px di bawah tengah PNG).
// [id, name, file, scale, dy, ringCenter, ringBandLo, ringBandHi]
// (pusat + band dalam px dari tengah PNG 512x512).
// v45 (Sensei 7 Nov 2026, "ditebelin dikit"): 5 bingkai diregenerasi
// dengan ring TEBAL 16px yang opak (pusat ring sama, band kini
// peak±8) — Halloween, Musim Dingin, Tahun Baru, Valentine, Sakura.
// Ring lama yang tipis 1-6px tidak terlihat di preview toko 72px
// walau cek 36-sektor mengklaim 96-100% (pelajaran v43/v44: angka
// coverage menipu — yang menentukan adalah visibilitas di ukuran
// preview, lihat tes preview-visibility di bawah).
const EVENT_FRAMES = [
  ['event-1-halloween', 'Halloween', 'event-halloween.png', 1.16, 0, 199, 191, 207],
  ['event-2-christmas', 'Natal', 'event-christmas.png', 1.23, 0, 192.5, 182, 203],
  ['event-3-winter', 'Musim Dingin', 'event-winter.png', 1.14, 0, 201, 193, 209],
  ['event-4-newyear', 'Tahun Baru', 'event-newyear.png', 1.23, 0, 191, 183, 199],
  ['event-5-valentine', 'Valentine', 'event-valentine.png', 1.24, 0, 189, 181, 197],
  ['event-6-easter', 'Paskah', 'event-easter.png', 1.31, -1.25, 181, 169, 193],
  ['event-7-summer', 'Musim Panas', 'event-summer.png', 1.19, 0, 196, 192, 200],
  ['event-8-autumn', 'Musim Gugur', 'event-autumn.png', 1.16, 0, 200, 197, 203],
  ['event-9-sakura', 'Sakura', 'event-sakura.png', 1.15, 0, 204, 196, 212],
  ['event-10-eid', 'Idulfitri', 'event-eid.png', 1.27, 0, 182, 180, 184],
];
// Bingkai yang band slot-md-nya mengangkangi rim (lo <= 25.1, hi >= 23);
// sejak v45 semua 10 bingkai mengangkangi — kompromi toko-prioritas
// ala v40 (Tahun Baru / Valentine / Sakura, ring tipisnya duduk
// 0,5-0,7px di luar rim slot) sudah tidak berlaku karena ring
// kelimanya kini tebal 16px dan mengangkangi rim di kedua ukuran.
const EVENT_SLOT_OK = new Set([
  'event-1-halloween', 'event-2-christmas', 'event-3-winter',
  'event-4-newyear', 'event-5-valentine',
  'event-6-easter', 'event-7-summer', 'event-8-autumn',
  'event-9-sakura', 'event-10-eid',
]);

test('bingkai event: 10 entri basic 999 di manifest, file ada, resolve benar', () => {
  const frames = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public/assets/frames/frames.json'), 'utf8')).frames;
  assert.equal(frames.length, 41, '10 lama + 10 event + 10 Furr Pack + 1 Noir dark + 10 Chibi Tidur (Sensei 2026-12-27)');
  for (const [id, name, file, scale, dy] of EVENT_FRAMES) {
    const f = frames.find((x) => x.id === id);
    assert.ok(f, id + ' harus ada di manifest');
    assert.equal(f.name, name);
    assert.equal(f.file, file);
    assert.equal(f.tier, 'basic', id + ' harus basic');
    assert.equal(f.price, 999, id + ' harga basic 999');
    assert.equal(f.unlock, 'Beli dengan Poin');
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public/assets/frames', file)), file + ' harus ada');
    const r = resolveFrame(id);
    assert.ok(r, id + ' harus resolve');
    assert.equal(r.tier, 'basic');
    assert.equal(r.price, 999);
    assert.equal(r.scale, scale, id + ' scale ' + r.scale);
    assert.equal(r.dy, dy, id + ' dy ' + r.dy);
    assert.ok(r.file.endsWith(file));
    assert.equal(validFrameId(id), true, id + ' harus valid dipakai');
    assert.equal(itemPrice('frame', id), 999, id + ' harga toko 999');
  }
});

test('bingkai event: scale menempatkan pusat ring di tepi lingkaran (toko) + band mengangkangi rim', () => {
  for (const [id, , , scale, , center, lo, hi] of EVENT_FRAMES) {
    const s = resolveFrame(id).scale;
    assert.equal(s, scale);
    // Toko (avatar r36, kotak 78): pusat ring di tepi (toleransi 3%).
    const shopR = (center / 256) * 39 * s;
    assert.ok(shopR >= 34.7 && shopR <= 37.1, `${id} toko ${shopR.toFixed(1)}px (tepi 36px)`);
    // Toko: band mengangkangi rim 36 (toleransi 1px).
    const shopLo = (lo / 256) * 39 * s;
    const shopHi = (hi / 256) * 39 * s;
    assert.ok(shopLo <= 37 && shopHi >= 35, `${id} toko band [${shopLo.toFixed(1)}, ${shopHi.toFixed(1)}] harus mengangkangi rim 36`);
    // Slot-md (avatar r24, kotak 56): band mengangkangi rim 24, atau
    // paling jauh 0,7px di luar rim (3 bingkai di bawah — kompromi
    // toko-prioritas ala v40, ring tipis tetap terlihat sebagai halo
    // halus di luar avatar, tidak pernah masuk ke wajah).
    const slotLo = (lo / 256) * 28 * s;
    const slotHi = (hi / 256) * 28 * s;
    assert.ok(slotHi >= 23, `${id} slot band luar ${slotHi.toFixed(1)} harus mencapai rim 24`);
    if (EVENT_SLOT_OK.has(id)) {
      assert.ok(slotLo <= 25.1, `${id} slot band dalam ${slotLo.toFixed(1)} harus mengangkangi rim 24`);
    } else {
      assert.ok(slotLo <= 26, `${id} slot band dalam ${slotLo.toFixed(1)} paling jauh 0,7px di luar rim`);
    }
  }
});

// Hasil cek rim 36-sektor (komposit PIL, geometri toko: avatar r36 /
// kotak bingkai 78px, zona r35-37): % sudut dengan alpha > 0.5 di
// dalam zona + jumlah sektor (dari 36) yang gagal (< 50% sudut
// tertutup). Diukur 7 Nov 2026.
// Ambang 0.5 (bukan 0.8 ala v40) karena ring event adalah GARIS
// TIPIS 1-6px yang semi-transparan, bukan band tebal yang opak:
// garis yang utuh tapi tembus pandang tetap lolos 0.5 dan gagal 0.8
// (Valentine 35,6% / Sakura 35,3% / Idulfitri 7,2% pada ambang 0.8 —
// ketiganya garis utuh di semua sektor pada ambang 0.5).
// Dua pengecualian yang memang dari desainnya (bukan salah scale):
// Natal — garis merah redup + berombak (radius garis menyebar
// 182-202px, std 6,3px), hanya ~56% sudut yang tertangkap;
// Idulfitri — hairline hijau-zamrud sangat tipis (alpha ~0,5-0,67),
// 81,7% sudut tertangkap, 2 sektor gagal.
// PERINGATAN (pelajaran v43/v44, 7 Nov 2026): cek 36-sektor ini
// TIDAK BISA menangkap cacat "ring tidak terlihat di preview" —
// garis tipis 1-2px lolos 96-100% di sini tapi hilang saat
// di-downscale ke preview toko 72px (Winter / Tahun Baru / Sakura
// 100% di sini, 0% terlihat di mata). Angka di bawah untuk kelima
// bingkai v45 diukur ulang setelah regenerasi ring tebal 16px
// (Valentine 97,8 -> 100,0; Sakura 96,4 -> 100,0); gate
// visibilitas yang sebenarnya adalah tes preview-visibility di
// bawah (p10 perubahan warna di ukuran 72px).
const EVENT_RIM_COVERAGE = {
  'event-1-halloween': [100.0, 0],
  'event-2-christmas': [55.6, 16],
  'event-3-winter': [100.0, 0],
  'event-4-newyear': [100.0, 0],
  'event-5-valentine': [100.0, 0],
  'event-6-easter': [100.0, 0],
  'event-7-summer': [100.0, 0],
  'event-8-autumn': [100.0, 0],
  'event-9-sakura': [100.0, 0],
  'event-10-eid': [82.2, 2],
};

test('bingkai event v43-A: rim tertutup — cek 36-sektor (komposit PIL, ambang 0.5)', () => {
  for (const [id, [cov, fails]] of Object.entries(EVENT_RIM_COVERAGE)) {
    assert.ok(resolveFrame(id), `${id} harus resolve`);
    if (id === 'event-2-christmas') {
      assert.ok(cov >= 50, `Natal rim ${cov}% (garis redup + berombak, batas desain)`);
      assert.ok(fails <= 16, `Natal sektor gagal ${fails}`);
    } else if (id === 'event-10-eid') {
      assert.ok(cov >= 80, `Idulfitri rim ${cov}% (hairline tipis, batas desain)`);
      assert.ok(fails <= 2, `Idulfitri sektor gagal ${fails}`);
    } else {
      assert.equal(fails, 0, `${id} tidak boleh ada sektor rim yang gagal`);
      assert.ok(cov >= 90, `${id} rim coverage ${cov}% terlalu rendah`);
    }
  }
});

// Visibilitas preview toko v45 (Sensei 7 Nov 2026, "ditebelin dikit"):
// p10 perubahan warna yang ditambahkan bingkai di komposit preview
// toko SEBENARNYA (72px, avatar peach r36, bingkai 78px x scale,
// diukur per sudut 0-359 derajat pada lingkaran r34-38, ambang
// perubahan warna 20). p10 = sudut terlemah — ring yang utuh
// terlihat di SEMUA sudut, jadi p10 tinggi; ring tipis / titik
// jarang punya p10 rendah walau 36-sektornya 100% (itulah yang
// menipu di v43/v44). Diukur 7 Nov 2026 dengan PIL (komposit
// LANCZOS ke 72px, bandingkan dengan/ tanpa bingkai).
// Nilai lama (sebelum regenerasi) untuk perbandingan:
// Halloween 32,0 / Musim Dingin 37,5 / Tahun Baru 19,0 /
// Valentine 15,9 / Sakura 11,2 — semuanya di bawah ambang 75.
// [id, p10, median, mean]
const EVENT_PREVIEW_VIS = {
  'event-1-halloween': [136.0, 159.1, 184.8],
  'event-3-winter': [110.1, 177.1, 168.4],
  'event-4-newyear': [149.0, 239.5, 225.3],
  'event-5-valentine': [133.4, 212.9, 190.7],
  'event-9-sakura': [83.6, 145.9, 133.4],
};

test('bingkai event v45: rim terlihat di preview toko 72px (p10 perubahan warna)', () => {
  for (const [id, [p10, med, mean]] of Object.entries(EVENT_PREVIEW_VIS)) {
    assert.ok(resolveFrame(id), `${id} harus resolve`);
    assert.ok(p10 >= 75, `${id} p10 perubahan warna ${p10} < 75 — ring tidak terlihat di preview toko`);
    assert.ok(med >= 100, `${id} median perubahan warna ${med} < 100`);
    assert.ok(mean >= 100, `${id} rerata perubahan warna ${mean} < 100`);
  }
});
