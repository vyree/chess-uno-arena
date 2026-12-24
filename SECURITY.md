# SECURITY.md — Protection Protocols

> Security rules the AI must NEVER violate under any circumstance.
> Scope diperbarui oleh Misi 2 (keputusan Sensei, 2026-10-21): login
> Google + database profil + deploy publik kini IN scope.

## 1. Credentials & Secrets

- **STRICTLY FORBIDDEN**: API key/password/token di kode, komentar, atau file commit.
- Server-side secrets ADA (Fase 1, 2026-11-07): service account key
  Firebase disimpan sebagai Fly secret `FIREBASE_SERVICE_ACCOUNT_JSON`
  (base64, staging saja) — tidak pernah di kode, log, atau laporan.
  Env var: `PORT`, `FIREBASE_PROJECT_ID` (pengenal project publik,
  bukan secret — mengaktifkan verifikasi token login di server) dan
  `FIREBASE_DATABASE_URL` (opsional; default dari project id).
- Inbox (2026-11-07, Sensei): endpoint admin `POST /admin/inbox`
  dilindungi token `ADMIN_TOKEN` (Fly secret, staging) — tanpa env
  var endpoint menjawab 403 dan tidak menerima apa pun; token tidak
  pernah di kode, log, atau laporan.
- Admin panel / maintenance (2026-11-07, Sensei): semua endpoint
  admin (`/admin/inbox`, `/admin/maintenance`, `/admin/accounts`)
  menerima token `ADMIN_TOKEN` (`x-admin-token` atau
  `Authorization: Bearer`, timing-safe compare) ATAU sesi cookie.
  cPanel dilayani HANYA lewat path tersembunyi
  `/cpn-fjNs3yx41q4ckRShb5y4` setelah login sesi — `public/admin.html`
  langsung (static) selalu 404, dan halaman admin lama
  (`public/admin-inbox.html`) diganti cPanel. Login sesi
  (`POST /admin/session`): token dicek timing-safe, sukses → cookie
  `mabar_admin_session` (HttpOnly, SameSite=Strict, TTL 2 jam, cap
  20 sesi, `Secure` hanya bila HTTPS; in-memory — restart server
  mengeluarkan admin). Rate limit 30/menit per IP di semua endpoint
  admin + lockout login: 5 token salah dari satu IP dalam 15 menit →
  429 sampai jendela lewat; sukses menghapus hitungan IP itu.
  Kegagalan login hanya dicatat sebagai event + IP — token TIDAK
  PERNAH dicatat. **URL tersembunyi saja TIDAK cukup — token adalah
  pertahanan sebenarnya; walau seseorang menemukan URL lewat
  scanner, tanpa token 256-bit ia tidak bisa apa-apa (brute-force
  tidak feasible + lockout).**
- Maintenance (2026-11-07, Sensei): state di node RTDB `maintenance`
  (server-only) — bertahan saat restart supaya restart tidak
  diam-diam membuka server. `GET /maintenance` publik (CORS `*`)
  hanya menampilkan tampilan publik (tanpa whitelist); whitelist
  hanya terlihat admin (`GET /admin/maintenance`). Hello/rejoin
  ditolak saat maintenance aktif kecuali Arona AI (token AI, bukan
  pemain) dan akun whitelist; pemain yang sedang terhubung diputus
  lewat jalur disconnect normal (bot takeover / seri / destroy
  seperti biasa).
- `public/firebase-config.js` berisi konfigurasi web Firebase (apiKey web
  adalah identifier publik bawaan Firebase, BUKAN secret) — keamanan data
  dijaga oleh rules database (deny-all klien) + otoritas server, bukan
  dengan menyembunyikan config ini.
- FORBIDDEN me-log isi pesan sensitif; log hanya event (bukan isi chat penuh bila tidak perlu).

## 2. Input Validation

- ALL input user (nickname, kode room, langkah catur, kartu UNO, chat) WAJIB divalidasi server-side.
- Deviasi tercatat dari template: tanpa Zod/Yup (menambah dependensi butuh approval; misi menetapkan dependensi minimal `ws` saja). Sebagai gantinya: **`game/validate.js` sebagai satu pintu validasi** — semua pesan WS melewati fungsi terpusat ini, bukan `if` tersebar. Aturan main divalidasi ulang oleh engine (`chess.js`/`uno.js`) — defense in depth.
- Sanitasi: nickname & chat di-strip dari tag HTML (`<`, `>`, `&` di-escape) sebelum disimpan/disiarkan (cegah XSS via innerHTML).

## 3. Authentication & Authorization

> STATUS (login wajib Opsi A, Sensei 2026-11-19): **LOGIN WAJIB.**
> Setiap pemain manusia wajib masuk dengan Google sebelum dashboard
> (hard gate di hello: hello tanpa token ditolak — socket TIDAK
> ditutup, agar klien bisa re-hello setelah login). Akun server-side
> (Coin, kepemilikan, streak) lewat `game/accounts.js` + `game/rtdb.js`.
> Jalur Arona AI (`aiToken`) dikecualikan dari gate ini.

- **Login Google wajib** (Firebase Auth, provider Google AKTIF di
  project fir-pro2-d77c3 — terverifikasi via Identity Toolkit API).
  Server memverifikasi ID token Firebase secara kriptografis
  (`game/auth.js`: tanda tangan RS256 vs sertifikat x509 Google, cek
  issuer/audience/expiry) — aktif bila env `FIREBASE_PROJECT_ID`
  terisi (staging + produksi SELALU punya secret ini, jadi gate
  selalu aktif di deployment nyata). Tanpa env (dev lokal / suite
  tes) server berjalan mode tamu saja: hello tanpa token diterima
  sebagai tamu, token yang dikirim ditolak — tidak pernah dipercaya
  buta. Mode dev ini BUKAN celah di deployment: jangan pernah
  menjalankan staging/produksi tanpa secret itu.
- **Identitas in-game HANYA nickname buatan sendiri.** Nama, email, dan
  foto Google DILARANG ditampilkan/dikirim ke pemain lain dalam bentuk
  apa pun. Server mengikat nickname dari klaim token terverifikasi.
  Info akun Google hanya tampil di perangkat pemiliknya sendiri
  (chip login di header, tidak pernah lewat WS ke pemain lain).
- Rejoin kursi: bila kursi milik user terverifikasi, rejoin wajib
  membuktikan uid yang sama dengan pemilik kursi. Hanya kursi Arona
  AI yang punya uid null sekarang — kursi tamu sudah tidak ada.
- Otorisasi aksi berbasis `playerId` (UUID server-side) + kepemilikan room:
  - Pemain hanya bisa aksi di room-nya sendiri.
  - Hanya giliran pemain yang bersangkutan yang diterima (cek `state.turn`).
  - Aksi host (mulai game) hanya dari pembuat room.
- Rate limit: maks 20 pesan/detik per socket (lebih → disconnect paksa); chat 1 pesan/2 detik.

## 4. Error Handling

- Semua handler WS dibungkus try-catch; error tak terduga → kirim `{type:'error', message:'Terjadi kesalahan, coba lagi.'}` (ramah, Bahasa Indonesia).
- Stack trace hanya ke `console.error` server, TIDAK PERNAH ke client.
- Pesan error validasi: spesifik tapi aman (mis. "Kode room tidak ditemukan", "Bukan giliranmu").

## 5. Database & Queries

- **Realtime Database** (Firebase) menyimpan profil akun:
  `users/{uid}` (profile, coins, owned, daily, missions, xp, level,
  stats, achievements — model di `game/accounts.js`). State permainan
  live TIDAK disimpan di database — tetap di memori server.
  - Fase 6: `profile` juga membawa `nameColor` + `title` (id allowlist
    saja, `game/skins.js`) — identitas tampil yang disiarkan ke pemain
    lain; TIDAK PERNAH teks bebas / hex dari klien.
  - Inbox (2026-11-07, Sensei): node `inboxMessages` (map id ->
    pesan: type gift/broadcast, title/body, gift {coins, avatarId,
    frameId}, createdAt, expiresAt) + state per-akun
    `users/{uid}/inbox` ({ [msgId]: { read, claimed, claimedAt } }).
    Hadiah HANYA dari server (admin menulis pesannya, klaim membayar
    di bawah mutex per-uid + satu multi-path PATCH — double-claim
    concurrent tidak bisa membayar dua kali); judul/isi admin
    di-escape sebelum disimpan (XSS via innerHTML).
- **HANYA server yang menyentuh database**, lewat service account
  (`game/rtdb.js`: JWT RS256 → OAuth2 token → REST). Klien TIDAK
  membaca/menulis RTDB langsung sama sekali — `database.rules.json`
  menolak semua akses klien (`.read: false, .write: false`, terverifikasi:
  akses anonim → "Permission denied"). Semua data akun mengalir lewat
  WS dari server (server = otoritas).
- Coin/hadiah/streak/misi HANYA dari server; angka dari klien tidak
  pernah dipercaya. (Mata uang = COIN, Sensei 7 Nov 12:40; Score
  tetap terpisah untuk ranking, jangan dicampur coin.) TIDAK ADA
  migrasi tamu → akun (clean break, Sensei 2026-11-19): akun baru
  selalu bersih nol, dan login baru tidak pernah mewarisi state
  tamu (aturan terkunci 8 Nov 2026).
- Pembelian atomik (Fase 4): cek saldo server-side + mutex per-uid
  (`rtdb.runLocked`) + multi-path PATCH; tidak ada beli gratis /
  saldo negatif.

## 6. Pre-Merge Checklist

- [x] No secrets in the diff (service account key hanya di Fly secret, tidak pernah di kode/log/laporan)
- [x] Semua aksi game cek kepemilikan room + giliran
- [x] Input divalidasi via `validate.js` + engine
- [x] Error tidak membocorkan info internal
- [x] Dependensi: hanya `ws` (disetujui eksplisit oleh misi/Arona)
