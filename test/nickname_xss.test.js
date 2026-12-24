'use strict';
/**
 * Stored-XSS via legacy nicknames (pentest, Sensei 2026-11-08):
 * nickname writers are strict now, but an old stored nickname containing
 * markup would still execute when rendered raw via innerHTML. Every
 * nickname render into innerHTML must go through escapeHtml():
 * - addChat (spectator + plain), leader-takeover modal, lobby/spectator
 *   kick confirms, Truth panel (answererNick escaped once at its source,
 *   asker escaped at each call site), Truth results (top scorer, awards,
 *   score table).
 * Safe by construction and NOT covered here: truthPopup (textContent),
 * slotNameHtml (escapes internally), UNO/Ludo status lines (textContent),
 * zone swatch labels (textContent/title).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

// Pull the real helper out of the client source so the test tracks it.
const fnSrc = appJs.match(/function escapeHtml\(s\) \{[\s\S]*?\n\}/);
assert.ok(fnSrc, 'escapeHtml helper missing from public/app.js');
const escapeHtml = eval(`(${fnSrc[0].replace(/^function escapeHtml/, 'function ')})`);

const EVIL = '<img src=x onerror=alert(1)>';

test('escapeHtml neutralises a markup nickname', () => {
  const out = escapeHtml(EVIL);
  assert.match(out, /&lt;img/);
  assert.doesNotMatch(out, /<img/);
  assert.doesNotMatch(out, /</);
  assert.equal(out, '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(escapeHtml('Neko'), 'Neko');
  assert.equal(escapeHtml('A&B'), 'A&amp;B');
});

test('addChat renders the sender nickname escaped (both branches)', () => {
  const hits = appJs.match(/\$\{escapeHtml\(from\)\}/g) || [];
  assert.ok(hits.length >= 2, `expected >=2 escapeHtml(from) in addChat, got ${hits.length}`);
  assert.doesNotMatch(appJs, /\$\{from\}/);
});

test('takeover + kick confirms render nicknames escaped', () => {
  assert.match(appJs, /\$\{escapeHtml\(m\.requesterNickname \|\| 'Seseorang'\)\}/);
  assert.match(appJs, /\$\{escapeHtml\(p\.nickname\)\}/);
  assert.match(appJs, /\$\{escapeHtml\(spec\.nickname\)\}/);
  assert.doesNotMatch(appJs, /\$\{m\.requesterNickname/);
  assert.doesNotMatch(appJs, /\$\{p\.nickname\}/);
  assert.doesNotMatch(appJs, /\$\{spec\.nickname\}/);
});

test('Truth panel: answererNick escaped once at its source', () => {
  // One escape at the definition covers deckLine + all ${answererNick}
  // panel renders (ask-waiting, answer-waiting, passed, kurang-greget).
  assert.match(appJs, /const answererNick = escapeHtml\(truthNick\(cur\.answererId\)\);/);
});

test('Truth panel + results: asker / top scorer / awards / score table escaped', () => {
  const asker = appJs.match(/\$\{escapeHtml\(truthNick\(cur\.askerId\)\)\}/g) || [];
  assert.ok(asker.length >= 2, `expected >=2 escaped asker renders, got ${asker.length}`);
  assert.match(appJs, /\$\{escapeHtml\(truthNick\(top\.playerId\)\)\}/);
  assert.match(appJs, /\$\{escapeHtml\(truthNick\(a\.playerId\)\)\}/);
  assert.match(appJs, /\$\{escapeHtml\(x\.nickname\)\}/);
  // Bare ${truthNick( survives ONLY in the 8 truthPopup() call sites
  // (7 TRUTH_POPUPS entries + turn_started) — truthPopup assigns via
  // textContent, never innerHTML, so those are safe. Every innerHTML
  // render uses ${escapeHtml(truthNick(...))} instead (4 sites).
  const bare = (appJs.match(/\$\{truthNick\(/g) || []).length;
  assert.equal(bare, 8, `expected 8 bare truthNick (popup/textContent only), got ${bare}`);
  const esc = (appJs.match(/\$\{escapeHtml\(truthNick\(/g) || []).length;
  assert.equal(esc, 4, `expected 4 escaped truthNick renders, got ${esc}`);
  assert.doesNotMatch(appJs, /\$\{x\.nickname\}/);
});
