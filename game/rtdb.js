'use strict';
/**
 * rtdb.js — server-side Realtime Database client (Fase 1, 2026-11-07).
 *
 * Zero dependencies: RS256 JWT signed with the service account key
 * (Node crypto), exchanged for an OAuth2 access token, then plain
 * REST calls to the RTDB URL. The client NEVER touches RTDB directly
 * (database.rules.json denies all client access); only this module,
 * running on the server with the service account, reads/writes.
 *
 * Two modes:
 *  - live: FIREBASE_SERVICE_ACCOUNT_JSON (+ FIREBASE_PROJECT_ID) set.
 *  - stub: no key — an in-memory store with the same API, clearly
 *    labelled, so tests and the rest of the build keep running.
 *    The server logs a loud warning in stub mode; stub data dies
 *    with the process (like rooms already do).
 *
 * Per-uid mutex: runLocked(uid, fn) serialises all account writes
 * for one user, so multi-path updates can never interleave and
 * produce a half-applied purchase or reward.
 */
const crypto = require('crypto');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const RTDB_SCOPE = 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email';
const FORBIDDEN_PATH = /[.#$\[\]]/;

function b64url(obj) {
  const s = typeof obj === 'string' ? obj : JSON.stringify(obj);
  return Buffer.from(s, 'utf8').toString('base64url');
}

function validatePath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 768) {
    throw new Error('path RTDB tidak valid');
  }
  const clean = path.replace(/^\/+|\/+$/g, '');
  if (!clean || clean.includes('//') || FORBIDDEN_PATH.test(clean)) {
    throw new Error('path RTDB tidak valid');
  }
  return clean;
}

function parseServiceAccount(raw) {
  if (!raw) return null;
  let json = raw;
  // Fly secret is stored base64 to survive newlines; accept raw JSON too.
  if (!raw.trim().startsWith('{')) {
    json = Buffer.from(raw.trim(), 'base64').toString('utf8');
  }
  const sa = JSON.parse(json);
  if (!sa.client_email || !sa.private_key || !sa.project_id) {
    throw new Error('service account tidak lengkap');
  }
  return sa;
}

function createRtdb(opts) {
  const o = opts || {};
  const fetchImpl = o.fetchImpl || fetch;
  const databaseUrl = (o.databaseUrl || '').replace(/\/+$/, '');
  let serviceAccount = null;
  if (o.serviceAccountJson) serviceAccount = parseServiceAccount(o.serviceAccountJson);
  const projectId = (serviceAccount && serviceAccount.project_id)
    || o.projectId || null;
  const mode = serviceAccount && projectId && databaseUrl ? 'live' : 'stub';

  // --- stub store (in-memory, same API as live) ---
  const stubStore = new Map();
  function stubGet(path) {
    const v = stubStore.get(path);
    return v === undefined ? null : JSON.parse(JSON.stringify(v));
  }
  function stubSet(path, value) {
    if (value === null) stubStore.delete(path);
    else stubStore.set(path, JSON.parse(JSON.stringify(value)));
  }
  function stubPatch(path, updates) {
    // Live RTDB PATCH merges into the object at `path`; the stub must
    // do the same (a flat child-key write would leave read(path)
    // showing the stale object). Multi-path keys (a/b) set deep.
    const current = stubGet(path);
    const base = (current && typeof current === 'object' && !Array.isArray(current))
      ? { ...current } : {};
    for (const [key, value] of Object.entries(updates || {})) {
      const parts = String(key).split('/').filter(Boolean);
      let node = base;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!node[parts[i]] || typeof node[parts[i]] !== 'object') node[parts[i]] = {};
        node = node[parts[i]];
      }
      if (value === null) delete node[parts[parts.length - 1]];
      else node[parts[parts.length - 1]] = JSON.parse(JSON.stringify(value));
    }
    stubStore.set(path, base);
  }

  // --- live auth: RS256 JWT -> OAuth2 access token (cached) ---
  let tokenCache = null; // { token, expiresAt }
  function signJwt() {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'RS256', typ: 'JWT' };
    const claims = {
      iss: serviceAccount.client_email,
      scope: RTDB_SCOPE,
      aud: TOKEN_URL,
      iat: now,
      exp: now + 3600,
    };
    const body = `${b64url(header)}.${b64url(claims)}`;
    const sig = crypto.sign('RSA-SHA256', Buffer.from(body), serviceAccount.private_key);
    return `${body}.${sig.toString('base64url')}`;
  }

  async function getAccessToken() {
    if (tokenCache && tokenCache.expiresAt > Date.now() + 60000) return tokenCache.token;
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: signJwt(),
      }),
    });
    if (!res.ok) throw new Error('gagal menukar token RTDB');
    const data = await res.json();
    if (!data.access_token) throw new Error('token RTDB kosong');
    tokenCache = {
      token: data.access_token,
      expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    };
    return tokenCache.token;
  }

  async function rest(method, path, value) {
    const clean = validatePath(path);
    const token = await getAccessToken();
    const res = await fetchImpl(`${databaseUrl}/${clean}.json`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: value === undefined ? undefined : JSON.stringify(value),
    });
    if (!res.ok) throw new Error(`RTDB ${method} gagal (${res.status})`);
    return res.json();
  }

  async function read(path) {
    if (mode === 'stub') return stubGet(validatePath(path));
    return rest('GET', path);
  }
  async function write(path, value) {
    if (mode === 'stub') { stubSet(validatePath(path), value); return; }
    await rest('PUT', path, value);
  }
  async function patch(path, updates) {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      throw new Error('patch RTDB butuh objek');
    }
    if (mode === 'stub') { stubPatch(validatePath(path), updates); return; }
    await rest('PATCH', path, updates);
  }
  async function remove(path) {
    if (mode === 'stub') { stubSet(validatePath(path), null); return; }
    await rest('DELETE', path);
  }

  // --- per-uid mutex (promise chain per uid; a rejection never jams it) ---
  const locks = new Map();
  function runLocked(uid, fn) {
    if (typeof uid !== 'string' || !uid) throw new Error('uid tidak valid');
    if (typeof fn !== 'function') throw new Error('runLocked butuh fungsi');
    const prev = locks.get(uid) || Promise.resolve();
    const next = prev.then(fn, fn);
    locks.set(uid, next);
    const cleanup = () => { if (locks.get(uid) === next) locks.delete(uid); };
    next.then(cleanup, cleanup);
    return next;
  }

  return { mode, projectId, read, write, patch, remove, runLocked };
}

function createRtdbFromEnv(env, opts) {
  const e = env || process.env;
  return createRtdb({
    serviceAccountJson: e.FIREBASE_SERVICE_ACCOUNT_JSON || null,
    projectId: e.FIREBASE_PROJECT_ID || null,
    databaseUrl: e.FIREBASE_DATABASE_URL
      || (e.FIREBASE_PROJECT_ID ? `https://${e.FIREBASE_PROJECT_ID}.firebaseio.com` : ''),
    ...(opts || {}),
  });
}

module.exports = { createRtdb, createRtdbFromEnv };
