'use strict';
// Release announce "Yang Baru" (Sensei, 2026-11-08): a versioned
// popup shown once per release, first thing on open. Content lives
// in public/announce.json (a JSON edit is the whole next release);
// the client fetches it at boot, compares with localStorage
// 'mabar-announce-seen', and re-uses the shared modal.
// Client code is a browser script, so the pure decision + storage
// functions are extracted from app.js source and run against a fake
// localStorage; the rest is source-level wiring checks (the repo's
// usual pattern for client code — see maintenance_client.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const announce = JSON.parse(read('public/announce.json'));
const appJs = read('public/app.js');

// Extract one top-level function from app.js source and return it
// as a callable (the function must not reference other app globals
// besides the constants passed in `prelude`).
function extractFn(name, params, prelude) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return new Function(`${prelude || ''}\n${m[0]};\nreturn ${name};`)();
}

test('announce.json: version, date, title, 6 short items', () => {
  assert.equal(announce.version, '1.98.11.11', 'this release is v98, 11 Nov 2026');
  assert.match(announce.version, /^1\.\d+\.\d+\.\d+$/, 'version is 1.<release>.<day>.<month>');
  assert.equal(typeof announce.date, 'string');
  assert.ok(announce.date.trim().length > 0, 'date present');
  assert.equal(announce.date, '11 Nov 2026');
  assert.equal(announce.title, 'Yang Baru di MABAR.io');
  assert.ok(Array.isArray(announce.items), 'items must be an array');
  assert.equal(announce.items.length, 6);
  for (const it of announce.items) {
    assert.equal(typeof it, 'string');
    assert.ok(it.trim().length > 0, 'item must not be empty');
    assert.ok([...it].length <= 70, `item too long (${[...it].length}): ${it}`);
  }
  assert.deepEqual(announce.items, [
    '😈 Ludo Jahat: 4 block serangan — Api, Racun, Petir, Es',
    '🔥 Burning + ❄️ Chill: efek baru serangan Api & Es',
    '🃏 Booster ×2 jadi 16 kartu di deck Ludo',
    '🚪 2 tombol baru: Keluar Game + Menyerah (bisa Masuk Lagi)',
    '👁️ Fix tiba-tiba jadi penonton + tombol Keluar saat nonton',
    '🎲 Mode Ludo pindah ke atas lobby, biar nggak salah pilih',
  ]);
  // The next release is a JSON edit only: the file says so.
  assert.match(announce._howto, /1\.<nomor-rilis>/);
});

test('shouldShowAnnounce: true only when the version differs', () => {
  const shouldShowAnnounce = extractFn('shouldShowAnnounce', 'seenVersion, currentVersion');
  assert.equal(shouldShowAnnounce(null, '1.98.11.11'), true, 'never seen -> show');
  assert.equal(shouldShowAnnounce(undefined, '1.98.11.11'), true, 'never seen -> show');
  assert.equal(shouldShowAnnounce('', '1.98.11.11'), true, 'empty seen -> show');
  assert.equal(shouldShowAnnounce('1.54.8.11', '1.98.11.11'), true, 'older seen -> show');
  assert.equal(shouldShowAnnounce('1.98.11.11', '1.98.11.11'), false, 'same version -> never again');
  assert.equal(shouldShowAnnounce('1.98.11.11', null), false, 'no current version -> never show');
  assert.equal(shouldShowAnnounce('1.98.11.11', ''), false, 'empty current version -> never show');
  assert.equal(shouldShowAnnounce(null, 123), false, 'non-string current version -> never show');
});

test('closing the announce saves the version (seen marker)', () => {
  const keyDecl = appJs.match(/const ANNOUNCE_SEEN_KEY = '[^']+';/);
  assert.ok(keyDecl, 'ANNOUNCE_SEEN_KEY missing');
  assert.match(keyDecl[0], /'mabar-announce-seen'/);
  const save = extractFn('saveSeenAnnounceVersion', 'version', keyDecl[0]);
  const readSeen = extractFn('readSeenAnnounceVersion', '', keyDecl[0]);
  // Fake localStorage: the real one does not exist in node.
  const store = {};
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
  };
  try {
    assert.equal(readSeen(), null, 'nothing seen yet');
    save('1.98.11.11');
    assert.equal(store['mabar-announce-seen'], '1.98.11.11', 'close writes the version');
    assert.equal(readSeen(), '1.98.11.11', 'read returns the saved version');
  } finally {
    if (prev === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prev;
  }
  // The modal's close button is what saves it (not the open path).
  const modal = appJs.slice(appJs.indexOf('function showAnnounceModal'), appJs.indexOf('async function maybeShowAnnounce'));
  assert.match(modal, /label: 'Siap, mengerti'/);
  assert.match(modal, /onClick: \(\) => saveSeenAnnounceVersion\(data\.version\)/);
  assert.match(modal, /], 'announce'\)/);
});

test('app.js: boot shows it first thing on the home screen, once', () => {
  // Fresh fetch every load (no-store, like the cosmetics manifests):
  // a stale announce must never ship.
  assert.match(appJs, /fetch\('announce\.json', \{ cache: 'no-store' \}\)/);
  // Boot hook: right after the login gate shows, before connect() —
  // not gated on login, hello, or welcome (the gate check inside
  // maybeShowAnnounce waits for home instead).
  const boot = appJs.indexOf("showLoginGate();\n  maybeShowAnnounce();");
  assert.ok(boot > 0, 'boot hook must follow showLoginGate');
  const hook = appJs.indexOf('maybeShowAnnounce();', boot);
  const conn = appJs.indexOf('connect();', boot);
  assert.ok(hook > 0 && conn > 0 && hook < conn, 'maybeShowAnnounce runs before connect()');
  // The show path itself: unseen version + home screen + no modal.
  const maybe = appJs.slice(appJs.indexOf('async function maybeShowAnnounce'), appJs.indexOf('// Re-read from Settings'));
  assert.match(maybe, /shouldShowAnnounce\(readSeenAnnounceVersion\(\), data\.version\)/);
  assert.match(maybe, /\$\('modal'\)\.classList\.contains\('hidden'\)/);
  assert.doesNotMatch(maybe, /\$\('nick-modal'\)/, 'nick-modal check gone with the modal');
  assert.match(maybe, /login gate is not/, 'gate documented as not-home (announce waits for home)');
  assert.match(maybe, /\$\('screen-landing'\)\.classList\.contains\('hidden'\)/);
  assert.match(maybe, /showAnnounceModal\(data\)/);
  // A missing/offline JSON is a silent skip, never an error popup.
  assert.match(appJs, /\.catch\(\(\) => null\)/);
  // Re-open path: same modal, same content, via Settings.
  assert.match(appJs, /\$\('btn-announce'\)\.onclick = \(\) => openAnnounce\(\);/);
  const open = appJs.slice(appJs.indexOf('async function openAnnounce'), appJs.indexOf('async function openAnnounce') + 400);
  assert.match(open, /showAnnounceModal\(data\)/);
  assert.match(open, /toast\('Belum ada pengumuman baru'\)/);
});

test('index.html: Settings "Yang Baru" row + ?v bumps', () => {
  const html = read('public/index.html');
  assert.match(html, /id="btn-announce"/);
  assert.match(html, /id="announce-version"/);
  assert.match(html, /Yang Baru/);
  const row = html.indexOf('id="btn-announce"');
  assert.ok(html.lastIndexOf('setting-row', row) > 0, 'entry must be a setting-row');
  assert.match(html, /app\.js\?v=106/);
  assert.match(html, /style\.css\?v=78/);
});

test('style.css: announce badge + bullet list (dark + light safe)', () => {
  const css = read('public/style.css');
  assert.match(css, /\.modal-box\.announce \{[^}]*max-width: 460px/);
  assert.match(css, /\.modal-box\.announce h2 \{[^}]*text-align: center/);
  assert.match(css, /\.modal-box\.announce #modal-actions \{[^}]*justify-content: center/);
  assert.match(css, /\.announce-badge \{[^}]*background: var\(--m-blue\)/);
  assert.match(css, /\.announce-badge \{[^}]*color: #fff/);
  assert.match(css, /\.announce-list \{[^}]*padding-left: 22px/);
  assert.match(css, /\.announce-list li \{[^}]*margin: 8px 0/);
  assert.match(css, /\.announce-head \{[^}]*justify-content: center/);
});
