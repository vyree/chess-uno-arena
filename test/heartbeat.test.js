'use strict';
/**
 * Bug 1 fix B tests: the server's protocol heartbeat must terminate a
 * socket that never answers pings (a silently dead mobile connection),
 * while a healthy client that auto-pongs stays connected indefinitely.
 * The dead client is a raw TCP socket that completes the WS handshake
 * by hand and then never speaks again.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');

const PORT = 3218;
// BUG #8 (2026-11-07): a unique run id — the health check only
// accepts a /healthz that echoes it, so a stale server from an
// earlier run (or another agent's run on the same port) can never
// poison this run.
const RUN_ID = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
let server = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), TEST_RUN_ID: RUN_ID, WS_HEARTBEAT_MS: '1000' },
    stdio: 'ignore',
  });
  const start = Date.now();
  for (;;) {
    try {
            // BUG #8 (2026-11-07): the fetch MUST time out (a wedged server
      // used to hang the suite for ~11 min) and the body must echo
      // this run's id (a stale server on the port answers too).
const r = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(1500) });
      if (r.ok && (await r.text()).trim() === `ok ${RUN_ID}`) break;
    } catch { /* not up yet */ }
    if (Date.now() - start > 8000) throw new Error(`server tidak mau naik di port ${PORT} (mungkin dipakai server lain)`);
    await sleep(100);
  }
});

after(() => { if (server) server.kill('SIGKILL'); });

test('heartbeat server: klien sehat (auto-pong) TIDAK diputus', { timeout: 15000 }, async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const msgs = [];
  ws.on('message', (raw) => msgs.push(JSON.parse(raw.toString())));
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  ws.send(JSON.stringify({ type: 'hello', data: { nickname: 'Sehat' } }));
  await sleep(3500); // > 3 heartbeat sweeps
  assert.strictEqual(ws.readyState, 1, 'klien sehat harus tetap terhubung');
  ws.send(JSON.stringify({ type: 'list_rooms', data: {} }));
  await sleep(400);
  assert.ok(msgs.some((m) => m.type === 'room_list'), 'server harus tetap melayani klien sehat');
  ws.close();
});

test('heartbeat server: soket mati diam-diam diterminasi server', { timeout: 15000 }, async () => {
  const closedAt = await new Promise((resolve, reject) => {
    const sock = net.connect(PORT, '127.0.0.1');
    const guard = setTimeout(() => { sock.destroy(); reject(new Error('server tidak menerminasi soket mati dalam 8 detik')); }, 8000);
    let handshaken = false;
    let buf = Buffer.alloc(0);
    sock.on('connect', () => {
      sock.write(
        'GET / HTTP/1.1\r\n'
        + `Host: 127.0.0.1:${PORT}\r\n`
        + 'Upgrade: websocket\r\nConnection: Upgrade\r\n'
        + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
        + 'Sec-WebSocket-Version: 13\r\n\r\n',
      );
    });
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!handshaken && buf.includes('\r\n\r\n')) handshaken = true;
      // after the handshake: stay perfectly silent — never pong
    });
    sock.on('close', () => { clearTimeout(guard); resolve(Date.now()); });
    sock.on('error', () => { /* reset by terminate is fine */ });
  });
  assert.ok(closedAt > 0, 'soket mati harus ditutup server');
});
