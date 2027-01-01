'use strict';
// Aturan dadu Ludo Jahat — revisi (Sensei 2026-11-10): boost endgame
// (1 di sangkar + 3 finish -> 75%), hoki petir +10 poin ADITIF di atas
// tier caster (bukan 80% tetap), racun = debuff global -20% peluang 6
// (target juga bagi 2). Stacking: tier dasar + boost - debuff, clamp
// [0, 1]; cap 6 (maks 3x/giliran) tetap dicek pertama. Semua batas
// distribusi diuji dengan rand deterministik (mid-bucket + batas enam).
const test = require('node:test');
const assert = require('node:assert/strict');
const ludo = require('../game/ludo');

function jahat() { return ludo.newGame(undefined, 'jahat'); }
function setTrack(st, player, token, progress) {
  st.players[player].tokens[token].progress = progress;
}
// 1 di sangkar + N finish: token 0 di sangkar, token 1..N di home (56),
// sisanya di jalur (progress 10, 20).
function setEndgame(st, player, finished) {
  const t = st.players[player].tokens;
  t[0].progress = -1;
  for (let i = 0; i < 3; i++) t[i + 1].progress = i < finished ? 56 : 10 + i * 10;
}

// ---------- boost endgame ----------
test('boost endgame: 1 di sangkar + 3 finish -> 6:75%, 1-5:5% tiap angka', () => {
  const st = jahat();
  st.turn = 0;
  setEndgame(st, 0, 3);
  assert.equal(ludo.rollDice(st, () => 0.0), 6);
  assert.equal(ludo.rollDice(st, () => 0.74), 6);
  assert.equal(ludo.rollDice(st, () => 0.75), 1);
  assert.equal(ludo.rollDice(st, () => 0.79), 1);
  assert.equal(ludo.rollDice(st, () => 0.80), 2);
  assert.equal(ludo.rollDice(st, () => 0.85), 3);
  assert.equal(ludo.rollDice(st, () => 0.90), 4);
  assert.equal(ludo.rollDice(st, () => 0.95), 5);
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

test('boost endgame: 1 di sangkar + 2 finish -> tetap dadu adil (bukan 75%)', () => {
  const st = jahat();
  st.turn = 0;
  setEndgame(st, 0, 2);
  assert.equal(ludo.rollDice(st, () => 0.0), 6);
  assert.equal(ludo.rollDice(st, () => 0.16), 6);
  assert.equal(ludo.rollDice(st, () => 0.17), 1);
  assert.equal(ludo.rollDice(st, () => 0.5), 3);
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

test('boost endgame: 2 di sangkar + 2 finish -> tier 40% biasa', () => {
  const st = jahat();
  st.turn = 0;
  setTrack(st, 0, 0, -1);
  setTrack(st, 0, 1, -1);
  setTrack(st, 0, 2, 56);
  setTrack(st, 0, 3, 56);
  assert.equal(ludo.rollDice(st, () => 0.0), 6);
  assert.equal(ludo.rollDice(st, () => 0.39), 6);
  assert.equal(ludo.rollDice(st, () => 0.40), 1);
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

// ---------- hoki petir aditif ----------
test('hoki petir: 4 di sangkar 75% -> 85% (sisa 3% tiap angka)', () => {
  const st = jahat();
  st.turn = 0;
  st.boltLuck[0] = 2;
  assert.equal(ludo.rollDice(st, () => 0.84), 6);
  assert.equal(ludo.rollDice(st, () => 0.85), 1);
  assert.equal(ludo.rollDice(st, () => 0.87), 1);
  assert.equal(ludo.rollDice(st, () => 0.88), 2);
  assert.equal(ludo.rollDice(st, () => 0.96), 4);
  assert.equal(ludo.rollDice(st, () => 0.97), 5);
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

test('hoki petir: 3 di sangkar 60% -> 70% (sisa 6% tiap angka)', () => {
  const st = jahat();
  st.turn = 0;
  setTrack(st, 0, 0, 10);
  st.boltLuck[0] = 2;
  assert.equal(ludo.rollDice(st, () => 0.69), 6);
  assert.equal(ludo.rollDice(st, () => 0.70), 1);
  assert.equal(ludo.rollDice(st, () => 0.75), 1);
  assert.equal(ludo.rollDice(st, () => 0.76), 2);
  assert.equal(ludo.rollDice(st, () => 0.82), 3);
  assert.equal(ludo.rollDice(st, () => 0.88), 4);
  assert.equal(ludo.rollDice(st, () => 0.94), 5);
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

test('hoki petir: 2 di sangkar 40% -> 50% (sisa 10% tiap angka)', () => {
  const st = jahat();
  st.turn = 0;
  setTrack(st, 0, 0, 10);
  setTrack(st, 0, 1, 20);
  st.boltLuck[0] = 2;
  assert.equal(ludo.rollDice(st, () => 0.49), 6);
  assert.equal(ludo.rollDice(st, () => 0.50), 1);
  assert.equal(ludo.rollDice(st, () => 0.59), 1);
  assert.equal(ludo.rollDice(st, () => 0.60), 2);
  assert.equal(ludo.rollDice(st, () => 0.70), 3);
  assert.equal(ludo.rollDice(st, () => 0.80), 4);
  assert.equal(ludo.rollDice(st, () => 0.90), 5);
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

test('hoki petir: 1 di sangkar 16,7% -> 26,7%', () => {
  const st = jahat();
  st.turn = 0;
  setTrack(st, 0, 0, 10);
  setTrack(st, 0, 1, 20);
  setTrack(st, 0, 2, 30);
  st.boltLuck[0] = 2;
  assert.equal(ludo.rollDice(st, () => 0.26), 6);
  assert.equal(ludo.rollDice(st, () => 0.27), 1);
  assert.equal(ludo.rollDice(st, () => 0.40), 1);
  assert.equal(ludo.rollDice(st, () => 0.42), 2);
  assert.equal(ludo.rollDice(st, () => 0.57), 3);
  assert.equal(ludo.rollDice(st, () => 0.71), 4);
  assert.equal(ludo.rollDice(st, () => 0.86), 5);
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

test('hoki petir: endgame 75% -> 85%', () => {
  const st = jahat();
  st.turn = 0;
  setEndgame(st, 0, 3);
  st.boltLuck[0] = 2;
  assert.equal(ludo.rollDice(st, () => 0.84), 6);
  assert.equal(ludo.rollDice(st, () => 0.85), 1);
  assert.equal(ludo.rollDice(st, () => 0.97), 5);
});

// ---------- racun: debuff global -20% + target bagi 2 ----------
test('racun: resolveAttack menyebar -20% ke semua kecuali caster; target juga bagi 2', () => {
  const st = jahat();
  ludo.enterAttack(st, 'poison', 0, 17, { ok: true });
  assert.equal(ludo.resolveAttack(st, { player: 2 }).ok, true);
  assert.deepEqual(st.poisoned, [0, 3, 3, 3], 'caster kebal, sisanya -20%');
  assert.deepEqual(st.poisonHalved, [0, 0, 3, 0], 'hanya target yang bagi 2');
});

test('racun: kursi tidak aktif tidak kena debuff', () => {
  const st = ludo.newGame(['red', 'green', 'yellow'], 'jahat');
  ludo.enterAttack(st, 'poison', 0, 17, { ok: true });
  assert.equal(ludo.resolveAttack(st, { player: 2 }).ok, true);
  assert.deepEqual(st.poisoned, [0, 3, 3, 0], 'biru mati tidak kena');
  assert.deepEqual(st.poisonHalved, [0, 0, 3, 0]);
});

test('racun: target 4 di sangkar 75% -> 55% (sisa 9% tiap angka); hasil tetap bagi 2', () => {
  const st = jahat();
  st.turn = 0;
  st.poisoned[0] = 3;
  st.poisonHalved[0] = 3;
  assert.equal(ludo.rollDice(st, () => 0.54), 6);
  assert.equal(ludo.rollDice(st, () => 0.55), 1);
  assert.equal(ludo.rollDice(st, () => 0.60), 1);
  assert.equal(ludo.rollDice(st, () => 0.68), 2);
  assert.equal(ludo.rollDice(st, () => 0.77), 3);
  assert.equal(ludo.rollDice(st, () => 0.86), 4);
  assert.equal(ludo.rollDice(st, () => 0.95), 5);
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
  assert.equal(ludo.poisonedRoll(6), 3, 'dadu asli 6 tetap dibagi 2');
});

test('racun: non-target hanya -20% (tanpa bagi 2)', () => {
  const st = jahat();
  st.turn = 0;
  st.poisoned[0] = 3;
  // poisonHalved[0] tetap 0: bukan target -> roll tidak dibagi 2
  // (doLudoRoll hanya membagi bila poisonHalved > 0 — lihat tes sumber).
  assert.equal(ludo.rollDice(st, () => 0.54), 6);
  assert.equal(ludo.rollDice(st, () => 0.55), 1);
});

test('racun: clamp 0% — tier 16,7% - 20% tidak bisa dapat 6 sama sekali', () => {
  const st = jahat();
  st.turn = 0;
  setTrack(st, 0, 0, 10);
  setTrack(st, 0, 1, 20);
  setTrack(st, 0, 2, 30);
  st.poisoned[0] = 3;
  for (let i = 0; i < 20; i++) {
    const d = ludo.rollDice(st, () => i / 20);
    assert.ok(d >= 1 && d <= 5, `clamp: harus 1-5, dapat ${d}`);
  }
  assert.equal(ludo.rollDice(st, () => 0.0), 1);
  assert.equal(ludo.rollDice(st, () => 0.19), 1);
  assert.equal(ludo.rollDice(st, () => 0.2), 2);
  assert.equal(ludo.rollDice(st, () => 0.4), 3);
  assert.equal(ludo.rollDice(st, () => 0.6), 4);
  assert.equal(ludo.rollDice(st, () => 0.8), 5);
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

// ---------- stacking: dasar + boost - debuff ----------
test('stacking: tier 75% + hoki 10 - racun 20 = 65% (sisa 7% tiap angka)', () => {
  const st = jahat();
  st.turn = 0;
  st.boltLuck[0] = 2;
  st.poisoned[0] = 3;
  assert.equal(ludo.rollDice(st, () => 0.64), 6);
  assert.equal(ludo.rollDice(st, () => 0.65), 1);
  assert.equal(ludo.rollDice(st, () => 0.71), 1);
  assert.equal(ludo.rollDice(st, () => 0.72), 2);
  assert.equal(ludo.rollDice(st, () => 0.79), 3);
  assert.equal(ludo.rollDice(st, () => 0.86), 4);
  assert.equal(ludo.rollDice(st, () => 0.93), 5);
  assert.equal(ludo.rollDice(st, () => 0.99), 5);
});

// ---------- durasi + refresh ----------
test('racun: debuff + bagi 2 berkurang di akhir giliran pemilik (3 -> 2 -> 1 -> 0)', () => {
  const st = jahat();
  st.poisoned[1] = 3;
  st.poisonHalved[1] = 3;
  st.turn = 0;
  ludo.endTurn(st); // merah -> hijau (korban belum jalan)
  assert.equal(st.poisoned[1], 3);
  assert.equal(st.poisonHalved[1], 3);
  ludo.endTurn(st); // hijau berakhir: 3 -> 2
  assert.equal(st.poisoned[1], 2);
  assert.equal(st.poisonHalved[1], 2);
  ludo.endTurn(st); ludo.endTurn(st); ludo.endTurn(st); // kembali ke hijau
  ludo.endTurn(st); // hijau berakhir: 2 -> 1
  assert.equal(st.poisoned[1], 1);
  assert.equal(st.poisonHalved[1], 1);
  ludo.endTurn(st); ludo.endTurn(st); ludo.endTurn(st); // kembali ke hijau
  ludo.endTurn(st); // hijau berakhir: 1 -> 0
  assert.equal(st.poisoned[1], 0);
  assert.equal(st.poisonHalved[1], 0);
});

// ---------- cap 6 tetap pertama ----------
test('cap 6: endgame + hoki aktif tetap tidak dapat 6 setelah 3x enam', () => {
  const st = jahat();
  st.turn = 0;
  setEndgame(st, 0, 3);
  st.boltLuck[0] = 2;
  st.sixCount = 3;
  for (let i = 0; i < 20; i++) {
    const d = ludo.rollDice(st, () => i / 20);
    assert.ok(d >= 1 && d <= 5, `cap: harus 1-5, dapat ${d}`);
  }
});

// ---------- snapshot ----------
test('toClient: effects membawa poisonHalved; effectTurns membawa boltLuckBonusPct (bukan 80%)', () => {
  const st = jahat();
  st.poisoned[1] = 3;
  st.poisonHalved[2] = 2;
  st.boltLuck[0] = 2;
  const snap = ludo.toClient(st, 0);
  assert.deepEqual(snap.effects.poisoned, [0, 3, 0, 0]);
  assert.deepEqual(snap.effects.poisonHalved, [0, 0, 2, 0]);
  assert.deepEqual(snap.effects.boltLuck, [2, 0, 0, 0]);
  assert.equal(snap.effectTurns.boltLuckBonusPct, 10);
  assert.equal(snap.effectTurns.boltLuckPct, undefined, 'field 80% lama hilang');
  assert.equal(ludo.BOLT_LUCK_BONUS, 0.10);
  assert.equal(ludo.POISON_SIX_DEBUFF, 0.20);
  assert.equal(ludo.BOLT_LUCK_SIX_CHANCE, undefined, 'konstanta 80% lama hilang');
});

// ---------- source-level: server halving + archetype labels ----------
// The dice cannot be seeded over plain WS, so the doLudoRoll halving
// condition is pinned at source level (same pattern as the dead-code
// trap in test/ludo_attack_server.test.js).
const fs = require('fs');
const path = require('path');
const serverJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('server.js: doLudoRoll halves ONLY the picked target (poisonHalved), never the whole debuff', () => {
  assert.ok(serverJs.includes('st.dice = st.poisonHalved[st.turn] > 0 ? ludo.poisonedRoll(real) : real;'),
    'halving condition reads poisonHalved');
  assert.ok(serverJs.includes('} else if (st.poisonHalved[st.turn] > 0) {'),
    'halved-roll log line reads poisonHalved');
  assert.ok(!serverJs.includes('st.poisoned[st.turn] > 0'),
    'no roll path reads poisoned as the halving flag anymore');
});

test('server.js + app.js: attack labels carry the archetype (Sensei 2026-11-10)', () => {
  const labels = {
    fire: '🔥 Api — Knockback',
    ice: '❄️ Es — Petrified',
    poison: '☠️ Racun — Debuff',
    bolt: '⚡ Petir — Disabler',
  };
  for (const [kind, label] of Object.entries(labels)) {
    assert.ok(serverJs.includes(`${kind}: '${label}'`), `server ATTACK_LABEL ${kind}`);
    assert.ok(appJs.includes(`${kind}: '${label}'`), `client attack names ${kind}`);
  }
  assert.ok(!serverJs.includes('ATTACK_ID'), 'ATTACK_ID renamed to ATTACK_LABEL');
  assert.ok(serverJs.includes('mendarat di block ${ATTACK_LABEL[kind]}!'), 'trigger log uses the label');
  assert.ok(appJs.includes('Serangan ☠️ Racun — Debuff! Pilih warna lawan'), 'poison trigger status carries the label');
  assert.ok(appJs.includes('Serangan ${LUDO_ATTACK_NAMES[st.attack.kind]}!'), 'fire/ice/bolt trigger status uses the label map');
});
