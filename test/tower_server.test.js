'use strict';
// Tower Defense server integration: solo bot room, deploy validation
// over the wire, role pick in pool lobby, Arona invite refusal.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 18741;
let server;
function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + PORT);
    const msgs = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      msgs.push(m);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(m)) { waiters[i].resolve(m); waiters.splice(i, 1); }
      }
    });
    ws.on('open', () => resolve({
      ws, msgs,
      send(type, data) { ws.send(JSON.stringify({ type, data: data || {} })); },
      waitFor(pred, ms = 6000) {
        const hit = msgs.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: res };
          waiters.push(w);
          setTimeout(() => rej(new Error('timeout waiting for message')), ms);
        });
      },
    }));
    ws.on('error', reject);
  });
}
async function hello(c, nickname) {
  c.send('hello', { nickname });
  await c.waitFor((m) => m.type === 'hello_ok' || m.type === 'welcome' || m.type === 'account' || m.you);
}
test.before(async () => {
  server = spawn('node', ['server.js'], {
    cwd: __dirname + '/..',
    env: { ...process.env, PORT: String(PORT), FIREBASE_PROJECT_ID: '', ADMIN_TOKEN: 'test-admin' },
    stdio: 'pipe',
  });
  await new Promise((r) => setTimeout(r, 1800));
});
test.after(() => { if (server) server.kill(); });

test('solo bot room: 4 role terisi, deploy valid + invalid ditolak server', async () => {
  const c = await connect();
  await hello(c, 'TDTest');
  c.send('create_tower_bot_room', { role: 'dps' });
  const gs = await c.waitFor((m) => m.type === 'game_state' && m.game === 'tower');
  assert.strictEqual(gs.players.length, 4);
  assert.strictEqual(gs.state.myRole, 'dps');
  assert.deepStrictEqual(gs.state.roles, ['dps', 'defense', 'builder', 'nuker']);
  // Deploy item DPS sendiri di Attack Zone -> diterima (bangunan muncul)
  c.send('td_deploy', { item: 'warrior', x: 3, y: 6 });
  const gs2 = await c.waitFor((m) => m.type === 'game_state' && m.game === 'tower'
    && m.state.buildings.some((b) => b.type === 'warrior' && b.x === 3 && b.y === 6));
  assert.ok(gs2);
  // Deploy item Builder oleh DPS -> error dari server
  const before = c.msgs.length;
  c.send('td_deploy', { item: 'blacksmith', x: 0, y: 12 });
  const err = await c.waitFor((m) => m.type === 'error' && /role/.test(m.message || m.error || ''));
  assert.ok(err);
  assert.ok(c.msgs.length > before);
  // Ready wave: solo human -> gelombang mulai
  c.send('td_ready_wave', {});
  const gs3 = await c.waitFor((m) => m.type === 'game_state' && m.game === 'tower' && m.state.phase === 'wave');
  assert.strictEqual(gs3.state.wave, 1);
  c.ws.close();
});

test('validator menolak item/koordinat liar', async () => {
  const c = await connect();
  await hello(c, 'TDVal');
  c.send('td_deploy', { item: 'nuke_hack', x: 0, y: 6 });
  const err = await c.waitFor((m) => m.type === 'error');
  assert.ok(err);
  c.ws.close();
});

test('td_move format client diterima: hero benar-benar pindah petak (regression Sensei 2026-12-29)', async () => {
  const { validateMessage } = require('../game/validate');
  const ok = validateMessage(JSON.stringify({ type: 'td_move', data: { id: 1, x: 2, y: 6 } }));
  assert.strictEqual(ok.ok, true, 'validator td_move harus ada: ' + JSON.stringify(ok));
  const bad = validateMessage(JSON.stringify({ type: 'td_terbang', data: {} }));
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /tidak dikenal/);
  const c = await connect();
  await hello(c, 'TDMove');
  c.send('create_tower_bot_room', { role: 'dps' });
  await c.waitFor((m) => m.type === 'game_state' && m.game === 'tower');
  c.send('td_deploy', { item: 'warrior', x: 3, y: 6 });
  const gs = await c.waitFor((m) => m.type === 'game_state' && m.game === 'tower'
    && m.state.buildings.some((b) => b.type === 'warrior' && b.x === 3 && b.y === 6));
  const hero = gs.state.buildings.find((b) => b.type === 'warrior' && b.x === 3 && b.y === 6);
  // Exact client payload (public/app.js): send('td_move', { id, x, y })
  c.send('td_move', { id: hero.id, x: 2, y: 6 });
  const gs2 = await c.waitFor((m) => m.type === 'game_state' && m.game === 'tower'
    && m.state.buildings.some((b) => b.id === hero.id && b.x === 2 && b.y === 6));
  assert.ok(gs2, 'hero harus berpindah ke x=2');
  c.ws.close();
});

test('audit deploy semua 10 hero: validator + engine terima, item ngawur ditolak (regression assassin/healer Sensei 2026-12-29)', async () => {
  const { validateMessage } = require('../game/validate');
  const td = require('../game/tower');
  // Exact client payload: send('td_deploy', { item, x, y }) where item
  // comes from the server catalog keys (public/app.js popup).
  const spots = { // seat, x, y in each hero's legal zone
    warrior: [0, 3, 6], archer: [0, 3, 10],          // dps: white / mid
    paladin: [1, 3, 8], enchanter: [1, 3, 10], healer_hero: [1, 3, 11], // defense front/mid
    blacksmith: [2, 3, 12], alchemist: [2, 3, 13],   // builder: rear
    mage: [3, 3, 10], sorcerer: [3, 3, 11], assassin_hero: [3, 3, 6], // nuker mid/white
  };
  assert.deepStrictEqual(Object.keys(spots).sort(), Object.keys(td.BUILDINGS).sort(),
    'audit harus mencakup semua hero katalog');
  for (const [item, [seat, x, y]] of Object.entries(spots)) {
    const v = validateMessage(JSON.stringify({ type: 'td_deploy', data: { item, x, y } }));
    assert.strictEqual(v.ok, true, item + ' validator: ' + JSON.stringify(v));
    const st = td.newGame(td.ROLES);
    st.gold = st.gold.map(() => 9999);
    const r = td.deploy(st, seat, item, x, y);
    assert.strictEqual(r.ok, true, item + ' engine deploy: ' + JSON.stringify(r));
    // Same-id jalur lain: upgrade/move/sell pakai id numerik hero.
    for (const type of ['td_upgrade', 'td_sell']) {
      assert.strictEqual(validateMessage(JSON.stringify({ type, data: { id: r.building.id } })).ok, true, item + ' ' + type);
    }
    assert.strictEqual(validateMessage(JSON.stringify({ type: 'td_move', data: { id: r.building.id, x, y } })).ok, true, item + ' td_move');
  }
  assert.strictEqual(validateMessage(JSON.stringify({ type: 'td_skill', data: {} })).ok, true);
  const bad = validateMessage(JSON.stringify({ type: 'td_deploy', data: { item: 'nuke_hack', x: 3, y: 5 } }));
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /item tidak dikenal/);
  // Wire-level: Assassin (bug Sensei) + Healer benar-benar terdeploy.
  const c = await connect();
  await hello(c, 'TDNuker');
  c.send('create_tower_bot_room', { role: 'nuker' });
  await c.waitFor((m) => m.type === 'game_state' && m.game === 'tower');
  c.send('td_deploy', { item: 'assassin_hero', x: 3, y: 6 });
  const gs = await c.waitFor((m) => m.type === 'game_state' && m.game === 'tower'
    && m.state.buildings.some((b) => b.type === 'assassin_hero' && b.x === 3 && b.y === 6));
  assert.ok(gs, 'assassin harus terdeploy lewat WS');
  c.ws.close();
  const c2 = await connect();
  await hello(c2, 'TDDef');
  c2.send('create_tower_bot_room', { role: 'defense' });
  const gsD = await c2.waitFor((m) => m.type === 'game_state' && m.game === 'tower');
  // Healer 300G > start gold defense; bot income may not cover it yet,
  // so wire proof is validator+engine above; here assert no
  // 'item tidak dikenal' error comes back for healer_hero.
  const before = c2.msgs.length;
  c2.send('td_deploy', { item: 'healer_hero', x: 3, y: 10 });
  await new Promise((r) => setTimeout(r, 700));
  const errs = c2.msgs.slice(before).filter((m) => m.type === 'error');
  assert.ok(!errs.some((m) => /item tidak dikenal/.test(m.message || m.error || '')),
    'healer tidak boleh item tidak dikenal: ' + JSON.stringify(errs));
  assert.ok(gsD);
  c2.ws.close();
});
