'use strict';
// Fase 1: server-side RTDB client — JWT signing, token cache, REST
// calls, path validation, per-uid mutex, and stub mode.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createRtdb } = require('../game/rtdb.js');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const SA = {
  client_email: 'mabar-server@test.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  project_id: 'test-project',
};
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });

// Mock fetch: token endpoint + an in-memory RTDB. Records every call.
function mockFetch() {
  const calls = [];
  const store = new Map();
  let tokenCalls = 0;
  const fn = async (url, opts) => {
    calls.push({ url, method: (opts && opts.method) || 'GET' });
    if (url === TOKEN_URL) {
      tokenCalls++;
      return { ok: true, json: async () => ({ access_token: 'tok-1', expires_in: 3600 }) };
    }
    const m = /^https:\/\/test-project\.firebaseio\.com\/(.+)\.json$/.exec(url);
    assert.ok(m, `unexpected RTDB url: ${url}`);
    const path = m[1];
    const method = (opts && opts.method) || 'GET';
    const body = opts && opts.body ? JSON.parse(opts.body) : undefined;
    if (method === 'GET') return { ok: true, json: async () => (store.has(path) ? store.get(path) : null) };
    if (method === 'PUT') { store.set(path, body); return { ok: true, json: async () => body }; }
    if (method === 'PATCH') {
      for (const [k, v] of Object.entries(body)) store.set(`${path}/${k}`, v);
      return { ok: true, json: async () => body };
    }
    if (method === 'DELETE') { store.delete(path); return { ok: true, json: async () => null }; }
    throw new Error(`unexpected method ${method}`);
  };
  fn.calls = calls;
  fn.tokenCalls = () => tokenCalls;
  fn.store = store;
  return fn;
}

function liveRtdb(fetchImpl) {
  return createRtdb({
    serviceAccountJson: JSON.stringify(SA),
    projectId: 'test-project',
    databaseUrl: 'https://test-project.firebaseio.com',
    fetchImpl,
  });
}

test('live mode: JWT RS256 ditandatangani dengan benar + token di-cache', async () => {
  const fetchImpl = mockFetch();
  let jwt = null;
  const orig = fetchImpl;
  const spy = async (url, opts) => {
    if (url === TOKEN_URL) jwt = new URLSearchParams(opts.body).get('assertion');
    return orig(url, opts);
  };
  const db = liveRtdb(spy);
  assert.equal(db.mode, 'live');
  await db.read('users/u1');
  await db.read('users/u1');
  assert.equal(fetchImpl.tokenCalls(), 1); // second read reuses the token
  assert.ok(jwt, 'JWT terkirim ke token endpoint');
  const parts = jwt.split('.');
  assert.equal(parts.length, 3);
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  assert.equal(header.alg, 'RS256');
  assert.equal(claims.iss, SA.client_email);
  assert.equal(claims.aud, TOKEN_URL);
  assert.ok(claims.exp > claims.iat);
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`),
    crypto.createPublicKey(pubPem), Buffer.from(parts[2], 'base64url'));
  assert.ok(ok, 'tanda tangan JWT valid');
});

test('live mode: read/write/patch/remove memanggil REST yang benar', async () => {
  const fetchImpl = mockFetch();
  const db = liveRtdb(fetchImpl);
  await db.write('users/u1', { coins: 5 });
  assert.deepEqual(await db.read('users/u1'), { coins: 5 });
  await db.patch('users/u1', { coins: 9 });
  assert.equal(fetchImpl.store.get('users/u1/coins'), 9);
  await db.remove('users/u1');
  assert.equal(fetchImpl.store.has('users/u1'), false);
  const methods = fetchImpl.calls.filter((c) => c.url.includes('firebaseio')).map((c) => c.method);
  assert.deepEqual(methods, ['PUT', 'GET', 'PATCH', 'DELETE']);
});

test('path berbahaya ditolak sebelum request keluar', async () => {
  const db = liveRtdb(mockFetch());
  for (const bad of ['', 'users/a.b', 'users/a#b', 'users/a$b', 'users/a[0]', 'users//u1', 'a'.repeat(769)]) {
    await assert.rejects(() => db.read(bad), /path RTDB tidak valid/);
  }
});

test('runLocked menyerikan operasi per uid + gagal tidak macet', async () => {
  const db = createRtdb({});
  const order = [];
  const slow = (id, ms) => db.runLocked('u1', async () => {
    await new Promise((r) => setTimeout(r, ms));
    order.push(id);
  });
  await Promise.all([slow('a', 30), slow('b', 1), slow('c', 1)]);
  assert.deepEqual(order, ['a', 'b', 'c']);
  // A rejecting job must not jam later jobs for the same uid.
  await assert.rejects(() => db.runLocked('u1', async () => { throw new Error('boom'); }));
  await db.runLocked('u1', async () => { order.push('d'); });
  assert.deepEqual(order, ['a', 'b', 'c', 'd']);
  assert.throws(() => db.runLocked('', async () => {}), /uid tidak valid/);
});

test('stub mode: tanpa key, store in-memory dengan API yang sama', async () => {
  const db = createRtdb({});
  assert.equal(db.mode, 'stub');
  assert.equal(await db.read('users/u1'), null);
  await db.write('users/u1', { coins: 3 });
  const back = await db.read('users/u1');
  assert.equal(back.coins, 3);
  back.coins = 99; // mutating the returned copy must not corrupt the store
  assert.equal((await db.read('users/u1')).coins, 3);
  await db.patch('users/u1', { coins: 7 });
  assert.equal((await db.read('users/u1')).coins, 7);
  await db.remove('users/u1');
  assert.equal(await db.read('users/u1'), null);
});

test('service account base64 diterima (format Fly secret)', async () => {
  const b64 = Buffer.from(JSON.stringify(SA), 'utf8').toString('base64');
  const db = createRtdb({
    serviceAccountJson: b64,
    projectId: 'test-project',
    databaseUrl: 'https://test-project.firebaseio.com',
    fetchImpl: mockFetch(),
  });
  assert.equal(db.mode, 'live');
  assert.equal(db.projectId, 'test-project');
});
