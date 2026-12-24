# MABAR.io — Room Rules: Opsi A & Opsi B

> Status: **PILIHAN AKHIR: OPSI B** (diputuskan Sensei 5 Nov 20:05). **FASE 1 SELESAI 5 Nov 2026 ~21:00 WIB** (server + klien + 223 tes lolos; staging menunggu verifikasi browser). Produksi tetap beku (`?v=1`).
> Terakhir diperbarui: 5 Nov 2026, ~21:00 WIB (Fase 1 selesai).
> Sumber: percakapan Sensei–Arona 5 Nov 2026, 18:57–20:10 WIB + MEMORY.md.

## Keputusan yang sudah final

| # | Keputusan | Waktu |
|---|-----------|-------|
| 1 | Pool **4 room PER GAME** (total 16), nama: **Red Room, Blue Room, Green Room, Yellow Room** | 5 Nov 18:57 |
| 2 | **Per-game, bukan generic** — tiap game punya 4 room sendiri; leader hanya atur level/mode, tidak bisa ganti tipe game | 5 Nov 19:13 |
| 3 | Teman main bareng: **cukup pilih room yang sama** (tanpa private/kode) | 5 Nov 18:57 |
| 4 | Jumlah pemain **tidak ditentukan, maks 8**; yang sudah Ready ikut main (tetap tunduk kursi per game: Catur 2, Ludo 4, UNO/Truth 8) | 5 Nov 18:57 |
| 5 | Fase decision **dipertahankan**: main lagi = Ready; semua Ready → countdown 5 detik → start; yang belum Ready maks 30 detik | 5 Nov 18:57 |

---

## Opsi B — Dealer bot (desain yang disepakati sejauh ini)

- Room dihandle **bot dealer** (bukan player); room milik server — tidak pernah mati karena pemain pergi.
- Cara main: pilih room dari list → tekan **Ready** → semua Ready → **countdown 5 detik** → game start.
- **Leader** = orang pertama masuk room.
- **B1 (diputuskan 19:16):** tombol "ambil alih leader" — harus di-accept leader; kalau leader tidak merespons dalam **30 detik → auto-accept**.
- **Leader boleh KICK member (manual). TIDAK ADA kick otomatis** — auto-kick 30 detik di fase decision (Q6) **DICABUT**, begitu juga kick otomatis di lobby awal. Semua kick lewat tangan leader.
- Countdown 5 detik **batal** kalau: ada yang un-Ready, ada yang keluar, leader ganti setting, atau ada pemain baru masuk. Setelah batal → standby; status Ready dipertahankan — kecuali saat setting berubah, semua Ready di-reset.

### Celah + tambalan Opsi B (design-level)

| Celah | Tambalan | Status |
|-------|----------|--------|
| B1 — Leader AFK tidak pernah accept takeover | Request 30 detik auto-accept (diputuskan 19:16) | ✅ Diputuskan + diimplementasi |
| B2 — Lobby awal tanpa kick timer; 1 pemain AFK blokir room | 30 detik berlaku saat dia jadi penghambat terakhir (semua lain sudah Ready) | ✅ Terlarut oleh keputusan 20:04: di decision, yang belum Ready 30 detik jadi spectator; di lobby, leader kick manual (tidak ada kick otomatis) |
| B3 — Setelah kick sisa 1 pemain Ready | Dealer batalkan start, standby, tampil "menunggu pemain lain". Ludo boleh 1 manusia + 3 bot | ❌ **DITOLAK Sensei 20:10** — "biarkan menunggu player lain." Dealer TIDAK membatalkan dan TIDAK start solo; room menunggu pemain lain Ready. |
| B4 — Countdown: apa yang membatalkannya? | Batal kalau un-Ready / keluar / ganti setting / pemain baru masuk (lihat atas) | ✅ Tercatat + diimplementasi |
| B5 — Orang asing masuk room teman | Room list tampilkan jumlah pemain real-time; leader bisa kunci room (tanpa PIN, nanti) | ✅ **DISETUJUI Sensei 20:10** — jumlah pemain real-time di list; kunci room ditunda |
| B6 — Kick di decision: spectator ikut kena? | Usulan: hanya pemain sesi terakhir yang dikick, spectator aman | ✅ Terlarut: kick hanya target member yang dipilih leader; di decision, kick menyelesaikan vote target (noteDecisionOut) — spectator tidak kena kick massal |

### ✅ PERTANYAAN TERBUKA — DIPUTUSKAN (Sensei, 5 Nov 20:04)

> Setelah 30 detik di fase decision, kalau ada yang belum Ready dan leader **tidak** men-kick mereka — game **start dengan yang Ready saja, dan yang belum Ready jadi spectator** (tetap di room, tidak ikut sesi ini). Bukan menunggu leader bertindak.

---

## Opsi A — Room owner + cap (tersimpan sebagai alternatif)

1. Host keluar saat game **SUDAH mulai** → room ownerless, kelar 1x, lalu hancur + semua kembali ke lobby. Masih **LOBBY** → hancur saat itu juga.
2. Disconnect: ownerless setelah **grace 60 detik**.
3. Cap **4 room PER JENIS GAME** (total 16).
4. Bot room solo **DIKECUALIKAN** dari cap.
5. Room ke-5 **DITOLAK** kecuali ada room hancur.
6. Notif "room rubuh karena owner disconnected" saat room ownerless hancur.

### Celah + tambalan Opsi A (design-level, belum diputuskan)

| Celah | Tambalan |
|-------|----------|
| A1 — Host salah pencet keluar di lobby, room hancur untuk semua | Modal keluar host di lobby beri peringatan khusus ("Kamu host — room akan dihancurkan") |
| A2 — Host kembali di detik ke-61 ke room yang sekarat | Host asli rejoin sebelum game kelar → kepemilikan kembali, room selamat (melunakkan grace 60 detik — perlu ACC karena ubah aturan 1) |
| A3 — Pesan "owner disconnected" tidak akurat saat host sengaja keluar | Dua pesan: "room rubuh karena owner keluar" (sengaja) vs "owner disconnected" (grace habis) |
| A4 — Vote "main lagi" sia-sia di room ownerless | Di room ownerless, tombol main lagi dimatikan + peringatan sejak awal ("room akan dihancurkan setelah game ini") |

---

## Perbandingan singkat

| | Opsi A | Opsi B |
|---|---|---|
| Ukuran | ~200 baris, 1 malam | ~700–1000 baris, beberapa hari |
| Risiko regresi | Rendah | Tinggi (210 tes butuh update) |
| Masalah inti | Tetap ada, cuma didokumentasikan (room rubuh by design) | Hilang (room tidak pernah mati karena pemain) |
| Cara main | Tidak berubah (buat room, share kode, host start) | Berubah (pilih room, Ready, countdown) |

---

## Implementasi Fase 1 — SELESAI (5 Nov 2026, branch `room-rules-opsi-b`)

- **Server:** `game/rooms.js` — `provisionPool()` (16 room, nama Red/Blue/Green/Yellow), `leaderId` ganti `hostId`, `ready` Set + countdown di room, pool room tidak pernah hancur. `server.js` — dealer (`maybeStartLobbyCountdown` / `maybeStartDecisionCountdown` / `dealerStartGame`, countdown 5 detik), decision jadi Ready-loop 30 detik (`DECISION_MS` 60→30), pesan baru `ready` / `leader_takeover` / `leader_takeover_response` / `leader_kick` / `set_uno_mode`, `create_room` / `start_game` / `decide` dihapus, `handleStartGame` dihapus (dealer pakai `startSession(room, { fresh })`), `resetPoolRoom()` untuk UNO no-organics. `game/validate.js` — validator baru + hapus yang lama.
- **Klien:** `public/app.js` + `index.html` + `style.css` — list room bernama, lobby Ready + chip ✓ Siap + badge 👑 Leader + tombol Kick (leader) + Ambil Alih Leader + countdown dealer, mode UNO dikirim leader via `set_uno_mode`, panel decision pakai `ready`.
- **Tes:** **223/223 lolos** (`npm test`), `npm run check` lolos. File baru `test/room_pool.test.js` (10 tes: pool + dealer + leader + kick + takeover + pesan lama ditolak). Tes lama diperbarui: `session`, `ludo_server`, `takeover`, `uno_leave`, `rooms`, `truth`, `ludo_multiplayer`, 4 file sim.
- **Yang TIDAK berubah:** engine 4 game, 4 aturan AFK/leave, room solo bot, `hello`/`rejoin`, grace 60 detik, takeover 18 detik.

### Bug baru yang ditemukan selama pembangunan (dicatat atas perintah Sensei)

| # | Bug | Status |
|---|-----|--------|
| 1 | `provisionPool()` — kode Map key ≠ field `room.code` (room tidak bisa di-`get` dari list) | ✅ Ditemukan di test drive Arona, diperbaiki sebelum commit |
| 2 | **Bot filler Ludo masuk roster decision** sebagai voter `pending` yang tidak pernah bisa vote → decision Ludo tidak pernah selesai lebih awal, selalu menunggu timeout penuh (pre-existing, sejak rebuild Ludo 4 Nov) | ✅ Diperbaiki di `enterDecision` (bot dikeluarkan dari room sebelum roster dibangun) |
| 3 | **Countdown decision tidak dicek saat un-Ready** — `maybeStartDecisionCountdown` hanya dipanggil saat `ready: true`, sehingga pemain terakhir yang menolak tidak pernah memicu countdown → sesi baru tidak pernah mulai (bug di kode baru Arona, ditemukan tes SESI + skrip debug) | ✅ Diperbaiki (cek di kedua edge) |
| 4 | **`unoPlayerLeavesRoom` menghancurkan pool room** — path no-organics memanggil `rooms.destroy()` tanpa syarat; pool room yang kehabisan organik akan hilang selamanya | ✅ Diperbaiki (`resetPoolRoom()` — reset ke lobby kosong) |

### Bug baru dari verifikasi browser 2 pemain (5 Nov 20:42–20:56, Blue Room)

| # | Bug | Status |
|---|-----|--------|
| 5 | **Tombol Terima/Tolak modal takeover tidak pernah mengirim response** — modal memakai properti `fn:` padahal `showModal()` memanggil `a.onClick` (satu-satunya caller yang pakai `fn`). Accept/decline mati total di UI browser; takeover hanya bisa lewat auto-accept 30 detik | ✅ Diperbaiki (`fn` → `onClick`) + tes `leader_takeover_resolved` |
| 6 | **Modal takeover tidak tertutup saat auto-accept** — server hanya kirim `lobby_update`, klien tidak punya handler penutup; modal nyangkut 90+ detik dan memblokir lobby | ✅ Diperbaiki (pesan baru `leader_takeover_resolved`, klien `hideModalUnlessConfirm()`) |
| 7 | **Kick tidak bisa dites di browser otomatis** — tombol Kick pakai `confirm()` native yang di-auto-dismiss harness browser (8 klik tanpa efek, tanpa dialog/toast); server-side kick lolos unit test, untuk user asli kemungkinan besar normal | ✅ Diganti ke modal tema `showModal` (seperti konfirmasi Keluar) supaya bisa dites + konsisten |
| 8 | Kapasitas room Catur tampil 0/8 (seharusnya 0/2) | ✅ Diperbaiki (`SEATS` per game di `rooms.js`, tampil di list + lobby) |
| 9 | Countdown dealer sempat tampil "6" (jam device vs server selisih ~1 detik, `Math.ceil`) | ✅ Diperbaiki (clamp ke `countdownSecs` dari server; decision juga clamp ke `decisionSecs`) |
| 10 | Toast "Sesi tidak ditemukan" muncul saat buka Profil (restore session mati setelah server restart) | ✅ Diperbaiki (error ini dipulihkan diam-diam tanpa toast) |
| 11 | Teks leader "atur mode di bawah" muncul juga di lobby Catur (tidak ada mode selector) | ✅ Diperbaiki (teks per game: UNO/Truth sebut mode/aturan, Catur/Ludo hanya kick) |
| 12 | Label tombol Ready "Siap Main ✓" saat BELUM Ready (membingungkan — StgDua kira sudah Ready) | ✅ Diperbaiki (belum Ready: "Siap Main" tanpa ✓) |
| 13 | **Panel game-over tampilkan "Seri!" meski ada pemenang** — `public/app.js:1367` menambahkan `<p>Seri!</p>` tanpa syarat untuk game non-Ludo non-UNO; game Catur yang berakhir "Waktu habis" menampilkan "🏆 Pemenang: StgDua" DAN "Seri!" bersamaan (diamati ronde 2, game 2) | ✅ Diperbaiki (commit 3bd0fa2, staging ?v=6): "Seri!" hanya bila `!m.winnerNickname` |
| 14 | **Tombol "Menyerah" (resign Catur) tak berefek di browser otomatis** — `public/app.js:3095` pakai `confirm()` native yang di-auto-dismiss harness (artefak yang sama seperti Kick ronde 1); route server `chess_resign` + validator ADA, jadi untuk user manusia normal. Akibat: alur resign → decision → rematch belum bisa diverifikasi end-to-end di browser | ✅ Diperbaiki (commit 3bd0fa2, staging ?v=6): ganti ke modal tema `showModal` ("Menyerah?" / "Ya, menyerah" / "Batal") — ACC Sensei 22:43 |

### Retest decision (5 Nov 22:47–22:49, Red Room UG9YJE, staging ?v=6) — SEMUA LOLOS ✅

- ✅ Menyerah → modal tema "Menyerah?" → "Ya, menyerah" → game berakhir langsung → panel decision "Game Selesai! / Menyerah / 🏆 Pemenang: StgDua" TANPA baris "Seri!" (kedua sisi)
- ✅ Keduanya klik "Main Lagi" serentak → game baru mulai dalam ~5 dtk, papan fresh, timer reset (kedua sisi)
- ⚠️ Selisih kecil: panel TesterStaging tulis "Sisa waktu: 60 detik", StgDua "29 detik" — akar: nilai awal statis di `index.html:540` (60, sisa DECISION_MS lama); timer asli 30 dtk (interval 1 dtk memperbaikinya). Diperbaiki jadi 30 (commit ff325ea, ikut deploy berikutnya)
- Status Opsi B Fase 1: seluruh alur terverifikasi di browser staging — pool + list bernama + Ready + countdown 5 dtk + kick + takeover auto-accept (+ modal tutup sendiri) + resign + decision rematch. Satu-satunya yang belum teramati langsung: klik "Terima" takeover (mekanisme sama persis dengan modal Kick + Menyerah yang terbukti jalan; server-side lolos unit test). Produksi tetap beku ?v=1.

### Verifikasi ulang ronde 2 (5 Nov 21:13–21:37, Green Room TR928K, staging ?v=5)

- ✅ Kick end-to-end (modal tema → "Ya, kick" → toast "Kamu dikeluarkan…" → rejoin)
- ✅ Kapasitas list 0/2 untuk Catur (kedua sisi)
- ✅ Countdown mulai dari 5, tidak pernah 6 (kedua sisi); teks leader lobby Catur benar
- ✅ Takeover auto-accept + modal tutup sendiri — TERBUKTI dari kedua sisi (modal tiba 21:27, badge pindah, modal hilang sendiri ≤30 dtk)
- ⚠️ Takeover accept (klik "Terima"): MASIH belum teramati langsung — TesterStaging tidak pernah melihat modal (leadership sudah pindah saat lobby kembali terlihat); StgDua melihat badge pindah tapi tidak bisa membedakan klik Terima vs auto-accept. Mekanismenya (showModal + onClick) SAMA PERSIS dengan kick yang terbukti jalan
- ❌ Decision rematch (keduanya klik "Main Lagi" → game baru): BELUM terverifikasi — game 1 berakhir karena timer giliran habis (resign tak terkirim, lihat bug #14), panel decision muncul tapi kedaluwarsa 30 dtk tanpa diklik; game 2 berakhir "Waktu habis", StgDua klik "Main Lagi" tapi TesterStaging tidak → kembali ke lobby. Panelnya sendiri tampil dan kliknya bekerja (StgDua mengkliknya)
- ⚠️ Anomali minor: Ready TesterStaging sempat hilang sendiri di lobby saat menunggu ~60 dtk — penyebab BELUM terbukti (dugaan: WS putus diam-diam + grace reconnect 60 dtk habis, atau double-toggle tombol; server tidak mencatat disconnect). Mesin dealer/ready selebihnya terbukti jalan

## Yang masih menunggu keputusan Sensei

- [x] Pilihan akhir: **Opsi B** (diputuskan 5 Nov 20:05)
- [x] Tambalan B2, B3, B5, B6 (diputuskan 20:04–20:10, lihat tabel)
- [x] Gas Fase 1 (5 Nov 20:10) — **selesai, staging menunggu verifikasi**
- [ ] Tambalan A2 (Opsi A — alternatif, tidak relevan selama Opsi B dipakai)
- [ ] Fix bug overlay AFK (1 baris — `ludoRenderAfkOverlay()` dipanggil dari `renderLudo()`, bukan hanya `ludoRefreshInputs()`; menunggu kata Sensei)
