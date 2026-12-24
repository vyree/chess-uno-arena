'use strict';
// Turnamen Fase 3 (Sensei 2026-11-21): klien — section Turnamen di
// home, layar buat room (judul + game + mode), daftar room turnamen,
// tampilan wasit (semua tangan UNO terlihat), banner jeda + hitung
// mundur, tombol destroy, dan kunci mode di lobby turnamen.
//
// Static tests (pola lobby_interactive.test.js): HTML/CSS/JS dibaca
// sebagai teks. Fungsi murni dieksekusi langsung (extract + eval).
// Pesan WS dicocokkan PERSIS dengan validator + handler server —
// dua bug nama-field (targetId vs playerId, unoMode vs mode) ketahuan
// di sini sebelum sampai ke staging.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const html = read('public/index.html');
const appJs = read('public/app.js');
const css = read('public/style.css');
const serverJs = read('server.js');
const validateJs = read('game/validate.js');

function extractSource(name, params) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return m[0];
}
// Execute an extracted pure function in the test context.
function execFn(src, name, args, globals) {
  const names = Object.keys(globals || {});
  const fn = new Function(...names, `${src}; return ${name};`)(...names.map((k) => globals[k]));
  return fn(...(args || []));
}

// ---------- HTML: every tournament element exists ----------

test('html: elemen turnamen lengkap (home, daftar, buat, lobby, wasit, jeda)', () => {
  for (const id of [
    'btn-tournament',
    'screen-tournament-list', 'tournament-list', 'btn-tournament-create',
    'btn-tournament-refresh', 'btn-back-tournament-list',
    'screen-tournament-create', 'tournament-title', 'tournament-title-error',
    'tournament-game', 'tournament-mode-uno', 'tournament-mode-ludo',
    'tournament-mode-truth', 'tournament-mode-chess',
    'tournament-uno-mode', 'tournament-uno-unlimited',
    'tournament-ludo-mode', 'tournament-truth-total', 'tournament-truth-explicit',
    'btn-tournament-submit', 'btn-back-tournament-create',
    'tournament-ref-panel', 'tournament-ref-title', 'btn-destroy-tournament',
    'pause-banner', 'pause-countdown', 'btn-pause-resume',
    'ref-action-bar', 'btn-ref-pause', 'btn-ref-players',
    'ref-sheet-backdrop', 'ref-sheet', 'ref-player-list', 'ref-sheet-close',
    'hand-title-text',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html harus punya #${id}`);
  }
});

test('html: ?v bump Fase 3 (app.js 98 -> 99, style.css 73 -> 74)', () => {
  assert.match(html, /app\.js\?v=106/, 'app.js bump 105 -> 106');
  assert.match(html, /style\.css\?v=78/, 'style.css bump 77 -> 78');
});

test('html: judul turnamen dibatasi 40 karakter (sesuai validator server)', () => {
  assert.ok(html.includes('id="tournament-title" class="tournament-input" maxlength="40"'),
    'input judul harus maxlength=40');
});

test('html: banner jeda + bar wasit + sheet di LUAR section (pola lobby-arona)', () => {
  // .screen memakai animasi fadein (transform) yang me-re-anchor
  // turunan fixed — elemen fixed harus di luar semua <section>:
  // section terakhir sebelum elemen harus sudah ditutup.
  for (const id of ['pause-banner', 'ref-action-bar', 'ref-sheet-backdrop']) {
    const at = html.indexOf(`id="${id}"`);
    assert.ok(at > 0, `#${id} harus ada`);
    const openBefore = html.lastIndexOf('<section', at);
    const closeBefore = html.lastIndexOf('</section>', at);
    assert.ok(closeBefore > openBefore, `#${id} harus di luar <section> (fixed)`);
  }
});

test('html: pilihan mode turnamen cocok dengan yang diterima server', () => {
  // UNO: validMode menerima normal/hard/chaos/hell.
  for (const v of ['normal', 'hard', 'chaos', 'hell']) {
    assert.ok(html.includes(`<option value="${v}"`), `mode UNO ${v} harus ada di select`);
  }
  // Ludo: validLudoMode menerima normal/jahat.
  assert.ok(html.includes('<option value="jahat"'), 'mode Ludo jahat harus ada di select');
  // Truth: TOTAL_QUESTION_CHOICES = [8, 10, 12, 16, 20, 24].
  for (const v of ['8', '10', '12', '16', '20', '24']) {
    assert.ok(html.includes(`<option value="${v}">${v}</option>`), `total Truth ${v} harus ada di select`);
  }
});

// ---------- CSS ----------

test('css: kelas turnamen lengkap', () => {
  for (const cls of [
    '.tournament-label', '.tournament-input', '.tournament-mode',
    '.tournament-title', '.tournament-meta', '.tournament-row-btns',
    '.tournament-ref-panel', '.tournament-ref-note',
    '#lobby-players li.is-referee .avatar-wrap',
    '.pause-banner', '.ref-action-bar', '.ref-action-inner',
    'body.ref-bar-on', '.ref-player-list', '.ref-player-row',
    '.ref-hands', '.ref-hand-group', '.ref-hand-name', '.ref-hand-cards',
    '.seat-chip.is-kicked', '.kicked-tag', '.screen.is-paused',
  ]) {
    assert.ok(css.includes(cls), `style.css harus punya ${cls}`);
  }
});

// ---------- WS protocol: exact message names + field names ----------

test('protokol: klien mengirim nama pesan yang PERSIS dikenali server', () => {
  // Setiap pesan turnamen yang dikirim klien harus punya validator
  // di game/validate.js DAN handler case di server.js.
  for (const type of ['list_tournament_rooms', 'create_tournament_room',
    'ref_join', 'ref_kick', 'ref_destroy', 'ref_pause', 'ref_resume']) {
    // ref_pause/ref_resume dikirim lewat ternary di satu wiring
    // (send(S.paused ? 'ref_resume' : 'ref_pause')) — bukan send('...').
    const sent = (type === 'ref_pause' || type === 'ref_resume')
      ? appJs.includes(`'${type}'`)
      : appJs.includes(`send('${type}'`);
    assert.ok(sent, `app.js harus mengirim '${type}'`);
    assert.ok(validateJs.includes(`${type}(`) || validateJs.includes(`${type}()`),
      `validate.js harus punya validator '${type}'`);
    assert.ok(serverJs.includes(`case '${type}':`), `server.js harus menangani '${type}'`);
  }
  assert.ok(appJs.includes("case 'tournament_list': renderTournamentList(m.rooms);"),
    'router harus menangani balasan tournament_list');
});

test('protokol: ref_kick memakai playerId (bukan targetId)', () => {
  // Bug yang ketahuan saat menulis Fase 3: validator menolak pesan
  // tanpa playerId ('playerId tidak valid') — kick akan gagal diam-diam.
  assert.ok(appJs.includes("send('ref_kick', { playerId: p.id })"),
    "confirmRefKick harus mengirim { playerId: p.id }");
  assert.ok(!appJs.includes('targetId: p.id'),
    'tidak ada lagi targetId di pesan ref_kick');
  assert.ok(validateJs.includes("typeof d.playerId !== 'string'"),
    'validator ref_kick memang mensyaratkan playerId');
});

test('protokol: create_tournament_room memakai nama field validator', () => {
  // Bug yang ketahuan saat menulis Fase 3: validMode/validLudoMode
  // membaca `mode` dan Truth membaca `explicitMode` — `unoMode` /
  // `ludoMode` / `explicit` akan dibuang diam-diam (turnamen selalu
  // Normal, explicit selalu mati).
  const src = extractSource('submitTournamentCreate', '');
  assert.ok(src.includes('data.mode ='), 'mode UNO/Ludo harus dikirim sebagai data.mode');
  assert.ok(src.includes('data.unlimited ='), 'unlimited harus dikirim sebagai data.unlimited');
  assert.ok(src.includes('data.explicitMode ='), 'explicit Truth harus dikirim sebagai data.explicitMode');
  assert.ok(src.includes('data.totalQuestions ='), 'totalQuestions harus dikirim');
  assert.ok(!src.includes('data.unoMode'), 'data.unoMode tidak dikenali validator — jangan dipakai');
  assert.ok(!src.includes('data.ludoMode'), 'data.ludoMode tidak dikenali validator — jangan dipakai');
  assert.ok(!src.includes('data.explicit ='), 'data.explicit tidak dikenali validator — pakai explicitMode');
});

// ---------- fungsi turnamen ada ----------

test('app.js: fungsi turnamen lengkap', () => {
  for (const fn of [
    'openTournamentList', 'refreshTournamentList', 'renderTournamentList',
    'tournamentModeLabel', 'openTournamentCreate', 'selectTournamentGame',
    'submitTournamentCreate', 'updateTournamentState', 'syncTournamentUI',
    'updatePauseCountdown', 'openRefSheet', 'closeRefSheet',
    'renderRefPlayerList', 'confirmRefKick', 'renderRefereeUnoHands',
    'refereeRoomCodes', 'rememberRefereeRoom', 'forgetRefereeRoom',
  ]) {
    assert.ok(appJs.includes(`function ${fn}(`), `app.js harus punya function ${fn}`);
  }
});

// ---------- fungsi murni dieksekusi ----------

test('tournamentModeLabel: label mode per game', () => {
  const src = extractSource('tournamentModeLabel', 'r');
  const f = (r) => execFn(src, 'tournamentModeLabel', [r]);
  assert.equal(f({ game: 'uno', unoMode: 'hell', unoUnlimited: true }), ' · hell · ∞');
  assert.equal(f({ game: 'uno', unoMode: 'normal' }), '');
  assert.equal(f({ game: 'ludo', ludoMode: 'jahat' }), ' · Jahat 😈');
  assert.equal(f({ game: 'ludo', ludoMode: 'normal' }), '');
  assert.equal(f({ game: 'chess' }), '');
});

test('surrenderTag/resultPoints: pemain di-kick dibedakan dari menyerah', () => {
  const tagSrc = extractSource('surrenderTag', 'p');
  const tag = (p) => execFn(tagSrc, 'surrenderTag', [p]);
  assert.ok(tag({ kicked: true, surrendered: true }).includes('di-kick wasit'),
    'kicked menang atas surrendered (keduanya true di server)');
  assert.ok(tag({ kicked: true, surrendered: true }).includes('kicked-tag'));
  assert.ok(tag({ surrendered: true }).includes('menyerah'));
  assert.equal(tag({}), '');
  assert.equal(tag(null), '');
  const ptsSrc = extractSource('resultPoints', 'p');
  const pts = (p) => execFn(ptsSrc, 'resultPoints', [p]);
  assert.equal(pts({ kicked: true, points: 120 }), 0);
  assert.equal(pts({ surrendered: true, points: 120 }), 0);
  assert.equal(pts({ points: 120 }), 120);
});

test('updatePauseCountdown: format m:ss dari pauseEndsAt', () => {
  const src = extractSource('updatePauseCountdown', '');
  const el = { textContent: '' };
  const globals = { $: (id) => (id === 'pause-countdown' ? el : null), S: { pauseEndsAt: Date.now() + 125000 } };
  execFn(src, 'updatePauseCountdown', [], globals);
  assert.equal(el.textContent, '2:05');
  globals.S.pauseEndsAt = Date.now() + 5000;
  execFn(src, 'updatePauseCountdown', [], globals);
  assert.equal(el.textContent, '0:05');
});

// ---------- perilaku: lobby, wasit, jeda ----------

test('lobby: panel wasit + Ready disembunyikan untuk wasit', () => {
  const src = extractSource('onLobby', 'm');
  assert.ok(src.includes("btnReady.classList.toggle('hidden', S.referee)"),
    'tombol Ready disembunyikan untuk wasit');
  assert.ok(src.includes("refPanel.classList.toggle('hidden', !S.referee)"),
    'panel wasit tampil hanya untuk wasit');
  assert.ok(src.includes('updateTournamentState(m)'), 'onLobby sinkron state turnamen');
  assert.ok(src.includes('S.paused = false; S.pauseEndsAt = null;'),
    'lobby tidak pernah jeda — flag jeda mati di lobby');
  assert.ok(src.includes("(m.isTournament && m.tournamentTitle) ? m.tournamentTitle : (m.name || 'Room')"),
    'nama lobby turnamen = judul turnamen');
});

test('lobby: kick — leader nonaktif di turnamen, wasit hanya kick pemain', () => {
  const src = extractSource('onLobby', 'm');
  assert.ok(src.includes('(isLeader && !m.isTournament) || (S.referee && !p.spectating)'),
    'leader_kick nonaktif di turnamen; wasit kick pemain saja (bukan penonton/bot)');
  assert.ok(src.includes("if (S.referee) { confirmRefKick(p); return; }"),
    'klik × wasit memakai confirmRefKick (ref_kick)');
  // The referee's seat is a purple ring (no text badge — lobby slots
  // are avatar + name only, Sensei's rule; see lobby_grid.test.js).
  assert.ok(src.includes("(p.isReferee ? ' is-referee' : '')"),
    'kursi wasit mendapat kelas is-referee (ring ungu)');
  assert.ok(src.includes("li.title = 'Wasit turnamen'"), 'kursi wasit punya tooltip');
});

test('lobby: mode terkunci di turnamen (kontrol dimatikan + catatan)', () => {
  const src = extractSource('onLobby', 'm');
  assert.ok(src.includes("$('lobby-mode').disabled = !isLeader || !!m.isTournament;"),
    'mode UNO terkunci untuk leader turnamen juga');
  assert.ok(src.includes("$('truth-total').disabled = !isLeader || !!m.isTournament;"),
    'aturan Truth terkunci untuk leader turnamen juga');
  assert.ok(src.includes('Mode turnamen terkunci sejak room dibuat.'),
    'catatan kunci mode ditampilkan');
  const ludoMode = extractSource('renderLudoModeRow', 'm');
  assert.ok(ludoMode.includes('b.disabled = !isLeader || !!m.isTournament;'),
    'mode Ludo terkunci untuk leader turnamen juga');
  const ludoBot = extractSource('renderLudoBotRow', 'm');
  assert.ok(ludoBot.includes('box.disabled = m.you !== m.leaderId || !!m.isTournament;'),
    'bot fill terkunci di turnamen');
});

test('wasit: keluar lewat unspectate + kembali ke daftar turnamen', () => {
  const exit = extractSource('exitSpectating', '');
  assert.ok(exit.includes("if (S.ngintip || S.referee) send('unspectate');"),
    'wasit keluar via unspectate (tidak punya kursi untuk leave_game)');
  assert.ok(appJs.includes("if (m.reason === 'kicked_by_referee') toast('Kamu di-kick wasit dari turnamen');"),
    'toast untuk pemain yang di-kick');
  assert.ok(appJs.includes("if (m.reason === 'room_destroyed') toast('Room turnamen dihancurkan wasit');"),
    'toast untuk room yang dihancurkan');
  assert.ok(appJs.includes('else if (wasReferee'),
    'wasit kembali ke daftar turnamen setelah left_room');
});

test('wasit: SPECTATE_BLOCKED tidak memblokir pesan wasit', () => {
  const m = appJs.match(/const SPECTATE_BLOCKED = \[[\s\S]*?\];/);
  assert.ok(m, 'SPECTATE_BLOCKED harus ada');
  for (const type of ['ref_pause', 'ref_resume', 'ref_kick', 'ref_destroy', 'ref_join']) {
    assert.ok(!m[0].includes(type), `SPECTATE_BLOCKED tidak boleh memblokir ${type} (wasit adalah penonton)`);
  }
});

test('jeda: syncTournamentUI mengatur banner + bar + label tombol', () => {
  const src = extractSource('syncTournamentUI', '');
  assert.ok(src.includes("banner.classList.toggle('hidden', !showBanner)"), 'banner jeda di-toggle');
  assert.ok(src.includes("bar.classList.toggle('hidden', !showBar)"), 'bar wasit di-toggle');
  assert.ok(src.includes("document.body.classList.toggle('ref-bar-on', showBar)"),
    'body.ref-bar-on memberi ruang untuk bar bawah');
  assert.ok(src.includes("$('btn-ref-pause').textContent = S.paused ? '▶ Lanjutkan' : '⏸ Jeda Game';"),
    'tombol Jeda berubah jadi Lanjutkan saat jeda');
  assert.ok(src.includes("cur.classList.toggle('is-paused', onGame && S.paused)"),
    'layar game meredup saat jeda');
  assert.ok(appJs.includes('TOURNAMENT_GAME_SCREENS'), 'daftar layar game turnamen ada');
});

test('jeda: onGameState sinkron state turnamen + hitung mundur jalan tiap tick', () => {
  const src = extractSource('onGameState', 'm');
  assert.ok(src.includes('updateTournamentState(m);'), 'onGameState sinkron state turnamen');
  assert.ok(src.includes('syncTournamentUI();'), 'onGameState sinkron UI turnamen');
  assert.ok(appJs.includes('if (S.paused) updatePauseCountdown();'),
    'interval 500ms memperbarui hitung mundur jeda');
});

test('wasit UNO: renderUno menampilkan semua tangan hanya untuk wasit', () => {
  const src = extractSource('renderUno', 'm');
  assert.ok(src.includes('if (S.referee) {'), 'cabang wasit ada di renderUno');
  assert.ok(src.includes('renderRefereeUnoHands(m, hand);'), 'wasit memakai renderRefereeUnoHands');
  assert.ok(src.includes("} else if (spectating) {"),
    'penonton biasa tetap dapat teks counts-only');
  const hands = extractSource('renderRefereeUnoHands', 'm, handEl');
  assert.ok(hands.includes('st.hands[p.seat]'), 'tangan diambil per kursi (p.seat), bukan urutan roster');
  assert.ok(!hands.includes('onclick'), 'kartu wasit TIDAK bisa diklik (wasit tidak bermain)');
  assert.ok(hands.includes('kicked-tag'), 'kursi yang di-kick ditandai di panel tangan wasit');
});

test('ring UNO: kursi yang di-kick diredupkan + ditandai', () => {
  const src = extractSource('renderUnoRing', 'm, mySeat');
  assert.ok(src.includes("(p.kicked ? ' is-kicked' : '')"), 'chip kursi di-kick mendapat kelas is-kicked');
  assert.ok(src.includes('kicked-tag'), 'chip kursi di-kick mendapat tag di-kick');
});

test('hasil game: alasan kicked diterjemahkan + log Catur menyebut wasit', () => {
  assert.ok(appJs.includes("kicked: 'Lawan di-kick wasit'"), 'REASONS_ID harus punya kicked');
  assert.ok(appJs.includes("else if (r.reason === 'kicked') end = `${winner} menang — lawan di-kick wasit.`;"),
    'log Catur menyebut lawan di-kick wasit (bukan Seri)');
});

test('wiring: semua tombol turnamen terhubung', () => {
  for (const w of [
    "$('btn-tournament').onclick = () => openTournamentList();",
    "$('btn-tournament-create').onclick = () => openTournamentCreate();",
    "$('btn-tournament-submit').onclick = () => submitTournamentCreate();",
    "$('btn-tournament-refresh').onclick = () => refreshTournamentList();",
    "$('btn-ref-pause').onclick = () => send(S.paused ? 'ref_resume' : 'ref_pause');",
    "$('btn-pause-resume').onclick = () => send('ref_resume');",
    "$('btn-ref-players').onclick = () => openRefSheet();",
    "$('ref-sheet-close').onclick = () => closeRefSheet();",
  ]) {
    assert.ok(appJs.includes(w), `wiring hilang: ${w}`);
  }
  assert.ok(appJs.includes("send('ref_destroy')"), 'tombol destroy mengirim ref_destroy');
  assert.ok(appJs.includes('forgetRefereeRoom(S.roomCode)'), 'destroy menghapus ingatan wasit lokal');
});
