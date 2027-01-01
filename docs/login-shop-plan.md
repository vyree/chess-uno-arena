# Login + Database + Toko — Rencana Fase (MABAR.io)

Koordinator: sub-agent Arona. Status: Sensei bilang GAS (7 Nov 12:22).
Keputusan Sensei (6 Nov 23:55, jangan ditanyakan ulang): data akun pakai
**RTDB** (bukan Firestore); login **OPSIONAL** (tamu tetap main);
harga sudah ditetapkan (lihat Ekonomi).

## 0. State awal (terverifikasi koordinator, 7 Nov 12:24–12:26)

- RTDB AKTIF: `https://fir-pro2-d77c3.firebaseio.com`, top-level key
  "User" + "users" (sisa 21 Okt). Web app "Chess UNO Arena" ada.
- Google Auth provider TIDAK AKTIF (Identity Toolkit idpConfig kosong)
  → BLOCKER (lihat bug log). Domain staging + produksi sudah di
  authorizedDomains.
- Server sudah punya verifier token (`game/auth.js`, RS256, zero-dep)
  + `checkToken` di server.js, tapi hanya aktif bila REQUIRE_AUTH=1
  (harus dipisah: verifier aktif ≠ auth wajib).
- Fly staging TIDAK punya secret Firebase → server belum bisa tulis RTDB.
- `game/cosmetics.js` tidak mengekspos harga (toko butuh harga server-side).
- SECURITY.md §1/§3/§5 kedaluwarsa (lihat bug log) — perbarui di Fase 1.

## 1. Ekonomi COIN (SPESIFIKASI RESMI Sensei, 7 Nov 12:40 — MENGGANTIKAN semua angka "Poin" sebelumnya)

- Mata uang = **COIN**. Konversi: **1 coin = 1 rupiah**.
- **Score TETAP seperti sekarang** (untuk ranking/leaderboard) — jangan
  diubah, jangan dicampur dengan coin. Coin adalah mata uang terpisah.
- Semua tampilan saldo/harga pakai "coin" (bukan "Poin"). Field yang
  sudah bernama "poin"/"points" dirapikan jadi "coin"/"coins" (migrasi
  mulus — bila ada saldo lama di field `stats.points`, pindahkan ke
  `coins` tanpa menghilangkannya).

Harga (sudah di manifest, dibaca sebagai COIN — angkanya sama):
| Item | Harga |
|---|---|
| Avatar basic (m1–m4, f1–f4) | 1999 coin |
| Avatar premium (m5, m6, f5, f6) | 9999 coin |
| Bingkai basic (basic-1..4) | 999 coin |
| Bingkai premium (premium-1..2) | 4999 coin |
| Bingkai glory (glory-1..2) | 6999 coin |
| Bingkai free (free-1, free-2) | 0 coin (hadiah tautkan akun Google) |

Perolehan COIN (SEMUA dari server, saat event terjadi):
| Sumber | Coin |
|---|---|
| Game selesai — posisi 1 (catur/UNO/Ludo/Truth) | +200 |
| Game selesai — posisi 2 | +150 |
| Game selesai — posisi 3 | +100 |
| Game selesai — posisi 4 dst. | +50 rata |
| Login harian Senin–Jumat (per hari WIB) | +200 |
| Login harian Sabtu–Minggu (per hari WIB) | +350 |
| Misi harian (3/hari, masing-masing) | +100 |
| Misi harian — ketiganya clear (bonus) | +200 (total 500/hari) |
| Naik level (tiap 500 XP) — tetap, tidak diubah spec ini | +200 |
| Spin gratis 1×/hari (acak server, bobot: 20–50 sering, 100–200 jarang) — tetap | +20..200 |

Aturan posisi: posisi dari ranking hasil game (game_over). Seri/draw =
posisi sesuai ranking (pekerja Fase 2 melaporkan aturan yang dipakai).
Login harian: klaim 1×/hari, reset 00:00 WIB; server yang menentukan
kelayakan + hari (WIB). Streak tetap dilacak (progresi/tampilan) tapi
hadiah mengikuti tabel hari (MENGGANTIKAN konsep bonus hari ke-7).

Matematika progresi:
- Pemain aktif (~3 game/hari, misi clear semua): login ~243 rata-rata/hari
  (1700/minggu) + misi 500 + game ~400 ≈ ~1140 coin/hari → bingkai basic
  ~1 hari; avatar basic ~2 hari; bingkai premium ~4–5 hari; glory ~6 hari;
  avatar premium ~9 hari.
- Pemain kasual (~1 game/hari, 1–2 misi): login ~243 + misi ~150 + game
  ~100 ≈ ~500 coin/hari → bingkai basic ~2 hari; avatar basic ~4 hari;
  avatar premium ~20 hari.

XP/Level: XP = dari game (posisi 1: 200 XP, 2: 150, 3: 100, 4+: 50 —
sama dengan coin game); level = floor(totalXP / 500) + 1; naik level
→ +200 coin (server).

## 2. Model data RTDB (per UID, di `users/{uid}`)

```
users/{uid}/
  profile: { nickname, avatar, frame, createdAt, lastSeenAt }
  coins: <number>                        # HANYA server yang tulis (dulu 'points' — dirapikan jadi 'coins'; migrasi: stats.points lama → coins)
  owned: { avatars: { m1: true }, frames: { "free-1": true } }
  daily: { lastClaimDate: "YYYY-MM-DD" (WIB), streak: <n>, lastSpinDate: "YYYY-MM-DD" }
  missions: { date: "YYYY-MM-DD", list: [{ id, type, progress, target, done, claimed }] }
  xp: <number>, level: <number>
  stats: { played, won, lost, drawn }   # server increment saat game_over
  achievements: { <id>: true }          # server grant
```

Aturan akses: klien TIDAK membaca/menulis RTDB langsung sama sekali.
Semua data akun mengalir lewat WS dari server (server = otoritas).
Rules RTDB baru: tolak semua akses klien (`.read: false, .write: false`);
server akses via service account (admin, bypass rules).

## 3. Aturan keamanan (MENGIKAT, perintah Sensei 7 Nov 12:25)

- Poin/hadiah/streak/misi HANYA dari server; jangan pernah percaya
  angka/hasil dari klien. Semua klaim divalidasi server-side.
- Token Google diverifikasi server (`game/auth.js`) di setiap pesan
  sensitif; jangan percaya UID/nama dari klien. Identitas in-game
  HANYA nickname buatan sendiri; nama/email/foto Google DILARANG
  dikirim ke pemain lain.
- Validasi SEMUA pesan WS di server (`game/validate.js` + engine);
  tolak pesan tak sah / di luar giliran / mustahil.
- Pembelian atomik: cek saldo server-side + per-uid mutex server +
  multi-path PATCH; tidak ada beli gratis / saldo negatif.
- Rate limit: maks 20 pesan/detik per socket (SECURITY.md §3);
  klaim & aksi sensitif dibatasi (1 klaim/hari via cek tanggal WIB).
- Celah keamanan DITUTUP dalam fase ini (bukan ditunda). Bug
  non-keamanan dicatat di `docs/login-shop-buglog.md`, lanjut build.
- Baca `SECURITY.md` sebelum menyentuh auth/pembayaran/data user.

## 4. Fase (satu fase = satu tujuan; tiap fase: implement → suite hijau
##    → deploy staging → verifikasi curl; visual live oleh parent)

- **Fase 1 — Fondasi RTDB + Auth + Login UI.** Service account +
  key via IAM API (grant `roles/firebasedatabase.admin`; simpan
  sebagai Fly secret `FIREBASE_SERVICE_ACCOUNT_JSON` base64, staging
  saja; JANGAN pernah tulis/print key di kode/log/laporan). Coba
  aktifkan Google IdP via Identity Toolkit API; bila gagal → blocker.
  `game/rtdb.js` baru (REST RTDB: JWT RS256 → OAuth2 token, cache;
  read/write/patch; per-uid mutex; mode stub bila tanpa key).
  `game/accounts.js` baru (model data + migrasi localStorage tamu →
  akun saat login pertama). Rules baru (deny-all klien) + deploy
  rules. SECURITY.md §1/§3/§5 diperbarui. Klien: Firebase Auth SDK
  (compat CDN, versi di-pin) + `firebase-config.js` (config web
  publik) + tombol login/logout + kirim idToken di hello (sudah ada
  jalurnya). Server: verifier aktif bila FIREBASE_PROJECT_ID terisi
  (tamu tetap diterima tanpa token). Tes baru + deploy staging (v33).
- **Fase 2 — Profil + Poin dari game.** Hook game_over
  (`gameOverPayload`): menang +100 / kalah +30 / seri +50 /
  Truth +30/+50; hanya user login (tamu: tanpa Poin, localStorage
  tetap). Stats + XP/level (+200 Poin per level). Tes + deploy (v34).
- **Fase 3 — Daily login + Daily mission.** Klaim 1×/hari (tanggal
  WIB, server tentukan); streak + bonus hari ke-7; bolos = reset.
  3 misi/hari (main 1 game / menang 1 game / game rotasi), progres
  dari hasil game server-side, reset 00:00 WIB (kunci tanggal).
  Tes + deploy (v35).
- **Fase 4 — Toko + Galeri/Picker.** Toko tampilkan SEMUA item +
  status (dimiliki/belum + harga); beli via WS (`buy_item`): server
  cek saldo + mutex + multi-path PATCH; bingkai free-1/free-2
  diberikan saat pertama kali tautkan akun Google. Picker tetap
  hanya tampilkan item dimiliki; setelah beli langsung bisa dipakai.
  Perluas `game/cosmetics.js` (harga server-side). NAVIGASI (lihat
  §6): toko BUKAN menu utama — diakses lewat tombol di layar "Me"
  (Profile). Tes + deploy (v36).
- **Fase 5 — Ekstra.** Achievement, tampilan Level/XP, leaderboard
  mingguan (server agregasi, kirim via WS), spin gratis 1×/hari.
  Bila terlalu besar → catat follow-up di laporan, jangan potong diam-diam.
  Tes + deploy (v37).
- **Fase 6 — Skin theme + dekorasi.** Punggung kartu UNO, aksen Ludo,
  Dark Mode (aksen saja, layout Minimalista tetap); warna nama +
  gelar, paket stiker, confetti kemenangan. Bila tidak wajar →
  follow-up. Tes + deploy (v38).

## 5. Aturan kerja

- Staging saja; PRODUKSI DITAHAN (jangan deploy produksi).
- Jangan install package baru tanpa persetujuan Sensei. Plain JS,
  tanpa build step. Komentar English, teks UI Bahasa Indonesia.
  Fungsi ≤ ~50 baris. Tanpa console.log debug. Validasi terpusat
  `game/validate.js`. FREEZE engine Chess + UNO.
- Cache-bust `?v=N` +1 tiap deploy klien. Verifikasi deploy via curl
  (HTML ?v= baru, aset 200, healthz ok). Verifikasi visual live oleh
  parent (koordinator tidak punya live browser).
- Bug log: `docs/login-shop-buglog.md` (satu baris per bug).
- Catatan: deploy rules RTDB bersifat project-wide (staging +
  produksi berbagi RTDB) — aman karena klien produksi saat ini tidak
  menyentuh RTDB sama sekali.

## 6. Navigasi Toko (Sensei, 7 Nov 12:42 — MENGIKAT)

- Toko BUKAN menu utama terpisah. Jalurnya: buka **"Me"** (tab
  Profile, `screen-profile`) → ketuk **tombol toko** → masuk toko.
- Layar "Me" SUDAH ADA (`screen-profile`): avatar besar + nama +
  Level + Coin/Score + XP bar + substats + picker avatar/bingkai +
  ubah nickname + bio. Tampilan login (Fase 1) memakai label "Coin"
  + `S.account.coins`; tamu tetap label "Score" + skor lokal.
- Yang HARUS ditambahkan:
  - Fase 1: tampilkan **streak** di layar "Me" (nama, avatar, coin,
    streak, level — sesuai spec Sensei).
  - Fase 4: tombol toko yang JELAS + mudah ditemukan di layar "Me"
    (mis. tombol besar di bawah profil), + layar toko itu sendiri
    (galeri + beli). Alur: Me → tombol toko → toko → kembali ke Me.
- Laporan akhir wajib menyebut di mana tombol tokonya + alur navigasinya.
