# Skema Maintenance — Update Produksi v54 (v1.54.8.11)

> Runbook update server utama MABAR.io dari v22 ke v54.
> **Pemicu:** perintah eksplisit Sensei ("gas produksi") — JANGAN jalankan
> atas inisiatif sendiri (AGENTS.md §0b, `scripts/deploy-production.sh`).
> Dokumen ini rencana; eksekusi = ikuti langkah 0–7 berurutan.

## 0. Yang naik ke produksi

| Commit | Isi |
|---|---|
| `d4f124f` | v54: kursi UNO "Neko (6)", pill nama yard Ludo, header Catur 3 kolom, judul header dihapus |
| `13276b0` | Bingkai Furr Pack v2 (rim tipis + telinga, tanpa ekor) |
| `10f7fc2` | Lobby room: slot player transparan, ukuran seragam |
| `33fa289` | Fitur announce "Yang Baru" v1.54.8.11 |
| `16119d1` | Security: escape nickname di 11 titik render (temuan pentest) |

**Status pra-syarat (sudah terverifikasi 8 Nov 2026):**

- [x] Suite 648/648 PASS + `npm run check` bersih
- [x] Staging live + terverifikasi visual (bingkai v2, lobby, popup announce 3/3)
- [x] Pentest staging: 6 PASS, 1 FAIL (stored-XSS nickname) — SUDAH diperbaiki (`16119d1`)
- [x] `?v` klien: app.js 57, style.css 47 (sudah di `index.html`)
- [ ] **Firebase secrets ADA di aplikasi target** — `flyctl secrets list -a <app>`
      WAJIB menunjukkan `FIREBASE_PROJECT_ID` + `FIREBASE_SERVICE_ACCOUNT_JSON`
      (dan `FIREBASE_DATABASE_URL` bila pakai instance non-default).
      **Tanpa keduanya server jalan mode STUB** (log: `verifikasi token MATI`
      + `mode STUB`) — login Google mati, akun/coin hanya di memori (hilang
      tiap restart), DAN flag maintenance tidak tahan restart. Pelajaran
      8 Nov 2026: produksi v54 ter-deploy TANPA secret ini (staging punya,
      produksi tidak) sehingga login tidak jalan; perbaiki dengan set secret
      (restart!) lalu nyalakan lagi maintenance segera setelah restart.

## 1. Fakta yang harus diterima sebelum mulai

1. **Dua restart.** (a) Set `ADMIN_TOKEN` produksi = restart #1 (kode lama).
   (b) Deploy produksi = restart #2 (kode baru). Room yang sedang jalan
   HILANG di tiap restart (room in-memory).
2. **URUTAN KRITIS (pelajaran 8 Nov 2026): maintenance HANYA bisa dinyalakan
   bila kode yang SEDANG BERJALAN sudah punya endpoint admin.** Sistem
   maintenance/cPanel dibuat 7 Nov; produksi saat itu masih menjalankan kode
   6 Nov (v22) yang belum punya `/admin/maintenance` sama sekali — buktinya
   GET endpoint itu menjawab "tidak ditemukan". Jadi urutan yang benar:
   set token → **deploy dulu** → maintenance ON begitu kode baru naik.
   JANGAN asumsikan maintenance bisa ON sebelum deploy: cek dulu dengan
   `curl -H "x-admin-token: <token>" https://ayo-nge.fly.dev/admin/maintenance`
   — harus mengembalikan JSON, bukan "tidak ditemukan". Selama deploy
   berlangsung (sebelum maintenance ON), pemain mengalami restart begitu saja;
   itu tidak bisa dihindari bila endpoint-nya ikut terkirim bersama update.
3. **Maintenance flag tahan restart.** State tinggal di RTDB node
   `maintenance` (`game/maintenance.js`) — restart tidak pernah membuka
   server diam-diam. Whitelist akun tes tetap bisa masuk saat maintenance on.
4. **Database produksi TERPISAH dari staging.** Tiap aplikasi Fly membawa
   `FIREBASE_DATABASE_URL`-nya sendiri (`game/rtdb.js:191`) — staging dan
   produksi menunjuk instance RTDB berbeda; akun TIDAK ikut pindah. Saat
   deploy pertama yang membawa login, daftar akun produksi bisa KOSONG
   (8 Nov 2026: staging 3 akun, produksi 0) sehingga whitelist kosong dan
   verifikasi jalur login tidak mungkin — verifikasi dilakukan sebagai tamu
   SETELAH server dibuka, dan bila gagal, nyalakan lagi maintenance.
5. **Token TIDAK tertulis di dokumen ini.** Token admin produksi ada di chat
   utama + chat Token2 + `token_admin_mabar.md`. Jangan tempel nilainya
   ke file, log, atau chat lain.
6. **Estimasi window: ±30 menit** (token-set ±3 mnt, deploy ±5–8 mnt,
   maintenance on ±2 mnt, verifikasi ±10 mnt, buka server ±2 mnt) — atau
   sampai jam buka yang Sensei tetapkan (8 Nov 2026: window 12:30–15:00,
   server baru dibuka jam 15:00). Umumkan window ke pemain sebelum mulai
   (teks announcement di langkah 3).

## 2. Langkah eksekusi

### Langkah 0 — Catat titik rollback (SEBELUM apa pun)

```bash
~/workspace/.flyctl/bin/flyctl releases list -a ayo-nge   # catat release + image aktif
~/workspace/.flyctl/bin/flyctl releases list -a ayo-nge-staging
git -C ~/workspace/chess-uno-arena log --oneline -1        # catat HEAD (16119d1)
```

### Langkah 1 — Set token admin produksi (pembuka window)

```bash
~/workspace/.flyctl/bin/flyctl secrets set ADMIN_TOKEN='<token-produksi>' -a ayo-nge
```

- Efek: aplikasi produksi restart dengan kode LAMA (v22). Room hilang.
- Verifikasi: `flyctl status -a ayo-nge` menunjukkan machine baru running,
  dan `https://ayo-nge.fly.dev/` merespons.

### Langkah 2 — Deploy produksi (SEBELUM maintenance bisa ON — lihat §1 poin 2)

```bash
cd ~/workspace/chess-uno-arena
echo "YES" | ./scripts/deploy-production.sh
```

- Urutan script: build image `ayo-nge:latest` → push registry →
  `flyctl deploy` → `firebase deploy --only hosting`.
- Jangan batalkan di tengah jalan; bila script gagal, JANGAN lanjut —
  baca errornya, perbaiki, dan ulangi dari langkah yang gagal.
- Selama langkah ini maintenance BELUM on (endpoint-nya baru ada setelah
  deploy) — pemain mengalami restart begitu saja.

### Langkah 3 — Nyalakan maintenance (cPanel produksi, begitu kode baru naik)

1. Cek dulu endpoint-nya hidup: `curl -H "x-admin-token: <token>"
   https://ayo-nge.fly.dev/admin/maintenance` harus mengembalikan JSON.
2. Buka `https://ayo-nge.fly.dev/cpn-fjNs3yx41q4ckRShb5y4`, login dengan
   token (POST `/admin/session`).
3. POST `/admin/maintenance`:
   `enabled: true`,
   `announcement: "MABAR.io sedang maintenance — update besar v54: Furr Pack, lobby baru, dan banyak lagi. Sebentar lagi kembali!"`,
   `estimatedReturnAt: <jam buka yang Sensei tetapkan, mis. 15:00 WIB>`,
   `whitelist: [<UID akun yang SUDAH ADA di produksi, bila ada — cek GET /admin/accounts dulu; bila kosong, biarkan []>]`.
4. Verifikasi: `GET https://ayo-nge.fly.dev/maintenance` → `enabled: true`.
   Coba buka game sebagai guest → harus ditolak + tampil layar maintenance.
   Bila whitelist terisi, coba login akun whitelist → harus tetap bisa masuk.

### Langkah 4 — Verifikasi (maintenance MASIH ON; bila whitelist kosong, verifikasi tamu dilakukan SETELAH langkah 5, lalu bila gagal nyalakan lagi maintenance)

1. `curl` mentah (tanpa cache browser): cek `app.js?v=57` dan
   `style.css?v=47` di `https://fir-pro2-d77c3.web.app/`.
2. Browser dengan `?cb=<tanggal>` (anti-cache, AGENTS.md §0):
   buka game sebagai akun whitelist.
3. Popup announce **v1.54.8.11 muncul sekali** saat pertama buka,
   tutup → reload → tidak muncul lagi; Settings → "Yang Baru" membuka lagi.
4. Satu aksi per game: Catur 1 langkah, UNO 1 kartu, Ludo 1 roll.
5. Toko: 10 bingkai Furr v2 tampil (rim tipis + telinga), harga coret
   999 → 499, badge -50%.
6. Lobby: slot transparan, ukuran avatar seragam.
7. Cek console browser: tanpa error merah saat boot/home/toko/lobby.

### Langkah 5 — Buka server

1. cPanel → POST `/admin/maintenance` dengan `enabled: false`.
2. Verifikasi: `GET /maintenance` → `enabled: false`; buka game sebagai
   guest → masuk normal, tanpa layar maintenance.
3. Umumkan selesai (announce popup sudah menjelaskan isi update ke pemain).

### Langkah 6 — Monitor (±30 menit pertama)

- Log server Fly (`flyctl logs -a ayo-nge`): tanpa error berulang.
- Room baru terbentuk, pemain bisa join + main.
- Bila ada laporan pemain (game tidak bisa start, popup tidak muncul),
  cek dulu `?v` + `?cb=` sebelum menyimpulkan.

## 3. Rollback

**Gagal SEBELUM langkah 5 (server masih maintenance):**

1. Maintenance TETAP ON.
2. Deploy ulang image produksi sebelumnya (dari `flyctl releases list`
   langkah 0 — image/digest release sebelum update) + `firebase deploy
   --only hosting` dari commit sebelum update.
3. Ulangi verifikasi langkah 4 dengan image lama.
4. Bila lolos, buka server (langkah 5). Bila masih gagal, server tetap
   maintenance sampai akar masalah ketemu — jangan buka server rusak.

**Gagal SETELAH langkah 5 (server sudah dibuka):**

1. Nyalakan maintenance lagi (langkah 2).
2. Ikuti rollback di atas, lalu buka server setelah verifikasi lolos.

## 4. Setelah selesai

- [ ] Catat di MEMORY: jam mulai/selesai window, durasi aktual, masalah
      yang ditemui (bila ada).
- [ ] Produksi = v54 (`1.54.8.11`); staging tetap untuk rilis berikut.
- [ ] Rilis berikut: edit `public/announce.json` saja
      (versi `1.<rilis>.<tgl>.<bln>` + tanggal + items).
