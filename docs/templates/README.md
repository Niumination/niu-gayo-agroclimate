# Template Data Validasi

Template di `docs/templates/` dan `docs/validation/` adalah **contoh-bukan-nyata** — semua nilai adalah fiktif. Salin, isi dengan data resmi, simpan di lokasi runtime (gitignored).

| Template | Kapan dipakai | Lokasi data nyata |
|---|---|---|
| `docs/validation/events-template.json` | Validasi ambang musiman: `npm run validate:season -- --events <kejadian.json>` (protokol `docs/reference/VALIDATION.md`) | berkas hasil validasi lokal |
| `docs/templates/vulnerability-template.json` | Mengisi data kerentanan agregat untuk triage dua tahap (A3, `src/domain/triage.js`) — jumlah KK rentan per desil per wilayah | `server/data/vulnerability.json` |
| `docs/templates/observasi-template.json` | Mengirim observasi lapangan (muka air, curah hujan, debit) ke ingest A7 (`src/domain/observations.js`) dari AWLR BWS / AWS BMKG / laporan BPBD | jalur ingest runtime; daftar `STASIUN_DAS` di `src/domain/observations.js` diisi setelah konfirmasi BWS/BMKG |

## Peringatan data pribadi

- **File data nyata jangan pernah di-commit.** `server/data/vulnerability.json` dan arsip observasi runtime berada di jalur gitignored — pastikan begitu sebelum mengisi.
- **Tidak pernah berisi data individu**: tidak ada nama, NIK, alamat rumah, atau identitas KK. Hanya agregat per wilayah (kecamatan/kampung) yang boleh masuk sistem; field mentah tidak pernah keluar dari modul.
- `vulnerability.json` hanya menerima agregat resmi dari instansi (Pemkab/BPBD) dengan `sumber`, `periode`, dan `berlakuSampai` tercatat; data kedaluwarsa tidak dipakai.
- `null` pada `kkPerDesil` berarti **tidak diketahui** — jangan ganti dengan 0 (0 berarti tidak rentan).
