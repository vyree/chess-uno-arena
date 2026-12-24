'use strict';
// Maintenance client (2026-11-07, Sensei): source-level checks for the
// cPanel + police-line marquee + maintenance screen in the client.
// The server side (endpoints, WS push, cutoff) is covered by the server
// team's test/maintenance.test.js — this file only asserts the client
// wires the contract: handler, polling, screen-on-close, markup, CSS.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

test('app.js: maintenance state + HTTP origin + poll', () => {
  const src = read('public/app.js');
  assert.match(src, /maintenance:\s*null/);
  assert.match(src, /maintenanceInfo:\s*null/);
  assert.match(src, /function serverHttpOrigin\(\)/);
  assert.match(src, /\.replace\(\/\^wss:\/, 'https:'\)/);
  assert.match(src, /function fetchMaintenance\(\)/);
  assert.match(src, /\/maintenance/);
  assert.match(src, /setInterval\(fetchMaintenance, 60000\)/);
});

test('app.js: WS maintenance message only updates state, never shows the screen', () => {
  const src = read('public/app.js');
  assert.match(src, /case 'maintenance':/);
  assert.match(src, /S\.maintenanceInfo = m\.maintenance;/);
  assert.match(src, /applyMaintenance\(m\.maintenance\)/);
});

test('app.js: welcome clears the maintenance screen', () => {
  const src = read('public/app.js');
  const welcome = src.slice(src.indexOf("case 'welcome':"), src.indexOf("case 'maintenance':"));
  assert.match(welcome, /S\.maintenanceInfo = null;/);
  assert.match(welcome, /hideMaintenanceScreen\(\)/);
  assert.match(welcome, /applyMaintenance\(m\.maintenance\)/);
});

test('app.js: socket close shows the screen instead of reconnecting', () => {
  const src = read('public/app.js');
  const onclose = src.slice(src.indexOf('ws.onclose ='), src.indexOf('// ---------- maintenance'));
  assert.match(onclose, /S\.maintenanceInfo && S\.maintenanceInfo\.enabled/);
  assert.match(onclose, /showMaintenanceScreen\(\); return;/);
  assert.match(src, /function showMaintenanceScreen\(\)/);
  assert.match(src, /function hideMaintenanceScreen\(\)/);
  assert.match(src, /Diperkirakan kembali jam /);
});

test('app.js: retry button clears the notice and reconnects', () => {
  const src = read('public/app.js');
  assert.match(src, /\$\('maint-retry'\)/);
  assert.match(src, /S\.maintenanceInfo = null;\s*\n\s*hideMaintenanceScreen\(\);\s*\n\s*connect\(\);/);
});

test('app.js: lifting maintenance while the screen is up reconnects', () => {
  const src = read('public/app.js');
  const apply = src.slice(src.indexOf('function applyMaintenance'), src.indexOf('function fetchMaintenance'));
  assert.match(apply, /m\.enabled === false/);
  assert.match(apply, /hideMaintenanceScreen\(\);\s*\n\s*connect\(\);/);
});

test('app.js: marquee shows on enabled or future schedule, text via textContent', () => {
  const src = read('public/app.js');
  const apply = src.slice(src.indexOf('function applyMaintenance'), src.indexOf('function fetchMaintenance'));
  assert.match(apply, /scheduledAt/);
  assert.match(apply, /server akan mati jam /);
  assert.match(apply, /\$\('maint-marquee-text'\)\.textContent/);
  assert.match(apply, /\$\('maint-marquee-text2'\)\.textContent/);
  assert.doesNotMatch(apply, /maint-marquee-text.*innerHTML/);
});

test('index.html: marquee sits right after the header + maintenance screen', () => {
  const html = read('public/index.html');
  const headerClose = html.indexOf('</header>');
  const marquee = html.indexOf('id="maint-marquee"');
  assert.ok(headerClose > 0 && marquee > headerClose, 'marquee must follow </header>');
  assert.ok(html.indexOf('<!-- ============ HOME ============ -->') > marquee,
    'marquee must sit before the home section');
  assert.match(html, /id="maint-marquee-text"/);
  assert.match(html, /id="maint-marquee-text2"/);
  assert.match(html, /id="maint-screen"/);
  assert.match(html, /id="maint-screen-text"/);
  assert.match(html, /id="maint-screen-return"/);
  assert.match(html, /id="maint-retry"/);
  assert.match(html, /Server sedang maintenance/);
});

test('style.css: police-line marquee + maintenance screen', () => {
  const css = read('public/style.css');
  assert.match(css, /\.maint-marquee/);
  assert.match(css, /\.maint-screen/);
  assert.match(css, /\.maint-card/);
  assert.match(css, /repeating-linear-gradient\(45deg/);
  assert.match(css, /#facc15/);
  assert.match(css, /@keyframes maint-scroll/);
  assert.match(css, /translateX\(-50%\)/);
});

test('admin.html: cPanel with session auth, no token field, no api-base', () => {
  const html = read('public/admin.html');
  assert.match(html, /MABAR\.io — Admin Panel/);
  assert.match(html, /\/admin\/maintenance/);
  assert.match(html, /\/admin\/accounts/);
  assert.match(html, /\/admin\/inbox/);
  assert.match(html, /\/admin\/session\/logout/);
  assert.match(html, /credentials: 'same-origin'/);
  assert.match(html, /Mode maintenance aktif/);
  assert.match(html, /Perkiraan kembali/);
  assert.match(html, /id="maint-announcement"/);
  assert.match(html, /id="whitelist"/);
  assert.doesNotMatch(html, /x-admin-token/);
  assert.doesNotMatch(html, /api-base/);
  assert.doesNotMatch(html, /mabar-admin-token/);
  assert.doesNotMatch(html, /Token admin/);
});

test('admin-inbox.html is gone (replaced by the cPanel)', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'public', 'admin-inbox.html')), false);
  const html = read('public/admin.html');
  assert.doesNotMatch(html, /admin-inbox/);
});
