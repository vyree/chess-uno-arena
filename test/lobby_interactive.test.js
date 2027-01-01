'use strict';
// Lobby interaktif (Sensei 2026-11-19): one Minimalista theme for the
// Chess/UNO/Ludo lobby — game menu (room picker) + in-room lobby.
// Presentation + interaction redesign only: the WS protocol, Ready
// flow (incl. Bug #8 hardening), invite_arona, countdown dealer,
// bot fill, kick, and Ludo zone colors are unchanged. Truth keeps
// its lobby (no padding block — see lobby_slot_caps.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const html = read('public/index.html');
const appJs = read('public/app.js');
const css = read('public/style.css');
// The lobby block is everything from its header comment to the end.
const lobbyCss = css.slice(css.indexOf('/* ================= Lobby interaktif'));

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
  }
  appendChild(c) { this.children.push(c); return c; }
}

function makeRender(box, game) {
  const fn = new Function('box', 'S', 'GAME_LABEL', 'GAME_NAME', 'document', `
    const $ = (id) => box;
    ${extractSource('escapeHtml', 's')}
    ${extractSource('roomColorClass', 'name')}
    ${extractSource('roomOccupancyDots', 'filled, total')}
    ${extractSource('renderRoomList', 'rooms')}
    return renderRoomList;
  `);
  return fn(
    box,
    { game: game || 'ludo' },
    { ludo: 'Ludo', uno: 'UNO', chess: 'Catur', truth: 'Truth' },
    { ludo: 'Ludo', uno: 'UNO', chess: 'Catur', truth: 'Truth' },
    { createElement: () => new FakeEl() },
  );
}

function ludoRoom(over) {
  return {
    code: 'ABC123', name: 'Red Room', game: 'ludo', status: 'lobby',
    players: ['Verif', 'Neko'], maxPlayers: 8, seats: 4, fillBots: true,
    ...(over || {}),
  };
}

test('room cards: color class + occupancy dots, text format kept', () => {
  const box = new FakeEl();
  makeRender(box)([ludoRoom()]);
  assert.equal(box.children.length, 1, 'one room row');
  const row = box.children[0];
  assert.match(row.className, /room-item room-red/, 'Red Room gets room-red');
  assert.match(row.innerHTML, /Red Room/, 'room name kept');
  assert.match(row.innerHTML, /Ludo · 2\/4/, 'headcount format kept');
  assert.match(row.innerHTML, /<span class="room-dots"/, 'occupancy dots rendered');
  const dots = row.innerHTML.match(/class="occ-dot[^"]*"/g) || [];
  assert.equal(dots.length, 4, 'one dot per play seat');
  assert.equal(dots.filter((d) => d.includes('filled')).length, 2, 'filled dots = players');
  assert.match(row.innerHTML, /<br><span class="muted">Verif, Neko<\/span>/, 'name line kept');
  // Empty room: dots all empty, no name line.
  const box2 = new FakeEl();
  makeRender(box2)([ludoRoom({ players: [] })]);
  const row2 = box2.children[0].innerHTML;
  assert.equal((row2.match(/occ-dot filled/g) || []).length, 0, 'no filled dots when empty');
  assert.ok(!row2.includes('<br>'), 'no second line for an empty room');
  // Unknown name: no color class, still a room card.
  const box3 = new FakeEl();
  makeRender(box3)([ludoRoom({ name: 'Mystery Room' })]);
  assert.equal(box3.children[0].className, 'room-item', 'unknown name = plain room-item');
});

test('roomColorClass: whitelist only, case-insensitive, hostile names safe', () => {
  const fn = new Function(`${extractSource('roomColorClass', 'name')}\nreturn roomColorClass;`)();
  assert.equal(fn('Red Room'), 'room-red');
  assert.equal(fn('BLUE ROOM'), 'room-blue');
  assert.equal(fn('Green Room'), 'room-green');
  assert.equal(fn('yellow room'), 'room-yellow');
  assert.equal(fn('Mystery Room'), '');
  assert.equal(fn(null), '');
  assert.equal(fn('"><script>alert(1)</script>'), '', 'no class injection from a hostile name');
});

test('roomOccupancyDots: clamps to the seat count', () => {
  const fn = new Function(`${extractSource('roomOccupancyDots', 'filled, total')}\nreturn roomOccupancyDots;`)();
  const count = (s, re) => (s.match(re) || []).length;
  assert.equal(count(fn(2, 4), /occ-dot/g), 4);
  assert.equal(count(fn(2, 4), /occ-dot filled/g), 2);
  assert.equal(count(fn(9, 4), /occ-dot filled/g), 4, 'overfull clamps to all filled');
  assert.equal(count(fn(0, 8), /occ-dot filled/g), 0);
  assert.equal(count(fn(1, 0), /occ-dot/g), 1, 'total 0 still renders one dot');
});

test('game menu: icon chip + stepper + gm-cards + new subs', () => {
  assert.match(html, /id="gm-icon" class="gm-icon-chip"/, 'icon chip in the menu header');
  for (const g of ['uno', 'ludo', 'chess', 'truth']) {
    assert.ok(html.includes(`class="gm-ic` ) && html.includes(`data-game="${g}"`),
      `header icon for ${g}`);
  }
  assert.match(html, /id="bot-size-stepper"/, 'stepper markup present');
  assert.match(html, /id="bot-size-minus"/, 'stepper minus button');
  assert.match(html, /id="bot-size-plus"/, 'stepper plus button');
  assert.match(html, /id="bot-size-value">4 pemain<\//, 'stepper shows the current size');
  // The select stays as the value store with the same options.
  const sel = html.slice(html.indexOf('id="bot-size"'), html.indexOf('</select>', html.indexOf('id="bot-size"')));
  assert.match(sel, /class="visually-hidden"/, 'select visually hidden, still in DOM');
  for (const v of ['2', '4', '6', '8']) {
    assert.ok(sel.includes(`value="${v}"`), `bot-size keeps option ${v}`);
  }
  for (const id of ['bot-card', 'ai-card', 'ludo-card', 'room-card']) {
    assert.match(html, new RegExp(`class="card[^"]*gm-card" id="${id}"`), `${id} is a gm-card`);
  }
  assert.match(appJs, /chess: \['Catur', 'VS AI · Meriam Kaca'\]/, 'chess sub');
  assert.match(appJs, /uno: \['UNO', '2–8 pemain · Chaos\/Hell'\]/, 'uno sub');
  assert.match(appJs, /ludo: \['Ludo Jahat', '4 pemain · Normal\/Jahat'\]/, 'ludo sub');
  // openGameMenu drives the accent + icon + stepper.
  const menu = appJs.slice(appJs.indexOf('function openGameMenu()'), appJs.indexOf('function openTestBot()'));
  assert.match(menu, /const menu = \$\('screen-gamemenu'\);\s*menu\.dataset\.game = S\.game/, 'menu sets data-game');
  assert.match(menu, /#gm-icon \.gm-ic/, 'menu toggles the header icon');
  assert.match(menu, /syncBotSizeStepper\(\)/, 'menu syncs the stepper');
});

test('stepper: walks 2/4/6/8 and writes back to #bot-size', () => {
  assert.match(appJs, /const BOT_SIZES = \[2, 4, 6, 8\];/, 'stepper values = old select options');
  assert.match(appJs, /sel\.value = String\(next\)/, 'stepper writes to the select');
  assert.match(appJs, /minus\.disabled = size <= BOT_SIZES\[0\]/, 'minus disabled at the floor');
  assert.match(appJs, /plus\.disabled = size >= BOT_SIZES\[BOT_SIZES\.length - 1\]/, 'plus disabled at the ceiling');
  assert.match(appJs, /\$\('bot-size-minus'\)\.onclick = \(\) => stepBotSize\(-1\)/, 'minus wired');
  assert.match(appJs, /\$\('bot-size-plus'\)\.onclick = \(\) => stepBotSize\(1\)/, 'plus wired');
  assert.match(appJs, /size: parseInt\(\$\('bot-size'\)\.value, 10\)/, 'bot flow still reads the select');
});

test('lobby seats: per-game padding kept, new empty text, ready ring, crown', () => {
  assert.match(appJs, /if \(m\.game === 'ludo'\) \{\s*const seats = m\.seats \|\| 4;/, 'ludo pads to 4');
  assert.match(appJs, /if \(m\.game === 'chess'\) \{\s*const seats = m\.seats \|\| 2;/, 'chess pads to 2');
  assert.match(appJs, /if \(m\.game === 'uno' \|\| m\.game === 'rocket'\) \{\s*const seats = m\.seats \|\| 8;/, 'uno+rocket pad to 8');
  assert.match(appJs, /Menunggu pemain…/, 'empty seats say Menunggu pemain…');
  assert.doesNotMatch(appJs, /Kursi kosong/, 'old empty-seat text gone');
  // Ready ring: grey while waiting + fill transition (the green
  // is-ready rule itself is pinned by lobby_grid.test.js).
  const ring = css.match(/#lobby-players \.avatar-wrap \{[^}]*box-shadow: 0 0 0 2px var\(--line\)[^}]*\}/);
  assert.ok(ring, 'waiting ring on lobby avatars');
  assert.match(ring[0], /transition: box-shadow/, 'ring fills with a transition');
  // Crown: inline SVG, no emoji star.
  assert.match(appJs, /const LOBBY_CROWN_SVG = '<svg viewBox="0 0 24 24"/, 'crown SVG const');
  assert.match(appJs, /star\.innerHTML = LOBBY_CROWN_SVG/, 'leader gets the crown');
  assert.doesNotMatch(appJs, /star\.textContent = '⭐'/, 'emoji star gone');
  assert.match(css, /\.lobby-star svg \{[^}]*width: 16px/, 'crown sized in CSS');
  // Empty seats pulse; countdown is big + pulsing.
  assert.match(css, /#lobby-players \.lobby-empty-circle \{[^}]*animation: lobbyEmptyPulse/, 'empty pulse');
  assert.match(css, /@keyframes lobbyEmptyPulse/, 'empty pulse keyframes');
  assert.match(css, /#lobby-countdown:not\(\.hidden\) \{[^}]*animation: lobbyCountdownPulse/, 'countdown pulse');
  assert.match(css, /#lobby-countdown-n \{[^}]*font-size: 30px/, 'countdown number is big');
});

test('copy code: clipboard + fallback + button feedback', () => {
  assert.match(appJs, /function copyLobbyCode\(\)/, 'copy helper exists');
  assert.match(appJs, /navigator\.clipboard\.writeText\(code\)\.then\(done/, 'clipboard path');
  assert.match(appJs, /function fallbackCopyText\(text, done\)/, 'fallback helper exists');
  assert.match(appJs, /document\.execCommand\('copy'\)/, 'fallback uses execCommand');
  assert.match(appJs, /b\.textContent = 'Disalin ✓'/, 'button shows Disalin ✓');
  assert.match(appJs, /b\.textContent = 'Salin'/, 'button restores to Salin');
  assert.match(appJs, /\$\('btn-copy'\)\.onclick = copyLobbyCode/, 'copy button wired');
});

test('action bar: fixed, outside the lobby section, toggled by showScreen', () => {
  // The bar lives OUTSIDE #screen-lobby (the .screen fadein transform
  // re-anchors fixed descendants) — after the section closes.
  const lobbyStart = html.indexOf('id="screen-lobby"');
  const lobbySection = html.slice(lobbyStart, html.indexOf('</section>', lobbyStart));
  assert.doesNotMatch(lobbySection, /id="btn-ready"/, 'no Ready button inside the lobby section');
  assert.match(html, /id="lobby-action-bar" class="lobby-action-bar hidden"/, 'bar exists, hidden by default');
  const bar = html.slice(html.indexOf('id="lobby-action-bar"'), html.indexOf('id="lobby-arona"'));
  assert.match(bar, /id="btn-ready" class="btn primary big">Siap Main ✓<\//, 'Ready in the bar');
  assert.match(bar, /id="btn-leave-lobby" class="btn danger">Keluar<\//, 'Keluar label kept exact');
  assert.equal((html.match(/id="btn-ready"/g) || []).length, 1, 'exactly one Ready button');
  assert.equal((html.match(/id="btn-leave-lobby"/g) || []).length, 1, 'exactly one Keluar button');
  const barCss = css.match(/\.lobby-action-bar \{([^}]*)\}/);
  assert.ok(barCss, 'bar CSS exists');
  assert.match(barCss[1], /position:\s*fixed/, 'bar is fixed');
  assert.match(barCss[1], /bottom:\s*0/, 'bar pinned to the bottom');
  assert.match(css, /#lobby-action-bar #btn-ready \{[^}]*flex: 1/, 'Ready fills the bar');
  assert.match(css, /#screen-lobby \{[^}]*padding-bottom: 120px/, 'lobby clears the bar');
  // showScreen toggles the bar with the lobby screen.
  const show = appJs.slice(appJs.indexOf('function showScreen(id)'), appJs.indexOf('function escapeHtml'));
  assert.match(show, /const lobbyBar = \$\('lobby-action-bar'\);\s*if \(lobbyBar\) lobbyBar\.classList\.toggle\('hidden', id !== 'screen-lobby'\)/);
  // onLobby still renders the Ready state (text now carries the ✓).
  assert.match(appJs, /btnReady\.textContent = S\.myReady \? 'Batal Siap' : 'Siap Main ✓'/);
  // Bug #8 hardening untouched: the Ready tap still waits for the snapshot.
  assert.match(appJs, /if \(ludoReadyPending\) return;/, 'double-tap guard kept');
  assert.match(appJs, /send\('ready', \{ ready: !S\.myReady \}\)/, 'ready send kept');
});

test('lobby Arona: bottom-RIGHT stacked above the FAB, tips rotate', () => {
  const lobbyStart = html.indexOf('id="screen-lobby"');
  const lobbySection = html.slice(lobbyStart, html.indexOf('</section>', lobbyStart));
  assert.doesNotMatch(lobbySection, /id="lobby-arona"/, 'Arona lives outside the lobby section');
  assert.match(html, /id="lobby-arona" class="lobby-arona hidden"/, 'lobby Arona exists, hidden by default');
  const arona = html.slice(html.indexOf('id="lobby-arona"'), html.indexOf('<!-- ============ CHESS ============ -->'));
  assert.match(arona, /<img class="lobby-arona-img" src="assets\/arona\.gif" alt="Arona">/,
    'gif with NO width/height attributes');
  assert.match(arona, /id="lobby-arona-bubble"/, 'tip bubble present');
  const cssArona = css.match(/\.lobby-arona \{([^}]*)\}/);
  assert.ok(cssArona, 'lobby Arona CSS exists');
  assert.match(cssArona[1], /position:\s*fixed/, 'Arona is fixed');
  // 2026-11-19 (Sensei): bottom-LEFT covered the left-aligned
  // "Undang Arona AI" button on phones — she now stacks above the
  // chat FAB on the right (FAB top edge ~144px, Arona at 152px).
  assert.match(cssArona[1], /right:\s*16px/, 'Arona bottom-RIGHT (stacked above the FAB)');
  assert.doesNotMatch(cssArona[1], /left:\s*16px/, 'no longer bottom-left');
  assert.match(cssArona[1], /bottom:\s*calc\(152px \+ env\(safe-area-inset-bottom\)\)/, 'Arona above the FAB');
  const img = css.match(/\.lobby-arona-img \{([^}]*)\}/);
  assert.ok(img, 'lobby Arona img CSS exists');
  assert.match(img[1], /width:\s*48px/, 'compact size');
  assert.match(img[1], /aspect-ratio:\s*1 \/ 1/, 'square aspect locked');
  assert.match(img[1], /object-fit:\s*contain/, 'no stretch');
  // The chat FAB rides above the bar too (it would otherwise sit on it).
  assert.match(css, /#screen-lobby \.chat-fab \{[^}]*bottom:\s*calc\(88px \+ env\(safe-area-inset-bottom\)\)/, 'FAB raised on lobby');
  assert.match(css, /#screen-lobby \.chat-panel \{[^}]*bottom:\s*calc\(88px \+ env\(safe-area-inset-bottom\)\)/, 'desktop chat panel raised on lobby');
  // showScreen toggles Arona with the lobby screen.
  const show = appJs.slice(appJs.indexOf('function showScreen(id)'), appJs.indexOf('function escapeHtml'));
  assert.match(show, /const lobbyArona = \$\('lobby-arona'\);\s*if \(lobbyArona\) lobbyArona\.classList\.toggle\('hidden', id !== 'screen-lobby'\)/);
  // Tips + hop wiring (same pattern as home).
  assert.match(appJs, /const LOBBY_ARONA_TIPS = \[/, 'lobby tips array');
  assert.match(appJs, /function tapLobbyArona\(\)/, 'tap handler exists');
  assert.match(appJs, /\$\('lobby-arona-btn'\)\.onclick = tapLobbyArona/, 'Arona button wired');
  assert.match(appJs, /lobbyAronaTipIdx = \(lobbyAronaTipIdx \+ 1\) % LOBBY_ARONA_TIPS\.length/, 'tips rotate');
});

test('leader settings: card styling + leader-only disabling kept', () => {
  assert.match(css, /\.lobby-card \.extreme-row, \.lobby-card \.ludo-color-row, \.lobby-card \.truth-rules \{[^}]*background: var\(--color-bg\)/,
    'settings rows are soft cards');
  assert.match(appJs, /\$\('lobby-mode'\)\.disabled = !isLeader/, 'UNO mode leader-only');
  assert.match(appJs, /\$\('lobby-unlimited'\)\.disabled = !isLeader/, 'UNO unlimited leader-only');
  assert.match(appJs, /b\.disabled = !isLeader/, 'Ludo mode tabs leader-only');
  assert.match(appJs, /\$\('truth-total'\)\.disabled = !isLeader/, 'Truth rules leader-only');
  assert.match(appJs, /\$\('lobby-bot-fill'\)/, 'bot fill toggle kept');
  // Per-game accents: menu icon chip + lobby header.
  for (const [game, color] of [['uno', 'red'], ['ludo', 'green'], ['chess', 'purple'], ['truth', 'blue']]) {
    assert.match(css, new RegExp(`#screen-gamemenu\\[data-game="${game}"\\] \\.gm-icon-chip \\{[^}]*var\\(--m-${color}\\)`),
      `menu chip ${game} = ${color}`);
    assert.match(css, new RegExp(`#screen-lobby\\[data-game="${game}"\\] \\.lobby-card h2 \\{[^}]*var\\(--m-${color}\\)`),
      `lobby header ${game} = ${color}`);
  }
  assert.match(appJs, /\$\('screen-lobby'\)\.dataset\.game = m\.game/, 'lobby sets data-game');
});

test('lobby theme: vars only, no gradients/glow, reduced motion, no replay animations', () => {
  assert.doesNotMatch(lobbyCss, /#[0-9a-f]{3,6}\b/i, 'no hex colors in the lobby block');
  assert.doesNotMatch(lobbyCss, /linear-gradient|radial-gradient/, 'no gradients');
  assert.doesNotMatch(lobbyCss, /backdrop-filter|blur\(/, 'no glassmorphism');
  assert.match(lobbyCss, /@media \(prefers-reduced-motion: reduce\)/, 'reduced motion respected');
  assert.match(lobbyCss, /@keyframes gmRise/, 'menu entrance keyframes');
  assert.match(lobbyCss, /#screen-gamemenu:not\(\.hidden\) \.gm-card \{[^}]*animation: gmRise/, 'menu cards stagger in');
  // The room list + player grid re-render on every snapshot — an
  // entrance animation there would replay on every Ready tap.
  assert.doesNotMatch(lobbyCss, /#lobby-players li \{[^}]*animation:/, 'no entrance on player cells');
  assert.doesNotMatch(lobbyCss, /\.room-item \{[^}]*animation:/, 'no entrance on room rows');
});
