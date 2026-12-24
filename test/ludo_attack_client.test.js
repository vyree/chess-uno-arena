'use strict';
// Ludo Jahat (Sensei, 2026-11-09, Part 4): the attack-angle helper is
// extracted from app.js and run in vm (the repo's usual pattern for
// client code — see announce.test.js); the rest is source-level wiring
// checks (tiles, badge, picker, stun modal, poison dice, ice overlay).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const appJs = read('public/app.js');
const indexHtml = read('public/index.html');
const styleCss = read('public/style.css');

function extractFn(name, params, prelude) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return new Function(`${prelude || ''}\n${m[0]};\nreturn ${name};`)();
}

test('ludoAttackAngle: 0deg = right, 90deg = down, 180deg = left, -90deg = up', () => {
  const ludoAttackAngle = extractFn('ludoAttackAngle', 'from, to');
  const eq = (a, b) => Math.abs(a - b) < 1e-9;
  // Positions are CSS { left, top } percentages (screen y grows down).
  assert.ok(eq(ludoAttackAngle({ left: 0, top: 0 }, { left: 1, top: 0 }), 0), 'right = 0deg');
  assert.ok(eq(ludoAttackAngle({ left: 0, top: 0 }, { left: 0, top: 1 }), 90), 'down = 90deg');
  assert.ok(eq(Math.abs(ludoAttackAngle({ left: 0, top: 0 }, { left: -1, top: 0 })), 180), 'left = 180deg');
  assert.ok(eq(ludoAttackAngle({ left: 0, top: 0 }, { left: 0, top: -1 }), -90), 'up = -90deg');
  assert.ok(eq(ludoAttackAngle({ left: 1, top: 1 }, { left: 4, top: 5 }), Math.atan2(4, 3) * 180 / Math.PI), 'diagonal');
});

test('LUDO_ATTACK_TILES: the 4 locked block positions + tile files', () => {
  assert.match(appJs, /const LUDO_ATTACK_TILES = \[/);
  const m = appJs.match(/const LUDO_ATTACK_TILES = \[([\s\S]*?)\];/);
  assert.ok(m, 'LUDO_ATTACK_TILES definition found');
  const body = m[1];
  for (const [kind, track, file] of [
    ['fire', 4, 'tile-fire.svg'],
    ['poison', 17, 'tile-poison.svg'],
    ['bolt', 30, 'tile-bolt.svg'],
    ['ice', 43, 'tile-ice.svg'],
  ]) {
    assert.match(body, new RegExp(`kind: '${kind}'`), `${kind} tile present`);
    assert.match(body, new RegExp(`track: ${track}`), `${kind} on track ${track}`);
    assert.match(body, new RegExp(file), `${kind} uses ${file}`);
  }
  assert.match(appJs, /LUDO_ATTACK_NAMES = \{ fire: '🔥 Api — Knockback'/, 'attack names carry the archetype (ID)');
  // Projectiles face right (0deg) so JS only rotates them — never flips.
  assert.match(appJs, /fire: '\/assets\/ludo-attacks\/proj-fireball\.svg'/);
  assert.match(appJs, /ice: '\/assets\/ludo-attacks\/proj-ice-pillar\.svg'/);
  assert.match(appJs, /poison: '\/assets\/ludo-attacks\/proj-poison\.svg'/);
});

test('index.html: mode tabs + attack picker + mode badge + pass button', () => {
  assert.match(indexHtml, /id="ludo-bot-mode"/, 'solo mode select');
  assert.match(indexHtml, /id="lobby-ludo-mode"/, 'lobby mode tabs');
  assert.match(indexHtml, /id="lobby-ludo-mode-row"/, 'lobby mode row');
  // 2026-11-11 (Sensei): mode row sits right below the room header —
  // above the player list and the color picker — so players see the
  // mode before picking anything.
  const modeRow = indexHtml.indexOf('id="lobby-ludo-mode-row"');
  assert.ok(modeRow > indexHtml.indexOf('class="room-code-box"'), 'mode row below the room header');
  assert.ok(modeRow < indexHtml.indexOf('id="lobby-players"'), 'mode row above the player list');
  assert.ok(modeRow < indexHtml.indexOf('id="ludo-color-row"'), 'mode row above the color picker');
  assert.match(indexHtml, /id="ludo-attack-picker"/, 'poison picker container');
  assert.match(indexHtml, /id="ludo-mode-badge"/, 'header mode badge');
  assert.match(indexHtml, /id="btn-ludo-attack-pass"/, 'pass-attack button');
  assert.match(indexHtml, /<button[^>]*class="seg-btn" data-mode="normal"[^>]*>Normal<\/button>/, 'Normal tab');
  assert.match(indexHtml, /<button[^>]*class="seg-btn" data-mode="jahat"[^>]*>Jahat 😈<\/button>/, 'Jahat tab');
  assert.ok(!indexHtml.includes('<select id="lobby-ludo-mode">'), 'no dropdown left for the lobby mode');
});

test('app.js: mode wiring — solo create, lobby set, room/watch badges', () => {
  assert.match(appJs, /create_ludo_bot_room.*mode: \$\('ludo-bot-mode'\)\.value/s, 'solo sends mode');
  assert.match(appJs, /send\('set_ludo_mode', \{ mode: b\.dataset\.mode \}\)/, 'tab tap sends set_ludo_mode');
  assert.match(appJs, /b\.classList\.toggle\('active', b\.dataset\.mode === cur\)/, 'active tab follows the current mode');
  assert.match(appJs, /b\.disabled = !isLeader/, 'tabs disabled for non-leaders');
  assert.match(appJs, /r\.ludoMode === 'jahat' \? ' · Jahat 😈' : ''/, 'room list badge');
  // Turnamen (Sensei 2026-11-21): the tournament list is a third
  // badge site (renderTournamentList -> tournamentModeLabel).
  assert.equal((appJs.match(/r\.ludoMode === 'jahat' \? ' · Jahat 😈' : ''/g) || []).length, 3, 'badge in room list AND Ngintip AND tournament list');
  assert.match(appJs, /board\.classList\.toggle\('ludo-jahat', st\.mode === 'jahat'\)/, 'tile visibility gated on mode');
  assert.match(appJs, /\$\('ludo-mode-badge'\)/, 'header badge set in renderLudo');
  assert.match(appJs, /send\('ludo_attack', \{ pass: true \}\)/, 'pass button sends ludo_attack');
});

test('app.js: attack flow — target clickables, dice poison, stun confirm', () => {
  assert.match(appJs, /myPhase === 'attack' && st\.attack/, 'attack phase branch');
  assert.match(appJs, /send\('ludo_attack', \{ target: \{ player: item\.pi, token: item\.ti \} \}\)/, 'fire/ice target tap');
  assert.match(appJs, /send\('ludo_attack', \{ target: \{ player: t\.player \} \}\)/, 'poison color tap');
  assert.match(appJs, /dice-poisoned/, 'poison transition class on the center number');
  assert.match(appJs, /mengocok \$\{ev\.realValue\} → ☠️ jadi \$\{ev\.value\}!/, 'poison "6 → 3" notice');
  assert.match(appJs, /Kamu kena petir! ⚡/, 'stun Confirm modal');
  assert.match(appJs, /ludoStunConfirmedSeq = st\.stunSeq/, 'stun confirm recorded');
  assert.match(appJs, /myPhase === 'stun' && ludoStunConfirmedSeq === st\.stunSeq/, 'Next gated on stun confirm');
  assert.match(appJs, /ludoApplyAttackClickables\(m, mySeat\)/, 'clickables re-applied after the queue drains');
});

test('app.js: frozen overlay + status badges + info panel effect rows', () => {
  assert.match(appJs, /ludoRenderIce\(wrap, frozenShow \? frozenN : 0\)/,
    'ice overlay per token, sequenced (fresh freeze hidden while the attack plays)');
  assert.match(appJs, /fx-ice-block\.svg/, 'frozen overlay uses the ice-block asset');
  assert.match(appJs, /cracks-1/, 'crack stage 1 (3 turns left)');
  assert.match(appJs, /cracks-2/, 'crack stage 2 (2 turns left)');
  assert.match(appJs, /cracks-3/, 'crack stage 3 (1 turn left)');
  assert.match(appJs, /icon-poison-status\.svg/, 'poison badge on the avatar (target)');
  assert.match(appJs, /icon-splash-status\.svg/, 'splash badge on the avatar (cipratan)');
  assert.match(appJs, /icon-bolt-status\.svg/, 'bolt badge on the avatar');
  assert.match(appJs, /☠️ \$\{escapeHtml\(epl\.nickname\)\} diracun ÷2, −20% \(\$\{eff\.poisoned\[pi\]\}\)/, 'info panel poison row (target: skull + ÷2)');
  assert.match(appJs, /💧 \$\{escapeHtml\(epl\.nickname\)\} kena cipratan −20% \(\$\{eff\.poisoned\[pi\]\}\)/, 'info panel poison row (splash: droplet + cipratan, -20% only)');
  assert.match(appJs, /beku \(\$\{n\}\)/, 'info panel frozen row');
  assert.match(appJs, /hoki \+\$\{\(\(st\.effectTurns && st\.effectTurns\.boltLuckBonusPct\) \|\| 10\)\}%/, 'info panel bolt-luck row (effectTurns bonus, +10 fallback)');
  assert.match(appJs, /ludoAnimAttackCast\(ev, m\)/, 'cast animation queued');
  assert.match(appJs, /ludoAnimAttackHit\(ev, m\)/, 'hit animation queued');
  assert.match(appJs, /movedKeys\.add\(ludoTokenKey\(ev\.toPlayer, ev\.toToken\)\)/, 'fire victim glide skipped');
});

test('style.css: all Jahat classes exist', () => {
  for (const cls of [
    '.ludo-mode-badge', '.ludo-mode-badge.jahat',
    '.ludo-attack-tile', '.ludo-jahat .ludo-attack-tile',
    '.ludo-projectile', '.ludo-explosion', '.ludo-freeze-fx', '.ludo-bolt-fx',
    '.ludo-ice-overlay', '.ludo-ice-count',
    '.ludo-status-badges', '.ludo-status-badge',
    '.ludo-center-number.dice-poisoned::after',
    '.ludo-attack-picker', '.ludo-attack-label', '.ludo-poison-btn',
  ]) assert.ok(styleCss.includes(cls), `${cls} in style.css`);
});

test('assets referenced by the client exist on disk', () => {
  for (const f of [
    'public/assets/ludo-attacks/tile-fire.svg',
    'public/assets/ludo-attacks/tile-poison.svg',
    'public/assets/ludo-attacks/tile-bolt.svg',
    'public/assets/ludo-attacks/tile-ice.svg',
    'public/assets/ludo-attacks/proj-fireball.svg',
    'public/assets/ludo-attacks/proj-ice-pillar.svg',
    'public/assets/ludo-attacks/proj-poison.svg',
    'public/assets/ludo-attacks/fx-explosion.webp',
    'public/assets/ludo-attacks/fx-ice-freeze.webp',
    'public/assets/ludo-attacks/fx-ice-block.svg',
    'public/assets/ludo-attacks/fx-bolt.svg',
    'public/assets/ludo-attacks/icon-poison-status.svg',
    'public/assets/ludo-attacks/icon-splash-status.svg',
    'public/assets/ludo-attacks/icon-bolt-status.svg',
    // Burning + Chill (Sensei 2026-11-11, batch Ludo).
    'public/assets/ludo-attacks/icon-burning-status.svg',
    'public/assets/ludo-attacks/fx-burning.svg',
    'public/assets/ludo-attacks/icon-chill-status.svg',
    'public/assets/ludo-attacks/fx-chill.svg',
  ]) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} exists`);
});

// ---------- board quake (Sensei 2026-11-11, versi konsep) ----------
test('ludoQuakeOffset: epicentre pops up, near cells jump far, far cells still move, wave delayed', () => {
  const ludoQuakeOffset = extractFn('ludoQuakeOffset', 'r, c, epicenters');
  const ep = [{ r: 6, c: 5 }];
  // The epicentre cell itself pops straight up.
  assert.deepEqual(ludoQuakeOffset(6, 5, ep), { x: 0, y: -9, delay: 0 });
  // One cell away: a strong jump away from the epicentre.
  const near = ludoQuakeOffset(6, 6, ep);
  assert.ok(near.x > 7 && Math.abs(near.y) < 1e-9, 'near cell jumps ~8px right');
  assert.ok(near.delay > 0 && near.delay < 100, 'near cell fires early');
  // A far corner still moves (>= 3px) so the whole board spreads.
  const far = ludoQuakeOffset(0, 14, ep);
  const farMag = Math.sqrt(far.x * far.x + far.y * far.y);
  assert.ok(farMag >= 3 - 1e-9 && farMag < 4, 'far cell moves at least 3px');
  assert.ok(far.delay > near.delay, 'the wave travels outward (far = later)');
  // Direction: away from the epicentre, never towards it.
  const up = ludoQuakeOffset(0, 5, ep);
  assert.ok(up.y < 0 && Math.abs(up.x) < 1e-9, 'cell above jumps up');
  // No epicentres: no movement at all.
  assert.deepEqual(ludoQuakeOffset(6, 6, []), { x: 0, y: 0, delay: 0 });
  assert.deepEqual(ludoQuakeOffset(6, 6, null), { x: 0, y: 0, delay: 0 });
});

test('ludoQuakeOffset: multiple epicentres — the strongest wins per cell', () => {
  const ludoQuakeOffset = extractFn('ludoQuakeOffset', 'r, c, epicenters');
  const eps = [{ r: 2.5, c: 2.5 }, { r: 11.5, c: 11.5 }];
  // A cell next to the first yard jumps away from THAT yard.
  const a = ludoQuakeOffset(2, 3, eps);
  assert.ok(a.x > 0 && a.y < 0, 'away from the first yard');
  // A cell next to the second yard jumps away from the second.
  const b = ludoQuakeOffset(12, 11, eps);
  assert.ok(b.x < 0 && b.y > 0, 'away from the second yard');
});

test('ludoYardCenter: yard centres in grid coords (fractions)', () => {
  const prelude = 'const LUDO_YARD_DICE_POS = [\n'
    + '  { left: 20, top: 20 }, { left: 80, top: 20 },\n'
    + '  { left: 80, top: 80 }, { left: 20, top: 80 },\n];';
  const ludoYardCenter = extractFn('ludoYardCenter', 'seat', prelude);
  assert.deepEqual(ludoYardCenter(0), { r: 2.5, c: 2.5 });
  assert.deepEqual(ludoYardCenter(1), { r: 2.5, c: 11.5 });
  assert.deepEqual(ludoYardCenter(2), { r: 11.5, c: 11.5 });
  assert.deepEqual(ludoYardCenter(3), { r: 11.5, c: 2.5 });
});

test('app.js: quake wiring — grid built once, warning on attack land, hit epicentres by kind', () => {
  assert.match(appJs, /ludo-quake-grid/, 'quake grid layer');
  assert.match(appJs, /cell\.dataset\.r = String\(r\)/, 'cells carry their grid coords');
  assert.match(appJs, /ludoQuakeAttackSeq/, 'warning quake edge-detects the attack seq');
  assert.match(appJs, /const \[br, bc\] = LUDO_PATH\[st\.attack\.block\]/, 'warning epicentre = the landed block');
  assert.match(appJs, /ludoEnqueue\(async \(\) => \{\s*\n\s*ludoQuake\(\[\{ r: br, c: bc \}\]\);/, 'warning quake enqueued after the move');
  assert.match(appJs, /if \(!ev\.blocked\) ludoQuake\(ludoAttackHitEpicenters\(ev\)\);/, 'hit quakes unless blocked');
  const hitSrc = extractFn('ludoAttackHitEpicenters', 'ev').toString();
  assert.match(hitSrc, /ev\.attack === 'fire' \|\| ev\.attack === 'ice'/, 'fire/ice are targeted');
  assert.match(hitSrc, /ludoCellFor\(ev\.toPlayer, ev\.toProgress, ev\.toToken\)/, 'targeted epicentre = victim pawn');
  assert.match(hitSrc, /ludoYardCenter\(ev\.toSeat\)/, 'poison epicentre = target yard');
  assert.match(hitSrc, /\(ev\.victims \|\| \[\]\)\.map\(\(s\) => ludoYardCenter\(s\)\)/, 'bolt epicentres = each victim yard');
});

test('style.css: quake grid + ring + board shake classes and keyframes exist', () => {
  for (const cls of ['.ludo-quake-grid', '.ludo-quake-cell', '.ludo-quake-ring',
    '.ludo-board.quake-on']) {
    assert.ok(styleCss.includes(cls), `${cls} in style.css`);
  }
  assert.ok(styleCss.includes('@keyframes ludo-quake-cell'), 'cell jump keyframes');
  assert.ok(styleCss.includes('@keyframes ludo-quake-ring'), 'ring keyframes');
  assert.ok(styleCss.includes('@keyframes ludo-quake-board'), 'board shake keyframes');
  assert.match(styleCss, /\.ludo-quake-grid \{[^}]*grid-template-columns: repeat\(15, 1fr\)/, 'grid is 15x15');
  assert.match(styleCss, /\.ludo-quake-cell \{[^}]*box-shadow: inset/, 'cells draw their own borders');
});

// ---------- effect-visual sequencing (Sensei 2026-11-11) ----------
// An effect visual must not appear before its action finishes: the
// animation queue is the sequencer.
test('ludoSequencedEffects: fresh effects hidden while busy, shown when idle, ended hide at once', () => {
  const m = appJs.match(/function ludoSequencedEffects\(effects\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'ludoSequencedEffects missing in app.js');
  const harness = new Function(`
    let __busy = true;
    let ludoShownEffects = { stunned: [0, 0, 0, 0], poisoned: [0, 0, 0, 0], poisonHalved: [0, 0, 0, 0], frozen: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] };
    function ludoAnimBusy() { return __busy; }
    ${m[0]}
    return {
      seq: (eff) => ludoSequencedEffects(eff),
      setBusy: (v) => { __busy = v; },
      shown: () => ludoShownEffects,
    };
  `)();
  const eff = (stunned, poisoned, halved) => ({ stunned, poisoned, poisonHalved: halved });
  // Fresh stun while the bolt animation is still playing: hidden.
  assert.deepEqual(harness.seq(eff([0, 2, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0])).stunned, [0, 0, 0, 0]);
  assert.deepEqual(harness.shown().stunned, [0, 0, 0, 0]);
  // Queue drains: the same state now shows.
  harness.setBusy(false);
  assert.deepEqual(harness.seq(eff([0, 2, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0])).stunned, [0, 2, 0, 0]);
  assert.deepEqual(harness.shown().stunned, [0, 2, 0, 0]);
  // Already showing + busy again (next player's move): stays shown.
  harness.setBusy(true);
  assert.deepEqual(harness.seq(eff([0, 2, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0])).stunned, [0, 2, 0, 0]);
  // Effect ends while busy: hides at once.
  assert.deepEqual(harness.seq(eff([0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0])).stunned, [0, 0, 0, 0]);
  // Fresh poison target (halved) while busy: both hidden.
  const p = harness.seq(eff([0, 0, 0, 0], [3, 0, 0, 0], [3, 0, 0, 0]));
  assert.deepEqual(p.poisoned, [0, 0, 0, 0]);
  assert.deepEqual(p.poisonHalved, [0, 0, 0, 0]);
  // Idle: poison shows with the halved flag.
  harness.setBusy(false);
  const p2 = harness.seq(eff([0, 0, 0, 0], [3, 0, 0, 0], [3, 0, 0, 0]));
  assert.deepEqual(p2.poisoned, [3, 0, 0, 0]);
  assert.deepEqual(p2.poisonHalved, [3, 0, 0, 0]);
  // Null effects pass through.
  assert.strictEqual(harness.seq(null), null);
});

test('app.js: effect visuals are sequenced on the animation queue', () => {
  assert.match(appJs, /ludoShownEffects/, 'shown-effects state exists');
  assert.match(appJs, /ludoSequencedEffects\(st\.effects\)/, 'badges use the sequenced effects');
  assert.match(appJs, /const frozenShow = frozenN > 0 && \(frozenPrev > 0 \|\| !ludoAnimBusy\(\)\)/, 'fresh freeze hidden while busy');
  assert.match(appJs, /const show = cur > 0 && \(prev > 0 \|\| !ludoAnimBusy\(\)\) && !LUDO_REDUCED_MOTION/, 'fresh stun overlay hidden while busy');
  assert.match(appJs, /ludoSyncEffectVisuals\(\);/, 'drain hook re-syncs the effect visuals');
  assert.match(appJs, /function ludoSyncEffectVisuals\(\) \{[\s\S]*?ludoSyncStunOverlays\(st\);/, 'drain sync covers the stun overlay');
  assert.match(appJs, /ludoShownEffects\.frozen\[item\.pi\]\[item\.ti\] = frozenShow \? frozenN : 0/, 'ice gate records what is shown');
});

// ---------- Burning + Chill (Sensei 2026-11-11, batch Ludo) ----------
test('app.js: burning + chill — status badges, overlays, info rows', () => {
  assert.match(appJs, /icon-burning-status\.svg/, 'burning badge on the avatar');
  assert.match(appJs, /icon-chill-status\.svg/, 'chill badge on the avatar');
  assert.match(appJs, /fx-burning\.svg/, 'burning overlay asset');
  assert.match(appJs, /fx-chill\.svg/, 'chill overlay asset');
  const fx = appJs.match(/function ludoEffectsHTML\(st, m, playMs\) \{[\s\S]*?\n\}/);
  assert.ok(fx, 'ludoEffectsHTML missing in app.js');
  assert.match(fx[0], /eff\.burning/, 'info panel has a burning row');
  assert.match(fx[0], /eff\.chill/, 'info panel has a chill row');
});

test('ludoSequencedEffects: burning + chill sequenced like the other effects', () => {
  // Declaration: ludoShownEffects mirrors burning/chill per token.
  const decl = appJs.match(/let ludoShownEffects = \{[\s\S]*?\n\};/);
  assert.ok(decl, 'ludoShownEffects missing in app.js');
  assert.match(decl[0], /burning:/, 'ludoShownEffects covers burning');
  assert.match(decl[0], /chill:/, 'ludoShownEffects covers chill');
  // Filter: wherever burning/chill visuals are recorded, a fresh one
  // stays hidden while the animation queue is busy (frozen pattern).
  for (const key of ['burning', 'chill']) {
    const i = appJs.indexOf(`ludoShownEffects.${key}`);
    assert.ok(i > 0, `ludoShownEffects.${key} used in app.js`);
    assert.match(appJs.slice(Math.max(0, i - 500), i + 500), /ludoAnimBusy\(\)/, `${key} visual gated on ludoAnimBusy()`);
  }
  // Functional: the sequencer hides fresh burning/chill while busy and
  // shows them once the queue drains (same rule as stun/poison).
  // (Asumsi: Tim Klien memperluas ludoSequencedEffects ke burning/chill
  // per-bidak [4][4]; bila implementasinya inline ala frozen, tes
  // fungsional ini perlu disesuaikan — cek source di atas tetap berlaku.)
  const m = appJs.match(/function ludoSequencedEffects\(effects\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'ludoSequencedEffects missing in app.js');
  const harness = new Function(`
    let __busy = true;
    let ludoShownEffects = {
      stunned: [0, 0, 0, 0], poisoned: [0, 0, 0, 0], poisonHalved: [0, 0, 0, 0],
      frozen: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
      burning: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
      chill: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
    };
    function ludoAnimBusy() { return __busy; }
    ${m[0]}
    return {
      seq: (eff) => ludoSequencedEffects(eff),
      setBusy: (v) => { __busy = v; },
      shown: () => ludoShownEffects,
    };
  `)();
  const eff = () => ({
    stunned: [0, 0, 0, 0], poisoned: [0, 0, 0, 0], poisonHalved: [0, 0, 0, 0],
    burning: [[0, 0, 0, 0], [2, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
    chill: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 2, 0, 0], [0, 0, 0, 0]],
  });
  // Fresh burning/chill while the attack animation is still playing: hidden.
  const hidden = harness.seq(eff());
  assert.deepEqual(hidden.burning, [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  assert.deepEqual(hidden.chill, [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  // Queue drains: the same state now shows.
  harness.setBusy(false);
  const shown = harness.seq(eff());
  assert.deepEqual(shown.burning[1], [2, 0, 0, 0]);
  assert.deepEqual(shown.chill[2], [0, 2, 0, 0]);
  // Already showing + busy again: stays shown; ended hides at once.
  harness.setBusy(true);
  assert.deepEqual(harness.seq(eff()).burning[1], [2, 0, 0, 0]);
  const gone = harness.seq({
    stunned: [0, 0, 0, 0], poisoned: [0, 0, 0, 0], poisonHalved: [0, 0, 0, 0],
    burning: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
    chill: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
  });
  assert.deepEqual(gone.burning[1], [0, 0, 0, 0]);
  assert.deepEqual(gone.chill[2], [0, 0, 0, 0]);
});
