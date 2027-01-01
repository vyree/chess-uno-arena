'use strict';
// 2026-11-09 (Sensei, bug produksi #4 + revisi 20:32): bubble giliran UNO
// tidak jelas. Versi lama (chipPulse) memudar ke alpha 0 dan menipis ke
// spread 0, jadi hijau tidak pernah kelihatan. Fix pertama (cincin SOLID
// 3px statis) DITOLAK Sensei 20:32 ("jelek") — maunya bubble BERDETAK
// seperti versi lama, tapi DIPERTEGAS. Kontrak baru: avatar giliran
// memakai cincin hijau yang berdetak — spread 3px -> 7px -> 3px dengan
// warna var(--color-success) yang SELALU pekat di semua keyframe (tidak
// pernah transparan, tidak pernah menipis di bawah 3px). CSS-only;
// engine UNO tidak disentuh (FREEZE). style.css dibaca dari disk
// (pola login_rule.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public/style.css'), 'utf8');

// Semua aturan `.seat-chip.turn .avatar-wrap` (dengan scope apa pun).
// Komentar di-strip dulu supaya teks komentar tidak ikut tercocokkan;
// yang dicari hanya aturan CSS sungguhan. Ada 2 yang sah: aturan
// utama (cincin + pulse) + @media prefers-reduced-motion (animation: none).
function turnAvatarRules() {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /(#[^{}]*?\.seat-chip\.turn \.avatar-wrap\s*\{[^}]*\})/g;
  return [...clean.matchAll(re)].map((m) => m[1].trim());
}

function turnRule() {
  const withShadow = turnAvatarRules().filter((r) => /box-shadow/.test(r));
  assert.strictEqual(withShadow.length, 1, 'tepat satu aturan turn .avatar-wrap membawa box-shadow');
  return withShadow[0];
}

// Blok @keyframes utuh (hitung kurung kurawal — regex tidak bisa karena
// ada blok bersarang di dalamnya).
function keyframesBlock(name) {
  const start = css.indexOf(`@keyframes ${name}`);
  assert.ok(start >= 0, `@keyframes ${name} harus ada`);
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  assert.fail(`@keyframes ${name} tidak tertutup`);
}

test('UNO: avatar giliran punya cincin hijau 3px yang BERDETAK (bukan statis)', () => {
  const rule = turnRule();
  assert.match(rule, /^#uno-ring \.seat-chip\.turn \.avatar-wrap\s*\{/, 'aturan HANYA di #uno-ring (Truth/game lain tidak berubah)');
  assert.match(rule, /box-shadow:\s*0 0 0 3px var\(--color-success\)/,
    'cincin dasar hijau solid 3px dari var(--color-success)');
  assert.match(rule, /animation:\s*unoTurnPulse 1\.1s ease-in-out infinite/,
    'berdetak via unoTurnPulse (bukan cincin statis)');
});

test('UNO: pulse TIDAK PERNAH memudar atau menipis (itulah yang dipertegas)', () => {
  const block = keyframesBlock('unoTurnPulse');
  // Semua stop memakai var(--color-success) pekat — tidak ada rgba,
  // transparan, atau alpha 0 seperti chipPulse lama.
  assert.doesNotMatch(block, /rgba\(/, 'tidak ada rgba (warna selalu pekat)');
  assert.doesNotMatch(block, /transparent|alpha/, 'tidak ada transparansi');
  assert.doesNotMatch(block, /0 0 0 0/, 'tidak ada spread 0');
  // Detak: 3px di ujung, 7px di tengah — selalu >= 3px, selalu kelihatan.
  assert.match(block, /0%, 100%\s*\{\s*box-shadow:\s*0 0 0 3px var\(--color-success\)/,
    'ujung detak: 3px solid');
  assert.match(block, /50%\s*\{\s*box-shadow:\s*0 0 0 7px var\(--color-success\)/,
    'tengah detak: 7px solid (lebih tebal dari versi lama)');
  assert.doesNotMatch(block, /chipPulse/, 'bukan keyframes chipPulse lama');
  // Aturan reduced-motion (animation: none) tetap ada — aksesibilitas:
  // di bawahnya cincin jatuh ke statis 3px.
  assert.ok(turnAvatarRules().some((r) => /animation:\s*none/.test(r)),
    'aturan prefers-reduced-motion tetap dipertahankan');
});

test('UNO: var(--color-success) terdefinisi sebagai hijau nyata', () => {
  const m = css.match(/--color-success:\s*(#[0-9a-fA-F]{6})/);
  assert.ok(m, '--color-success harus terdefinisi');
  assert.strictEqual(m[1].toLowerCase(), '#3fae6a');
});

test('UNO: chip giliran tetap tanpa kartu hijau (desain meja UNO tidak berubah)', () => {
  const m = css.match(/#uno-ring \.seat-chip\.turn\s*\{[^}]*\}/);
  assert.ok(m, 'override #uno-ring .seat-chip.turn harus tetap ada');
  assert.match(m[0], /background:\s*transparent/);
  assert.match(m[0], /animation:\s*none/);
});
