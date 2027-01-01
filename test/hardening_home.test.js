'use strict';
const test=require('node:test'); const assert=require('node:assert/strict'); const fs=require('node:fs'); const path=require('node:path');
const R=path.join(__dirname,'..'); const read=f=>fs.readFileSync(path.join(R,f),'utf8');
const html=read('public/index.html'), app=read('public/app.js'), theme=read('public/theme.css');
test('hardening: modal dialog + toast live + zoom allowed',()=>{
  assert.match(html,/id="modal"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(html,/id="toast"[^>]*aria-live="polite"/);
  assert.doesNotMatch(html,/user-scalable=no/);
});
test('hardening: guild header/cards + inbox svg',()=>{
  assert.match(theme,/Guild notice-board/); assert.match(theme,/\.gicon \{[^}]*border-radius: 50%/);
  assert.match(html,/id="hdr-inbox"[^>]*aria-label="Kotak Masuk"><svg/);
  assert.match(html,/app\.js\?v=163/);
});
test('hardening: room name escaped, chat capped, shop retry',()=>{
  assert.match(app,/escapeHtml\(r\.name\)/);
  assert.match(app,/box\.children\.length > 100/);
  assert.match(app,/COSMETICS\.done = !!\(a && f && c\)/);
});
const ludo=require('../game/ludo.js'); const td=require('../game/tower.js'); const server=read('server.js');
test('hardening server: AI seat, nickname akun, penonton, debug fail-closed',()=>{
  assert.match(server,/if \(p\.isAI\) \{\s+const cur = ws\._playerId/);
  assert.match(server,/p\.account\.profile\.nickname \? p\.account\.profile\.nickname : data\.nickname/);
  assert.match(server,/Penonton tidak bisa ambil alih leader/);
  assert.match(server,/!DEBUG_KEY \|\| url\.searchParams\.get\('key'\) !== DEBUG_KEY/);
});
test('hardening engine: ludo turn kursi aktif pertama, TD skill hanya wave',()=>{
  assert.equal(ludo.newGame(['green','blue']).turn,1);
  const st=td.newGame(['dps']); assert.equal(st.phase,'build');
  assert.equal(td.useSkill(st,0).ok,false);
});
test('mobile: badge event muat penuh, overlay Arona tidak menutupi card',()=>{
  assert.match(html,/🪙 Coin x2 · s\/d 10 Jan/);
  assert.match(html,/🪙 Coin x4 · s\/d 10 Jan/);
  assert.doesNotMatch(html,/EVENT Coin x[24]/);
  assert.doesNotMatch(theme,/#screen-landing \.gc-event \{[^}]*text-overflow: ellipsis/);
  assert.match(theme,/@media \(max-width: 1023px\) \{[^}]*\.home-arona-bubble \{ display: none !important; \}/s);
  assert.match(theme,/\.home-arona-img \{ width: 44px; height: 44px; \}/);
  assert.match(theme,/\.shop-fab \{ width: 80px; height: 44px;/);
});
test('nav: icon message bottom nav dihapus, inbox header tetap',()=>{
  assert.doesNotMatch(html,/hdr-inbox-desk/);
  assert.doesNotMatch(html,/tab-inbox/);
  assert.match(html,/id="hdr-inbox"[^>]*aria-label="Kotak Masuk"/);
  const nav=html.match(/<nav id="tabbar">[\s\S]*?<\/nav>/)[0];
  assert.doesNotMatch(nav,/Kotak Masuk/);
  assert.match(nav,/data-tab="home"/); assert.match(nav,/data-tab="profile"/); assert.match(nav,/data-tab="settings"/);
});
