# Hasil kerja: marginpilot

Cabang lokal `final/public-demo`. Di-push 25 Desember 2026; belum ada pull request.
**Pasar pinjamannya tiruan.** Tidak ada uang asli dan tidak ada jaringan utama.

## Yang sudah jalan, dengan bukti

- Demo berjalan tanpa dompet, uang atau kunci. Setiap pengunjung punya pasar tiruan sendiri, dan halaman pulih kalau server dimulai ulang.
- Tiga serangan bisa dicoba di halaman: perintah tersembunyi, jumlah di atas anggaran, dan alamat yang salah. Halaman menunjukkan aturan dan galat kontrak yang menolaknya.
- README punya tabel klaim dan bukti. Dua transaksi Sepolia di sana sudah dibaca ulang dari dua node publik.
- ~~Bukti dari clone baru: `bash scripts/verify-all.sh` → hijau, 270 test TypeScript lulus, **test kontrak dilewati**.~~ Sudah lama: lihat `docs/PROGRESS.md`.
- Pemeriksaan browser di Edge pada lebar 390 dan 1440 px: lulus, tanpa galat di konsol.
- Pemeriksa terpisah menemukan 4 masalah penting. Semuanya sudah diperbaiki, masing-masing dengan tes yang gagal dulu.

## Yang belum

- ~~**149 test kontrak tidak dijalankan**, karena Foundry tidak ada di komputer ini. Catatan hijau terakhir dari 28 Oktober 2026.~~ Sudah dijalankan: lihat `docs/PROGRESS.md`. Kode kontraknya tidak diubah.
- **Belum ada satu pun jalan dengan model asli** (syarat R5). Perintahnya siap dan dites dengan model tiruan, tetapi butuh kuncimu.
- Demo belum online, image Docker belum pernah dibuat, dan CI di GitHub belum pernah jalan.
- Tanda tangan lewat MetaMask asli belum pernah dicoba.

Empat masalah kecil yang diketahui dan garis akhir PRD ada di akhir `docs/PROGRESS.md`.

## Yang harus kamu lakukan

Langkah lengkapnya ada di `docs/HUMAN.md`.

1. ~~Pasang Foundry dan jalankan test kontrak.~~ Sudah selesai. Urutan terbaru ada di `docs/HUMAN.md`.
2. Push (butuh izin `workflow`), buka pull request, tunggu `verify` hijau.
3. Buat kunci model dengan batas biaya, lalu rekam satu jalan.
4. Pasang demo di Fly.io (berbayar tiap bulan), lalu taruh alamatnya di README.
5. Pastikan nama tim di README benar.
