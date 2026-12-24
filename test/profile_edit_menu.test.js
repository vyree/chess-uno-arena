// Edit profil satu menu (Sensei 2026-11-10): warna nama + gelar +
// nickname + bio pindah dari tab Profil ke satu modal yang dibuka dari
// icon pensil di baris nama. ID dan handler SAMA — hanya lokasi DOM
// yang berubah — jadi aturan simpan + cooldown per-field tidak berubah.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');

const MOVED_IDS = ['skin-box', 'name-color-row', 'title-row', 'skin-status',
  'skin-guest-note', 'profile-nick-input', 'btn-profile-save-nick',
  'profile-nick-msg', 'btn-bio-edit', 'profile-bio', 'profile-bio-msg',
  'bio-actions', 'btn-bio-save'];

function countId(id) {
  return html.split(`id="${id}"`).length - 1;
}

test('edit menu: icon pensil ada di baris nama/title', () => {
  const rowStart = html.indexOf('pf-name-row');
  const rowEnd = html.indexOf('id="profile-substats"');
  assert.ok(rowStart > 0 && rowEnd > rowStart, 'baris nama harus ada');
  const row = html.slice(rowStart, rowEnd);
  assert.ok(row.includes('id="btn-profile-edit"'), 'tombol pensil harus di baris nama');
  assert.ok(row.includes('✏️'), 'tombol pensil memakai icon pensil');
});

test('edit menu: satu modal berisi keempat kontrol edit', () => {
  const modalStart = html.indexOf('id="profile-edit-modal"');
  assert.ok(modalStart > 0, 'modal edit profil harus ada');
  const modal = html.slice(modalStart);
  for (const id of MOVED_IDS) {
    assert.ok(modal.includes(`id="${id}"`), `modal harus berisi ${id}`);
  }
});

test('edit menu: kontrol edit tidak lagi tersebar di tab Profil', () => {
  const tabStart = html.indexOf('id="pf-tab-info"');
  const tabEnd = html.indexOf('id="pf-tab-ach"');
  assert.ok(tabStart > 0 && tabEnd > tabStart, 'tab Profil harus ada');
  const tab = html.slice(tabStart, tabEnd);
  for (const id of ['skin-box', 'profile-nick-input', 'profile-bio']) {
    assert.ok(!tab.includes(`id="${id}"`), `${id} tidak boleh lagi di tab Profil`);
  }
});

test('edit menu: setiap ID yang dipindah muncul tepat satu kali', () => {
  for (const id of MOVED_IDS) {
    assert.strictEqual(countId(id), 1, `${id} harus unik di index.html`);
  }
  assert.strictEqual(countId('btn-profile-edit'), 1, 'btn-profile-edit harus unik');
  assert.strictEqual(countId('profile-edit-modal'), 1, 'profile-edit-modal harus unik');
});

test('edit menu: buka/tutup modal ada dan terikat ke tombol', () => {
  assert.ok(appJs.includes('function openProfileEdit()'), 'openProfileEdit harus ada');
  assert.ok(appJs.includes('function closeProfileEdit()'), 'closeProfileEdit harus ada');
  assert.ok(appJs.includes("$('btn-profile-edit').onclick = openProfileEdit;"), 'pensil membuka modal');
  assert.ok(appJs.includes("$('btn-profile-edit-close').onclick = closeProfileEdit;"), 'Selesai menutup modal');
});

test('edit menu: gaya modal edit ada di CSS', () => {
  assert.ok(css.includes('.modal-box.profile-edit'), 'varian profile-edit harus ada di style.css');
});
