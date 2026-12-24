'use strict';
// Guard klien "tiba-tiba jadi penonton" (Sensei, 2026-11-11).
//
// Kontrak yang diuji (Tim Klien mengerjakannya paralel — tes ini ditulis
// terhadap KONTRAK, bukan terhadap kode yang sudah ada):
// - Fungsi pure `resolveSpectating(m, isNgintip)` di public/app.js:
//   (a) m.players berisi id === m.you -> false (pemain menang walau
//       juga ada di spectators — kasus duplikat room AVQZ46);
//   (b) bila tidak, isNgintip true ATAU m.spectators berisi id === m.you
//       -> true;
//   (c) bila tidak ada di keduanya -> !!m.spectating;
//   (d) m.players/m.spectators bukan array -> fallback !!m.spectating.
// - onGameState memakai `S.spectating = resolveSpectating(m, S.ngintip);`
//   (bukan lagi `!!m.spectating` mentah).
//
// STATUS saat file ini ditulis (2026-11-11, dicek di working tree):
// Tim Klien SUDAH mendaratkan implementasinya (uncommitted, branch
// staging-4part): resolveSpectating + wiring onGameState + tombol
// Keluar. Tes di bawah memverifikasi implementasi itu; bila fungsi
// belum ada saat tes berjalan, tiap tes gagal dengan pesan
// "MENUNGGU IMPLEMENTASI" yang jelas — bukan dengan crash loader.
//
// Catatan kontrak (d): tes fallback di bawah memakai isNgintip=false,
// karena kombinasi ngintip=true + array hilang tidak diatur tegas oleh
// kontrak ((d) harfiah -> !!m.spectating, sementara ngintip=true secara
// semantik berarti sedang menonton). Koordinator yang memutuskan bila
// implementasi dan kontrak harfiah berbeda di sudut itu.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

const MENUNGGU = 'MENUNGGU IMPLEMENTASI Tim Klien: resolveSpectating(m, isNgintip) '
  + 'belum ada di public/app.js — kontrak guard klien belum mendarat';

// Ekstraksi sumber fungsi dari public/app.js (precedent:
// test/ludo_cards_client.test.js — regex + new Function). Pencocokan
// kurung kurawal dipakai supaya isi fungsi yang berisi blok bersarang
// tidak terpotong; fallback ke pola regex precedent bila gagal.
function extractFunction(src, name) {
  const head = src.match(new RegExp(`function ${name}\\([^)]*\\)\\s*\\{`));
  if (head) {
    const brace = src.indexOf('{', head.index);
    let depth = 0;
    for (let i = brace; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') {
        depth--;
        if (depth === 0) return src.slice(head.index, i + 1);
      }
    }
  }
  const re = src.match(new RegExp(`function ${name}\\\\([^)]*\\\\) \\\\{[\\\\s\\\\S]*?\\\\n\\\\}`));
  return re ? re[0] : null;
}

function loadResolveSpectating() {
  const src = extractFunction(appJs, 'resolveSpectating');
  assert.ok(src, MENUNGGU);
  return new Function(`${src};\nreturn resolveSpectating;`)();
}

// Snapshot game_state minimal: hanya field yang dibaca guard.
const mk = (o) => ({ you: 'u1', players: [], spectators: [], spectating: false, ...o });
const P = (id) => ({ id });

test('kontrak: resolveSpectating ada di public/app.js', () => {
  assert.ok(extractFunction(appJs, 'resolveSpectating'), MENUNGGU);
});

test('kontrak: onGameState memakai S.spectating = resolveSpectating(m, S.ngintip)', () => {
  assert.ok(
    appJs.includes('S.spectating = resolveSpectating(m, S.ngintip);'),
    'onGameState masih memakai S.spectating mentah — kontrak guard belum mendarat di onGameState',
  );
});

test('guard: pemain saja -> false (snapshot spectating=true tidak boleh membalik pemain)', () => {
  const resolveSpectating = loadResolveSpectating();
  assert.equal(resolveSpectating(mk({ players: [P('u1')], spectating: true }), false), false);
});

test('guard: penonton saja -> true', () => {
  const resolveSpectating = loadResolveSpectating();
  assert.equal(resolveSpectating(mk({ spectators: [P('u1')], spectating: true }), false), true);
});

test('guard: ada di KEDUANYA (duplikat AVQZ46) -> false, pemain menang', () => {
  const resolveSpectating = loadResolveSpectating();
  // Inilah bugnya: server mengirim snapshot pemain (false) dan snapshot
  // penonton (true) untuk id yang sama; yang penonton datang belakangan
  // dan menang di klien lama. Guard harus membuat pemain menang.
  assert.equal(
    resolveSpectating(mk({ players: [P('u1')], spectators: [P('u1')], spectating: true }), false),
    false,
  );
});

test('guard: tidak ada di keduanya + m.spectating true -> true', () => {
  const resolveSpectating = loadResolveSpectating();
  assert.equal(resolveSpectating(mk({ players: [P('u2')], spectators: [P('u3')], spectating: true }), false), true);
});

test('guard: tidak ada di keduanya + m.spectating false -> false', () => {
  const resolveSpectating = loadResolveSpectating();
  assert.equal(resolveSpectating(mk({ players: [P('u2')], spectators: [P('u3')], spectating: false }), false), false);
});

test('guard: ngintip true + tidak ada di keduanya -> true (walau m.spectating false)', () => {
  const resolveSpectating = loadResolveSpectating();
  assert.equal(resolveSpectating(mk({ spectating: false }), true), true);
});

test('guard: pemain menang atas ngintip -> false', () => {
  const resolveSpectating = loadResolveSpectating();
  assert.equal(resolveSpectating(mk({ players: [P('u1')], spectating: true }), true), false);
});

test('guard: array hilang -> fallback !!m.spectating', () => {
  const resolveSpectating = loadResolveSpectating();
  assert.equal(resolveSpectating({ you: 'u1', spectating: true }, false), true);
  assert.equal(resolveSpectating({ you: 'u1', spectating: false }, false), false);
  assert.equal(resolveSpectating({ you: 'u1', players: 'bukan-array', spectators: null, spectating: true }, false), true);
  assert.equal(resolveSpectating({ you: 'u1', players: undefined, spectators: [P('u2')], spectating: false }, false), false);
});

test('guard: entri null di daftar pemain tetap dikenali', () => {
  const resolveSpectating = loadResolveSpectating();
  assert.equal(resolveSpectating(mk({ players: [null, P('u1')], spectating: true }), false), false);
});
