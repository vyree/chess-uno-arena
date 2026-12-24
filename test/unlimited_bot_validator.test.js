'use strict';
// 2026-11-21 (Sensei): bot room UNO tidak pernah unlimited — validator
// create_bot_room membuang field `unlimited` sehingga game selalu
// berakhir di kemenangan pertama walau centangnya nyala. Tes ini
// mengunci perilaku benarnya: validator meneruskan unlimited, dan
// bot room yang dibuat dengan unlimited:true benar-benar unlimited.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const { validateMessage } = require('../game/validate.js');

const PORT = 3263;
const RUN_ID = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const WSURL = `ws://127.0.0.1:${PORT}`;
let server = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('validator create_bot_room meneruskan unlimited:true', () => {
  const v = validateMessage(JSON.stringify({
    type: 'create_bot_room', data: { size: 4, mode: 'normal', unlimited: true },
  }));
  assert.equal(v.ok, true);
  assert.equal(v.data.unlimited, true);
  assert.equal(v.data.size, 4);
  assert.equal(v.data.mode, 'normal');
});

test('validator create_bot_room: unlimited false / tidak dikirim = false', () => {
  const a = validateMessage(JSON.stringify({
    type: 'create_bot_room', data: { size: 2, mode: 'hard', unlimited: false },
  }));
  assert.equal(a.ok, true);
  assert.equal(a.data.unlimited, false);
  const b = validateMessage(JSON.stringify({
    type: 'create_bot_room', data: { size: 2, mode: 'hard' },
  }));
  assert.equal(b.ok, true);
  assert.equal(b.data.unlimited, false);
});

test('validator create_bot_room tetap menolak ukuran meja ilegal', () => {
  const v = validateMessage(JSON.stringify({
    type: 'create_bot_room', data: { size: 3, mode: 'normal', unlimited: true },
  }));
  assert.equal(v.ok, false);
});

// ---- live WS: bot room benar-benar unlimited ----
class Client {
  constructor(nick) {
    this.nick = nick;
    this.msgs = [];
    this.playerId = null;
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(WSURL);
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
      this.ws.on('message', (raw) => {
        let m;
        try { m = JSON.parse(raw.toString()); } catch { return; }
        if (m.type === 'welcome') this.playerId = m.playerId;
        this.msgs.push(m);
      });
    });
  }
  send(type, data) { this.ws.send(JSON.stringify({ type, data: data || {} })); }
  close() { try { this.ws.terminate(); } catch { /* noop */ } }
  async waitFor(pred, timeoutMs, label) {
    const start = Date.now();
    let idx = 0;
    for (;;) {
      while (idx < this.msgs.length) {
        const m = this.msgs[idx++];
        if (pred(m)) return m;
      }
      if (Date.now() - start > timeoutMs) throw new Error(`timeout: ${label} [${this.nick}]`);
      await sleep(25);
    }
  }
}

before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT), TEST_RUN_ID: RUN_ID,
      COUNTDOWN_MS: '300',
      UNO_BOT_THINK_MS: '50',
    },
    stdio: 'ignore',
  });
  const start = Date.now();
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) break;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error(`server tidak mau naik di port ${PORT}`);
    await sleep(100);
  }
});

after(() => { if (server) server.kill(); });

test('live: bot room unlimited:true → game_state pertama unlimited=true', async () => {
  const me = new Client('SoloU');
  await me.connect();
  me.send('hello', { nickname: 'SoloU' });
  await me.waitFor((m) => m.type === 'welcome', 4000, 'welcome');
  me.send('create_bot_room', { size: 4, mode: 'normal', unlimited: true });
  const gs = await me.waitFor((m) => m.type === 'game_state', 4000, 'game_state pertama');
  assert.equal(gs.state.unlimited, true);
  assert.equal(gs.players.length, 4);
  me.close();
});

test('live: bot room unlimited:false → game_state pertama unlimited=false', async () => {
  const me = new Client('SoloN');
  await me.connect();
  me.send('hello', { nickname: 'SoloN' });
  await me.waitFor((m) => m.type === 'welcome', 4000, 'welcome');
  me.send('create_bot_room', { size: 2, mode: 'normal', unlimited: false });
  const gs = await me.waitFor((m) => m.type === 'game_state', 4000, 'game_state pertama');
  assert.equal(gs.state.unlimited, false);
  me.close();
});
