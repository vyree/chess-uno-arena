'use strict';
// Ludo capture choice (Sensei 2026-11-10, fix 2): landing on several
// enemy pawns eats exactly ONE — the attacker picks which. A single
// victim is still auto-captured; a defended (spared) victim is never
// offered; the choice request mutates nothing until it resolves.
// Fix 3 (shield blocks capture) lives in the same file, second block.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');
const ludo = require('../game/ludo');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const appJs = read('public/app.js');
const serverJs = read('server.js');

function fresh() { return ludo.newGame(['red', 'green', 'yellow', 'blue'], 'jahat'); }
function setTrack(st, player, token, progress) {
  st.players[player].tokens[token].progress = progress;
}
// Landing square abs 9 (non-safe): red token 0 walks 8 -> 9.
// Victims parked on abs 9: green p48, yellow p35, blue p22.
function twoVictims() {
  const st = fresh();
  setTrack(st, 0, 0, 8);
  setTrack(st, 1, 0, 48); // green abs (13+48)%52 = 9
  setTrack(st, 2, 0, 35); // yellow abs (26+35)%52 = 9
  return st;
}
function threeVictims() {
  const st = twoVictims();
  setTrack(st, 3, 0, 22); // blue abs (39+22)%52 = 9
  return st;
}

// ---------- engine: choice ----------
test('capture: 2 victims on the square -> needsChoice, board untouched', () => {
  const st = twoVictims();
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.ok, false);
  assert.equal(r.needsChoice, true);
  assert.equal(r.error, 'pilih korban');
  assert.deepEqual(
    r.victims.map((v) => [v.player, v.token]),
    [[1, 0], [2, 0]],
  );
  // Nothing moved: the mover is still at 8, both victims at abs 9.
  assert.equal(st.players[0].tokens[0].progress, 8);
  assert.equal(st.players[1].tokens[0].progress, 48);
  assert.equal(st.players[2].tokens[0].progress, 35);
  assert.equal(st.captures[0], 0, 'no meal counted before the choice');
});

test('capture: choosing one victim eats ONLY that one', () => {
  const st = twoVictims();
  const r = ludo.applyMove(st, 0, 0, 1, 1, undefined, { player: 2, token: 0 });
  assert.equal(r.ok, true);
  assert.equal(r.captured.length, 1);
  assert.deepEqual([r.captured[0].player, r.captured[0].token], [2, 0]);
  assert.equal(st.players[0].tokens[0].progress, 9, 'mover lands');
  assert.equal(st.players[2].tokens[0].progress, -1, 'chosen victim goes home');
  assert.equal(st.players[1].tokens[0].progress, 48, 'unchosen victim stays');
  assert.equal(st.captures[0], 1);
  // The single capture still grants the bonus roll.
  const f = ludo.afterMoveFlow(st, r);
  assert.equal(f.extra, true);
});

test('capture: choosing the other victim eats the other one', () => {
  const st = twoVictims();
  const r = ludo.applyMove(st, 0, 0, 1, 1, undefined, { player: 1, token: 0 });
  assert.equal(r.ok, true);
  assert.equal(st.players[1].tokens[0].progress, -1);
  assert.equal(st.players[2].tokens[0].progress, 35);
});

test('capture: 3 victims (2 colors + 1 more) -> all three offered', () => {
  const st = threeVictims();
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.needsChoice, true);
  assert.equal(r.victims.length, 3);
  const picked = ludo.applyMove(st, 0, 0, 1, 1, undefined, { player: 3, token: 0 });
  assert.equal(picked.ok, true);
  assert.equal(picked.captured.length, 1);
  assert.equal(st.players[3].tokens[0].progress, -1);
  assert.equal(st.players[1].tokens[0].progress, 48);
  assert.equal(st.players[2].tokens[0].progress, 35);
});

test('capture: 2 pawns of the SAME color -> both offered, one eaten', () => {
  const st = fresh();
  setTrack(st, 0, 0, 8);
  setTrack(st, 1, 0, 48); // green abs 9
  setTrack(st, 1, 1, 48); // green abs 9, second pawn
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.needsChoice, true);
  assert.deepEqual(
    r.victims.map((v) => [v.player, v.token]),
    [[1, 0], [1, 1]],
  );
  const picked = ludo.applyMove(st, 0, 0, 1, 1, undefined, { player: 1, token: 1 });
  assert.equal(picked.captured.length, 1);
  assert.equal(st.players[1].tokens[0].progress, 48, 'the other green pawn stays');
  assert.equal(st.players[1].tokens[1].progress, -1);
});

test('capture: invalid choice (pawn not on the square) is rejected, board untouched', () => {
  const st = twoVictims();
  const r = ludo.applyMove(st, 0, 0, 1, 1, undefined, { player: 3, token: 0 });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'korban tidak valid');
  assert.equal(r.needsChoice, undefined);
  assert.equal(st.players[0].tokens[0].progress, 8);
  assert.equal(st.players[1].tokens[0].progress, 48);
  assert.equal(st.players[2].tokens[0].progress, 35);
});

test('capture: single victim is still auto-captured, no choice step', () => {
  const st = fresh();
  setTrack(st, 0, 0, 8);
  setTrack(st, 1, 0, 48);
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.ok, true);
  assert.equal(r.needsChoice, undefined);
  assert.equal(r.captured.length, 1);
  assert.equal(st.players[1].tokens[0].progress, -1);
});

test('capture: a spared (defended) victim is never offered; the other is auto-eaten', () => {
  const st = twoVictims();
  const r = ludo.applyMove(st, 0, 0, 1, 1, [{ player: 1, token: 0 }]);
  assert.equal(r.ok, true);
  assert.equal(r.needsChoice, undefined);
  assert.equal(r.captured.length, 1);
  assert.deepEqual([r.captured[0].player, r.captured[0].token], [2, 0]);
  assert.equal(st.players[1].tokens[0].progress, 48, 'spared victim stays');
});

test('capture: all victims spared -> no capture, mover lands alongside', () => {
  const st = twoVictims();
  const r = ludo.applyMove(st, 0, 0, 1, 1, [{ player: 1, token: 0 }, { player: 2, token: 0 }]);
  assert.equal(r.ok, true);
  assert.equal(r.captured.length, 0);
  assert.equal(st.players[0].tokens[0].progress, 9);
  assert.equal(st.players[1].tokens[0].progress, 48);
  assert.equal(st.players[2].tokens[0].progress, 35);
});

test('capture: safe square never offers a choice, nobody is eaten', () => {
  const st = fresh();
  setTrack(st, 0, 0, 7); // abs 7 -> +1 = abs 8 (safe)
  setTrack(st, 1, 0, 47); // green abs 8
  setTrack(st, 2, 0, 34); // yellow abs (26+34)%52 = 8
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.ok, true);
  assert.equal(r.needsChoice, undefined);
  assert.equal(r.captured.length, 0);
});

test('captureCandidates: lists victims on the landing square (spare excluded)', () => {
  const st = twoVictims();
  assert.deepEqual(
    ludo.captureCandidates(st, 0, 9, []).victims.map((v) => [v.player, v.token]),
    [[1, 0], [2, 0]],
  );
  assert.deepEqual(
    ludo.captureCandidates(st, 0, 9, [{ player: 2, token: 0 }]).victims.map((v) => [v.player, v.token]),
    [[1, 0]],
  );
  assert.deepEqual(ludo.captureCandidates(st, 0, 8, []).victims, [], 'safe square: none');
  assert.deepEqual(ludo.captureCandidates(st, 0, 56, []).victims, [], 'home: none');
});

test('toClient: pendingCapture is null normally, carried when parked', () => {
  const st = fresh();
  assert.equal(ludo.toClient(st, 0).pendingCapture, null);
  st.pendingCapture = {
    seat: 0, token: 0,
    victims: [{ player: 1, token: 0 }, { player: 2, token: 0 }],
    spare: [],
  };
  assert.deepEqual(ludo.toClient(st, 0).pendingCapture, {
    seat: 0, token: 0,
    victims: [{ player: 1, token: 0 }, { player: 2, token: 0 }],
  });
});

// ---------- fix 3: shield blocks capture ----------
test('shield: a shielded pawn cannot be captured — capture negated, shield consumed', () => {
  const st = twoVictims();
  st.shield[1][0] = 3; // green pawn shielded
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.ok, true);
  assert.equal(r.needsChoice, undefined, 'only one capturable victim left');
  assert.equal(r.captured.length, 1, 'the unshielded pawn is still eaten');
  assert.deepEqual([r.captured[0].player, r.captured[0].token], [2, 0]);
  assert.deepEqual(
    r.shieldBlocked.map((v) => [v.player, v.token]),
    [[1, 0]],
  );
  assert.equal(st.players[1].tokens[0].progress, 48, 'shielded pawn stays put');
  assert.equal(st.shield[1][0], 0, 'shield consumed');
  assert.equal(st.players[2].tokens[0].progress, -1);
});

test('shield: the ONLY victim is shielded -> no capture at all, mover lands alongside', () => {
  const st = fresh();
  setTrack(st, 0, 0, 8);
  setTrack(st, 1, 0, 48);
  st.shield[1][0] = 2;
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.ok, true);
  assert.equal(r.captured.length, 0);
  assert.equal(r.shieldBlocked.length, 1);
  assert.equal(st.players[0].tokens[0].progress, 9, 'mover lands');
  assert.equal(st.players[1].tokens[0].progress, 48, 'victim stays');
  assert.equal(st.shield[1][0], 0);
  assert.equal(st.captures[0], 0, 'no meal counted for a blocked capture');
  // No capture -> no bonus roll.
  const f = ludo.afterMoveFlow(st, r);
  assert.equal(f.extra, false);
});

test('shield: choice among unshielded victims only; the shielded one is never offered', () => {
  const st = threeVictims();
  st.shield[3][0] = 3; // blue shielded
  const r = ludo.applyMove(st, 0, 0, 1, 1);
  assert.equal(r.needsChoice, true);
  assert.deepEqual(
    r.victims.map((v) => [v.player, v.token]),
    [[1, 0], [2, 0]],
    'blue is not a choice candidate',
  );
  const picked = ludo.applyMove(st, 0, 0, 1, 1, undefined, { player: 1, token: 0 });
  assert.equal(picked.captured.length, 1);
  assert.equal(st.players[3].tokens[0].progress, 22, 'shielded pawn stays');
  assert.equal(st.shield[3][0], 0, 'its shield was consumed by the landing');
  assert.equal(picked.shieldBlocked.length, 1);
});

test('shield: captureCandidates splits shielded victims out', () => {
  const st = twoVictims();
  st.shield[2][0] = 1;
  const c = ludo.captureCandidates(st, 0, 9, []);
  assert.deepEqual(c.victims.map((v) => [v.player, v.token]), [[1, 0]]);
  assert.deepEqual(c.shielded.map((v) => [v.player, v.token]), [[2, 0]]);
});

test('shield: AOE still ignores shields — bolt stuns a shielded seat', () => {
  const st = fresh();
  setTrack(st, 0, 0, 3); // red on abs 3, one step from the bolt block 4
  st.shield[1][0] = 3; // green pawn shielded
  st.turn = 0;
  const victims = ludo.applyBolt(st, 0);
  assert.ok(victims.includes(1), 'green is bolted despite the shield');
  assert.equal(st.stunned[1], ludo.STUN_TURNS);
  assert.equal(st.shield[1][0], 3, 'bolt does not consume the shield');
});

test('shield: the old silent-loss behaviour is gone from the engine', () => {
  assert.ok(!read('game/ludo.js').includes('A captured shielded token loses its shield silently'),
    'no silent shield loss on capture anymore');
});

test('server.js: shield-blocked capture recycles the card + logs it; pre-check skips shielded victims', () => {
  assert.match(serverJs, /if \(r\.shieldBlocked && r\.shieldBlocked\.length && room\.ludo\.cards\) \{/);
  assert.match(serverJs, /cards\.recycle\(room\.ludo\.cards, 'shield'\);\s*ludo\.pushLog\(st, `\$\{dispName\(room\.players\[v\.player\]\)\} menangkis injakan dengan Shield!`\);/);
  assert.match(serverJs, /\/\/ Shield auto-blocks the capture \(fix 3\): no anti-step\s*\n\s*\/\/ prompt for a shielded victim — the shield answers itself\./);
  assert.match(serverJs, /if \(st\.shield && st\.shield\[v\.player\]\[v\.token\] > 0\) continue;/);
});

test('server.js: capture-choice flow is wired (helpers, handler, guards, bot/timeout)', () => {
  assert.match(serverJs, /function applyLudoMoveWithChoice\(room, seat, token, spare, announce\)/);
  assert.match(serverJs, /function resolveLudoCaptureChoice\(room, victim\)/);
  assert.match(serverJs, /function pickCaptureVictim\(pc\)/);
  assert.match(serverJs, /st\.pendingCapture = \{ seat, token, victims: r\.victims, spare: spare \|\| \[\], announce: announce \|\| null \}/);
  assert.match(serverJs, /if \(st\.pendingCapture\) \{\s*return \{ ok: false, error: 'pilih korban dulu' \};/);
  assert.match(serverJs, /case 'ludo_capture_choose':/);
  assert.match(serverJs, /const r = resolveLudoCaptureChoice\(room, data\.target\);/);
  assert.match(serverJs, /typeof data\.target\.player !== 'number'/);
  // The step-defense resolution routes through the shared helper.
  assert.match(serverJs, /applyLudoMoveWithChoice\(room, pd\.caster, pd\.resume\.token, spare, announce\);/);
  // Bots and the 60s timeout resolve a parked choice (furthest victim).
  assert.match(serverJs, /if \(st\.pendingCapture && st\.pendingCapture\.seat === seat\) \{[\s\S]*?pickCaptureVictim\(st\.pendingCapture\)/);
  assert.match(serverJs, /if \(st\.pendingCapture\) \{\s*const pick = pickCaptureVictim\(st\.pendingCapture\);/);
});

// ---------- client wiring (source-level) ----------
test('app.js: capture chooser marks victim pawns clickable + status line', () => {
  assert.match(appJs, /function ludoApplyCaptureClickables\(m, mySeat\)/);
  assert.match(appJs, /const pc = st\.pendingCapture;/);
  assert.match(appJs, /send\('ludo_capture_choose', \{ target: \{ player: v\.player, token: v\.token \} \}\)/);
  assert.match(appJs, /ludoApplyCaptureClickables\(m, mySeat\);/);
  assert.match(appJs, /Pilih 1 bidak musuh yang diinjak — ketuk bidak korban yang menyala\./);
  assert.match(appJs, /memilih bidak yang diinjak…/);
});

// ---------- validator (regression: the command was rejected as unknown) ----------
test('validateMessage: ludo_capture_choose passes the validator (was "perintah tidak dikenal")', () => {
  const { validateMessage } = require('../game/validate');
  const ok = validateMessage(JSON.stringify({
    type: 'ludo_capture_choose', data: { target: { player: 1, token: 2 } },
  }));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.data, { target: { player: 1, token: 2 } });
  const badSeat = validateMessage(JSON.stringify({
    type: 'ludo_capture_choose', data: { target: { player: 9, token: 0 } },
  }));
  assert.equal(badSeat.ok, false);
  const badToken = validateMessage(JSON.stringify({
    type: 'ludo_capture_choose', data: { target: { player: 1, token: -1 } },
  }));
  assert.equal(badToken.ok, false);
  const missing = validateMessage(JSON.stringify({
    type: 'ludo_capture_choose', data: {},
  }));
  assert.equal(missing.ok, false);
});
