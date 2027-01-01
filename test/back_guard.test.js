'use strict';
// Back guard (Sensei 2026-11-19): browser back / swipe-back must not
// throw the player out of the app. Two behaviours, both ordered:
// (1) back navigates in-app (game -> lobby -> menu -> home, like the
// in-app <- button); (2) a "Keluar game?" confirm appears inside a live
// game and at home (the exit point).
// Design: a SINGLE trap history entry — the browser history never
// accumulates stale screens; the internal screen stack (maintained by
// the showScreen hook) is the source of truth for where back goes.
// The pure stack + decision logic lives in public/backguard.js (no DOM)
// and is unit-tested here by requiring it; the app.js wiring is pinned
// by static checks below.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const core = require('../public/backguard.js');
const appJs = read('public/app.js');
const html = read('public/index.html');
const backguardJs = read('public/backguard.js');

const HOME = 'screen-landing';
const MENU = 'screen-gamemenu';
const LOBBY = 'screen-lobby';
const UNO = 'screen-uno';
const CHESS = 'screen-chess';
const LUDO = 'screen-ludo';
const TRUTH = 'screen-truth';
const PROFILE = 'screen-profile';
const SHOP = 'screen-shop';
const NGINTIP = 'screen-ngintip';

// ---------- pure stack: truncate-or-push ----------

test('stack: push layar baru, re-render layar yang sama no-op', () => {
  let s = ['screen-landing'];
  s = core.stackOnScreen(s, MENU);
  assert.deepEqual(s, [HOME, MENU]);
  // Re-rendering the same screen (lobby_update / game_state call
  // showScreen repeatedly) must not grow the stack.
  s = core.stackOnScreen(s, MENU);
  assert.deepEqual(s, [HOME, MENU]);
  s = core.stackOnScreen(s, LOBBY);
  s = core.stackOnScreen(s, UNO);
  assert.deepEqual(s, [HOME, MENU, LOBBY, UNO]);
});

test('stack: navigasi ke layar yang sudah ada memotong semua di atasnya', () => {
  const s = core.stackOnScreen([HOME, MENU, LOBBY, UNO], MENU);
  assert.deepEqual(s, [HOME, MENU]);
  // Game over -> confirm -> lobby: the game entry is dropped.
  assert.deepEqual(core.stackOnScreen([HOME, MENU, LOBBY, UNO], LOBBY), [HOME, MENU, LOBBY]);
  // Tab Home from profile: back to root.
  assert.deepEqual(core.stackOnScreen([HOME, PROFILE], HOME), [HOME]);
});

test('stack: tidak memutasi input (array baru tiap panggilan)', () => {
  const before = [HOME, MENU];
  const after = core.stackOnScreen(before, LOBBY);
  assert.deepEqual(before, [HOME, MENU]);
  assert.deepEqual(after, [HOME, MENU, LOBBY]);
  assert.notEqual(after, before);
});

// ---------- decideBack ----------

function decide(overrides) {
  return core.decideBack(Object.assign({
    screen: HOME, stack: [HOME],
    modalOpen: false, pickerOpen: false,
    spectating: false, ngintip: false, resultsOpen: false,
  }, overrides));
}

test('decideBack: modal terbuka -> tutup modal dulu, jangan navigasi', () => {
  // Even inside a live game: the modal (announce, takeover, results,
  // exit confirm) closes first; the next back press navigates.
  assert.deepEqual(
    decide({ screen: UNO, stack: [HOME, MENU, LOBBY, UNO], modalOpen: true }),
    { action: 'close-overlay', overlay: 'modal' });
  assert.deepEqual(
    decide({ screen: HOME, stack: [HOME], modalOpen: true }),
    { action: 'close-overlay', overlay: 'modal' });
});

test('decideBack: picker terbuka -> tutup picker dulu (di atas modal)', () => {
  assert.deepEqual(
    decide({ screen: PROFILE, stack: [HOME, PROFILE], pickerOpen: true }),
    { action: 'close-overlay', overlay: 'picker' });
  // Both open: the picker paints on top, so it closes first.
  assert.deepEqual(
    decide({ screen: PROFILE, stack: [HOME, PROFILE], pickerOpen: true, modalOpen: true }),
    { action: 'close-overlay', overlay: 'picker' });
});

test('decideBack: di dalam game yang sedang main -> konfirmasi keluar game', () => {
  for (const g of [CHESS, UNO, TRUTH, LUDO]) {
    assert.deepEqual(
      decide({ screen: g, stack: [HOME, MENU, LOBBY, g] }),
      { action: 'confirm-exit-game' });
  }
});

test('decideBack: penonton (Ngintip / ex-pemain) -> keluar tanpa konfirmasi', () => {
  // A watcher has no seat at stake: back stops watching quietly.
  assert.deepEqual(
    decide({ screen: UNO, stack: [HOME, NGINTIP, UNO], ngintip: true }),
    { action: 'exit-spectating' });
  assert.deepEqual(
    decide({ screen: LUDO, stack: [HOME, MENU, LOBBY, LUDO], spectating: true }),
    { action: 'exit-spectating' });
  // Ngintip + results in: still back to the watch list, never into the
  // watched room's lobby.
  assert.deepEqual(
    decide({ screen: UNO, stack: [HOME, NGINTIP, UNO], ngintip: true, resultsOpen: true }),
    { action: 'exit-spectating' });
});

test('decideBack: game selesai (resultsOpen) -> alur konfirmasi hasil, bukan keluar game', () => {
  // No live seat any more: back follows the existing results -> lobby
  // flow (confirmResults) instead of asking about a bot-held seat.
  assert.deepEqual(
    decide({ screen: UNO, stack: [HOME, MENU, LOBBY, UNO], resultsOpen: true }),
    { action: 'confirm-results' });
});

test('decideBack: lobby -> keluar room (tanpa modal)', () => {
  assert.deepEqual(
    decide({ screen: LOBBY, stack: [HOME, MENU, LOBBY] }),
    { action: 'leave-lobby' });
});

test('decideBack: layar biasa -> layar sebelumnya, tanpa modal', () => {
  assert.deepEqual(
    decide({ screen: MENU, stack: [HOME, MENU] }),
    { action: 'navigate', screen: HOME });
  assert.deepEqual(
    decide({ screen: PROFILE, stack: [HOME, PROFILE] }),
    { action: 'navigate', screen: HOME });
  assert.deepEqual(
    decide({ screen: SHOP, stack: [HOME, PROFILE, SHOP] }),
    { action: 'navigate', screen: PROFILE });
  assert.deepEqual(
    decide({ screen: NGINTIP, stack: [HOME, NGINTIP] }),
    { action: 'navigate', screen: HOME });
});

test('decideBack: home / stack pendek -> konfirmasi keluar aplikasi', () => {
  assert.deepEqual(decide({ screen: HOME, stack: [HOME] }), { action: 'confirm-exit-app' });
  // Defensive: a non-home screen with no previous screen (desynced
  // stack) must not navigate into the void — it asks to exit instead.
  assert.deepEqual(decide({ screen: MENU, stack: [MENU] }), { action: 'confirm-exit-app' });
  assert.deepEqual(decide({ screen: MENU, stack: [] }), { action: 'confirm-exit-app' });
});

// ---------- core purity: no DOM / history / network ----------

test('backguard.js murni: tanpa document/window/history di logika inti', () => {
  assert.doesNotMatch(backguardJs, /document\./, 'core tidak menyentuh DOM');
  assert.doesNotMatch(backguardJs, /history\./, 'core tidak menyentuh History API');
  assert.doesNotMatch(backguardJs, /localStorage|fetch\(|WebSocket/, 'core tanpa storage/jaringan');
  // Requiring it in Node (no DOM at all) must work — proven by every
  // unit test above, pinned explicitly here.
  assert.equal(typeof core.decideBack, 'function');
  assert.equal(typeof core.stackOnScreen, 'function');
});

// ---------- wiring (static) ----------

test('wiring: popstate terdaftar + hook showScreen + start/reset gate', () => {
  assert.match(appJs, /window\.addEventListener\('popstate', backGuardOnPopState\)/,
    'popstate listener terdaftar sekali di boot');
  assert.match(appJs, /function showScreen\(id\) \{[\s\S]*?backGuardOnScreen\(id\);/,
    'showScreen memanggil hook stack di akhir');
  assert.match(appJs, /function enterHomeFromGate\(\) \{[\s\S]*?backGuardStart\(\);/,
    'stack dimulai saat masuk home pasca-login');
  assert.match(appJs, /function showLoginGate\(\) \{[\s\S]*?backGuardReset\(\);/,
    'logout / kembali ke gate mematikan guard');
});

test('wiring: trap entry — replaceState base + pushState trap, tanpa beforeunload', () => {
  assert.match(appJs, /history\.replaceState\(\{ bg: 'base' \}/, 'entri base ditandai');
  assert.match(appJs, /history\.pushState\(\{ bg: 'trap' \}/, 'trap entry di-push');
  assert.match(appJs, /history\.go\(-2\)/, 'keluar aplikasi mundur 2 entri (melewati base)');
  // No beforeunload LISTENER anywhere (the word itself appears once in
  // the back-guard header comment stating the deliberate exclusion).
  assert.doesNotMatch(appJs, /addEventListener\('beforeunload'/, 'TIDAK ADA listener beforeunload (di luar scope Sensei)');
  assert.doesNotMatch(appJs, /onbeforeunload\s*=/, 'TIDAK ADA handler onbeforeunload');
  assert.doesNotMatch(backguardJs, /beforeunload/, 'core juga tanpa beforeunload');
  // The exiting flag is the only thing that stops the re-arm loop on a
  // confirmed exit that cannot leave the page (fresh tab).
  assert.match(appJs, /if \(BackGuard\.exiting\) \{ BackGuard\.exiting = false; backGuardRearm\(\); return; \}/);
});

test('wiring: konfirmasi keluar game memakai alur yang sudah ada + judul "Keluar game?"', () => {
  // In-game back reuses confirmLeaveGame (same copy + same leave_game
  // send as the in-game Keluar button) with the "Keluar game?" title.
  assert.match(appJs, /confirmLeaveGame\('Keluar game\?'\)/);
  assert.match(appJs, /function confirmLeaveGame\(title\) \{/);
  assert.match(appJs, /function confirmExit\(message, onYes, title\) \{/);
  // The title guard: confirmLeaveGame is also wired directly as an
  // onclick handler, so its first argument can be a click Event — a
  // non-string title must fall back to 'Keluar?', never render
  // "[object PointerEvent]" as the modal title.
  assert.match(appJs, /typeof title === 'string' && title \? title : 'Keluar\?'/);
  // Home (exit point) asks with the same title.
  assert.match(appJs, /confirmExit\('Keluar dari MABAR\.io\?', backGuardExitApp, 'Keluar game\?'\)/);
});

test('wiring: cabang back guard lengkap di handler popstate', () => {
  const fn = appJs.slice(appJs.indexOf('function backGuardOnPopState'), appJs.indexOf('function backGuardOnPopState') + 2200);
  assert.match(fn, /close-overlay/, 'tutup overlay dulu');
  assert.match(fn, /confirm-exit-game/, 'konfirmasi di dalam game');
  assert.match(fn, /exit-spectating/, 'penonton keluar tanpa konfirmasi');
  assert.match(fn, /confirm-results/, 'game selesai -> alur konfirmasi hasil');
  assert.match(fn, /confirmResults\(\)/, 'confirm-results memanggil alur yang sudah ada');
  assert.match(fn, /leave-lobby/, 'lobby -> keluar room');
  assert.match(fn, /send\('leave_room'\)/, 'lobby back mengirim leave_room');
  assert.match(fn, /showScreen\(d\.screen\)/, 'navigasi in-app ke layar sebelumnya');
});

test('wiring: tombol <- in-app TIDAK diubah (konsisten lewat hook stack)', () => {
  // The trap design means in-app navigation never touches the history:
  // the <- buttons keep calling showScreen and the hook keeps the stack
  // in sync, so they can never desync it. Pin that no button was
  // rewired to history.back() (which would double-navigate: the
  // popstate handler would navigate a second time).
  assert.match(appJs, /\$\('btn-back-menu'\)\.onclick = \(\) => showScreen\('screen-landing'\);/);
  assert.match(appJs, /\$\('btn-back-ngintip'\)\.onclick = \(\) => showScreen\('screen-landing'\);/);
  assert.match(appJs, /\$\('btn-back-shop'\)\.onclick = \(\) => showScreen\(shopReturnScreen\);/); // Sensei 2026-12-17: kembali ke asal (profil/menu utama)
  assert.doesNotMatch(appJs, /btn-back-menu'\)\.onclick = \(\) => history\.back\(\)/);
});

test('index.html: backguard.js dimuat SEBELUM app.js + ?v bump', () => {
  assert.match(html, /<script src="backguard\.js\?v=2"><\/script>/, 'backguard.js v2');
  assert.ok(html.indexOf('backguard.js?v=2') < html.indexOf('app.js?v=163'),
    'backguard.js dimuat sebelum app.js (app.js memakai BackGuardCore)');
  assert.match(html, /app\.js\?v=163/, 'app.js bump ke 136 (TD zona Monster6/White2/Front2/Mid2/Rear2)');
});
