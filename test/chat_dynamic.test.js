'use strict';
// 2026-11-09 (Sensei): chat in-game — tap outside to close + dynamic
// transparent.
// - Tap di luar box chat menutup chat (selain tombol X): scrim
//   transparan tak terlihat (#chat-scrim, z 69, di bawah panel z 70)
//   tampil hanya saat panel terbuka; tap scrim menutup semua panel
//   + menelan tap itu, jadi aksi game di bawahnya tidak terpicu.
//   Saat chat tertutup scrim ikut tersembunyi — game interaktif normal.
// - Dynamic transparent: panel frosted glass (rgba + backdrop-filter
//   blur 12px). Aktif (hover / fokus / interaksi) = hampir solid
//   (0.92, mudah dibaca); idle 5 detik = lebih transparan (0.58,
//   game lebih terlihat). Bubble pesan tetap solid (fix v86 utuh),
//   jadi kontras teks WCAG AA tidak berubah di kedua mode.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const theme = fs.readFileSync(path.join(__dirname, '..', 'public/theme.css'), 'utf8');
const shell = fs.readFileSync(path.join(__dirname, '..', 'public/ui-shell.js'), 'utf8');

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

test('chat dynamic: scrim tap-outside ada + menutup semua panel', () => {
  // Scrim dibuat sekali oleh ui-shell.js, tak terlihat, di bawah panel.
  assert.ok(/scrimEl\.id = 'chat-scrim'/.test(shell), 'scrim dibuat dengan id chat-scrim');
  assert.ok(/\.chat-scrim\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;[^}]*z-index:\s*69;[^}]*background:\s*transparent/.test(theme),
    'scrim fixed inset 0, z 69 (di bawah panel 70), background transparan');
  // Tap scrim menutup semua panel + sembunyikan preview + sync scrim.
  // (Blok handler ditutup "\n    });" — bukan "});" pertama di dalamnya.)
  const clickBlock = shell.match(/scrimEl\.addEventListener\('click', function \(\) \{([\s\S]*?)\n    \}\);/);
  assert.ok(clickBlock, 'scrim punya click listener');
  assert.ok(/forEachPanel\(function \(p\) \{ p\.classList\.add\('hidden'\)/.test(clickBlock[1]),
    'tap scrim menutup semua panel');
  assert.ok(/hidePreview\(\)/.test(clickBlock[1]), 'tap scrim menyembunyikan preview');
  assert.ok(/syncScrim\(\)/.test(clickBlock[1]), 'tap scrim me-sync scrim');
  // Scrim tampil hanya saat ada panel terbuka, disembunyikan bila tidak.
  assert.ok(/function syncScrim\(\) \{[\s\S]*?classList\.toggle\('hidden', !anyPanelOpen\(\)\)/.test(shell),
    'syncScrim toggle hidden berdasarkan anyPanelOpen');
  assert.ok(/scrimEl\.className = 'chat-scrim hidden'/.test(shell),
    'scrim dibuat dalam keadaan hidden');
  // Scrim di-sync di semua jalur buka/tutup: FAB, tombol X, Escape.
  assert.ok(/syncScrim\(\);[\s\S]*?syncScrim\(\);[\s\S]*?syncScrim\(\);/.test(shell),
    'syncScrim dipanggil di FAB + close + Escape');
});

test('chat dynamic: panel frosted glass + idle lebih transparan (light + dark)', () => {
  // Panel aktif: rgba hampir solid + blur 12px + transisi halus.
  const panel = theme.match(/\.chat-panel\s*\{([^}]*)\}/);
  assert.ok(panel, 'aturan .chat-panel ada');
  assert.ok(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.92\)/.test(panel[1]),
    'panel light aktif rgba(255,255,255,0.92)');
  assert.ok(/backdrop-filter:\s*blur\(12px\)/.test(panel[1]), 'panel memakai backdrop-filter blur 12px');
  assert.ok(/-webkit-backdrop-filter:\s*blur\(12px\)/.test(panel[1]), 'panel memakai -webkit-backdrop-filter (Safari)');
  assert.ok(/transition:\s*background-color\s*\.45s ease/.test(panel[1]),
    'panel bertransisi background-color .45s ease');
  // Idle: opacity turun (0.58) di light + dark.
  const idle = theme.match(/\.chat-panel\.chat-idle\s*\{([^}]*)\}/);
  assert.ok(idle && /background:\s*rgba\(255,\s*255,\s*255,\s*0\.58\)/.test(idle[1]),
    'panel idle light rgba(255,255,255,0.58)');
  const dark = theme.match(/body\.dark\s+\.chat-panel\s*\{([^}]*)\}/);
  assert.ok(dark && /background:\s*rgba\(36,\s*36,\s*47,\s*0\.92\)/.test(dark[1]),
    'panel dark aktif rgba(36,36,47,0.92)');
  const darkIdle = theme.match(/body\.dark\s+\.chat-panel\.chat-idle\s*\{([^}]*)\}/);
  assert.ok(darkIdle && /background:\s*rgba\(36,\s*36,\s*47,\s*0\.58\)/.test(darkIdle[1]),
    'panel dark idle rgba(36,36,47,0.58)');
});

test('chat dynamic: daftar pesan transparan, bubble tetap solid (v86 utuh)', () => {
  // Daftar pesan transparan supaya frosted glass panel terlihat;
  // bubble pesan (permukaan teks) tetap solid seperti fix v86.
  assert.ok(/\.chat-panel\s+\.chat-box\s*\{[^}]*background:\s*transparent/.test(theme),
    '.chat-panel .chat-box transparan');
  assert.ok(/body\.dark\s+\.chat-panel\s+#chat-box-uno\s*\{[^}]*background:\s*transparent/.test(theme),
    'kotak UNO dark di panel transparan (override aturan v86 var(--card))');
  // Aturan v86 sendiri TIDAK dihapus: bubble UNO + spectator tetap solid.
  assert.ok(/body\.dark\s+#chat-box-uno\s+div:not\(\.sys\):not\(\.chat-spectator\)\s*\{[^}]*background:\s*(#[0-9a-f]{6})/i.test(theme),
    'bubble UNO dark v86 tetap ada');
  const bubble = theme.match(/body\.dark\s+#chat-box-uno\s+div:not\(\.sys\):not\(\.chat-spectator\)\s*\{[^}]*background:\s*(#[0-9a-f]{6})/i)[1];
  const darkInk = theme.match(/body\.dark\s*\{[^}]*--ink:\s*(#[0-9a-f]{6})/i)[1];
  assert.ok(contrast(darkInk, bubble) >= 4.5,
    `teks dark ${darkInk} di bubble solid ${bubble}: ${contrast(darkInk, bubble).toFixed(2)} (harus >= 4.5)`);
  const spec = theme.match(/body\.dark\s+\.chat-spectator\s*\{[^}]*background:\s*(#[0-9a-f]{6})/i)[1];
  assert.ok(contrast(darkInk, spec) >= 4.5,
    `teks dark ${darkInk} di spectator solid ${spec}: ${contrast(darkInk, spec).toFixed(2)} (harus >= 4.5)`);
});

test('chat dynamic: idle 5 detik + interaksi membuat panel opak lagi', () => {
  assert.ok(/var IDLE_MS = 5000/.test(shell), 'idle 5 detik (IDLE_MS = 5000)');
  // pokePanel: hapus .chat-idle + set timer yang menambahkannya lagi.
  assert.ok(/function pokePanel\(panel\) \{[\s\S]*?classList\.remove\('chat-idle'\)[\s\S]*?setTimeout\(function \(\) \{[\s\S]*?classList\.add\('chat-idle'\)[\s\S]*?\}, IDLE_MS\)/.test(shell),
    'pokePanel menghapus chat-idle lalu menambahkannya lagi setelah IDLE_MS');
  // Semua interaksi di panel me-reset timer: hover, tap, fokus, ketik.
  assert.ok(/\['pointerenter', 'pointerdown', 'focusin', 'input'\]\.forEach/.test(shell),
    'listener pointerenter/pointerdown/focusin/input di panel');
  assert.ok(/box\.addEventListener\('scroll'/.test(shell), 'scroll daftar pesan juga me-reset timer');
  // Panel dibuka dalam keadaan opak (pokePanel dipanggil saat FAB membuka).
  // (Blok handler ditutup "\n      });" — bukan "});" pertama di dalamnya.)
  const fabBlock = shell.match(/fab\.addEventListener\('click', function \(\) \{([\s\S]*?)\n      \}\);/);
  assert.ok(fabBlock && /pokePanel\(panel\)/.test(fabBlock[1]), 'FAB membuka panel dalam keadaan opak');
});
