'use strict';
// 2026-11-09 (Sensei): teks chat in-game tidak kelihatan di dark mode.
// - Bubble pesan UNO (#chat-box-uno div) memakai var(--color-bg)
//   (#f4f1fd, terang) yang TIDAK PERNAH didefinisikan ulang di
//   body.dark, sementara teksnya mengikuti tema ke near-white
//   (--ink #f0ede6) — kontras 1.05:1, teks lenyap. Kotak UNO sendiri
//   juga putih hardcoded (#chat-box-uno, ID mengalahkan override
//   body.dark .chat-box).
// - Bubble penonton (.chat-spectator, #f3e8ff terang) sama: teks
//   near-white di atasnya 1.01:1 — tidak terbaca di semua game.
// Pola yang sama seperti BUG #9 (.ai-btn). Light mode tidak
// tersentuh: ink gelap di bubble terang tetap 12.60:1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const theme = fs.readFileSync(path.join(__dirname, '..', 'public/theme.css'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'public/style.css'), 'utf8');

function relLum(hex) {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [la, lb] = [relLum(a), relLum(b)].sort((x, y) => y - x);
  return (la + 0.05) / (lb + 0.05);
}

test('chat dark mode: kotak + bubble UNO gelap di dark mode (bukan putih/terang)', () => {
  // Kotak UNO: ID mengalahkan body.dark .chat-box, jadi butuh
  // override ber-ID sendiri.
  assert.ok(/body\.dark\s+#chat-box-uno\s*\{[^}]*background:\s*var\(--card\)/.test(theme),
    'dark #chat-box-uno memakai background var(--card)');
  // Bubble pesan: gelap, tapi .sys (transparan, teks tengah) dan
  // .chat-spectator (tint ungu sendiri) dikecualikan.
  assert.ok(/body\.dark\s+#chat-box-uno\s+div:not\(\.sys\):not\(\.chat-spectator\)\s*\{[^}]*background:\s*(#[0-9a-f]{6})/i.test(theme),
    'dark bubble UNO punya background gelap eksplisit');
  const bubble = theme.match(/body\.dark\s+#chat-box-uno\s+div:not\(\.sys\):not\(\.chat-spectator\)\s*\{[^}]*background:\s*(#[0-9a-f]{6})/i)[1];
  const darkInk = theme.match(/body\.dark\s*\{[^}]*--ink:\s*(#[0-9a-f]{6})/i)[1];
  assert.ok(contrast(darkInk, bubble) >= 4.5,
    `dark ${darkInk} di bubble ${bubble}: ${contrast(darkInk, bubble).toFixed(2)} (harus >= 4.5)`);
});

test('chat dark mode: bubble penonton tetap ungu tapi gelap (bukan #f3e8ff)', () => {
  assert.ok(/body\.dark\s+\.chat-spectator\s*\{[^}]*background:\s*(#[0-9a-f]{6})/i.test(theme),
    'dark .chat-spectator punya background gelap eksplisit');
  const bg = theme.match(/body\.dark\s+\.chat-spectator\s*\{[^}]*background:\s*(#[0-9a-f]{6})/i)[1];
  const darkInk = theme.match(/body\.dark\s*\{[^}]*--ink:\s*(#[0-9a-f]{6})/i)[1];
  assert.ok(contrast(darkInk, bg) >= 4.5,
    `dark ${darkInk} di spectator ${bg}: ${contrast(darkInk, bg).toFixed(2)} (harus >= 4.5)`);
  // Tint ungu dipertahankan (bukan abu-abu netral): B dominan.
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(bg.slice(i + 1, i + 3), 16));
  assert.ok(b > r && b > g, `spectator ${bg} harus tetap bernuansa ungu (B dominan)`);
});

test('chat dark mode: teks ketikan input chat terang di dark mode', () => {
  assert.ok(/body\.dark\s+\.chat-row\s+input\s*\{[^}]*color:\s*var\(--ink\)/.test(theme),
    'dark .chat-row input memakai color var(--ink)');
});

test('chat dark mode: light mode tidak berubah (bubble terang + ink gelap)', () => {
  // Aturan dasar di style.css tetap: bubble UNO var(--color-bg),
  // spectator #f3e8ff — hanya dark mode yang di-override.
  assert.ok(/#chat-box-uno\s+div\s*\{[^}]*background:\s*var\(--color-bg\)/.test(css),
    'light bubble UNO tetap var(--color-bg)');
  assert.ok(/\.chat-spectator\s*\{[^}]*background:\s*#f3e8ff/.test(css),
    'light spectator tetap #f3e8ff');
  const lightInk = theme.match(/:root\s*\{[^}]*--ink:\s*(#[0-9a-f]{6})/i)[1];
  assert.ok(contrast(lightInk, '#f4f1fd') >= 4.5,
    `light ${lightInk} di #f4f1fd: ${contrast(lightInk, '#f4f1fd').toFixed(2)}`);
  assert.ok(contrast(lightInk, '#f3e8ff') >= 4.5,
    `light ${lightInk} di #f3e8ff: ${contrast(lightInk, '#f3e8ff').toFixed(2)}`);
  // Bug yang diperbaiki memang nyata: kombinasi lama di dark mode
  // di bawah ambang baca (penjaga regresi — bila ada yang
  // mengembalikan bubble terang, tes ini tetap merah karena aturan
  // dark di atas tidak ditemukan).
  const darkInk = theme.match(/body\.dark\s*\{[^}]*--ink:\s*(#[0-9a-f]{6})/i)[1];
  assert.ok(contrast(darkInk, '#f4f1fd') < 4.5, 'kombinasi lama dark-ink di bubble terang memang gagal');
  assert.ok(contrast(darkInk, '#f3e8ff') < 4.5, 'kombinasi lama dark-ink di spectator terang memang gagal');
});
