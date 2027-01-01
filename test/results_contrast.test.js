'use strict';
// Results-row contrast in dark mode (Sensei 2026-11-10, item 7):
// .rank-row kept its light --color-bg in dark mode while the names
// went bright for dark surfaces (1.4-2.1:1) — near-invisible. The
// fix gives the rows a dark surface; the test parses the REAL colors
// out of the CSS and checks the WCAG ratios, so a future color change
// that breaks contrast fails here instead of on Sensei's phone.
// Result names render at 12px/700 (slot-sm), so the strict 4.5:1
// bar applies (not the 3:1 large-text bar).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const styleCss = read('public/style.css');
const themeCss = read('public/theme.css');
const appJs = read('public/app.js');

function lum(hex) {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const f = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function ratio(a, b) {
  const hi = Math.max(lum(a), lum(b));
  const lo = Math.min(lum(a), lum(b));
  return (hi + 0.05) / (lo + 0.05);
}
function must(src, re, what) {
  const m = src.match(re);
  assert.ok(m, `${what} missing in CSS`);
  return m[1];
}

const COLORS = ['merah', 'biru', 'hijau', 'ungu', 'emas'];
function nameColor(id, dark) {
  const p = dark ? 'body\\.dark \\.player-name' : '\\.player-name';
  return must(themeCss, new RegExp(`${p}\\.name-color-${id}[\\s\\S]*?\\{ color: (#[0-9a-f]{6}); \\}`), `${dark ? 'dark' : 'light'} name ${id}`);
}
const lightRowBg = must(styleCss, /--color-bg: (#[0-9a-f]{6});/, 'light --color-bg');
const darkRowBg = must(themeCss, /body\.dark \.rank-row \{ background: (#[0-9a-f]{6}); \}/, 'dark .rank-row background');
const darkFirstBg = must(themeCss, /body\.dark \.rank-row\.first \{ background: (#[0-9a-f]{6}); border: 1px solid (#[0-9a-f]{6}); \}/, 'dark .rank-row.first background');
const darkFirstBorder = must(themeCss, /body\.dark \.rank-row\.first \{ background: #[0-9a-f]{6}; border: 1px solid (#[0-9a-f]{6}); \}/, 'dark .rank-row.first border');
const darkInk = must(themeCss, /body\.dark \{[\s\S]*?--ink: (#[0-9a-f]{6});/, 'dark --ink');
const darkCard = must(themeCss, /body\.dark \{[\s\S]*?--card: (#[0-9a-f]{6});/, 'dark --card');
const darkMuted = must(themeCss, /body\.dark \{[\s\S]*?--color-text-muted: (#[0-9a-f]{6});/, 'dark --color-text-muted');
const lightPts = must(styleCss, /\.rank-pts \{[^}]*color: (#[0-9a-f]{6})/, 'light .rank-pts');
const lightNum = must(styleCss, /\.rank-num \{[^}]*color: (#[0-9a-f]{6})/, 'light .rank-num');
const lightMeta = must(styleCss, /\.results-meta \{[^}]*color: (#[0-9a-f]{6})/, 'light .results-meta');

test('dark mode: every name color is readable on the rank row (4.5:1)', () => {
  for (const id of COLORS) {
    const c = nameColor(id, true);
    assert.ok(ratio(c, darkRowBg) >= 4.5, `dark ${id} ${c} on ${darkRowBg}: ${ratio(c, darkRowBg).toFixed(2)}`);
  }
  // The default name (no color class) is near-white ink in dark mode.
  assert.ok(ratio(darkInk, darkRowBg) >= 4.5, `dark ink ${darkInk} on ${darkRowBg}: ${ratio(darkInk, darkRowBg).toFixed(2)}`);
});

test('dark mode: every name color is readable on the FIRST row too', () => {
  // The first row keeps its gold identity via the border + gold badge,
  // not a gold fill: no gold fill passes 4.5:1 with the bright names.
  assert.equal(darkFirstBorder, '#f5c542', 'first row keeps the gold border');
  for (const id of COLORS) {
    const c = nameColor(id, true);
    assert.ok(ratio(c, darkFirstBg) >= 4.5, `dark ${id} ${c} on first ${darkFirstBg}: ${ratio(c, darkFirstBg).toFixed(2)}`);
  }
  assert.ok(ratio(darkInk, darkFirstBg) >= 4.5, 'default name on first row');
});

test('dark mode: points, rank number, detail box and meta line stay readable', () => {
  assert.ok(themeCss.includes('body.dark .rank-row .rank-pts'), 'dark .rank-pts override exists');
  assert.ok(themeCss.includes('body.dark .rank-row .rank-num'), 'dark .rank-num override exists');
  assert.ok(ratio(darkMuted, darkRowBg) >= 4.5, `.rank-pts/.rank-num ${darkMuted} on ${darkRowBg}: ${ratio(darkMuted, darkRowBg).toFixed(2)}`);
  // The Ludo detail box had the same light-surface bug (ink on white).
  const detailBg = must(themeCss, /body\.dark \.ludo-rank-detail \{ background: (#[0-9a-f]{6}); \}/, 'dark .ludo-rank-detail background');
  assert.ok(ratio(darkInk, detailBg) >= 4.5, `detail text ${darkInk} on ${detailBg}: ${ratio(darkInk, detailBg).toFixed(2)}`);
  assert.ok(themeCss.includes('body.dark .results-meta'), 'dark .results-meta override exists');
  assert.ok(ratio(darkMuted, darkCard) >= 4.5, `meta ${darkMuted} on modal ${darkCard}: ${ratio(darkMuted, darkCard).toFixed(2)}`);
});

test('dark mode: the fix is scoped to body.dark — light mode is untouched', () => {
  assert.equal(lightRowBg, '#f4f1fd', 'light row background unchanged');
  assert.equal(lightPts, '#5b4b9e', 'light .rank-pts unchanged');
  assert.equal(lightNum, '#8a7bb8', 'light .rank-num unchanged');
  assert.equal(lightMeta, '#8a7bb8', 'light .results-meta unchanged');
  // Light rows still pass for the two colors that passed before the fix
  // (a regression guard; biru/ungu/emas were already below 4.5:1 in
  // light mode by design — dark names on a light row — and are out of
  // this fix's scope, which is the dark-mode invisibility).
  assert.ok(ratio(nameColor('merah', false), lightRowBg) >= 4.5, 'light merah still passes');
  assert.ok(ratio(nameColor('hijau', false), lightRowBg) >= 4.5, 'light hijau still passes');
});

test('chess: score-table rows are transparent, so names sit on the modal (readable in both modes)', () => {
  const tableRule = must(styleCss, /\.score-table \{([^}]*)\}/, '.score-table rule');
  assert.ok(!/background/.test(tableRule), 'score-table sets no background of its own');
  assert.ok(themeCss.includes('body.dark .modal-box { background: var(--card);'), 'dark modal is var(--card)');
  for (const id of COLORS) {
    assert.ok(ratio(nameColor(id, true), darkCard) >= 4.5, `dark ${id} on modal ${darkCard}`);
    if (id === 'emas') {
      // Pre-existing: the gold name was already 3.25:1 on white in light
      // mode (gold on white cannot reach 4.5); not this fix's scope —
      // guard only that it does not get worse.
      assert.ok(ratio(nameColor(id, false), '#ffffff') >= 3.0, 'light emas on white did not get worse');
    } else {
      assert.ok(ratio(nameColor(id, false), '#ffffff') >= 4.5, `light ${id} on modal white`);
    }
  }
  assert.ok(ratio(darkInk, darkCard) >= 4.5, 'default name on dark modal');
});

test('app.js: all three games render result names through playerSlotHTML', () => {
  assert.match(appJs, /class="rank-row\$\{r\.rank === 1 \? ' first' : ''\}"\>` \+ badge\s*\+ playerSlotHTML\(r, \{ size: 'sm' \}\)/, 'UNO rank rows use playerSlotHTML');
  assert.match(appJs, /class="rank-row ludo-rank-row\$\{r\.rank === 1 \? ' first' : ''\}"\>` \+ badge\s*\+ playerSlotHTML\(r, \{ size: 'sm' \}\)/, 'Ludo rank rows use playerSlotHTML');
  assert.match(appJs, /<table class="score-table">'\s*\+ m\.finished\.map\(\(f\) => `<tr><td>\$\{playerSlotHTML\(f, \{ size: 'xs'/, 'chess finish table uses playerSlotHTML');
  assert.match(appJs, /<table class="score-table">' \+ m\.scores\s*\.map\(\(s\) => `<tr><td>\$\{playerSlotHTML\(s, \{ size: 'xs' \}\)/, 'chess score table uses playerSlotHTML');
});
