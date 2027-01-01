/**
 * Client endpoints + Firebase web config (Fase 1, 2026-11-07).
 * The apiKey below is a PUBLIC Firebase web identifier (not a secret):
 * account data is guarded by deny-all RTDB rules + server authority,
 * never by hiding this config. Login is WAJIB (Opsi A, Sensei
 * 2026-11-19) — the login gate is the only way in.
 */
window.CUA_FIREBASE_CONFIG = {
  "apiKey": ": ",
  "authDomain": ": ",
  "databaseURL": ": ",
  "projectId": ": ",
  "storageBucket": ": ",
  "messagingSenderId": ": ",
  "appId": ": "
};
// Migration (Sensei, 2026-12-27): Fly.io org suspended (overdue invoice),
// game server now runs on Railway. Staging hostnames point at the same
// Railway server until a separate staging service exists again.
window.CUA_WS_ENDPOINT = 'wss://mabar-io-production.up.railway.app';
