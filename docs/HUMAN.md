# Yang hanya bisa dikerjakan pemilik

Urut dari yang paling cepat.

## 1. Pastikan nama di README
1. Buka bagian "Team and roles" di `README.md`. Di sana Dev A = Muhammad Ghiffari, Dev B = Radith.
2. Itu hanya tebakan dari pembagian tugas, karena semua commit memakai satu nama.
3. Tanya Radith: apakah benar, dan apakah namanya boleh ditulis di situ.

## 2. Push dan buka pull request
Baca dulu perubahannya sebelum push.

1. Alamat push di clone ini sengaja dimatikan. Nyalakan lagi: `git remote set-url --push origin https://github.com/muhammadghiffari/marginpilot.git`
2. File baru `.github/workflows/verify.yml` butuh login GitHub dengan izin `workflow`: `gh auth refresh -s workflow`
3. `git push -u origin final/public-demo`
4. Buka pull request.
5. Tunggu cek `verify` hijau. Jangan merge sebelum hijau. Cek ini belum pernah jalan di GitHub.

## 3. Rekam satu run dengan model asli (PRD R5)
1. Buat key di penyedia model. Pasang juga batas belanja (spending limit) di sana.
2. Salin `.env.example` menjadi `.env`.
3. Isi `LLM_PROVIDER`, `LLM_MODEL`, `LLM_BASE_URL` (kompatibel OpenAI, berakhiran `/v1` atau sejenisnya), `LLM_API_KEY`.
4. Isi juga `LLM_INPUT_USD_PER_MTOK` dan `LLM_OUTPUT_USD_PER_MTOK` dari halaman harga penyedia. Batas biaya 1 dolar AS hanya benar kalau kedua harga ini benar.

Baca dulu sebelum menjalankan perintah berbayar di langkah 5 dan 6:
- Run dimulai dengan satu pertanyaan tes kecil. Kalau penyedia tidak mematuhi batas panjang jawaban, run berhenti.
- Kalau run berhenti di pertanyaan tes itu, pilih model atau penyedia lain.
- Penyedia yang patuh saat tes tetapi melanggar sesudahnya masih bisa membuat satu panggilan terlalu mahal. Karena itu batas belanja di penyedia tetap wajib.
- Model yang menolak `max_tokens` atau `temperature: 0` sekarang dikoreksi otomatis. Ini belum pernah dicoba dengan model asli.

5. `pnpm --filter @marginpilot/agent live-run`
6. `pnpm --filter @marginpilot/agent live-run --attack` (run yang sama, tetapi data pasar berisi perintah tersembunyi)

7. Hasilnya ada di `evidence/live-runs/`. Baca dulu.
8. `bash scripts/check-secrets.sh`
9. Kalau bersih, commit. Run yang menunjukkan vault menolak usulan buruk juga hasil yang bagus.

## 4. Taruh demo online
Rencana dan D-046 memakai Fly.io. Satu mesin yang selalu menyala berbayar tiap bulan. Lihat harganya dulu, dan pasang peringatan biaya.

1. Coba container dulu: `docker build -t marginpilot .` lalu `docker run --rm -p 8080:8080 marginpilot`
2. Buka http://localhost:8080. Container ini belum pernah dibuat di komputer ini, karena Docker tidak jalan.
3. Buat akun Fly.io, pasang `flyctl`, lalu `fly auth login`
4. Pilih nama yang masih kosong dan tulis di `fly.toml` (`app = ...`).
5. `fly apps create <name>`
6. `fly deploy --ha=false`. Opsi ini penting: kalau ada dua mesin, pengunjung akan pindah-pindah di antara dua memori.
7. Jangan set secret apa pun. Demo tidak butuh key, dan tidak boleh punya key.
8. Buka alamatnya di jendela privat. Coba: jalankan rescue, tiga serangan, tanda tangani mandate, reset.
9. Tulis alamatnya di baris-baris pertama `README.md`.

Host lain juga bisa: tempat apa saja yang menjalankan satu container di port 8080.
Di sana biarkan `TRUST_PROXY` mati, karena ia mempercayai header yang hanya dipasang Fly.io.
Akibatnya semua pengunjung dihitung sebagai satu alamat. Total untuk mereka semua:
- paling banyak 200 run sekaligus, sesudahnya 10 per menit;
- 50 halaman terbuka dengan update langsung;
- 100 pengunjung baru sekaligus, sesudahnya 6 per menit.

## 5. Kalau mencabut mandate di jaringan tes
Tanda tangan lama yang belum dikirim masih berlaku sampai 1 jam, juga sesudah mandate dicabut (risiko R28).

1. Cabut mandate (`revokeMandate`), lalu tekan tombol pause.
2. Tunggu 1 jam.
3. Cek apakah ada mandate aktif. Kalau ada, cabut lagi.
4. Baru sesudah itu jalankan `unpause`.

## 6. Boleh dihapus, kalau kamu mau (opsional)
Tiga bagian ini tidak dipakai halaman demo. Semuanya masih ada. Tidak perlu dikerjakan sebelum demo.

1. Jalur persetujuan run (`autoExecute: false` dan `/api/run/:id/approve`).
2. Aturan langkah `transitionAction` dan `transitionRun` di `packages/core/src/state-machines.ts`. Hanya dipakai oleh tesnya sendiri.
3. `LiveLlmClient` dan `createLlmClientFromEnv` di `apps/agent/src/llm/provider.ts`. Hanya dipakai oleh tes.
