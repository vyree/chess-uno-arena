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
// Staging (Sensei, 2026-11-05): any hostname containing "staging"
// (Firebase preview channel fir-pro2-d77c3--staging-*.web.app, or
// ayo-nge-staging.fly.dev) talks to the STAGING server, never production.
// Production hostnames keep the production endpoint.
window.CUA_WS_ENDPOINT = /staging/.test(location.hostname)
  ? 'wss://ayo-nge-staging.fly.dev'
  : 'wss://ayo-nge.fly.dev'; // game server on Fly.io (PRIMARY since 2026-10-22; app renamed chess-uno-arena -> ayo-nge, 2026-10-22)
