'use strict';
// Ludo card banners (Sensei 2026-11-10, fixes 4+5): a centre-screen
// banner for every public card event. A USE shows the card visual
// (SVG) + text; a DRAW shows the category text only — the face stays
// private to the drawing player. Banners play in animation order,
// after the attack/capture they answer, 2s each, never overlapping.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const appJs = read('public/app.js');
const serverJs = read('server.js');
const ludoJs = read('game/ludo.js');
const styleCss = read('public/style.css');

function extractSrc(name, params) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return m[0];
}

const infoDecl = appJs.match(/const LUDO_CARD_INFO = (\{[\s\S]*?\n\});/);
assert.ok(infoDecl, 'LUDO_CARD_INFO missing in app.js');

// ---------- tiny fake DOM (board + children by id) ----------
class FakeEl {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.id = '';
    this.className = '';
    this.children = [];
    this._html = '';
    this.textContent = '';
    this.style = {};
    this._parent = null;
  }
  set innerHTML(v) { this._html = v; this.children = []; }
  get innerHTML() { return this._html; }
  appendChild(ch) { ch._parent = this; this.children.push(ch); return ch; }
  remove() {
    if (!this._parent) return;
    const i = this._parent.children.indexOf(this);
    if (i >= 0) this._parent.children.splice(i, 1);
    this._parent = null;
  }
}

function buildHarness() {
  const board = new FakeEl('div');
  board.id = 'ludo-board';
  const prelude = `
const LUDO_CARD_INFO = ${infoDecl[1]};
let ludoNoticeTimer = null;
const board = __board;
function $(id) {
  if (id === 'ludo-board') return board;
  return board.children.find((ch) => ch.id === id) || null;
}
${extractSrc('escapeHtml', 's')}
${extractSrc('ludoHideCardBanner', '')}
${extractSrc('ludoShowCardBanner', 'ev')}
`;
  // The extracted functions read `document` at CALL time, so the fake
  // document stays installed for the whole file (unlike the shield
  // test, which calls its function inside the try block).
  if (globalThis.document === undefined) {
    globalThis.document = { createElement: (tag) => new FakeEl(tag) };
  }
  const api = new Function('__board', `${prelude}\nreturn { ludoShowCardBanner, ludoHideCardBanner };`)(board);
  return { ...api, board };
}

function bannerOf(h) {
  return h.board.children.find((ch) => ch.id === 'ludo-card-banner') || null;
}

// ---------- client: use banner shows the card visual + text ----------
test('use banner: defense card shows its SVG visual + the defense text', () => {
  const h = buildHarness();
  h.ludoShowCardBanner({ card: 'anti-bakar', text: 'Kuroneko defense dengan kartu Anti-Bakar!' });
  const b = bannerOf(h);
  assert.ok(b, 'banner created');
  assert.equal(b.className, 'ludo-card-banner');
  assert.match(b.innerHTML, /\/assets\/ludo-cards\/anti-bakar\.svg/, 'the right card SVG');
  assert.match(b.innerHTML, /Kuroneko defense dengan kartu Anti-Bakar!/, 'the defense text');
  assert.match(b.innerHTML, /ludo-card-banner-img/, 'visual has the banner-img class');
});

test('use banner: booster and shield show their own visuals + use text', () => {
  const h = buildHarness();
  h.ludoShowCardBanner({ card: 'booster-x2', text: 'Kuroneko memakai kartu Booster ×2!' });
  assert.match(bannerOf(h).innerHTML, /\/assets\/ludo-cards\/booster-x2\.svg/);
  assert.match(bannerOf(h).innerHTML, /memakai kartu Booster ×2!/);

  const h2 = buildHarness();
  h2.ludoShowCardBanner({ card: 'shield', text: 'Kuroneko memakai kartu Shield!' });
  assert.match(bannerOf(h2).innerHTML, /\/assets\/ludo-cards\/shield\.svg/);
  assert.match(bannerOf(h2).innerHTML, /memakai kartu Shield!/);
});

// ---------- client: draw banner is category-only ----------
test('draw banner: category text only — no card visual, no card name', () => {
  const h = buildHarness();
  h.ludoShowCardBanner({ category: 'defense', text: 'Kuroneko dapat kartu defense!' });
  const b = bannerOf(h);
  assert.ok(b, 'banner created');
  assert.match(b.innerHTML, /Kuroneko dapat kartu defense!/, 'category text');
  assert.ok(!b.innerHTML.includes('<img'), 'no card visual on a draw banner');
  assert.ok(!/Anti-|Absolute|Booster|Shield/.test(b.innerHTML), 'no specific card name leaks');

  const h2 = buildHarness();
  h2.ludoShowCardBanner({ category: 'booster', text: 'Kuroneko dapat kartu booster!' });
  assert.match(bannerOf(h2).innerHTML, /dapat kartu booster!/);
  assert.ok(!bannerOf(h2).innerHTML.includes('<img'), 'no visual on a booster draw either');
});

test('banner: unknown card id shows text without a visual; hide removes it', () => {
  const h = buildHarness();
  h.ludoShowCardBanner({ card: 'kartu-palsu', text: 'X memakai kartu ?!' });
  const b = bannerOf(h);
  assert.ok(b, 'banner still created for an unknown card');
  assert.ok(!b.innerHTML.includes('<img'), 'no visual for an unknown card id');
  h.ludoHideCardBanner();
  assert.equal(bannerOf(h), null, 'banner removed');
  h.ludoHideCardBanner(); // removing twice must not throw
  assert.equal(bannerOf(h), null);
});

test('banner: showing a new banner replaces the old one + any board notice', () => {
  const h = buildHarness();
  const notice = new FakeEl('div');
  notice.id = 'ludo-board-notice';
  h.board.appendChild(notice);
  h.ludoShowCardBanner({ card: 'anti-beku', text: 'A defense dengan kartu Anti-Beku!' });
  assert.equal(h.board.children.filter((ch) => ch.id === 'ludo-board-notice').length, 0,
    'board notice removed when the banner shows');
  assert.ok(bannerOf(h), 'banner shown');
  h.ludoShowCardBanner({ card: 'shield', text: 'B memakai kartu Shield!' });
  assert.equal(h.board.children.filter((ch) => ch.id === 'ludo-card-banner').length, 1,
    'exactly one banner after a second show');
  assert.match(bannerOf(h).innerHTML, /shield\.svg/, 'the second banner wins');
});

// ---------- client: dispatch + blocked-hit behaviour ----------
test('app.js: card_announce events play a 2s banner job in queue order', () => {
  assert.match(appJs, /else if \(ev\.kind === 'card_announce'\) \{/);
  assert.match(appJs, /ludoEnqueue\(async \(\) => \{\s*ludoShowCardBanner\(ev\);\s*await ludoWait\(2000\);\s*ludoHideCardBanner\(\);\s*\}\);/);
});

test('app.js: blocked hits play the visual but move nothing and show no notice', () => {
  const hitSrc = extractSrc('ludoAnimAttackHit', 'ev, m');
  assert.match(hitSrc, /if \(ev\.blocked\) return;/, 'blocked fire returns before placing the token home');
  assert.match(hitSrc, /if \(!ev\.blocked\) ludoShowBoardNotice\(`❄️ Bidak \$\{nameOf\(ev\.toPlayer\)\} membeku!`, 2200\);/);
  assert.match(hitSrc, /if \(!ev\.blocked\) ludoShowBoardNotice\(`☠️ \$\{nameOf\(ev\.toSeat\)\} diracun!`, 2500\);/);
});

test('app.js: board notices remove a showing card banner (no overlap)', () => {
  assert.match(appJs, /function ludoShowBoardNotice\(text, ms\) \{[\s\S]*?ludoHideCardBanner\(\);/);
});

// ---------- server: helpers ----------
test('server.js: pushCardAnnounce renders defense/use text with the card id', () => {
  assert.match(serverJs, /function pushCardAnnounce\(room, seat, card, kind\) \{/);
  assert.match(serverJs, /\$\{name\} defense dengan kartu \$\{cards\.CARD_NAMES\[card\]\}!/);
  assert.match(serverJs, /\$\{name\} memakai kartu \$\{cards\.CARD_NAMES\[card\]\}!/);
  assert.match(serverJs, /ludo\.pushAnim\(room\.ludo\.st, \{ kind: 'card_announce', player: seat, card, text \}\);/);
});

test('server.js: pushCardDrawAnnounce carries ONLY the category (never the card)', () => {
  assert.match(serverJs, /function pushCardDrawAnnounce\(room, seat, card\) \{/);
  assert.match(serverJs, /const category = cards\.isDefense\(card\) \? 'defense' : 'booster';/);
  assert.match(serverJs, /ludo\.pushAnim\(room\.ludo\.st, \{[\s\S]*?kind: 'card_announce', player: seat, category,/);
  const fnSrc = serverJs.slice(serverJs.indexOf('function pushCardDrawAnnounce'));
  const body = fnSrc.slice(0, fnSrc.indexOf('\n}\n'));
  assert.ok(!body.includes('card,'), 'no card field in the draw event');
  assert.ok(!body.includes("card: "), 'no card property in the draw event');
  assert.match(body, /dapat kartu \$\{category\}!/);
});

// ---------- server: every push point ----------
test('server.js: use banners fire at every card use; draw banners at every draw', () => {
  // Defense uses: resolveCardDefense (step / bolt / fire-ice-poison),
  // shield blocks (attack + capture).
  assert.match(serverJs, /applyLudoMoveWithChoice\(room, pd\.caster, pd\.resume\.token, spare, announce\);/);
  assert.match(serverJs, /const announce = defended\.map\(\(s\) => \(\{\s*seat: s, card: pd\.victims\[s\]\.used \}\)\);/);
  assert.match(serverJs, /pushCardAnnounce\(room, s, pd\.victims\[s\]\.used, 'defense'\);/);
  assert.match(serverJs, /pushCardAnnounce\(room, victimSeat, pd\.victims\[victimSeat\]\.used, 'defense'\);/);
  assert.match(serverJs, /pushCardAnnounce\(room, canon\.player, 'shield', 'defense'\);/);
  assert.match(serverJs, /pushCardAnnounce\(room, v\.player, 'shield', 'defense'\);/);
  // Booster / shield uses (human handler + bot/timeout resolution).
  assert.match(serverJs, /pushCardAnnounce\(room, player\.seat, data\.card, 'use'\);/);
  assert.match(serverJs, /pushCardAnnounce\(room, seat, card, 'use'\);/);
  // Draws (human handler + bot/timeout resolution).
  assert.match(serverJs, /pushCardDrawAnnounce\(room, player\.seat, card\);/);
  assert.match(serverJs, /pushCardDrawAnnounce\(room, seat, card\);/);
});

test('server.js: blocked cast+hit events precede the defense banner', () => {
  // Shield block in doLudoAttack.
  assert.match(serverJs, /kind: 'attack_cast', attack: atk\.kind, fromTrack: atk\.block,[\s\S]*?blocked: true,/);
  assert.match(serverJs, /kind: 'attack_hit', attack: atk\.kind,[\s\S]*?blocked: true,/);
  // Defended fire/ice/poison in resolveCardDefense.
  assert.match(serverJs, /kind: 'attack_cast', attack: pd\.attack, fromTrack: atk\.block,[\s\S]*?blocked: true,/);
  assert.match(serverJs, /kind: 'attack_hit', attack: pd\.attack,[\s\S]*?blocked: true,/);
});

test('server.js + ludo.js: a booster re-roll never eats the banners pushed before it', () => {
  assert.match(ludoJs, /function clearAnim\(st, keepKinds\) \{/);
  assert.match(ludoJs, /st\.animEvents = st\.animEvents\.filter\(\(ev\) => keepKinds\.includes\(ev\.kind\)\);/);
  assert.match(serverJs, /ludo\.clearAnim\(st, \['card_announce'\]\);/);
});

// ---------- CSS ----------
test('style.css: card banner classes exist', () => {
  assert.ok(styleCss.includes('.ludo-card-banner'), '.ludo-card-banner in style.css');
  assert.ok(styleCss.includes('.ludo-card-banner-img'), '.ludo-card-banner-img in style.css');
});
