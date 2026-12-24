'use strict';
// UNO table emotes (Sensei, 2026-11-04): validator untuk pesan `uno_emote`.
// Client hanya boleh mengirim id dari allowlist UNO_EMOTE_IDS — tanpa URL.
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateMessage, UNO_EMOTE_IDS } = require('../game/validate.js');

const send = (data) => validateMessage(JSON.stringify({ type: 'uno_emote', data }));

test('uno_emote: semua id allowlist lolos', () => {
  assert.ok(Array.isArray(UNO_EMOTE_IDS) && UNO_EMOTE_IDS.length > 0);
  for (const id of UNO_EMOTE_IDS) {
    const r = send({ emote: id });
    assert.equal(r.ok, true, `id ${id} harus valid`);
    assert.equal(r.type, 'uno_emote');
    assert.deepEqual(r.data, { emote: id });
  }
});

test('uno_emote: id di luar allowlist ditolak', () => {
  const r = send({ emote: 'https://evil.example/x.gif' });
  assert.equal(r.ok, false);
  assert.match(r.error, /tidak dikenal/);
});

test('uno_emote: emote bukan string ditolak', () => {
  for (const bad of [undefined, null, 123, {}, []]) {
    const r = send({ emote: bad });
    assert.equal(r.ok, false, `harus ditolak: ${String(bad)}`);
  }
});

test('uno_emote: tanpa field emote ditolak', () => {
  const r = send({});
  assert.equal(r.ok, false);
});
