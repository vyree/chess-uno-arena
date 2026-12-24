'use strict';
// Ludo status display (Sensei 2026-11-10): stun text uses the real
// duration + live remaining turns (fix 1), and the avatar-corner
// status icons show the remaining-turn number (fix 6). Durations are
// never hardcoded in the client — they come from st.effectTurns.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');
const ludo = require('../game/ludo');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const appJs = read('public/app.js');
const serverJs = read('server.js');
const styleCss = read('public/style.css');

function extractSrc(name, params) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return m[0];
}

// ---------- fix 1: effectTurns in the snapshot ----------
test('toClient: effectTurns carries the real durations from the constants', () => {
  const st = ludo.newGame(['red', 'green', 'yellow', 'blue'], 'jahat');
  const snap = ludo.toClient(st, 0);
  assert.deepEqual(snap.effectTurns, {
    poison: ludo.POISON_TURNS,
    freeze: ludo.FREEZE_TURNS,
    stun: ludo.STUN_TURNS,
    boltLuck: ludo.BOLT_LUCK_TURNS,
    boltLuckBonusPct: Math.round(ludo.BOLT_LUCK_BONUS * 100),
    burning: ludo.BURNING_TURNS,
    chill: ludo.CHILL_TURNS,
  });
  assert.equal(snap.effectTurns.stun, 2, 'stun really is 2 turns');
  assert.equal(snap.effectTurns.poison, 3);
  assert.equal(snap.effectTurns.freeze, 4);
  assert.equal(snap.effectTurns.boltLuck, 2);
  assert.equal(snap.effectTurns.boltLuckBonusPct, 10);
});

test('toClient: effectTurns exists in normal mode too (client never crashes on it)', () => {
  const st = ludo.newGame(['red', 'green', 'yellow', 'blue'], 'normal');
  const snap = ludo.toClient(st, 0);
  assert.equal(snap.effectTurns.stun, ludo.STUN_TURNS);
});

// ---------- fix 1: no hardcoded stun duration left in the client ----------
test('app.js: no "stun 1 turn" string survives; modal + turn line use effectTurns + live remaining', () => {
  assert.ok(!appJs.includes('stun 1 turn'), 'no stale "stun 1 turn" anywhere');
  assert.ok(!appJs.includes('terkena stun 1'), 'no other hardcoded 1-turn stun text');
  // The modal + turn line read the duration from the snapshot and the
  // remaining count from live state (defined once, used twice).
  assert.match(appJs, /const stunTotal = \(st\.effectTurns && st\.effectTurns\.stun\) \|\| 2;/);
  assert.match(appJs, /const stunLeft = \(st\.effects && st\.effects\.stunned && st\.effects\.stunned\[mySeat\]\) \|\| 0;/);
  assert.match(appJs, /Kamu terkena stun \$\{stunTotal\} turn \(sisa \$\{stunLeft\} turn\)/);
  assert.match(appJs, /Anda terkena stun \$\{stunTotal\} turn \(sisa \$\{stunLeft\} turn\) ⚡/);
});

test('app.js: ludoEffectsHTML shows the live remaining count for stun (and keeps poison/freeze/bolt-luck)', () => {
  const fnSrc = extractSrc('ludoEffectsHTML', 'st, m, playMs');
  assert.match(fnSrc, /stun \(\$\{eff\.stunned\[pi\]\}\)/, 'stun badge shows (N)');
  assert.match(fnSrc, /☠️ \$\{escapeHtml\(epl\.nickname\)\} diracun ÷2, −20% \(\$\{eff\.poisoned\[pi\]\}\)/, 'target row: skull + ÷2 + -20%');
  assert.match(fnSrc, /💧 \$\{escapeHtml\(epl\.nickname\)\} kena cipratan −20% \(\$\{eff\.poisoned\[pi\]\}\)/, 'splash row: droplet + cipratan + -20% only');
  assert.match(fnSrc, /beku \(\$\{n\}\)/, 'freeze badge still shows (N)');
  assert.match(fnSrc, /hoki \+\$\{\(\(st\.effectTurns && st\.effectTurns\.boltLuckBonusPct\) \|\| 10\)\}% \(\$\{eff\.boltLuck\[pi\]\}\)/,
    'bolt-luck bonus comes from effectTurns, remaining from state');
});

test('server.js: bolt-luck log line uses the constants, not a hardcoded "+10% (2 giliran)"', () => {
  assert.ok(!serverJs.includes('BOLT_LUCK_SIX_CHANCE'), 'flat-80% constant is gone');
  assert.match(serverJs,
    /hoki petir: \+\$\{Math\.round\(ludo\.BOLT_LUCK_BONUS \* 100\)\}% peluang 6 \(\$\{ludo\.BOLT_LUCK_TURNS\} giliran\)/,
    'log line reads the constants');
});

// ---------- fix 6: remaining-turn numbers on the status icons ----------
const ludoStatusBadgesHTML = new Function(
  `${extractSrc('ludoStatusBadgesHTML', 'pi, effects')}\nreturn ludoStatusBadgesHTML;`,
)();

test('ludoStatusBadgesHTML: poison shows its remaining turns (3 -> 2 -> 1)', () => {
  const eff = { poisoned: [3, 0, 0, 0], poisonHalved: [3, 0, 0, 0], stunned: [0, 0, 0, 0] };
  assert.match(ludoStatusBadgesHTML(0, eff), /badge-poison/);
  assert.match(ludoStatusBadgesHTML(0, eff), /icon-poison-status\.svg/, 'target keeps the skull');
  assert.match(ludoStatusBadgesHTML(0, eff), /<span class="ludo-status-num">3<\/span>/);
  eff.poisoned[0] = 2;
  assert.match(ludoStatusBadgesHTML(0, eff), /<span class="ludo-status-num">2<\/span>/);
  eff.poisoned[0] = 1;
  assert.match(ludoStatusBadgesHTML(0, eff), /<span class="ludo-status-num">1<\/span>/);
  eff.poisoned[0] = 0;
  assert.equal(ludoStatusBadgesHTML(0, eff), '', 'no badge at 0');
});

test('ludoStatusBadgesHTML: stun shows its remaining turns (2 -> 1)', () => {
  const eff = { poisoned: [0, 0, 0, 0], stunned: [0, 2, 0, 0] };
  assert.match(ludoStatusBadgesHTML(1, eff), /badge-bolt/);
  assert.match(ludoStatusBadgesHTML(1, eff), /<span class="ludo-status-num">2<\/span>/);
  eff.stunned[1] = 1;
  assert.match(ludoStatusBadgesHTML(1, eff), /<span class="ludo-status-num">1<\/span>/);
  eff.stunned[1] = 0;
  assert.equal(ludoStatusBadgesHTML(1, eff), '', 'no badge at 0');
});

test('ludoStatusBadgesHTML: splash (poisoned, not halved) shows the bubble icon, not the skull', () => {
  const eff = { poisoned: [3, 0, 0, 0], poisonHalved: [0, 0, 0, 0], stunned: [0, 0, 0, 0] };
  const html = ludoStatusBadgesHTML(0, eff);
  assert.match(html, /badge-splash/);
  assert.match(html, /icon-splash-status\.svg/);
  assert.ok(!html.includes('badge-poison'), 'no skull for splash');
  assert.ok(!html.includes('icon-poison-status.svg'), 'no skull asset for splash');
  assert.match(html, /<span class="ludo-status-num">3<\/span>/, 'number still shows');
  // Target + splash side by side: skull on the target seat, bubbles on the other.
  const eff2 = { poisoned: [3, 3, 0, 0], poisonHalved: [3, 0, 0, 0], stunned: [0, 0, 0, 0] };
  assert.match(ludoStatusBadgesHTML(0, eff2), /badge-poison/);
  assert.match(ludoStatusBadgesHTML(1, eff2), /badge-splash/);
  // Old snapshots without poisonHalved read as splash, never target.
  const eff3 = { poisoned: [2, 0, 0, 0], stunned: [0, 0, 0, 0] };
  assert.match(ludoStatusBadgesHTML(0, eff3), /badge-splash/, 'missing poisonHalved defaults to splash');
});

test('ludoStatusBadgesHTML: both effects render two numbered wraps, poison first', () => {
  const eff = { poisoned: [0, 0, 3, 0], poisonHalved: [0, 0, 3, 0], stunned: [0, 0, 2, 0] };
  const html = ludoStatusBadgesHTML(2, eff);
  assert.equal((html.match(/ludo-status-badge-wrap/g) || []).length, 2, 'two wraps');
  assert.ok(html.indexOf('badge-poison') < html.indexOf('badge-bolt'), 'poison first');
  assert.match(html, /<span class="ludo-status-num">3<\/span>/);
  assert.match(html, /<span class="ludo-status-num">2<\/span>/);
  // Other seats are unaffected.
  assert.equal(ludoStatusBadgesHTML(0, eff), '');
  assert.equal(ludoStatusBadgesHTML(3, eff), '');
});

test('ludoStatusBadgesHTML: no bolt-luck icon is created (its count lives in the info line)', () => {
  const eff = { poisoned: [0, 0, 0, 0], stunned: [0, 0, 0, 0], boltLuck: [2, 0, 0, 0] };
  assert.equal(ludoStatusBadgesHTML(0, eff), '', 'bolt luck alone renders no icon');
  assert.equal(ludoStatusBadgesHTML(0, null), '', 'missing effects render nothing');
});

test('app.js: renderLudo uses ludoStatusBadgesHTML (no inline badge building left)', () => {
  assert.match(appJs, /const badgesHTML = ludoStatusBadgesHTML\(pi, seqEff\);/,
    'badges use the sequenced effects (fresh badges hidden while the attack plays)');
  assert.match(appJs, /const seqEff = ludoSequencedEffects\(st\.effects\);/,
    'sequenced effects computed once per render');
  assert.ok(!appJs.includes("badges.push('<img class=\"ludo-status-badge badge-poison\""),
    'old inline poison badge is gone');
  assert.ok(!appJs.includes("badges.push('<img class=\"ludo-status-badge badge-bolt\""),
    'old inline bolt badge is gone');
});

test('style.css: badge number overlay classes exist (fixed-size wrap, no layout shift)', () => {
  assert.ok(styleCss.includes('.ludo-status-badge-wrap'), '.ludo-status-badge-wrap in style.css');
  assert.ok(styleCss.includes('.ludo-status-num'), '.ludo-status-num in style.css');
  const wrap = styleCss.slice(styleCss.indexOf('.ludo-status-badge-wrap'));
  assert.match(wrap, /position: relative; width: 18px; height: 18px;/, 'wrap stays 18px');
  const num = styleCss.slice(styleCss.indexOf('.ludo-status-num'));
  assert.match(num, /position: absolute;/, 'number is an overlay');
});

// ---------- stun yard overlay (Sensei 2026-11-11) ----------
test('app.js: ludoBuildBoard creates one stun yard overlay per seat (flash + 3 bolts)', () => {
  assert.match(appJs, /ludo-stun-yard/, 'stun yard overlay class');
  assert.match(appJs, /LUDO_YARD_RECT\[LUDO_COLORS\[pi\]\]/, 'overlay positioned by yard rect');
  assert.match(appJs, /ludo-stun-flash/, 'flash div in the overlay');
  assert.match(appJs, /ludo-stun-bolt b1/, 'bolt 1');
  assert.match(appJs, /ludo-stun-bolt b2/, 'bolt 2');
  assert.match(appJs, /ludo-stun-bolt b3/, 'bolt 3');
});

test('app.js: renderLudo syncs the stun overlays on every state', () => {
  assert.match(appJs, /ludoSyncStunOverlays\(st\);/, 'renderLudo calls the sync');
  const fnSrc = extractSrc('ludoSyncStunOverlays', 'st');
  assert.match(fnSrc, /const cur = \(st\.effects\.stunned && st\.effects\.stunned\[pi\]\) \|\| 0/, 'reads the live stun counter');
  assert.match(fnSrc, /const show = cur > 0 && \(prev > 0 \|\| !ludoAnimBusy\(\)\)/, 'fresh stun hidden while the bolt animation plays');
  assert.match(fnSrc, /classList\.toggle\('hidden', !show\)/, 'overlay hidden when not stunned');
  assert.match(fnSrc, /classList\.toggle\('stun-shake', show\)/, 'pawns + slot tremble while stunned');
  assert.match(fnSrc, /LUDO_REDUCED_MOTION/, 'reduced-motion clients never see it');
});

test('style.css: stun yard overlay classes + keyframes exist', () => {
  for (const cls of ['.ludo-stun-yard', '.ludo-stun-flash', '.ludo-stun-bolt',
    '.ludo-token-wrap.stun-shake', '.ludo-base-name.stun-shake']) {
    assert.ok(styleCss.includes(cls), `${cls} in style.css`);
  }
  assert.ok(styleCss.includes('@keyframes ludo-stun-flash'), 'flash keyframes');
  assert.ok(styleCss.includes('@keyframes ludo-stun-bolt-flicker'), 'bolt flicker keyframes');
  assert.ok(styleCss.includes('@keyframes ludo-stun-shake'), 'pawn shake keyframes');
  assert.match(styleCss, /\.ludo-stun-bolt \{[^}]*fx-bolt\.svg/, 'bolts reuse the fx-bolt asset');
  const ov = styleCss.slice(styleCss.indexOf('.ludo-stun-yard {'));
  assert.match(ov, /width: 40%; height: 40%;/, 'overlay covers the whole yard');
  assert.match(ov, /pointer-events: none;/, 'overlay never blocks input');
});
