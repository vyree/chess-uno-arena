'use strict';
// 2026-11-09 (Sensei): unreleased avatars (available:false — the 12
// premium m7-m12/f7-f12 + Vivian f13) must SHOW in the shop as locked
// "Segera Hadir" previews instead of being invisible. Buying stays
// blocked server-side (itemPrice is null for them — see shop.test.js);
// an account that already owns one (gifted pre-debut) can still wear
// it via "Pakai", exactly like any owned item.
// Client code is a browser script, so renderShopGrid is extracted
// from app.js source and run against a fake DOM (the repo's usual
// pattern for client code — see announce.test.js). The extracted
// source contains template literals, so the Function body is built
// with string concatenation, never a template literal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');

function extractSource(name, params) {
  const m = appJs.match(new RegExp(`function ${name}\\(${params}\\) \\{[\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} missing in app.js`);
  return m[0];
}

class FakeEl {
  constructor() {
    this.children = [];
    this.innerHTML = '';
    this.className = '';
    this.textContent = '';
    this.disabled = false;
    this.onclick = null;
    this.classList = {
      add: (...cls) => {
        for (const c of cls) {
          if (!this.className.split(' ').includes(c)) {
            this.className = (this.className + ' ' + c).trim();
          }
        }
      },
    };
  }
  appendChild(c) { this.children.push(c); return c; }
  append(...cs) { for (const c of cs) this.children.push(c); }
}

const TEST_AVATARS = [
  { id: 'm1', name: 'Kaito', tier: 'standard', price: 1999, file: 'm1.webp', available: true },
  { id: 'm7', name: 'Kazuki', tier: 'premium', price: 9999, file: 'm7.webp', available: false },
  { id: 'f13', name: 'Vivian', tier: 'glory', price: 14999, file: 'f13.webp', available: false },
];

// Build the real renderShopGrid with a fake DOM + fake app state.
// Returns { box, cards } where cards are the rendered shop cards in
// manifest order.
function renderGrid({ loggedIn = true, coins = 100000, owned = [] } = {}) {
  const S = { loggedIn, account: loggedIn ? { coins } : null };
  const COSMETICS = { avatars: TEST_AVATARS, frames: [] };
  const fn = new Function('S', 'COSMETICS', 'ownedAvatarIds', 'ownedFrameIds',
    'getAvatarId', 'getFrameId', 'frameStyle', 'document',
    extractSource('avatarMeta', 'id') + '\n'
    + extractSource('frameMeta', 'id') + '\n'
    + extractSource('tierLabel', 'tier') + '\n'
    + extractSource('escapeHtml', 's') + '\n'
    + extractSource('avatarBaseHtml', 'ameta') + '\n'
    + 'const SHOP_TIER_RANK = { free: 0, standard: 1, basic: 1, premium: 2, glory: 3, supreme: 4 };\n'
    + extractSource('shopSection', 'kind, meta') + '\n'
    + extractSource('renderShopGrid', 'kind, box, items') + '\n'
    + 'return renderShopGrid;');
  const render = fn(S, COSMETICS,
    () => owned.slice(), () => [],
    () => 'm1', () => '',
    () => '',
    { createElement: () => new FakeEl() });
  const box = new FakeEl();
  render('avatar', box, TEST_AVATARS);
  return { box, cards: box.children.filter((c) => c.className.includes('shop-card')) };
}

test('shop: unreleased avatar shows as a locked "Segera Hadir" preview', () => {
  const { cards } = renderGrid();
  assert.equal(cards.length, 3, 'all three avatars render — locked ones are not skipped');
  const [kaito, kazuki, vivian] = cards;
  // Released item: unchanged behaviour.
  assert.ok(!kaito.className.includes('is-locked'), 'released card has no locked class');
  assert.equal(kaito.children[4].textContent, 'Beli · 1.999', 'released item can be bought');
  assert.equal(kaito.children[4].disabled, false, 'buy button enabled');
  // Locked premium: image + name + price visible, buy blocked.
  assert.ok(kazuki.className.includes('is-locked'), 'unreleased card carries is-locked');
  assert.match(kazuki.children[0].innerHTML, /m7\.webp/, 'locked avatar image is shown');
  assert.equal(kazuki.children[1].textContent, 'Kazuki', 'locked avatar name is shown');
  assert.match(kazuki.children[3].textContent, /9[.,]999/, 'locked avatar price is shown');
  assert.equal(kazuki.children[4].textContent, 'Segera Hadir', 'locked button says Segera Hadir');
  assert.equal(kazuki.children[4].disabled, true, 'locked button is disabled');
  assert.equal(kazuki.children[4].onclick, null, 'locked button has no buy handler');
  // Locked glory (Vivian): same treatment, its own price.
  assert.ok(vivian.className.includes('is-locked'), 'Vivian card carries is-locked');
  assert.match(vivian.children[3].textContent, /14[.,]999/, 'Vivian price is shown');
  assert.equal(vivian.children[4].textContent, 'Segera Hadir', 'Vivian button says Segera Hadir');
  assert.equal(vivian.children[4].disabled, true, 'Vivian button is disabled');
});

test('shop: owned unreleased avatar can still be worn via "Pakai"', () => {
  // Gifted pre-debut: the account owns m7, so the shop must offer
  // "Pakai" (the server allows wearing an owned unreleased item).
  const { cards } = renderGrid({ owned: ['m7'] });
  const kazuki = cards[1];
  assert.ok(kazuki.className.includes('is-locked'), 'owned unreleased card is still marked locked');
  assert.equal(kazuki.children[4].textContent, 'Pakai', 'owned unreleased item offers Pakai');
  assert.equal(kazuki.children[4].disabled, false, 'Pakai button enabled');
});

test('shop: guest sees "Segera Hadir" for locked items, login nudge for released ones', () => {
  const { cards } = renderGrid({ loggedIn: false });
  assert.equal(cards[0].children[4].textContent, 'Masuk untuk membeli', 'guest + released = login nudge');
  assert.equal(cards[1].children[4].textContent, 'Segera Hadir', 'guest + locked = Segera Hadir, not a login nudge');
  assert.equal(cards[1].children[4].disabled, true, 'guest cannot tap the locked button');
});
