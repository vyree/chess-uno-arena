// No auto-focus (Sensei 2026-11-10): switching screens, the nickname
// modal and the Truth asker panel must never steal scroll or keyboard
// focus on their own. The only focus left is an explicit user tap:
// "edit bio" in the profile.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('no auto-focus: showScreen never scrolls the page to the top', () => {
  assert.ok(!appJs.includes('window.scrollTo('), 'window.scrollTo must not appear in app.js');
});

test('no auto-focus: nickname modal never focuses its input by itself', () => {
  assert.ok(!appJs.includes("$('nick-input').focus()"), 'nick-input must not be auto-focused');
});

test('no auto-focus: Truth asker input never focuses by itself', () => {
  assert.ok(!appJs.includes("$('ask-q-input').focus()"), 'ask-q-input must not be auto-focused');
});

test('no auto-focus: explicit edit-bio tap still focuses its field', () => {
  assert.ok(appJs.includes("$('profile-bio').focus()"), 'profile-bio focus is user-initiated and stays');
});

test('no auto-focus: chat scroll-to-bottom behaviour is untouched', () => {
  assert.ok(appJs.includes('box.scrollTop = box.scrollHeight'), 'chat keeps scrolling to the newest message');
});
