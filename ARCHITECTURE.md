# ARCHITECTURE.md — Arsitektur MABAR.io

> Dokumen arsitektur game MABAR.io — ditulis ulang 2026-11-05 (versi lama
> kedaluwarsa: masih menyebut Railway sebagai server utama dan Firebase
> Auth/Realtime DB yang sudah diparkir Sensei 2026-10-21).
> Bahasa: Indonesia (keputusan Sensei untuk laporan teknis).

## 1. Ringkasan

MABAR.io adalah game multiplayer berbasis **WebSocket** dengan login
Google wajib (Opsi A, Sensei 2026-11-19). Semua state game hidup
**in-memory** di server; restart server = semua room hilang (diketahui
dan diterima Sensei). Profil akun hidup di Firebase RTDB (server-side).

```
                    ┌──────────────────────────────┐
                    │  PEMAIN (browser / HP)       │
                    │  nickname lokal saja         │
                    └──────────────┬───────────────┘
                                   │ HTTPS (file statis)
                    ┌──────────────▼───────────────┐
                    │  FIREBASE HOSTING            │
                    │  fir-pro2-d77c3.web.app      │  ◄── PRODUKSI
                    │  + preview channel staging   │  ◄── STAGING
                    └──────────────┬───────────────┘
                                   │ WebSocket (wss://)
              ┌────────────────────┴────────────────────┐
              ▼                                         ▼
   ┌──────────────────────┐              ┌──────────────────────┐
   │  FLY.IO PRODUKSI     │              │  FLY.IO STAGING      │
   │  ayo-nge.fly.dev     │              │  ayo-nge-staging     │
   │  1 shared vCPU       │              │  .fly.dev            │
   │  256 MB RAM, sin     │              │  (spesifikasi sama)  │
   └──────────────────────┘              └──────────────────────┘
              ▲
              │ standby (manual, ?server=railway)
   ┌──────────────────────┐
   │  RAILWAY             │
   │  chess-uno-arena-    │
   │  production.up.      │
   │  railway.app         │
   └──────────────────────┘
```

**Prinsip arsitektur:**
- **Server otoritatif.** Semua aturan game divalidasi di server
  (`game/validate.js` + engine). Klien hanya merender dan mengirim
  intent. Klien tidak boleh dipercaya.
- **Klien dan server pasangan cocok.** Klien baru + server lama =
  fitur rusak (contoh: `ludo_reclaim` ditolak validator server lama).
  Deploy keduanya berbarengan.
- **Tanpa build step.** Vanilla JS, plain HTML/CSS. `node --check`
  sebagai pengganti linter.

## 2. Daftar Server — Apa Saja & Fungsinya

### 2.1 Firebase Hosting — penyaji file klien (statis saja)

| | Produksi | Staging |
|---|---|---|
| URL | https://fir-pro2-d77c3.web.app | https://fir-pro2-d77c3--staging-v09ex0b2.web.app |
| Isi | `public/` (index.html, app.js, ui-shell.js, style.css, theme.css, firebase-config.js, assets) | sama, dari commit yang sama |
| Cache header | `Cache-Control: no-cache` untuk html/js/css | sama |
| Kedaluwarsa | permanen | **7 hari** (12 Nov 2026) — diperpanjang tiap deploy ulang channel |
| Deploy | `firebase deploy --only hosting` | `firebase hosting:channel:deploy staging` |

Firebase **tidak menjalankan logika game**. Ia hanya menyajikan file
klien. Semua aksi game (start, roll, move, chat) pergi lewat WebSocket
ke Fly.io — bukan ke Firebase.

### 2.2 Fly.io PRODUKSI — server game live (`ayo-nge`)

| Item | Nilai |
|---|---|
| URL | https://ayo-nge.fly.dev (HTTPS) / wss://ayo-nge.fly.dev (WebSocket) |
| App | `ayo-nge` (config `fly.toml`) |
| Mesin | 1 shared vCPU, 256 MB RAM, region `sin`, `min_machines_running = 1` |
| Runtime | Node.js 24 (image Docker, `node:24-bookworm-slim`) |
| Port | 8080 (`PORT` env) |
| Health | `GET /healthz` → `200 ok` |
| Registry image | `registry.fly.io/ayo-nge:latest` |

**Dua peran dalam satu proses Node.js:**
1. **HTTP static server** — menyajikan file `public/` yang sama seperti
   Firebase (fallback bila pemain buka `ayo-nge.fly.dev` langsung).
   Tanpa header `Cache-Control` eksplisit.
2. **WebSocket server** (`ws`, max payload 64 KB) — seluruh logika game.

**Konsekuensi penting:** deploy = restart mesin = **semua room yang
sedang berjalan hilang**. Ini by design (state in-memory), bukan bug.

### 2.3 Fly.io STAGING — server uji (`ayo-nge-staging`)

| Item | Nilai |
|---|---|
| URL | https://ayo-nge-staging.fly.dev / wss://ayo-nge-staging.fly.dev |
| App | `ayo-nge-staging` (config `fly.staging.toml`) |
| Spesifikasi | identik produksi (shared-cpu-1x, 256 MB, sin) |
| Registry image | `registry.fly.io/ayo-nge-staging:latest` (repo TERPISAH — deploy token staging tidak bisa push ke repo `ayo-nge`) |
| Biaya | ± $2/bulan (mesin kecil) |

**Aturan:** semua perubahan dites di staging dulu, baru ke produksi
(`scripts/deploy-staging.sh` → `scripts/deploy-production.sh`).
Staging dibuat 2026-11-05 atas perintah Sensei setelah bug AFK sempat
live 5 jam di produksi.

### 2.4 Railway — standby (tidak aktif)

- URL: `chess-uno-arena-production.up.railway.app`
- Dulu server utama (s.d. 2026-10-22), kini **standby manual** saja.
- Dipilih klien via query `?server=railway`. Tidak di-deploy rutin.
- Redeploy ke Railway **diparkir permanen** (keputusan Sensei 27 Okt).

### 2.5 Yang TIDAK ada (sengaja)

| Komponen | Status |
|---|---|
| Database (Firestore / Realtime DB / Postgres) | **Tidak ada.** State game in-memory; profil/nickname di localStorage pemain. Rencana migrasi Firestore **dibatalkan permanen** 27 Okt. |
| Login / Auth (Firebase Auth, Google) | **WAJIB (Opsi A)** sejak 2026-11-19: hard gate di hello — hello tanpa token ditolak, socket tidak ditutup. `game/auth.js` verifikasi RS256 aktif bila `FIREBASE_PROJECT_ID` terisi (staging + produksi selalu). Tanpa env (dev/tes) server mode tamu saja. |
| Backend LLM / chat AI | **Dibatalkan permanen** 27 Okt (Jalur B). |
| CI/CD otomatis | **Tidak ada.** Deploy manual via skrip (buildah + flyctl + firebase). |

## 3. Arsitektur Klien (`public/`)

| File | Peran |
|---|---|
| `index.html` | Satu halaman: menu utama + semua screen game. Semua script/style pakai cache-busting `?v=N` (saat ini `?v=3`). |
| `app.js` | Seluruh logika klien: koneksi WS, routing pesan, render semua game, modal, chat, stiker. |
| `ui-shell.js` | Shell UI bersama: panel chat (FAB + sheet mobile / panel floating desktop), wiring chat per game. |
| `style.css` + `theme.css` | Gaya Minimalista (kertas `#faf7f2`, tinta `#2b2b33`, font Nunito). |
| `firebase-config.js` | Satu-satunya config: endpoint WebSocket. Routing otomatis (lihat §3.1). |
| `assets/` | Aset statis: board Ludo (`board-full.svg`), stiker naga (24 WebP), dll. |

### 3.1 Routing endpoint WebSocket

`firebase-config.js` memilih server berdasarkan hostname:

```js
window.CUA_WS_ENDPOINT = /staging/.test(location.hostname)
  ? 'wss://ayo-nge-staging.fly.dev'   // preview channel & ayo-nge-staging
  : 'wss://ayo-nge.fly.dev';          // produksi
```

Override manual via query (di `serverEndpoint()` pada `app.js`):

| Query | Server |
|---|---|
| `?server=staging` | staging Fly |
| `?server=fly` | produksi Fly |
| `?server=railway` | Railway standby |
| (tanpa query) | ikut `firebase-config.js` |

### 3.2 Cache-busting (pelajaran 5 Nov 2026)

Semua script/style lokal di `index.html` memakai `?v=N` (counter,
**bump +1 tiap deploy yang menyentuh klien** — jangan hash commit,
chicken-and-egg). Penyebab: Android Chrome bfcache + HTTP cache
menempelkan `app.js` lama meski hard restart — fir-pro tidak bisa start
padahal file live sudah baru. Aturan tercatat di `AGENTS.md §0`.

### 3.3 Session & nickname (lokal saja)

- Session (`cua`): `{ playerId, code, nickname }` di **localStorage**
  (bukan sessionStorage — harus selamat dari refresh).
- Nickname (`cua-nick`): lokal saja, **tidak disimpan di server**
  (keputusan Sensei 3 Nov).
- Saat konek: klien kirim `rejoin` bila ada session tersimpan, bila
  tidak kirim `hello` + nickname. Bila server jawab "Sesi tidak
  ditemukan" (room hancur saat restart), klien hapus session dan
  ambil identitas baru — self-healing.
- **localStorage tidak lintas origin**: nickname/session di
  `fir-pro2-d77c3.web.app` dan `ayo-nge.fly.dev` terpisah.

## 4. Arsitektur Server (`server.js` + `game/`)

Satu proses Node.js, satu file server (~2500 baris) + modul engine.

```
server.js
├── HTTP: /healthz + static public/ (403 bila path keluar PUBLIC)
├── WebSocket: wss (maxPayload 64 KB) + heartbeat (Bug 1 fix B, 23 Okt)
├── Router pesan: validateMessage() -> switch(type) -> handler
├── RoomManager (game/rooms.js): pool 16 room, join/leave, lobby, spectator
├── Dealer (server.js): countdown 5 dtk saat semua Ready, leader, kick
├── Timer: turn 60s, reconnect grace 60s, decision 30s,
│          takeover 18s, Ludo AFK 30s, leader takeover 30s
└── Broadcast: sendGameState(room) / sendLobby(room) / sendDecision(room)

game/
├── chess.js        engine catur (newGame, move, legal)
├── chessbot.js     AI catur "Meriam Kaca" (4 persona + quiescence)
├── uno.js          engine UNO (deck 108/139/159, stacking, Negate/Reset)
├── bot.js          bot UNO (dan bot umum)
├── ludo.js         engine Ludo (4 kursi, SAFE_SQUARES, 6-cap, weighted dice)
├── truth.js        engine Truth or Truth + bank pertanyaan
├── questions.js    bank pertanyaan Truth
├── rooms.js        RoomManager (max pemain per game, kursi, nickname dedupe)
├── validate.js     validator SEMUA pesan WS (allowlist; pesan baru WAJIB masuk sini)
├── auth.js         verifikasi token Firebase RS256 (AKTIF — login wajib Opsi A, 2026-11-19)
├── slang.js        kamus slang (filter kata)
├── textbrain.js    mesin teks (persona chat)
└── personachat.js  persona chat bot
```

### 4.1 Pesan WebSocket (ringkas)

| Kelompok | Pesan klien → server |
|---|---|
| Koneksi | `hello`, `rejoin`, `ping` |
| Room | `join_room`, `leave_room`, `leave_game`, `list_rooms`, `ready`, `leader_takeover`, `leader_takeover_response`, `leader_kick`, `set_uno_mode` |
| Catur | `chess_move`, `chess_moves_for`, `chess_new_round`, `chess_resign`, `create_chess_ai_room` |
| UNO | `uno_play`, `uno_draw`, `uno_pass`, `uno_negate`, `uno_gift`, `uno_emote`, `uno_reset`, `uno_new_round`, `create_bot_room` |
| Ludo | `ludo_roll`, `ludo_move`, `ludo_next`, `ludo_reclaim`, `ludo_emote`, `create_ludo_bot_room` |
| Truth | `truth_ask`, `truth_answer`, `truth_pass`, `truth_next`, `truth_react`, `truth_ask_question`, `truth_set_rules`, `truth_kurang_greget`, `create_truth_bot_room` |
| Umum | `chat` |

Server → klien (utama): `welcome`, `lobby_update`, `game_state`,
`decision_update`, `left_room`, `leader_takeover_request`, `error`, `toast` (via `error`).

**Aturan pesan baru** (AGENTS.md): validator di `validate.js` +
case di switch + test terdaftar di script `test` + `check`
`package.json`. Tanpa ketiganya, pesan ditolak.

### 4.2 Siklus hidup room & game (Opsi B — Sensei 2026-11-05)

Server menyediakan **pool tetap 16 room** (4 per game: Red/Blue/Green/
Yellow Room). Room tidak pernah hancur karena pemain pergi; yang
mati hanya sesi di dalamnya. **Leader** = pemain pertama masuk
(atur mode, kick manual, bisa diambil alih lewat request + auto-accept
30 detik). **Dealer bot** memulai game saat semua Ready.

```
pilih room dari list → join_room
        │  (lobby: pemain berkumpul; leader = joiner pertama)
        ▼
semua Ready (min 2 manusia) → countdown dealer 5 detik → game start
        │   (countdown batal: un-Ready / keluar / ganti setting /
        │    pemain baru masuk)
        ├─ chess: room.chess = chess.newGame(), status playing
        ├─ uno:   startUnoSession(room) — mode dari room.unoMode
        ├─ truth: startTruthGame(room)
        └─ ludo:  startLudoSession(room) — isi kursi kosong dgn bot
        │         (engine selalu 4 kursi; 2-3 manusia + bot filler)
        ▼
   status = 'playing' — giliran berputar, timer 60s/giliran
        │
        ├─ game over → status 'over' → decision (30s, Ready loop):
        │   semua Ready → countdown 5 detik → startSession(room);
        │   30 detik habis → start dgn yang Ready saja, yang belum
        │   Ready jadi spectator; < 2 Ready → backToLobby(room)
        └─ leave_game / leave_room → forfeitPlayer(room, player)
```

**Spectator:** gabung di tengah game → penonton; bisa ikut sesi
berikut lewat decision phase (tekan Ready = opt-in).

### 4.3 Timer & takeover (angka-angka kunci)

| Timer | Nilai | Fungsi |
|---|---|---|
| `TURN_TIMEOUT_MS` | 60 dtk | Giliran habis → auto-pass / bot main |
| `RECONNECT_GRACE_MS` | 60 dtk | Pemain disconnect: kursi ditahan, bisa rejoin |
| `TAKEOVER_MS` | 18 dtk | Disconnect melewati grace → bot ambil alih (`takenOver`) |
| `LUDO_AFK_MS` | 30 dtk | **Ludo multiplayer saja:** diam saat giliran → bot ambil alih; bisa reclaim |
| `DECISION_MS` | 30 dtk | Jendela Ready main-lagi setelah game over; yang belum Ready jadi spectator |
| `COUNTDOWN_MS` | 5 dtk | Dealer countdown: semua Ready → game start |
| `LEADER_TAKEOVER_MS` | 30 dtk | Request ambil alih leader tanpa jawaban → auto-accept |

**Tiga jalan keluar kursi (Sensei 2026-11-05) — jangan dicampur:**
1. **AFK 30 dtk** (Ludo MP): bot ambil alih, pemain bisa **reclaim**
   via `ludo_reclaim` → overlay gelap + tombol "Ambil Alih".
2. **Force-close / disconnect:** grace 60 dtk → takeover 18 dtk →
   bisa **rejoin** dan merebut kursi (`releaseTakeover`).
3. **Tombol Keluar Room (sengaja):** **permanen** (`leftPermanently =
   true`) — bot gantikan seutuhnya, tidak bisa balik. VS Bot:
   keluar = destroy session (`teardownBotRoom`).

### 4.4 Game: fakta kunci per game

**Catur** — VS AI "Meriam Kaca" (4 persona + quiescence search);
multiplayer 2 pemain (anggota lebih jadi spectator, rotasi di decision).
**FREEZE 4 Nov:** jangan utak-atik kecuali Sensei suruh.

**UNO** — Deck normal/hard 108, chaos 139, hell 159. Aturan Hell:
Negate!/Reset!, stacking +2, jendela 5 detik. Kartu Minimalista
(palet tetap, Nunito ExtraBold). **FREEZE 4 Nov** (sama seperti catur).
Bug "Kartu tidak ada di tanganmu" (3 Nov) **belum terpecahkan**.

**Ludo** — Rebuild 4 Nov: Ludo klasik murni (kartu dihapus). Board
15×15 SVG, `SAFE_SQUARES [0,8,13,21,26,34,39,47]`, max 3× angka 6
per giliran (6-cap tersembunyi). Weighted dice transparan v2
(Sensei: "biar di battle ground jadi rame bidaknya" — 4 bidak di
sangkar: 6=60%; 3 bidak: 6=40%; selain itu uniform). Opening intro
client-side (garis per warna 2 dtk, lalu "Game Start"). Stiker naga
pack sigstick (24 WebP, cooldown 8 dtk). Notifikasi board:
"biru memakan kuning" (warna saja, tanpa nama/emoji).

**Truth or Truth** — Bank pertanyaan (`questions.js`), reaksi,
mode kurang-greget. Pill `( Beta Test)` di header menunggu keputusan
Sensei.

**Misi 9 (lobby)** — Room list, bot room difilter, max 8 anggota
per room.

### 4.5 Snapshot game_state (yang dikirim ke klien)

`gameSnapshot(room, player)` — pemain, kursi, `takenOver`,
`leftPermanently`, state engine per game, `spectating`, deadline
giliran, log. Klien merender dari snapshot ini; tidak ada state
game di klien selain cache render (`ludoLastM` dkk).

## 5. Alur End-to-End (contoh: Ludo multiplayer)

```
1. Pemain buka https://fir-pro2-d77c3.web.app
   → browser unduh index.html (?v=3) + app.js + firebase-config.js
2. app.js: connect() → WebSocket wss://ayo-nge.fly.dev
   → kirim hello { nickname: "Noir" } (atau rejoin bila ada session)
   ← server: welcome { playerId, ... }
3. Pemain buat room Ludo → create_room { game: 'ludo' }
   ← server: lobby_update { code: "AB12" }
4. Pemain 2 join → join_room { code: "AB12" }
   ← server: lobby_update (keduanya), lalu game_state
5. Host klik "Mulai Main" → start_game
   → server: startLudoSession(room)
       - kursi kosong (2) diisi bot "Komputer Kuning/Biru"
       - room.ludo = { st: ludo.newGame() }, status = 'playing'
       - ludoSync(): timer giliran + ARM TIMER AFK 30 dtk
   ← server: game_state { status: 'playing', players: 4, state: {...} }
6. Giliran pemain 1 → ludo_roll
   → server: rollDice (weighted v2) → ludoSync (reset timer AFK,
     arm untuk giliran berikut)
   ← server: game_state { state.dice: 6, ... }
7. Pemain 1 diam 30 dtk saat gilirannya
   → server: engageLudoAfk → takenOver = true
   ← server: game_state → klien tampilkan overlay gelap + "Ambil Alih"
   → bot mainkan gilirannya (scheduleLudoBot)
8. Pemain 1 kembali → klik "Ambil Alih" → ludo_reclaim
   → server: takenOver = false, arm ulang AFK bila masih gilirannya
   ← server: game_state
9. Pemain 2 klik Keluar Room → modal konfirmasi (klien; kebal dari
   update state pemain lain) → klik "Ya" → leave_room
   → server: forfeitPlayer — leftPermanently = true, takenOver = true
   ← server: left_room (ke pemain 2), game_state (ke pemain 1:
     kursi pemain 2 kini bot permanen)
10. Game over → status 'over' → decision 60 dtk → startSession
    (bot filler lama dibuang, dibuat ulang) atau backToLobby.
```

## 6. Deploy — Alur & Aturan

```
perubahan kode (lokal, commit)
        │
        ▼
./scripts/deploy-staging.sh
   1. buildah build  → registry.fly.io/ayo-nge-staging:latest
   2. push (token deploy ayo-nge-staging)
   3. flyctl deploy --config fly.staging.toml -a ayo-nge-staging
   4. firebase hosting:channel:deploy staging
        │
        ▼  (tes di staging: 1 aksi per game, cek live)
./scripts/deploy-production.sh   ← HANYA atas perintah eksplisit Sensei
   1. buildah build  → registry.fly.io/ayo-nge:latest
   2. push (token deploy ayo-nge)
   3. flyctl deploy -a ayo-nge --ha=false   (RESTART — room hilang)
   4. firebase deploy --only hosting
        │
        ▼  (verifikasi live: 1 aksi per game)
```

**Aturan deploy (mengikat):**
- Bump `?v=N` di `index.html` tiap deploy yang menyentuh klien.
- Klien disajikan dari DALAM image Fly DAN Firebase Hosting — fix
  klien WAJIB deploy Fly (rebuild image) + Firebase.
- Tiap commit `server.js` WAJIB 1 aksi live per game sebelum deploy
  (pelajaran bug AFK 5 Nov: test suite 204 pass tidak cover integrasi
  Ludo server — kini ada `test/ludo_server.test.js`, total 210 test).
- buildah hilang tiap recycle VM — instal ulang via apt mirror
  azure-only (lihat `AGENTS.md`).
- JANGAN `pkill -f` dengan teks yang muncul di command sendiri
  (self-match SIGTERM).

## 7. Batasan & Risiko yang Diketahui (jujur)

| # | Risiko | Status |
|---|---|---|
| 1 | Restart server = semua room hilang (in-memory) | By design, diterima |
| 2 | 1 shared vCPU + 256 MB — ~2–5 game bareng OK, 10+ perlu upgrade | Dipantau; Tower Defense direncanakan di server yang sama (mulai kecil) |
| 3 | Bug nickname (nama jadi `Pemain-xxxx` acak) | Belum terpecahkan (4x fix gagal); keputusan: nama lokal saja |
| 4 | Bug UNO "Kartu tidak ada di tanganmu" | Belum terpecahkan; rencana bisect menunggu Sensei; FREEZE berlaku |
| 5 | Ludo multiplayer butuh 2+ manusia (bot filler isi sisa kursi) | By design (engine 4 kursi) |
| 6 | Cache Android Chrome bandel (bfcache) | Mitigasi: `?v=N` tiap deploy |
| 7 | Node `ws` dari sandbox tidak bisa WSS langsung (proksi TLS) | Verifikasi WSS live pakai browser task |
| 8 | Preview channel staging kedaluwarsa 7 hari | Diperpanjang tiap deploy staging |

## 8. Riwayat Perubahan Arsitektur (singkat)

| Tanggal | Perubahan |
|---|---|
| 2026-10-02 | Awal: Railway server + Firebase client |
| 2026-10-21 | Login Google/profil per akun **dibatalkan**; nickname lokal saja |
| 2026-10-22 | Server pindah Railway → Fly.io `ayo-nge` (primary) |
| 2026-10-27 | Migrasi Firestore, Jalur B LLM, redeploy Railway **dibatalkan permanen** |
| 2026-11-04 | Redesign Minimalista; FREEZE Chess + UNO; rebuild Ludo |
| 2026-11-05 | Rollback aturan AFK (Bug #1: fungsi nested; Bug #2: Ludo MP tak bisa start) |
| 2026-11-05 | Cache-busting `?v=N` (fir-pro macet, ayo-nge jalan) |
| 2026-11-05 | Perbaikan semua bug QC + AFK (fungsi level modul) + test regresi (210 test) |
| 2026-11-05 | **Staging dibuat**: `ayo-nge-staging` + preview channel Firebase + skrip deploy |
| 2026-11-05 | **Opsi B Fase 1**: pool 16 room (Red/Blue/Green/Yellow) + dealer Ready/countdown 5 detik + leader (kick manual, takeover 30 detik auto-accept) + decision Ready-loop 30 detik; `create_room`/`start_game`/`decide` dihapus; 223 tes |
