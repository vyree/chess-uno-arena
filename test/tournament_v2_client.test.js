'use strict';
// Turnamen v2 Fase 1 (2026-11-25): klien — pendaftaran (slot + batas
// waktu + waitlist), layar detail turnamen, arsip turnamen selesai,
// dan riwayat turnamen di profil.
//
// Static tests (pola tournament_client.test.js): HTML/CSS/JS dibaca
// sebagai teks. Fungsi murni dieksekusi langsung (extract + eval).
// Pesan WS dicocokkan PERSIS dengan kontrak v2 final (lihat tugas
// Worker B) — nama type + nama field tidak boleh mengarang.
//
// CATATAN: tes ini TIDAK menegaskan validator/handler server untuk
// pesan v2 (berbeda dengan tes v1) — server v2 dibangun Worker A
// secara paralel. Kesesuaian klien<->server adalah cek integrasi
// koordinator, bukan tes ini.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const html = read('public/index.html');
const appJs = read('public/app.js');
const css = read('public/style.css');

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
// Faithful copy of app.js escapeHtml (for t2ModeLabel execution).
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// ---------- HTML: every v2 element exists ----------

test('html: elemen turnamen v2 lengkap (daftar, buat, detail, arsip, profil)', () => {
  for (const id of [
    'btn-tournament-v2',
    'screen-tournament-v2-list', 't2-list', 'btn-t2-create',
    'btn-t2-archive', 'btn-t2-refresh', 'btn-back-t2-list',
    'screen-tournament-v2-create', 't2-title', 't2-title-error',
    't2-game', 't2-mode-uno', 't2-mode-ludo',
    't2-mode-truth', 't2-mode-chess',
    't2-uno-mode', 't2-uno-unlimited',
    't2-ludo-mode', 't2-truth-total', 't2-truth-explicit',
    't2-slots', 't2-registration',
    'btn-t2-submit', 'btn-back-t2-create',
    'screen-tournament-v2-detail', 't2-detail-title', 't2-detail-subtitle',
    't2-detail-info', 't2-detail-registrants', 't2-detail-matches',
    't2-detail-standings', 't2-detail-actions',
    'btn-t2-detail-refresh', 'btn-back-t2-detail',
    'screen-tournament-archive', 't2-archive-list',
    'btn-t2-archive-refresh', 'btn-back-t2-archive',
    't2-history-box', 't2-history-list',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html harus punya #${id}`);
  }
});

test('html: ?v bump follow-up v2 (app.js 101 -> 102, style.css 74 -> 75)', () => {
  assert.match(html, /app\.js\?v=106/, 'app.js bump 105 -> 106');
  assert.match(html, /style\.css\?v=78/, 'style.css bump 77 -> 78');
});

test('html: judul turnamen v2 dibatasi 40 karakter (sesuai kontrak)', () => {
  assert.ok(html.includes('id="t2-title" class="tournament-input" maxlength="40"'),
    'input judul v2 harus maxlength=40');
});

test('html: pilihan batas pendaftaran sesuai kontrak (manual + 30/60/180/720/1440 menit)', () => {
  assert.ok(html.includes('<select id="t2-registration" class="tournament-input">'),
    'select batas pendaftaran harus ada');
  assert.ok(html.includes('<option value="" selected>Host menutup manual</option>'),
    'opsi manual (null) harus ada dan default');
  for (const [v, label] of [['30', '30 menit'], ['60', '1 jam'], ['180', '3 jam'],
    ['720', '12 jam'], ['1440', '24 jam']]) {
    assert.ok(html.includes(`<option value="${v}">${label}</option>`),
      `opsi batas pendaftaran ${v} menit (${label}) harus ada`);
  }
});

test('html: pilihan mode v2 cocok dengan yang diterima server (pola v1)', () => {
  // UNO: normal/hard/chaos/hell.
  for (const v of ['normal', 'hard', 'chaos', 'hell']) {
    assert.ok(html.includes(`<option value="${v}"`), `mode UNO ${v} harus ada di select`);
  }
  // Ludo: normal/jahat.
  assert.ok(html.includes('<option value="jahat"'), 'mode Ludo jahat harus ada di select');
  // Truth: TOTAL_QUESTION_CHOICES = [8, 10, 12, 16, 20, 24].
  for (const v of ['8', '10', '12', '16', '20', '24']) {
    assert.ok(html.includes(`<option value="${v}">${v}</option>`), `total Truth ${v} harus ada di select`);
  }
});

// ---------- CSS ----------

test('css: kelas turnamen v2 lengkap', () => {
  for (const cls of [
    '.tournament-v2-row', '.tournament-v2-status',
    '.tournament-v2-info', '.tournament-v2-info-item',
    '.tournament-v2-registrant', '.tournament-v2-registrant-name',
    '.tournament-v2-joined-tag', '.tournament-v2-waitlist-tag',
    '.tournament-v2-match', '.tournament-v2-match-round',
    '.tournament-v2-match-players',
    '.tournament-v2-standing', '.tournament-v2-standing-place',
    '.tournament-v2-actions', '.tournament-history-row',
  ]) {
    assert.ok(css.includes(cls), `style.css harus punya ${cls}`);
  }
});

test('css: blok v2 baru tanpa hex mentah (warna lewat var() saja)', () => {
  const at = css.indexOf('/* ============ Turnamen v2');
  assert.ok(at > 0, 'blok CSS Turnamen v2 harus ada');
  const block = css.slice(at);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block),
    'blok CSS v2 tidak boleh mengandung hex mentah — pakai var()');
  assert.ok(block.includes('var(--'), 'blok CSS v2 memakai var()');
});

// ---------- WS protocol: exact message names + field names ----------

test('protokol: klien mengirim SEMUA pesan kontrak v2', () => {
  for (const type of ['create_tournament_v2', 'list_tournaments_v2',
    'list_tournament_archive', 'get_tournament_v2',
    'register_tournament', 'cancel_registration',
    'close_tournament_registration', 'start_tournament_v2',
    'cancel_tournament_v2', 'my_tournament_history']) {
    assert.ok(appJs.includes(`send('${type}'`), `app.js harus mengirim '${type}'`);
  }
});

test('protokol: router menangani SEMUA balasan server v2', () => {
  for (const type of ['tournament_v2_list', 'tournament_archive_list',
    'tournament_v2_detail', 'tournament_v2_created',
    'tournament_v2_registered', 'tournament_v2_cancelled',
    'tournament_v2_started', 'tournament_my_history']) {
    assert.ok(appJs.includes(`case '${type}':`), `router harus menangani '${type}'`);
  }
});

test('protokol: submitTournamentV2Create memakai nama field kontrak', () => {
  const src = extractSource('submitTournamentV2Create', '');
  assert.ok(src.includes('data.maxSlots =') || src.includes('maxSlots: t2Slots'),
    'maxSlots harus dikirim');
  assert.ok(src.includes('data.registrationMinutes =') || src.includes('registrationMinutes:'),
    'registrationMinutes harus dikirim');
  assert.ok(src.includes("registrationMinutes: reg ? Number(reg) : null"),
    'batas manual dikirim sebagai null');
  assert.ok(src.includes('data.mode ='), 'mode UNO/Ludo harus dikirim sebagai data.mode');
  assert.ok(src.includes('data.unlimited ='), 'unlimited harus dikirim sebagai data.unlimited');
  assert.ok(src.includes('data.explicitMode ='), 'explicit Truth harus dikirim sebagai data.explicitMode');
  assert.ok(src.includes('data.totalQuestions ='), 'totalQuestions harus dikirim');
  assert.ok(src.includes("data.totalQuestions = total ? Number(total) : null"),
    'total Truth Otomatis dikirim sebagai null');
  assert.ok(src.includes("data.mode = 'normal'"), "chess/truth mengirim mode 'normal'");
  assert.ok(!src.includes('data.unoMode'), 'data.unoMode tidak dikenali validator — jangan dipakai');
  assert.ok(!src.includes('data.ludoMode'), 'data.ludoMode tidak dikenali validator — jangan dipakai');
  assert.ok(!src.includes('data.explicit ='), 'data.explicit tidak dikenali validator — pakai explicitMode');
});

test('protokol: opsi slot per game sesuai kontrak', () => {
  assert.ok(appJs.includes('const T2_SLOT_OPTIONS = { chess: [2], ludo: [2, 4], uno: [2, 4, 8], truth: [2, 4, 8] };'),
    'T2_SLOT_OPTIONS harus: chess [2], ludo [2,4], uno [2,4,8], truth [2,4,8]');
});

// ---------- fungsi turnamen v2 ada ----------

test('app.js: fungsi turnamen v2 lengkap', () => {
  for (const fn of [
    't2SlotOptions', 't2StatusLabel', 't2MetaStatusLabel', 't2IsRegistrationClosed', 't2ModeLabel', 't2FormatDate',
    't2IsHost', 't2MyRegistration', 't2DetailRoomCode',
    'openTournamentV2List', 'refreshTournamentV2List', 'renderTournamentV2List',
    'openTournamentV2Create', 'selectTournamentV2Game', 'renderT2SlotOptions',
    'submitTournamentV2Create', 'onTournamentV2Created',
    'openTournamentV2Detail', 'refreshTournamentV2Detail', 'armT2PendingConfirm', 'clearT2PendingConfirm', 'onTournamentV2Registered',
    'renderTournamentV2Detail', 'renderT2Registrants', 'renderT2Matches',
    'renderT2Standings', 'renderT2Actions', 'addT2Action',
    'confirmCancelTournamentV2',
    'openTournamentArchive', 'refreshTournamentArchive', 'renderTournamentArchive',
    'requestTournamentHistory', 'renderTournamentHistory',
  ]) {
    assert.ok(appJs.includes(`function ${fn}(`), `app.js harus punya function ${fn}`);
  }
});

test('app.js: state v2 ada di S (pola state turnamen v1)', () => {
  assert.ok(appJs.includes('t2List: null, t2Archive: null, t2Detail: null'),
    'S harus punya t2List/t2Archive/t2Detail');
  assert.ok(appJs.includes('t2History: null'), 'S harus punya t2History');
});

// ---------- fungsi murni dieksekusi ----------

test('t2StatusLabel: label status turnamen', () => {
  const src = extractSource('t2StatusLabel', 'status');
  const f = (s) => execFn(src, 't2StatusLabel', [s]);
  assert.equal(f('pendaftaran'), 'Pendaftaran dibuka');
  assert.equal(f('berjalan'), 'Sedang berjalan');
  assert.equal(f('selesai'), 'Selesai');
  assert.equal(f('dibatalkan'), 'Dibatalkan');
  assert.equal(f('aneh'), 'aneh');
  assert.equal(f(undefined), '');
});

test('t2ModeLabel: label mode per game (kontrak v2)', () => {
  const src = extractSource('t2ModeLabel', 'meta');
  const f = (m) => execFn(src, 't2ModeLabel', [m], { escapeHtml });
  assert.equal(f({ game: 'uno', mode: 'hell', unlimited: true }), ' · hell · ∞');
  assert.equal(f({ game: 'uno', mode: 'normal' }), '');
  assert.equal(f({ game: 'ludo', mode: 'jahat' }), ' · Jahat 😈');
  assert.equal(f({ game: 'ludo', mode: 'normal' }), '');
  assert.equal(f({ game: 'truth', totalQuestions: 12, explicitMode: true }), ' · 12 soal · Eksplisit');
  assert.equal(f({ game: 'truth', totalQuestions: null }), '');
  assert.equal(f({ game: 'chess', mode: 'normal' }), '');
  assert.equal(f(null), '');
});

test('t2SlotOptions: opsi slot per game', () => {
  const src = extractSource('t2SlotOptions', 'game');
  const opts = { chess: [2], ludo: [2, 4], uno: [2, 4, 8], truth: [2, 4, 8] };
  const f = (g) => execFn(src, 't2SlotOptions', [g], { T2_SLOT_OPTIONS: opts });
  assert.deepEqual(f('chess'), [2]);
  assert.deepEqual(f('ludo'), [2, 4]);
  assert.deepEqual(f('uno'), [2, 4, 8]);
  assert.deepEqual(f('truth'), [2, 4, 8]);
  assert.deepEqual(f('aneh'), [2]);
});

test('t2DetailRoomCode: kode room pertama dari ronde', () => {
  const src = extractSource('t2DetailRoomCode', 't');
  const f = (t) => execFn(src, 't2DetailRoomCode', [t]);
  assert.equal(f({ rounds: { 1: { matches: { m1: { roomCode: 'ABC123' } } } } }), 'ABC123');
  assert.equal(f({ rounds: { 1: { matches: { m1: {} } }, 2: { matches: { m2: { roomCode: 'XYZ999' } } } } }), 'XYZ999');
  assert.equal(f({ rounds: {} }), null);
  assert.equal(f({}), null);
  assert.equal(f(null), null);
});

test('t2FormatDate: tanggal lokal singkat, kosong bila tidak valid', () => {
  const src = extractSource('t2FormatDate', 'ms');
  const f = (ms) => execFn(src, 't2FormatDate', [ms]);
  // 25 Nov 2026 12:00 WIB (UTC+7).
  assert.ok(f(1795554000000).includes('2026'), 'tanggal valid menampilkan tahun');
  assert.equal(f('bukan-tanggal'), '');
  assert.equal(f(undefined), '');
});

test('t2IsHost: host dikenali dari nickname (tanpa identifier akun)', () => {
  const src = extractSource('t2IsHost', 'meta');
  assert.ok(src.includes('S.nickname === meta.hostNickname'),
    't2IsHost membandingkan S.nickname dengan hostNickname');
  const f = (m, nick) => execFn(src, 't2IsHost', [m], { S: { nickname: nick } });
  assert.equal(f({ hostNickname: 'Noir' }, 'Noir'), true);
  assert.equal(f({ hostNickname: 'Noir' }, 'Ocu'), false);
  assert.equal(f(null, 'Noir'), false);
});

test('t2MyRegistration: status pendaftaranku dari nickname', () => {
  const src = extractSource('t2MyRegistration', 't');
  const t = { registrants: [
    { nickname: 'Ocu', status: 'terdaftar' },
    { nickname: 'Noir', status: 'waitlist' },
  ] };
  const f = (nick) => execFn(src, 't2MyRegistration', [t], { S: { nickname: nick } });
  assert.equal(f('Noir'), 'waitlist');
  assert.equal(f('Ocu'), 'terdaftar');
  assert.equal(f('Siapa'), null);
  assert.equal(execFn(src, 't2MyRegistration', [{}], { S: { nickname: 'Noir' } }), null);
});

// ---------- perilaku: daftar, detail, host, arsip, profil ----------

test('daftar v2: render menampilkan judul + slot terisi', () => {
  const src = extractSource('renderTournamentV2List', 'tournaments');
  assert.ok(src.includes('tournament-title'), 'judul turnamen ditampilkan');
  assert.ok(src.includes('registeredCount'), 'jumlah terdaftar ditampilkan');
  assert.ok(src.includes('maxSlots'), 'slot maks ditampilkan');
  assert.ok(src.includes('openTournamentV2Detail(t.id, \'list\')'),
    'klik item membuka layar detail');
  assert.ok(src.includes('t2StatusLabel(t.status)'), 'status ditampilkan lewat t2StatusLabel');
});

test('detail: tombol host HANYA tampil bila nickname == hostNickname', () => {
  const src = extractSource('renderT2Actions', 't');
  assert.ok(src.includes('const host = t2IsHost(meta);'), 'host dihitung dari t2IsHost');
  assert.ok(src.includes("if (host && status === 'pendaftaran' && !meta.registrationClosed)"),
    'Tutup Pendaftaran hanya untuk host saat pendaftaran dibuka');
  assert.ok(src.includes("if (host && status === 'pendaftaran' && meta.registrationClosed)"),
    'Mulai Turnamen hanya untuk host setelah pendaftaran ditutup');
  assert.ok(src.includes("if (host && (status === 'pendaftaran' || status === 'berjalan'))"),
    'Batalkan Turnamen hanya untuk host sebelum selesai');
  for (const send of ['close_tournament_registration', 'start_tournament_v2']) {
    assert.ok(src.includes(`send('${send}'`), `aksi host mengirim '${send}'`);
  }
  assert.ok(appJs.includes("send('cancel_tournament_v2'"),
    'aksi host mengirim cancel_tournament_v2 (lewat konfirmasi)');
});

test('detail: tombol Daftar / Batal Daftar sesuai status pendaftaran', () => {
  const src = extractSource('renderT2Actions', 't');
  assert.ok(src.includes("const open = status === 'pendaftaran' && !meta.registrationClosed;"),
    'pendaftaran dibuka = status pendaftaran + belum ditutup host');
  assert.ok(src.includes("if (open && !myStatus && !host)"), 'Daftar tampil bila belum terdaftar DAN bukan host');
  assert.ok(src.includes("send('register_tournament', { tournamentId: tid })"),
    'Daftar mengirim register_tournament');
  assert.ok(src.includes("} else if (open && (myStatus === 'terdaftar' || myStatus === 'waitlist')) {"),
    'Batal Daftar tampil bila sudah terdaftar/waitlist');
  assert.ok(src.includes("send('cancel_registration', { tournamentId: tid })"),
    'Batal Daftar mengirim cancel_registration');
});

test('detail: turnamen berjalan menampilkan tombol Masuk Room (alur join v1)', () => {
  const src = extractSource('renderT2Actions', 't');
  assert.ok(src.includes("if (status === 'berjalan')"), 'cabang berjalan ada');
  assert.ok(src.includes('t2DetailRoomCode(t)'), 'kode room diambil dari ronde');
  assert.ok(src.includes("send('join_room', { code })"),
    'Masuk Room memakai alur join_room yang sama dengan daftar v1');
});

test('detail: klasemen akhir + durasi match "X mnt"', () => {
  const st = extractSource('renderT2Standings', 't');
  assert.ok(st.includes("'Klasemen Akhir'"), 'klasemen akhir ditampilkan');
  assert.ok(st.includes('🥇') && st.includes('🥈') && st.includes('🥉'),
    'podium 1–3 memakai medali');
  const mt = extractSource('renderT2Matches', 't');
  assert.ok(mt.includes("'Pertandingan'"), 'daftar pertandingan ditampilkan');
  assert.ok(mt.includes('mnt'), 'durasi match tampil "X mnt"');
  assert.ok(mt.includes('durationMs / 60000'), 'durasi dihitung dari durationMs');
});

test('detail: peserta menampilkan urutan waitlist', () => {
  const src = extractSource('renderT2Registrants', 't');
  assert.ok(src.includes('Waitlist #'), 'waitlist menampilkan nomor urut');
  assert.ok(src.includes("r.status !== 'batal'"), 'yang batal daftar tidak ditampilkan');
});

test('detail: arsip read-only (selesai/dibatalkan tanpa tombol aksi)', () => {
  const src = extractSource('renderT2Actions', 't');
  assert.ok(src.includes("if (status === 'selesai')"), 'cabang selesai ada');
  assert.ok(src.includes('Turnamen selesai — hasil tersimpan di arsip.'),
    'label selesai ditampilkan');
  assert.ok(src.includes("} else if (status === 'dibatalkan') {"),
    'cabang dibatalkan ada');
  assert.ok(src.includes('Turnamen ini dibatalkan.'), 'label dibatalkan ditampilkan');
  // Semua tombol aksi berada di cabang pendaftaran/berjalan — tidak
  // ada send() di cabang selesai/dibatalkan (dicek lewat urutan:
  // blok selesai/dibatalkan hanya membuat <p>, tanpa addT2Action).
  const tail = src.slice(src.indexOf("if (status === 'selesai')"));
  assert.ok(!tail.includes('addT2Action'), 'cabang selesai/dibatalkan tidak membuat tombol aksi');
});

test('arsip: render menampilkan juara + tanggal selesai', () => {
  const src = extractSource('renderTournamentArchive', 'tournaments');
  assert.ok(src.includes('winnerNickname'), 'juara ditampilkan');
  assert.ok(src.includes('t2FormatDate(t.finishedAt)'), 'tanggal selesai ditampilkan');
  assert.ok(src.includes("openTournamentV2Detail(t.id, 'archive')"),
    'klik item arsip membuka detail (mode arsip)');
});

test('profil: riwayat dimuat saat profil dibuka (pola leaderboard)', () => {
  const src = extractSource('renderProfile', '');
  assert.ok(src.includes('requestTournamentHistory();'),
    'renderProfile meminta riwayat turnamen (cabang login)');
  assert.ok(src.includes('renderTournamentHistory();'),
    'renderProfile merender blok riwayat (cabang tamu: ajakan login)');
  const req = extractSource('requestTournamentHistory', 'force');
  assert.ok(req.includes('if (!S.loggedIn) return;'), 'tamu tidak meminta riwayat');
  assert.ok(req.includes('60000'), 'request di-throttle 1 menit seperti leaderboard');
  const hist = extractSource('renderTournamentHistory', '');
  assert.ok(hist.includes('Juara ${place} dari ${field}'),
    'riwayat menampilkan "Juara {place} dari {fieldSize}"');
  assert.ok(hist.includes('t2FormatDate(h.finishedAt)'), 'riwayat menampilkan tanggal');
});

test('privasi: fungsi v2 tidak pernah menyentuh identifier akun', () => {
  // Kontrak: server tidak mengirim identifier akun ke klien — klien
  // tidak boleh mencoba membaca/menampilkan/menebaknya.
  for (const [fn, params] of [
    ['renderTournamentV2Detail', 't'], ['renderT2Registrants', 't'],
    ['renderTournamentHistory', ''], ['t2IsHost', 'meta'],
    ['t2MyRegistration', 't'], ['renderTournamentV2List', 'tournaments'],
    ['renderTournamentArchive', 'tournaments'],
    ['t2MetaStatusLabel', 'meta'], ['t2IsRegistrationClosed', 'meta'],
  ]) {
    const src = extractSource(fn, params);
    assert.ok(!src.includes('uid'), `${fn} tidak boleh menyebut identifier akun`);
  }
});

test('wiring: semua tombol turnamen v2 terhubung', () => {
  for (const w of [
    "$('btn-tournament-v2').onclick = () => openTournamentV2List();",
    "$('btn-back-t2-list').onclick = () => openTournamentList();",
    "$('btn-t2-refresh').onclick = () => refreshTournamentV2List();",
    "$('btn-t2-create').onclick = () => openTournamentV2Create();",
    "$('btn-t2-archive').onclick = () => openTournamentArchive();",
    "$('btn-back-t2-create').onclick = () => openTournamentV2List();",
    "$('btn-t2-submit').onclick = () => submitTournamentV2Create();",
    "$('btn-back-t2-archive').onclick = () => openTournamentV2List();",
    "$('btn-t2-archive-refresh').onclick = () => refreshTournamentArchive();",
    "$('btn-t2-detail-refresh').onclick = () => refreshTournamentV2Detail();",
  ]) {
    assert.ok(appJs.includes(w), `wiring hilang: ${w}`);
  }
  assert.ok(appJs.includes("S.t2DetailFrom === 'archive' ? openTournamentArchive() : openTournamentV2List()"),
    'tombol kembali detail menghormati asal (daftar/arsip)');
  assert.ok(appJs.includes("document.querySelectorAll('#t2-game .seg-btn')"),
    'segmen game v2 terhubung');
});

test('dibuat: tournament_v2_created membuka layar detail turnamen itu', () => {
  const src = extractSource('onTournamentV2Created', 'm');
  assert.ok(src.includes('m.tournamentId'), 'id diambil dari tournamentId');
  assert.ok(src.includes('openTournamentV2Detail(id, \'list\')'),
    'detail turnamen yang baru dibuat dibuka');
  assert.ok(src.includes("toast('Turnamen dibuat!')"), 'toast sukses ditampilkan');
});

test('daftar: tournament_v2_registered membedakan terdaftar vs waitlist', () => {
  const src = extractSource('onTournamentV2Registered', 'm');
  assert.ok(src.includes("m.status === 'waitlist'"), 'status waitlist dibedakan');
  assert.ok(src.includes('refreshTournamentV2Detail()'), 'detail segar diminta setelah daftar');
});

// ---------- follow-up verifikasi live 25 Nov ----------

test('t2MetaStatusLabel: subtitle status satu sumber dengan chip (tutup pendaftaran)', () => {
  // Isu live: subtitle masih "Pendaftaran dibuka" setelah pendaftaran
  // ditutup, padahal chip sudah "Pendaftaran ditutup" — dua string
  // dari dua sumber berbeda. Kini keduanya memakai
  // t2IsRegistrationClosed yang sama.
  const src = extractSource('t2StatusLabel', 'status') + '\n'
    + extractSource('t2IsRegistrationClosed', 'meta') + '\n'
    + extractSource('t2MetaStatusLabel', 'meta');
  const f = (m) => execFn(src, 't2MetaStatusLabel', [m]);
  assert.equal(f({ status: 'pendaftaran', registrationClosed: true }), 'Pendaftaran ditutup');
  assert.equal(f({ status: 'pendaftaran', registrationClosed: false }), 'Pendaftaran dibuka');
  assert.equal(f({ status: 'berjalan' }), 'Sedang berjalan');
  assert.equal(f({ status: 'selesai' }), 'Selesai');
  assert.equal(f({ status: 'dibatalkan' }), 'Dibatalkan');
  const render = extractSource('renderTournamentV2Detail', 't');
  assert.ok(render.includes('t2MetaStatusLabel(meta)'), 'subtitle memakai t2MetaStatusLabel');
  assert.ok(render.includes('t2IsRegistrationClosed(meta)'), 'chip memakai t2IsRegistrationClosed');
});

test('detail + daftar: host tampil sebagai Wasit', () => {
  const render = extractSource('renderTournamentV2Detail', 't');
  assert.ok(render.includes('· Wasit ${meta.hostNickname'), 'subtitle detail menyebut Wasit');
  assert.ok(!render.includes('· Host ${'), 'subtitle detail tidak lagi menyebut Host');
  const list = extractSource('renderTournamentV2List', 'tournaments');
  assert.ok(list.includes('· Wasit ${escapeHtml(t.hostNickname'), 'daftar menyebut Wasit');
  assert.ok(!list.includes('· Host ${'), 'daftar tidak lagi menyebut Host');
});

test('detail: tutup/batal — toast konfirmasi + muat ulang detail', () => {
  // Isu live: setelah Tutup Pendaftaran / Batalkan Turnamen, detail
  // tidak refresh sendiri dan tidak ada toast. Tidak ada tipe balasan
  // khusus — detail yang di-push server adalah sinyal suksesnya, jadi
  // klien mempersenjatai konfirmasi pending di kedua aksi.
  const actions = extractSource('renderT2Actions', 't');
  assert.ok(actions.includes("armT2PendingConfirm('close', tid)"),
    'Tutup Pendaftaran mempersenjatai konfirmasi');
  const cancel = extractSource('confirmCancelTournamentV2', 'id');
  assert.ok(cancel.includes("armT2PendingConfirm('cancel', id)"),
    'Batalkan Turnamen mempersenjatai konfirmasi');
  // Router: detail yang tiba untuk turnamen pending -> toast + muat ulang.
  const detailCase = appJs.slice(
    appJs.indexOf("case 'tournament_v2_detail'"),
    appJs.indexOf("case 'tournament_v2_created'"));
  assert.ok(detailCase.includes('S.t2PendingConfirm'), 'router detail membaca pending confirm');
  assert.ok(detailCase.includes("toast(S.t2PendingConfirm.action === 'cancel' ? 'Turnamen dibatalkan.' : 'Pendaftaran ditutup.')"),
    'router detail menampilkan toast sesuai aksi');
  assert.ok(detailCase.includes('refreshTournamentV2Detail()'), 'router detail memuat ulang dari server');
  // Fallback: push yang hilang tetap memuat ulang detail (timer 2,5 dtk).
  const arm = extractSource('armT2PendingConfirm', 'action, id');
  assert.ok(arm.includes('setTimeout'), 'fallback timer ada');
  assert.ok(arm.includes('refreshTournamentV2Detail()'), 'fallback memuat ulang detail');
  // Error membatalkan konfirmasi pending (tidak ada toast sukses palsu).
  const errCase = appJs.slice(appJs.indexOf("case 'error':"), appJs.indexOf("case 'error':") + 600);
  assert.ok(errCase.includes('clearT2PendingConfirm()'), 'error membatalkan konfirmasi pending');
});
