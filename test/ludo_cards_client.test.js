'use strict';
// Ludo cards (Sensei 2026-11-10, staging only): Kartu panel rendering
// from public/app.js source (regex extraction + fake DOM — the repo's
// usual pattern for client code, see test/ludo_attack_client.test.js).
// renderLudoCards is pure (string in, string out); the modals run
// against a tiny fake DOM; the draw ring, shield bubble and shuffle
// animation are covered by extraction + source-level wiring checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const appJs = read('public/app.js');
const indexHtml = read('public/index.html');
const styleCss = read('public/style.css');

function extractSrc(name, params) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return m[0];
}

function extractFn(name, params, prelude) {
  return new Function(`${prelude || ''}\n${extractSrc(name, params)};\nreturn ${name};`)();
}

const infoDecl = appJs.match(/const LUDO_CARD_INFO = (\{[\s\S]*?\n\});/);
assert.ok(infoDecl, 'LUDO_CARD_INFO missing in app.js');
const attackNamesDecl = appJs.match(/const LUDO_CARD_ATTACK_NAMES = (\{[^;]*\});/);
assert.ok(attackNamesDecl, 'LUDO_CARD_ATTACK_NAMES missing in app.js');
const escapeSrc = extractSrc('escapeHtml', 's');
const cardPrelude = `const LUDO_CARD_INFO = ${infoDecl[1]};\n${escapeSrc}\n`;

// ---------- tiny fake DOM ----------
class FakeEl {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.className = '';
    this.children = [];
    this._html = '';
    this.textContent = '';
    this.style = {};
    this.dataset = {};
    this.onclick = null;
    this._parent = null;
    const set = new Set();
    this.classList = {
      add: (...cls) => { cls.forEach((c) => set.add(c)); },
      remove: (...cls) => { cls.forEach((c) => set.delete(c)); },
      contains: (c) => set.has(c),
      toggle: (c, force) => {
        if (force === undefined) { if (set.has(c)) set.delete(c); else set.add(c); }
        else if (force) set.add(c); else set.delete(c);
      },
    };
  }
  set innerHTML(v) {
    this._html = v;
    this.children = [];
    if (v.includes('ludo-shield-count')) {
      const s = new FakeEl('span');
      s.className = 'ludo-shield-count';
      s._parent = this;
      this.children.push(s);
    }
  }
  get innerHTML() { return this._html; }
  querySelector(sel) {
    if (sel.startsWith('.')) {
      const cls = sel.slice(1);
      return this.children.find((ch) => ch.className.split(' ').includes(cls)) || null;
    }
    return null;
  }
  querySelectorAll() { return []; }
  appendChild(ch) { ch._parent = this; this.children.push(ch); return ch; }
  remove() {
    if (!this._parent) return;
    const i = this._parent.children.indexOf(this);
    if (i >= 0) this._parent.children.splice(i, 1);
    this._parent = null;
  }
}

// The modal box: innerHTML is a string, so querySelector(All) parses
// the <button> tags out of it (data-act / data-card / class).
class FakeBox extends FakeEl {
  constructor() { super('div'); this.buttons = []; }
  set innerHTML(v) {
    this._html = v;
    this.children = [];
    this.buttons = [];
    const re = /<button([^>]*)>/g;
    let m;
    while ((m = re.exec(v))) {
      const attrs = m[1];
      const get = (name) => {
        const mm = attrs.match(new RegExp(`${name}="([^"]*)"`));
        return mm ? mm[1] : undefined;
      };
      const b = new FakeEl('button');
      b.className = get('class') || '';
      if (get('data-act') !== undefined) b.dataset.act = get('data-act');
      if (get('data-card') !== undefined) b.dataset.card = get('data-card');
      this.buttons.push(b);
    }
  }
  get innerHTML() { return this._html; }
  querySelector(sel) {
    const act = sel.match(/^\[data-act="([^"]+)"\]$/);
    if (act) return this.buttons.find((b) => b.dataset.act === act[1]) || null;
    if (sel === '[data-card]') return this.buttons.find((b) => b.dataset.card !== undefined) || null;
    return super.querySelector(sel);
  }
  querySelectorAll(sel) {
    if (sel === '.ludo-disc') return this.buttons.filter((b) => b.className.split(' ').includes('ludo-disc'));
    if (sel === '[data-card]') return this.buttons.filter((b) => b.dataset.card !== undefined);
    return [];
  }
}

// Fresh modal harness per test: new overlay + box + fresh module state
// (ludoCardRevealShown / ludoCardModalKind / ludoLastM / sent).
function buildHarness() {
  const ov = new FakeEl('div');
  const box = new FakeBox();
  const prelude = `
const LUDO_CARD_INFO = ${infoDecl[1]};
const LUDO_CARD_ATTACK_NAMES = ${attackNamesDecl[1]};
let ludoCardRevealShown = null;
let ludoCardModalKind = null;
let ludoLastM = { state: { cards: { hand: [] } } };
const sent = [];
function send(type, data) { sent.push({ type, data }); }
const els = { 'ludo-card-modal': ov, 'ludo-card-modal-box': box };
function $(id) { return els[id] || null; }
${escapeSrc}
${extractSrc('ludoCardImg', 'id, cls')}
${extractSrc('ludoShowCardModal', 'html, kind')}
${extractSrc('ludoHideCardModal', 'kind')}
${extractSrc('ludoShowReveal', 'card')}
${extractSrc('ludoShowDiscard', 'hand, revealed')}
${extractSrc('ludoShowDefense', 'attack, options, timeoutMs')}
${extractSrc('ludoShowHandCard', 'id')}
`;
  const api = new Function('ov', 'box',
    `${prelude}\nreturn { ludoShowReveal, ludoShowDiscard, ludoShowDefense, ludoShowHandCard, ludoLastM, sent };`)(ov, box);
  return { ...api, ov, box };
}

// ---------- Kartu panel: renderLudoCards (pure) ----------
const renderLudoCards = extractFn('renderLudoCards', 'cards', cardPrelude);

test('renderLudoCards: empty hand = 3 empty slots + deck, no count, no DRAW badge', () => {
  const html = renderLudoCards(null);
  assert.equal((html.match(/ludo-card-slot/g) || []).length, 3, 'exactly 3 slots');
  assert.equal((html.match(/ludo-card-slot empty/g) || []).length, 3, 'all 3 empty');
  assert.match(html, /DECK/, 'deck labelled DECK');
  assert.match(html, /Maks 3 kartu/, 'hint present');
  assert.ok(!html.includes('DRAW!'), 'no DRAW badge when not ready');
  assert.match(html, /disabled/, 'deck disabled when not ready');
  assert.ok(!/\(\d+\/\d+\)/.test(html), 'no (n/m) count anywhere');
  assert.ok(!/\d+\s*\/\s*72/.test(html), 'no remaining-count number');
  assert.ok(!/sisa/i.test(html), 'no "sisa" text on the deck');
  assert.match(html, /ludo-card-divider/, 'divider between slots and deck');
});

test('renderLudoCards: hand renders faces, deckReady shows DRAW! + clickable deck', () => {
  const html = renderLudoCards({ hand: ['anti-bakar', 'shield'], deckReady: false });
  assert.equal((html.match(/ludo-card-slot empty/g) || []).length, 1, 'one empty slot left');
  assert.match(html, /\/assets\/ludo-cards\/anti-bakar\.svg/, 'anti-bakar face');
  assert.match(html, /\/assets\/ludo-cards\/shield\.svg/, 'shield face');
  assert.ok(!html.includes('DRAW!'), 'no badge without deckReady');

  const ready = renderLudoCards({ hand: [], deckReady: true });
  assert.match(ready, /DRAW!/, 'DRAW badge when deckReady');
  assert.match(ready, /ludo-deck ready/, 'deck gets the ready class');
  assert.match(ready, /onclick="ludoCardDraw\(\)"/, 'tapping the deck draws');
  assert.ok(!ready.includes('disabled'), 'deck enabled when ready');
  assert.ok(!/\(\d+\/\d+\)/.test(ready), 'still no count number when ready');
});

test('renderLudoCards: full hand (3/3) has no empty slot', () => {
  const html = renderLudoCards({ hand: ['anti-bakar', 'anti-beku', 'anti-racun'], deckReady: false });
  assert.equal((html.match(/ludo-card-slot empty/g) || []).length, 0);
  assert.equal((html.match(/\/assets\/ludo-cards\//g) || []).length, 3);
});

// ---------- reveal modal ----------
test('reveal modal: defense card offers save + return, private note, sends once', () => {
  const h = buildHarness();
  h.ludoShowReveal('anti-bakar');
  assert.ok(!h.ov.classList.contains('hidden'), 'modal opens');
  assert.match(h.box.innerHTML, /Anti-Bakar/, 'card name shown');
  assert.match(h.box.innerHTML, /Batalkan efek serangan Api\./, 'effect text shown');
  assert.match(h.box.innerHTML, /Hanya kamu yang melihat kartu ini/, 'privacy note shown');
  assert.match(h.box.innerHTML, /\/assets\/ludo-cards\/anti-bakar\.svg/, 'card face shown');
  assert.match(h.box.innerHTML, /Simpan ke tangan/, 'save button');
  assert.match(h.box.innerHTML, /Kembalikan ke deck/, 'return button');
  assert.ok(!h.box.innerHTML.includes('Kocok dadu lagi'), 'no booster action on a defense card');

  const saveBtn = h.box.querySelector('[data-act="save"]');
  assert.ok(saveBtn, 'save button found');
  saveBtn.onclick();
  assert.deepEqual(h.sent, [{ type: 'ludo_card_save', data: {} }]);
  assert.ok(h.ov.classList.contains('hidden'), 'modal closes after answering');

  const h2 = buildHarness();
  h2.ludoShowReveal('anti-beku');
  h2.box.querySelector('[data-act="return"]').onclick();
  assert.deepEqual(h2.sent, [{ type: 'ludo_card_return', data: {} }]);
});

test('reveal modal: booster and shield offer only their mandatory use', () => {
  const h = buildHarness();
  h.ludoShowReveal('booster-x2');
  assert.match(h.box.innerHTML, /Kocok dadu lagi \(hasil ×2\)/, 'booster action');
  assert.match(h.box.innerHTML, /Booster wajib langsung dipakai!/, 'mandatory-use note');
  assert.ok(!h.box.innerHTML.includes('Simpan ke tangan'), 'no save on a booster');
  h.box.querySelector('[data-act="use"]').onclick();
  assert.deepEqual(h.sent, [{ type: 'ludo_card_use', data: { card: 'booster-x2' } }]);

  const h2 = buildHarness();
  h2.ludoShowReveal('shield');
  assert.match(h2.box.innerHTML, /Pasang Shield/, 'shield action');
  assert.ok(!h2.box.innerHTML.includes('Simpan ke tangan'), 'no save on a shield');
  h2.box.querySelector('[data-act="use"]').onclick();
  assert.deepEqual(h2.sent, [{ type: 'ludo_card_use', data: { card: 'shield' } }]);
});

test('reveal modal: same card twice does not re-show; unknown card shows nothing', () => {
  const h = buildHarness();
  h.ludoShowReveal('anti-racun');
  const first = h.box.innerHTML;
  h.ludoShowReveal('anti-racun');
  assert.equal(h.box.innerHTML, first, 're-render of the same reveal is a no-op');

  const h2 = buildHarness();
  h2.ludoShowReveal('kartu-palsu');
  assert.equal(h2.box.innerHTML, '', 'unknown card opens no modal');
  assert.deepEqual(h2.sent, []);
});

test('reveal modal: save with a full hand opens the discard modal instead', () => {
  const h = buildHarness();
  h.ludoLastM.state.cards.hand = ['anti-bakar', 'anti-beku', 'anti-racun'];
  h.ludoShowReveal('anti-petir');
  h.box.querySelector('[data-act="save"]').onclick();
  assert.deepEqual(h.sent, [], 'no save sent with a full hand');
  assert.match(h.box.innerHTML, /Tangan penuh \(3\/3\)!/, 'discard modal opens instead');
});

// ---------- discard modal ----------
test('discard modal: 4 minis (3 hand + new with BARU badge), one send only', () => {
  const h = buildHarness();
  h.ludoShowDiscard(['anti-bakar', 'anti-beku', 'anti-racun'], 'anti-petir');
  assert.match(h.box.innerHTML, /Tangan penuh \(3\/3\)!/, 'full-hand title');
  assert.equal(h.box.querySelectorAll('.ludo-disc').length, 4, '3 hand cards + the new one');
  assert.equal((h.box.innerHTML.match(/BARU/g) || []).length, 1, 'exactly one BARU badge');
  assert.match(h.box.innerHTML, /\/assets\/ludo-cards\/anti-petir\.svg/, 'new card shown');

  const minis = h.box.querySelectorAll('.ludo-disc');
  const oldCard = minis.find((b) => b.dataset.card === 'anti-beku');
  assert.ok(oldCard, 'old hand card is clickable');
  oldCard.onclick();
  assert.deepEqual(h.sent, [{ type: 'ludo_card_discard', data: { card: 'anti-beku' } }]);
  minis[0].onclick();
  assert.equal(h.sent.length, 1, 'second tap sends nothing (sent guard)');
  assert.ok(h.ov.classList.contains('hidden'), 'modal closes after discarding');

  const h2 = buildHarness();
  h2.ludoShowDiscard(['anti-bakar', 'anti-beku', 'anti-racun'], 'anti-petir');
  h2.box.querySelectorAll('.ludo-disc')
    .find((b) => b.dataset.card === 'anti-petir').onclick();
  assert.deepEqual(h2.sent, [{ type: 'ludo_card_discard', data: { card: 'anti-petir' } }]);
});

// ---------- defense modal ----------
test('defense modal: both cards offered side by side, 7s countdown, one answer only', () => {
  const h = buildHarness();
  h.ludoShowDefense('fire', ['anti-bakar', 'absolute-defense'], 7000);
  assert.match(h.box.innerHTML, /Kamu diserang 🔥 Api — Knockback/, 'attack name + archetype in the title');
  assert.match(h.box.innerHTML, /Pakai Anti-Bakar/, 'specific card button');
  assert.match(h.box.innerHTML, /Pakai Absolute Defense/, 'Absolute button');
  assert.match(h.box.innerHTML, /\/assets\/ludo-cards\/anti-bakar\.svg/, 'specific face');
  assert.match(h.box.innerHTML, /\/assets\/ludo-cards\/absolute-defense\.svg/, 'Absolute face');
  assert.match(h.box.innerHTML, /animation-duration:7s/, '7s countdown bar');
  assert.match(h.box.innerHTML, /Biarkan kena \(7 detik\)/, 'let-it-land button');
  assert.equal(h.box.querySelectorAll('[data-card]').length, 2, 'two pick buttons');

  const picks = h.box.querySelectorAll('[data-card]');
  picks[0].onclick();
  assert.deepEqual(h.sent, [{ type: 'ludo_card_defense', data: { use: 'anti-bakar' } }]);
  picks[1].onclick();
  assert.equal(h.sent.length, 1, 'second tap sends nothing (answered guard)');
  assert.ok(h.ov.classList.contains('hidden'), 'modal closes after answering');
});

test('defense modal: let-it-land sends null; single option renders one pick', () => {
  const h = buildHarness();
  h.ludoShowDefense('bolt', ['anti-petir'], 7000);
  assert.match(h.box.innerHTML, /Kamu diserang ⚡ Petir — Disabler/, 'bolt name + archetype in the title');
  assert.equal(h.box.querySelectorAll('[data-card]').length, 1, 'one pick button');
  h.box.querySelector('[data-act="let"]').onclick();
  assert.deepEqual(h.sent, [{ type: 'ludo_card_defense', data: { use: null } }]);

  const h2 = buildHarness();
  h2.ludoShowDefense('ice', ['anti-beku'], 7000);
  assert.match(h2.box.innerHTML, /Kamu diserang ❄️ Es — Petrified/, 'ice name + archetype in the title');
  assert.match(h2.box.innerHTML, /Pakai Anti-Beku/);
});

// ---------- shield bubble ----------
test('ludoRenderShield: bubble with the moves-left counter, removed at 0', () => {
  const ludoRenderShield = extractFn('ludoRenderShield', 'wrap, n');
  const prevDoc = globalThis.document;
  globalThis.document = { createElement: (tag) => new FakeEl(tag) };
  try {
    const wrap = new FakeEl('div');
    ludoRenderShield(wrap, 3);
    const bubble = wrap.querySelector('.ludo-shield-bubble');
    assert.ok(bubble, 'bubble created on grant');
    assert.equal(bubble.querySelector('.ludo-shield-count').textContent, '3', 'counter from effects.shield');
    ludoRenderShield(wrap, 2);
    assert.equal(wrap.children.length, 1, 'no duplicate bubble on tick');
    assert.equal(wrap.querySelector('.ludo-shield-bubble').querySelector('.ludo-shield-count').textContent, '2');
    ludoRenderShield(wrap, 1);
    assert.equal(wrap.querySelector('.ludo-shield-bubble').querySelector('.ludo-shield-count').textContent, '1');
    ludoRenderShield(wrap, 0);
    assert.equal(wrap.querySelector('.ludo-shield-bubble'), null, 'bubble removed when the shield expires');
    assert.equal(wrap.children.length, 0);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('app.js: shield bubble is wired to effects.shield[seat][token]', () => {
  assert.match(appJs, /st\.effects\.shield\[item\.pi\]\[item\.ti\]/, 'counter reads effects.shield');
  assert.match(appJs, /ludoRenderShield\(wrap, shieldN\)/, 'bubble rendered per pawn');
});

// ---------- draw ring: LUDO_PATH, never hardcoded pixels ----------
test('ludoTrackPos maps track squares through LUDO_PATH (purple blocks)', () => {
  const pathSrc = appJs.match(/const LUDO_PATH = (\[\[.*?\]\]);/);
  assert.ok(pathSrc, 'LUDO_PATH missing in app.js');
  const ludoTrackPos = new Function(
    `${pathSrc[0]}\n${extractSrc('ludoCellPos', 'r, c')}\n${extractSrc('ludoTrackPos', 'track')}\nreturn ludoTrackPos;`,
  )();
  const seen = new Set();
  for (const abs of [5, 18, 31, 44]) {
    const pos = ludoTrackPos(abs);
    assert.ok(pos.left > 0 && pos.left < 100, `purple ${abs}: left in range`);
    assert.ok(pos.top > 0 && pos.top < 100, `purple ${abs}: top in range`);
    seen.add(`${pos.left},${pos.top}`);
  }
  assert.equal(seen.size, 4, 'the 4 purple squares map to 4 distinct cells');
});

test('app.js: draw ring is positioned from LUDO_PATH, no hardcoded pixels', () => {
  const ringBlock = appJs.slice(
    appJs.indexOf('Purple draw-block ring'),
    appJs.indexOf('ludoSyncCardModals(st, mySeat);'),
  );
  assert.ok(ringBlock.length > 0, 'draw-ring block found in renderLudo');
  assert.match(ringBlock, /LUDO_PATH\[abs\]/, 'ring reads the mapped cell');
  assert.match(ringBlock, /const pos = ludoTrackPos\(abs\);/, 'ring uses the pawn mapping');
  assert.match(ringBlock, /drawRing\.style\.left = `\$\{pos\.left\}%`/, 'ring left in %');
  assert.match(ringBlock, /drawRing\.style\.top = `\$\{pos\.top\}%`/, 'ring top in %');
  assert.match(ringBlock, /drawRing\.classList\.remove\('hidden'\)/, 'ring shown on a draw');
  assert.match(ringBlock, /drawRing\.classList\.add\('hidden'\)/, 'ring hidden otherwise');
  assert.ok(!ringBlock.includes('173') && !ringBlock.includes('130'),
    'no hardcoded mockup pixels (173/130) in the ring path');
  assert.match(appJs, /drawRing\.id = 'ludo-draw-ring'/, 'ring element created in ludoBuildBoard');
  assert.match(appJs, /drawRing\.className = 'ludo-draw-ring hidden'/, 'ring starts hidden');
  assert.ok(!indexHtml.includes('ludo-draw-ring'), 'ring is JS-created, not static HTML');
});

// ---------- shuffle animation + panel wiring ----------
test('app.js: deck gets .shuffling when shuffleSeq increases', () => {
  assert.match(appJs, /let ludoLastShuffleSeq = -1/, 'last-seen shuffleSeq tracked');
  assert.match(appJs, /if \(ludoLastShuffleSeq >= 0 && cards\.shuffleSeq > ludoLastShuffleSeq\)/,
    'shuffle animates only on increase');
  assert.match(appJs, /deck\.classList\.add\('shuffling'\)/, 'shuffling class applied');
  assert.match(appJs, /ludoLastShuffleSeq = cards\.shuffleSeq;/, 'last-seen value updated');
});

test('app.js + index.html: Kartu panel replaces Info, hidden in Normal mode', () => {
  assert.match(indexHtml, /id="ludo-cards-title"/, 'Kartu title');
  assert.match(indexHtml, /🃏 Kartu/, 'panel titled Kartu');
  assert.match(indexHtml, /id="ludo-info"/, 'panel container');
  assert.match(indexHtml, /id="ludo-card-modal"/, 'card modal overlay');
  assert.match(indexHtml, /id="ludo-card-modal-box"/, 'card modal box');
  assert.match(appJs, /infoCard\.classList\.toggle\('hidden', !isJahat\)/, 'panel hidden in Normal mode');
  assert.match(appJs, /titleEl\.textContent = `🃏 Kartu \(\$\{handN\}\/3\)`/, 'title shows hand count');
  assert.match(appJs, /infoEl\.innerHTML = renderLudoCards\(cards\)/, 'panel renders from the snapshot');
});

// ---------- CSS + assets ----------
test('style.css: all Kartu classes exist', () => {
  for (const cls of [
    '.ludo-card-row', '.ludo-card-slot', '.ludo-card-slot.empty',
    '.ludo-card-divider', '.ludo-deck', '.ludo-deck.ready',
    '.ludo-deck-face', '.ludo-deck-label', '.ludo-draw-badge',
    '.ludo-deck.shuffling', '.ludo-draw-ring',
    '.ludo-shield-bubble', '.ludo-shield-count',
    '.ludo-card-modal', '.ludo-card-modal-box',
    '.ludo-card-priv', '.ludo-card-title', '.ludo-card-text',
    '.ludo-countbar', '.ludo-duel', '.ludo-pick', '.ludo-disc',
  ]) assert.ok(styleCss.includes(cls), `${cls} in style.css`);
});

test('assets referenced by the client exist on disk', () => {
  for (const f of [
    'anti-bakar', 'anti-beku', 'anti-racun', 'anti-petir',
    'absolute-defense', 'anti-step', 'booster-x2', 'shield',
  ]) assert.ok(fs.existsSync(path.join(ROOT, 'public', 'assets', 'ludo-cards', `${f}.svg`)), `${f}.svg exists`);
});
