'use strict';
/**
 * Ludo yard avatar tests (Sensei, 2026-11-07):
 * - Yard avatars are big (16.2% of board width, ~78px on a 480px board
 *   — 2026-11-07: +20% bigger) and pinned near the yard's outer corner
 *   (avatar centre shifted 4cqw inward, so only 4.1cqw hangs off the
 *   board edge — that is what lets the board grow to 91% of the stage
 *   without the avatars clipping at the viewport edge)
 * - The name sits beside the avatar, centred on it, inside the yard
 *   band (top band for top yards, bottom band for bottom yards;
 *   running inward) — never on the home pawn rows
 * - The board is a size container (cqw) with visible overflow so the
 *   corner avatars are never clipped; the wrap has breathing room
 * - Yard name (Sensei, 2026-11-08): NO title badge; name only, on a
 *   subtle translucent pill (white in light mode, black in dark mode)
 *   so it reads over the yard colour — position untouched
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
const theme = fs.readFileSync(path.join(__dirname, '..', 'public', 'theme.css'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('Ludo yard avatar is 16.2% of board width', () => {
  const m = css.match(/\.slot-ludo \.avatar-wrap \{([^}]*)\}/);
  assert.ok(m, 'missing .slot-ludo size');
  assert.match(m[1], /width:\s*16\.2cqw/);
  assert.match(m[1], /height:\s*16\.2cqw/);
  const init = css.match(/\.slot-ludo \.avatar-initials \{([^}]*)\}/);
  assert.ok(init, 'missing .slot-ludo initials size');
  assert.match(init[1], /font-size:\s*7\.2cqw/);
});

test('Ludo board is a size container with visible overflow', () => {
  const m = css.match(/\.ludo-board \{([^}]*)\}/);
  assert.ok(m, 'missing .ludo-board rule');
  assert.match(m[1], /container-type:\s*inline-size/);
  assert.match(m[1], /overflow:\s*visible/);
});

test('yard anchors are the outer corners', () => {
  const start = appJs.indexOf('const LUDO_BASE_NAME_POS');
  assert.ok(start >= 0, 'missing LUDO_BASE_NAME_POS');
  const block = appJs.slice(start, start + 300);
  assert.match(block, /red:\s*\{\s*left:\s*0,\s*top:\s*0\s*\}/);
  assert.match(block, /green:\s*\{\s*left:\s*100,\s*top:\s*0\s*\}/);
  assert.match(block, /yellow:\s*\{\s*left:\s*100,\s*top:\s*100\s*\}/);
  assert.match(block, /blue:\s*\{\s*left:\s*0,\s*top:\s*100\s*\}/);
});

test('yard slot is centred near the corner anchor, shifted inward', () => {
  const m = css.match(/\.ludo-base-name \.player-slot \{([^}]*)\}/);
  assert.ok(m, 'missing .ludo-base-name .player-slot rule');
  assert.match(m[1], /position:\s*absolute/);
  assert.match(m[1], /transform:\s*translate\(-50%,\s*-50%\)/);
  // 2026-11-07 (Sensei: bigger board + bigger avatar): each yard's slot
  // is shifted 4cqw inward from the corner, so the 16.2cqw avatar hangs
  // only 4.1cqw off the board edge instead of 8.1cqw.
  for (const [color, x, y] of [
    ['red', '+', '+'], ['green', '-', '+'],
    ['yellow', '-', '-'], ['blue', '+', '-'],
  ]) {
    const rule = css.match(new RegExp(`\\.ludo-base-name\\[data-color="${color}"\\] \\.player-slot \\{([^}]*)\\}`));
    assert.ok(rule, `missing ${color} slot shift`);
    const xs = x === '+' ? '\\+' : '-';
    const ys = y === '+' ? '\\+' : '-';
    assert.match(rule[1], new RegExp(`transform:\\s*translate\\(calc\\(-50% ${xs} 4cqw\\), calc\\(-50% ${ys} 4cqw\\)\\)`));
  }
});

test('yard name sits beside the avatar inside the yard band', () => {
  // Left yards: name starts beside the avatar and runs right;
  // right yards: name ends beside the avatar and runs left.
  // (2026-11-07, Sensei: name beside the avatar on the inner side,
  // never above/below it. The 10cqw offset clears the avatar's
  // 8.1cqw half-width plus a ~1.9cqw gap, and
  // keeps the edge letter clear of the turn-ring stroke on the board
  // edge.)
  assert.match(css, /\.ludo-base-name\[data-color="red"\] \.player-name,\s*\.ludo-base-name\[data-color="blue"\] \.player-name \{[^}]*left:\s*calc\(50% \+ 10cqw\)/);
  assert.match(css, /\.ludo-base-name\[data-color="green"\] \.player-name,\s*\.ludo-base-name\[data-color="yellow"\] \.player-name \{[^}]*right:\s*calc\(50% \+ 10cqw\)/);
  // All four yards: the name is centred vertically on the avatar
  // (top: 50% + translateY(-50%)), so it sits in the yard's outer
  // band beside the avatar. 2026-11-07 FIX (Sensei: names covered the
  // pawns): the old top: 100% / bottom: 100% rules landed every name
  // exactly on the home panel's pawn row (measured 69-175 px² overlap
  // per name on a 360px phone). The old rules must be gone.
  const name = css.match(/\.ludo-base-name \.player-name \{([^}]*)\}/);
  assert.ok(name, 'missing .ludo-base-name .player-name rule');
  assert.match(name[1], /top:\s*50%/);
  assert.match(name[1], /transform:\s*translateY\(-50%\)/);
  assert.doesNotMatch(css, /\.ludo-base-name\[data-color="(red|green)"\] \.player-name,?\s*\.ludo-base-name\[data-color="(red|green)"\] \.player-name \{[^}]*top:\s*100%/);
  assert.doesNotMatch(css, /\.ludo-base-name\[data-color="(blue|yellow)"\] \.player-name,?\s*\.ludo-base-name\[data-color="(blue|yellow)"\] \.player-name \{[^}]*bottom:\s*100%/);
  // Long names are never truncated in the yard.
  assert.match(name[1], /max-width:\s*none/);
});

test('yard labels paint above the turn ring and the turn tokens', () => {
  // 2026-11-07 FIX (red name clipped): the turn ring's edge stroke sits
  // exactly on the board edge and painted above the yard labels, so it
  // covered the edge letter of the turn holder's name ("Verif" read as
  // "erif" on red's turn). Labels must sit above the ring.
  // 2026-11-07 FIX (name covered by token): the turn holder's tokens
  // get inline z-index 3 (app.js), which beat the old label z-index 2,
  // so a token on the track covered the first letter of the yard name
  // ("Komputer Hijau" read as "omputer Hijau"). Labels must sit above
  // the turn tokens too.
  const label = css.match(/\.ludo-base-name \{([^}]*)\}/);
  assert.ok(label, 'missing .ludo-base-name rule');
  const lz = label[1].match(/z-index:\s*(\d+)/);
  assert.ok(lz, 'missing .ludo-base-name z-index');
  const ring = css.match(/\.ludo-turn-ring \{([^}]*)\}/);
  assert.ok(ring, 'missing .ludo-turn-ring rule');
  const rz = ring[1].match(/z-index:\s*(\d+)/);
  assert.ok(rz, 'missing .ludo-turn-ring z-index');
  assert.ok(Number(lz[1]) > Number(rz[1]),
    `yard label z-index (${lz[1]}) must beat turn ring (${rz[1]})`);
  const tok = appJs.match(/wrap\.style\.zIndex = item\.pi === st\.turn \? '(\d+)'/);
  assert.ok(tok, 'missing turn-holder token z-index in app.js');
  assert.ok(Number(lz[1]) > Number(tok[1]),
    `yard label z-index (${lz[1]}) must beat turn token (${tok[1]})`);
  // 2026-11-11 FIX (avatar covered by quake grid): the board quake
  // layer (.ludo-quake-grid, z-index 5) paints its 15x15 cell borders
  // over the whole board at all times, and the quake ring (z-index 6)
  // sweeps over the yards too — both sat above the yard labels, so the
  // grid lines crossed the avatar design. Labels must sit above the
  // quake layer and the quake ring as well.
  const grid = css.match(/\.ludo-quake-grid \{([^}]*)\}/);
  assert.ok(grid, 'missing .ludo-quake-grid rule');
  const gz = grid[1].match(/z-index:\s*(\d+)/);
  assert.ok(gz, 'missing .ludo-quake-grid z-index');
  assert.ok(Number(lz[1]) > Number(gz[1]),
    `yard label z-index (${lz[1]}) must beat quake grid (${gz[1]})`);
  const qring = css.match(/\.ludo-quake-ring \{([^}]*)\}/);
  assert.ok(qring, 'missing .ludo-quake-ring rule');
  const qz = qring[1].match(/z-index:\s*(\d+)/);
  assert.ok(qz, 'missing .ludo-quake-ring z-index');
  assert.ok(Number(lz[1]) > Number(qz[1]),
    `yard label z-index (${lz[1]}) must beat quake ring (${qz[1]})`);
});

test('yard name font scales down so it fits inside the yard', () => {
  // 2026-11-07 FIX (name covered by token): at the old 11px floor the
  // longest bot name ("Komputer Hijau", ~31.6cqw on a 276px phone
  // board) spilled past the yard edge onto the track. The name font
  // now scales with the board (2.5cqw, floor 8px) so it fits the 26cqw
  // of room inside the yard (the name starts 14cqw from the board
  // edge), fully readable.
  const m = css.match(/\.slot-ludo \.player-name \{([^}]*)\}/);
  assert.ok(m, 'missing .slot-ludo .player-name rule');
  assert.match(m[1], /font-size:\s*clamp\(8px,\s*2\.5cqw,\s*15px\)/);
});

test('yard names start/end inside the board edge', () => {
  // 2026-11-07 FIX (red name clipped): the name used to start exactly
  // on the board edge, on top of the turn-ring stroke. It now starts
  // 10cqw inside the edge (clear of the avatar and of the stroke) on
  // all four yards.
  assert.match(css, /\.ludo-base-name\[data-color="red"\] \.player-name,\s*\.ludo-base-name\[data-color="blue"\] \.player-name \{[^}]*left:\s*calc\(50% \+ 10cqw\)/);
  assert.match(css, /\.ludo-base-name\[data-color="green"\] \.player-name,\s*\.ludo-base-name\[data-color="yellow"\] \.player-name \{[^}]*right:\s*calc\(50% \+ 10cqw\)/);
});

test('yard renders the ludo slot size', () => {
  assert.match(appJs, /playerSlotHTML\(pl, \{ size: 'ludo', noTitle: true \}\)/);
});

test('yard label: no title badge, name stays (Sensei, 2026-11-08)', () => {
  // (f) The yard render passes noTitle, so the title pill never shows
  // in a yard — while playerSlotHTML still builds it for Me / profile /
  // results (only when !opts.noTitle).
  // Anchor on the yard-render comment: the drain sync (Sensei
  // 2026-11-11) also iterates '.ludo-base-name', so a bare indexOf
  // would land on the wrong block.
  const start = appJs.indexOf('// Player names in yards (live roster, never hardcoded).');
  assert.ok(start >= 0, 'missing yard label render');
  // Window covers the sequenced-effects line (Sensei 2026-11-11) that
  // sits between the loop head and the slot render.
  const block = appJs.slice(start, start + 900);
  assert.match(block, /playerSlotHTML\(pl, \{ size: 'ludo', noTitle: true \}\)/);
  assert.match(appJs, /const titleHtml = \(title && !opts\.noTitle\)/);
  // (g) The name itself is untouched: still beside the avatar, centred
  // vertically, starting/ending 10cqw inside the board edge on all
  // four yards.
  const name = css.match(/\.ludo-base-name \.player-name \{([^}]*)\}/);
  assert.ok(name, 'missing .ludo-base-name .player-name rule');
  assert.match(name[1], /top:\s*50%/);
  assert.match(name[1], /transform:\s*translateY\(-50%\)/);
  assert.match(css, /\.ludo-base-name\[data-color="red"\] \.player-name,\s*\.ludo-base-name\[data-color="blue"\] \.player-name \{[^}]*left:\s*calc\(50% \+ 10cqw\)/);
  assert.match(css, /\.ludo-base-name\[data-color="green"\] \.player-name,\s*\.ludo-base-name\[data-color="yellow"\] \.player-name \{[^}]*right:\s*calc\(50% \+ 10cqw\)/);
});

test('yard name has a subtle translucent pill, light + dark (Sensei, 2026-11-08)', () => {
  // (h) Light mode: white, fairly transparent; dark mode: black,
  // fairly transparent — never a heavy box. Small padding, pill radius.
  const name = css.match(/\.ludo-base-name \.player-name \{([^}]*)\}/);
  assert.ok(name, 'missing .ludo-base-name .player-name rule');
  const light = name[1].match(/background:\s*rgba\(255,\s*255,\s*255,\s*([\d.]+)\)/);
  assert.ok(light, 'light yard-name pill must be translucent white');
  assert.ok(Number(light[1]) < 0.6, `light pill alpha ${light[1]} must stay subtle (< 0.6)`);
  assert.match(name[1], /padding:\s*1px 6px/);
  assert.match(name[1], /border-radius:\s*999px/);
  const dark = theme.match(/body\.dark \.ludo-base-name \.player-name \{([^}]*)\}/);
  assert.ok(dark, 'missing dark yard-name pill override');
  const darkBg = dark[1].match(/background:\s*rgba\(0,\s*0,\s*0,\s*([\d.]+)\)/);
  assert.ok(darkBg, 'dark yard-name pill must be translucent black');
  assert.ok(Number(darkBg[1]) < 0.5, `dark pill alpha ${darkBg[1]} must stay subtle (< 0.5)`);
});

test('wrap has breathing room for the corner overhang', () => {
  const m = css.match(/\.ludo-wrap \{([^}]*)\}/);
  assert.ok(m, 'missing .ludo-wrap rule');
  assert.match(m[1], /margin:\s*7% auto/);
  const mq = css.indexOf('@media (max-width: 1023px)');
  assert.ok(mq >= 0, 'missing max-width:1023px media query');
  const rule = css.indexOf('.ludo-wrap { margin-left: 4.5%; margin-right: 4.5%; }', mq);
  assert.ok(rule > mq, 'missing mobile .ludo-wrap side margins');
});
