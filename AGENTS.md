# AGENTS.md — The AI Guardrails

> This file MUST be read by the AI before writing a single line of code.
> The rules here are binding. If they conflict with chat instructions,
> this file wins unless the user explicitly overrides it.

## 0. Cache-busting (Sensei 2026-11-05 — WAJIB)

- Semua script/style lokal di `public/index.html` memakai `?v=N`
  (saat ini `?v=15`: style.css, theme.css, firebase-config.js, app.js,
  ui-shell.js) — ?v=15 = ?v=14 + logging game Fase 1 (ring buffer +
  endpoint /debug/logs + client_log).
- **Bump +1 tiap deploy yang menyentuh klien.** Tanpa ini, Android
  Chrome (bfcache + HTTP cache) menempelkan app.js lama meski hard
  restart — game tidak bisa start padahal file live sudah baru
  (kejadian 5 Nov 2026: fir-pro macet, ayo-nge jalan, padahal file
  identik).
- Jangan pakai hash commit sebagai versi (chicken-and-egg: commit baru
  = hash baru). Pakai counter sederhana.
- **Pelajaran 5 Nov 2026 (?v=7):** `?v=N` melindungi script/style, TAPI
  `index.html` sendiri bisa nempel di cache profil browser — dua cek
  browser (termasuk hard refresh Ctrl+Shift+R 2x) tetap menampilkan
  label lama padahal file live sudah baru (curl membuktikan).
  Verifikasi deploy yang menyentuh `index.html`: (1) curl file mentah
  dan grep, (2) buka URL dengan parameter anti-cache (`?cb=<tanggal>`)
  supaya browser terpaksa ambil file baru. Jangan percaya cek browser
  biasa untuk perubahan HTML.

## 0b. Staging (Sensei 2026-11-05 — WAJIB dipakai sebelum produksi)

- **Staging server:** Fly app `ayo-nge-staging` (https://ayo-nge-staging.fly.dev),
  config `fly.staging.toml` (shared-cpu-1x, 256MB, sin — sama seperti produksi).
- **Staging client:** Firebase preview channel `staging` —
  https://fir-pro2-d77c3--staging-v09ex0b2.web.app (kedaluwarsa 7 hari,
  diperpanjang tiap deploy ulang channel).
- **Routing WS otomatis:** `public/firebase-config.js` — hostname mengandung
  "staging" -> `wss://ayo-nge-staging.fly.dev`, sisanya -> produksi.
  Manual override: `?server=staging`.
- **Alur deploy:** `scripts/deploy-staging.sh` (tes di staging) ->
  `scripts/deploy-production.sh` (hanya atas perintah eksplisit Sensei,
  ada konfirmasi YES). Deploy produksi me-restart server live (room hilang).
- **Registry terpisah:** staging pakai `registry.fly.io/ayo-nge-staging:latest`
  (deploy token staging TIDAK bisa push ke repo `ayo-nge` — "app repository
  not found" bila salah tag). Produksi pakai `registry.fly.io/ayo-nge:latest`.
- **Verifikasi live staging:** Node `ws` dari sandbox TIDAK bisa menembus
  proksi TLS (EPROTO) — verifikasi WSS live pakai browser task, bukan
  script Node. Test suite lokal tetap pakai server lokal (ws://127.0.0.1).

## 1. General Principles

- Don't guess: if a requirement is ambiguous, ASK first or write down
  your assumptions explicitly in `TASK_INSTRUCTION.md` before proceeding.
- Small changes > big changes. One PR/phase = one goal.
- Don't refactor files unrelated to the current task.
- Comment and commit language: follow the existing repo (default: English).

## 2. Packages & Dependencies

- **FORBIDDEN** to install new packages without user approval.
- If a new package is needed: explain why, compare 2 alternatives,
  wait for the user to choose.
- Don't upgrade major versions of dependencies unless asked.
- Always pin versions in `package.json` / `requirements.txt` / equivalent.

## 3. TypeScript (adapt if not using TS)

- **FORBIDDEN** to use the `any` type. Use `unknown` + type guards,
  or define proper types.
- Enable `strict: true` in `tsconfig.json`.
- No `// @ts-ignore`. If stuck, use `@ts-expect-error` with a clear
  comment explaining why.
- All public functions must have typed parameters and return types.

## 4. Code Style

- Follow the repo's existing linter/formatter (ESLint, Prettier, Ruff, etc).
- If none exists, propose setting one up before writing code.
- Functions max ~50 lines. Longer than that = split into smaller functions.
- Descriptive variable/function names, no cryptic abbreviations.
- No dead code (commented-out code) and no leftover debugging
  `console.log` in the final result.

## 5. Action Boundaries

- **FORBIDDEN**: deleting files / database migrations without explicit confirmation.
- **FORBIDDEN**: writing credentials, tokens, or API keys in code.
- **FORBIDDEN**: changing CI/CD, Dockerfile, or infra unless asked.
- Read `SECURITY.md` before touching auth, payments, or user data.
- Read `ARCHITECTURE.md` before creating new files/folders.

## 7. Project Adaptations (Chess + UNO Arena, 2026-10-05)

Template ini dipakai untuk proyek game multiplayer kecil. Adaptasi yang disetujui misi (via Arona/Sensei):
- **Plain JS, bukan TS**: §3 diadaptasi (tanpa build step agar mudah dijalankan Sensei).
- **`ws` diizinkan**: misi menyebut eksplisit "pakai `ws`, ringan" = user approval (override §2).
- **Tanpa ESLint**: diganti `node --check` untuk semua file JS (zero-config).
- **Komentar kode English; teks UI Bahasa Indonesia** (misi).
- **Tanpa Zod/Yup**: validasi terpusat di `game/validate.js` + engine (lihat SECURITY.md §2).
- Fungsi tetap diusahakan ≤ ~50 baris; engine catur pengecualian seperlunya (kompleksitas aturan) dengan sub-fungsi kecil.

## 6. How to Work per Task

1. Read `TASK_INSTRUCTION.md` for the phase being worked on.
2. Work ONLY on that phase's checklist items.
3. When done: run lint + tests (see `TESTING.md`).
4. Report: files changed, tests run, and what's still unfinished.
5. Don't move to the next phase without user confirmation.
