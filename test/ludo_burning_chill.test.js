'use strict';
// Ludo Jahat: Burning + Chill (Sensei 2026-11-11, batch Ludo).
// Burning (Api): a fire victim sent home burns for 2 owner-turns and
// cannot exit the base while burning. Chill (Es): the tokens on the
// track squares next to a frozen target chill for 2 owner-turns and
// cannot move (like frozen). Both mirror st.frozen[seat][token] and
// tick down at the end of the owner's turn.
// Engine tests (game/ludo.js) + source-level defense checks
// (server.js): a defended fire/ice never reaches resolveAttack, so no
// burning / freeze / chill applies at all.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('path');
const ludo = require('../game/ludo');

const serverJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

function jahat() { return ludo.newGame(undefined, 'jahat'); }
function setTrack(st, player, token, progress) {
  st.players[player].tokens[token].progress = progress;
}
// Put the turn holder's token on an absolute track square: progress =
// (abs - startOffset + 52) % 52.
function setAbs(st, player, token, abs) {
  const start = ludo.START_OFFSETS[player];
  setTrack(st, player, token, (abs - start + 52) % 52);
}
function fireAt(st, caster, victimPlayer, victimToken, block) {
  ludo.enterAttack(st, 'fire', caster, block || 4, { ok: true });
  return ludo.resolveAttack(st, { player: victimPlayer, token: victimToken });
}
function iceAt(st, caster, victimPlayer, victimToken, block) {
  ludo.enterAttack(st, 'ice', caster, block || 43, { ok: true });
  return ludo.resolveAttack(st, { player: victimPlayer, token: victimToken });
}

// ---------- state ----------
test('state: burning + chill exist, all zero (jahat + normal); toClient sends them', () => {
  for (const st of [jahat(), ludo.newGame()]) {
    assert.deepEqual(st.burning, [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
    assert.deepEqual(st.chill, [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  }
  const snap = ludo.toClient(jahat(), 0);
  assert.deepEqual(snap.effects.burning, [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  assert.deepEqual(snap.effects.chill, [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  // Durations (Sensei 2026-11-11): burning 2, chill 2 — the client
  // renders texts from these, never hardcoded numbers.
  assert.equal(snap.effectTurns.burning, 2);
  assert.equal(snap.effectTurns.chill, 2);
  // Freeze is untouched by the new effects.
  assert.equal(snap.effectTurns.freeze, 4);
});

// ---------- fire: burning ----------
test('api: korban pulang ke base + burning=2 + beku hilang + event cast/hit', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  st.frozen[1][0] = 2;
  const r = fireAt(st, 0, 1, 0);
  assert.equal(r.ok, true);
  assert.equal(st.players[1].tokens[0].progress, -1);
  assert.equal(st.burning[1][0], 2);
  assert.equal(st.frozen[1][0], 0, 'a burned token goes home clean — its freeze ends');
  assert.deepEqual(st.burning[1].slice(1), [0, 0, 0], 'other tokens untouched');
  const kinds = st.animEvents.map((e) => `${e.kind}:${e.attack}`);
  assert.ok(kinds.includes('attack_cast:fire'));
  assert.ok(kinds.includes('attack_hit:fire'));
});

test('api: burning refresh ke 2 bila kena Api lagi (tidak menumpuk)', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  fireAt(st, 0, 1, 0);
  assert.equal(st.burning[1][0], 2);
  st.burning[1][0] = 1; // sudah berjalan 1 giliran
  setTrack(st, 1, 0, 10); // korban sudah pulang; taruh lagi di track
  fireAt(st, 0, 1, 0);
  assert.equal(st.burning[1][0], 2, 'refresh, never stacks');
});

// ---------- fire: defended ----------
test('api: korban yang ditangkis (kartu defense / Shield) → burning tetap 0', () => {
  // A defended fire/ice never reaches resolveAttack: the defense
  // prompt (resolveCardDefense) and the shield block (doLudoAttack)
  // both return before any engine resolve — so no burning applies.
  // Shield block: from the shield check to the options check, no
  // resolve/apply call, and the hit is marked blocked.
  const shieldSrc = serverJs.slice(
    serverJs.indexOf("if ((atk.kind === 'fire' || atk.kind === 'ice') && st.shield"),
    serverJs.indexOf('const options = cd ? cards.defenseOptions'),
  );
  assert.ok(shieldSrc.includes('blocked: true'), 'shield block plays a blocked hit');
  assert.ok(!shieldSrc.includes('resolveAttack'), 'shield block never resolves the attack');
  assert.ok(!shieldSrc.includes('applyLudoAttack'), 'shield block never applies the attack');
  // Defense prompt: the defended branch clears the attack and resumes
  // the move without applying it — and touches no effect state.
  const defSrc = serverJs.slice(
    serverJs.indexOf('if (defended.includes(victimSeat))'),
    serverJs.indexOf('applyLudoAttack(room, st.attack, pd.resume.target, pending);'),
  );
  assert.ok(defSrc.includes('ludo.clearAttack(st);'), 'defended attack is cleared');
  assert.ok(defSrc.includes('return;'), 'defended branch returns before applying');
  assert.ok(!defSrc.includes('applyLudoAttack'), 'defended branch never applies the attack');
  assert.ok(!/st\.(burning|frozen|chill)/.test(defSrc), 'defended branch touches no effect state');
});

// ---------- ice: chill ----------
test('es: target beku 4; tetangga track ±1 kena chill=2 (semua warna, lawan+kawan)', () => {
  const st = jahat();
  // Target: hijau token 0 di abs 22 (progress 9).
  setAbs(st, 1, 0, 22);
  // Tetangga abs 21 (petak AMAN — chill mengabaikan petak aman):
  // kawan target (hijau token 1).
  setAbs(st, 1, 1, 21);
  // Tetangga abs 23: token caster sendiri (merah token 0).
  setAbs(st, 0, 0, 23);
  // Jauh dari target: kuning token 0 di abs 4 — tidak kena.
  setAbs(st, 2, 0, 4);
  // Base / home column / finish — tidak punya abs, tidak kena.
  setTrack(st, 3, 0, -1);
  setTrack(st, 3, 1, 51);
  setTrack(st, 3, 2, 56);
  const r = iceAt(st, 0, 1, 0);
  assert.equal(r.ok, true);
  assert.equal(st.frozen[1][0], 4, 'target beku 4 (tetap)');
  assert.equal(st.chill[1][0], 0, 'target sendiri tidak kena chill — ia beku');
  assert.equal(st.chill[1][1], 2, 'kawan di petak aman tetap kena chill');
  assert.equal(st.chill[0][0], 2, 'token caster sendiri di sebelah target kena chill');
  assert.equal(st.chill[2][0], 0, 'bidak jauh tidak kena');
  assert.equal(st.chill[3][0], 0, 'bidak di base tidak kena');
  assert.equal(st.chill[3][1], 0, 'bidak di home column tidak kena');
  assert.equal(st.chill[3][2], 0, 'bidak di finish tidak kena');
  const kinds = st.animEvents.map((e) => `${e.kind}:${e.attack}`);
  assert.ok(kinds.includes('attack_cast:ice'));
  assert.ok(kinds.includes('attack_hit:ice'));
});

test('es: petak kosong di sebelah target = tidak ada yang kena chill', () => {
  const st = jahat();
  setAbs(st, 1, 0, 22); // target, tetangga abs 21 + 23 kosong
  iceAt(st, 0, 1, 0);
  assert.equal(st.frozen[1][0], 4);
  assert.deepEqual(st.chill, [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
});

test('es: es kedua refresh freeze 4 + chill 2 (tidak menumpuk)', () => {
  const st = jahat();
  setAbs(st, 1, 0, 22);
  setAbs(st, 1, 1, 21);
  iceAt(st, 0, 1, 0);
  assert.equal(st.frozen[1][0], 4);
  assert.equal(st.chill[1][1], 2);
  st.frozen[1][0] = 1;
  st.chill[1][1] = 1;
  iceAt(st, 0, 1, 0);
  assert.equal(st.frozen[1][0], 4, 'freeze refresh, never stacks');
  assert.equal(st.chill[1][1], 2, 'chill refresh, never stacks');
});

test('es: defense target (Anti-Beku/Absolute) → freeze + semua chill batal', () => {
  // Same defended branch as fire: it clears the attack without ever
  // resolving it, so neither the freeze nor any neighbour chill is
  // applied. The source check pins that whole branch.
  const defSrc = serverJs.slice(
    serverJs.indexOf('if (defended.includes(victimSeat))'),
    serverJs.indexOf('applyLudoAttack(room, st.attack, pd.resume.target, pending);'),
  );
  assert.ok(!defSrc.includes('applyLudoAttack'), 'defended ice never applies');
  assert.ok(!/st\.(burning|frozen|chill)/.test(defSrc), 'defended ice touches no effect state');
});

// ---------- movement validation ----------
test('gerak: bidak burning tidak bisa exit base (roll 6); bidak burning di track tetap bisa jalan', () => {
  const st = jahat();
  setTrack(st, 0, 1, 10);
  st.burning[0][0] = 2; // token 0 di base, terbakar
  const moves = ludo.legalMoves(st, 0, 6, 6);
  assert.ok(!moves.some((m) => m.token === 0), 'bidak burning tidak bisa keluar base');
  assert.ok(moves.some((m) => m.token === 1 && m.kind === 'move'), 'bidak lain tetap jalan');
  // Burning di track bukan larangan jalan — hanya exit base yang diblokir.
  setTrack(st, 0, 0, 10);
  st.burning[0][0] = 2;
  const moves2 = ludo.legalMoves(st, 0, 3, 3);
  assert.ok(moves2.some((m) => m.token === 0 && m.to === 13), 'bidak burning di track bisa jalan');
});

test('gerak: bidak chill/beku tidak bisa jalan', () => {
  const st = jahat();
  setTrack(st, 0, 0, 10);
  setTrack(st, 0, 1, 10);
  setTrack(st, 0, 2, 10);
  st.chill[0][0] = 2;
  st.frozen[0][1] = 2;
  const moves = ludo.legalMoves(st, 0, 3, 3);
  assert.ok(!moves.some((m) => m.token === 0), 'bidak chill tidak bisa jalan');
  assert.ok(!moves.some((m) => m.token === 1), 'bidak beku tidak bisa jalan');
  assert.ok(moves.some((m) => m.token === 2), 'bidak bersih tetap jalan');
});

// ---------- counters tick down ----------
test('counter: burning + chill berkurang di akhir giliran pemilik (2 giliran penuh)', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  st.burning[1][0] = 2;
  st.chill[1][0] = 2;
  st.turn = 0; // giliran merah; korban hijau menunggu
  ludo.endTurn(st); // merah -> hijau (korban belum jalan)
  assert.equal(st.turn, 1);
  assert.equal(st.burning[1][0], 2, 'belum berkurang sebelum giliran pemilik berakhir');
  assert.equal(st.chill[1][0], 2);
  assert.equal(ludo.legalMoves(st, 1, 6, 6).some((m) => m.token === 0), false);
  ludo.endTurn(st); // hijau ke-1 berakhir: 2 -> 1
  assert.equal(st.burning[1][0], 1);
  assert.equal(st.chill[1][0], 1);
  ludo.endTurn(st); ludo.endTurn(st); ludo.endTurn(st); // kembali ke hijau (ke-2)
  assert.equal(st.turn, 1);
  assert.equal(st.burning[1][0], 1);
  assert.equal(ludo.legalMoves(st, 1, 3, 3).some((m) => m.token === 0), false);
  ludo.endTurn(st); // hijau ke-2 berakhir: 1 -> 0
  assert.equal(st.burning[1][0], 0);
  assert.equal(st.chill[1][0], 0);
  ludo.endTurn(st); ludo.endTurn(st); ludo.endTurn(st); // kembali ke hijau (ke-3)
  assert.equal(st.turn, 1);
  assert.equal(ludo.legalMoves(st, 1, 3, 3).some((m) => m.token === 0), true);
});

// ---------- mirror of frozen: going home clears the effect ----------
// (Asumsi pola cermin beku — bila Tim Server tidak membersihkan
// burning/chill saat bidak pulang, tes ini perlu disesuaikan.)
test('cermin beku: korban Api yang sedang chill pulang bersih + burning=2', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10);
  st.chill[1][0] = 2;
  fireAt(st, 0, 1, 0);
  assert.equal(st.players[1].tokens[0].progress, -1);
  assert.equal(st.burning[1][0], 2);
  assert.equal(st.chill[1][0], 0, 'chill hilang saat bidak pulang (seperti beku)');
});

test('cermin beku: bidak burning/chill yang dimakan pulang bersih', () => {
  const st = jahat();
  setTrack(st, 1, 0, 10); // hijau abs 23
  st.burning[1][0] = 2;
  st.chill[1][0] = 2;
  setTrack(st, 0, 0, 22); // merah abs 22, selangkah sebelum hijau
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.ok, true);
  assert.equal(r.captured.length, 1);
  assert.equal(st.players[1].tokens[0].progress, -1);
  assert.equal(st.burning[1][0], 0, 'burning hilang saat dimakan (seperti beku)');
  assert.equal(st.chill[1][0], 0, 'chill hilang saat dimakan (seperti beku)');
});

// ---------- wraparound ----------
// (Track adalah loop 52 petak — tetangga abs 51 adalah abs 50 dan abs 0.
// Sisi lain (target abs 0 → tetangga abs 51) tidak terjangkau lewat
// serangan Es yang legal: abs 0 adalah petak aman, jadi tidak pernah
// bisa jadi target.)
test('es: wraparound — target abs 51, tetangga abs 50 + abs 0 kena chill', () => {
  const st = jahat();
  setAbs(st, 1, 0, 51); // target hijau di abs 51
  setAbs(st, 2, 0, 50); // kuning di abs 50 (tetangga kiri)
  setAbs(st, 0, 0, 0); // merah di abs 0 (tetangga kanan, wrap)
  iceAt(st, 0, 1, 0);
  assert.equal(st.frozen[1][0], 4);
  assert.equal(st.chill[2][0], 2, 'abs 50 bertetangga dengan abs 51');
  assert.equal(st.chill[0][0], 2, 'abs 0 bertetangga dengan abs 51 (wrap)');
});
