# Kontrak Integritas Data Banjir (P0 adopsi GeoFlux)

**Status:** kontrak kerja · 12 Des 2026 · versi 1
**Cakupan:** transparansi sumber & ketidakpastian pada `/api/flood`, `/api/freshness`, dan kartu banjir.
**Bukan cakupan:** FloodHub (butuh persetujuan Google), DTSEN (butuh data resmi), poligon kampung (butuh batas BIG berizin), LLM.

Aturan tetap: tidak ada perubahan level bahaya atau isi CAP/Telegram dari pekerjaan ini. Semua angka baru bersifat keterangan (metadata), bukan sinyal alarm baru.

## 1. `GET /api/flood` — tambahan aditif

Field lama tidak diubah bentuknya. Tambahan:

```jsonc
{
  "retrievedAt": "2026-12-12T06:43:00.000Z",
  "thresholdsCalibrated": false,          // selalu false sampai validasi lokal cukup
  "freshness": {
    "status": "ok",                      // ok | stale | degraded
    "ageMinutes": 12,                    // null bila retrievedAt tidak terbaca
    "maxAgeMinutes": 180,                // ambang dokumentasi, bukan alarm
    "checkedAt": "2026-12-12T06:55:00.000Z"
  },
  "integrity": {
    "status": "ok",                      // ok | partial | stale | degraded
    "limitations": [],                   // kalimat Indonesia, mis. "1 dari 4 sel memakai nilai terakhir"
    "checkedAt": "2026-12-12T06:55:00.000Z"
  },
  "cells": [
    {
      "id": "outlet",
      "stale": false,
      "integrity": {
        "status": "ok",                  // ok | stale | degraded
        "distanceKm": null,              // jarak ke stasiun ukur; null = tidak ada telemetri sah
        "limitations": [],               // kalimat Indonesia
        "ageMinutes": 12                 // umur data sel; null bila tak diketahui
      },
      "uncertainty": {
        "p25": 12.4, "p75": 18.9,        // m³/s hari ini; null bila tidak tersedia
        "p25Ratio": 0.9, "p75Ratio": 1.4,// rasio terhadap median musiman; boleh null
        "widthRatio": 0.5,               // (p75-p25)/p50 bila p50 > 0, boleh null
        "interpretation": "Rentang 25–75% model: 12,4–18,9 m³/s. Lebar rentang menunjukkan ketidakpastian model, bukan peluang banjir."
      }
    }
  ]
}
```

Ketentuan:
- `status` sel: `stale` bila memakai nilai terakhir; `degraded` bila sel tidak punya data sama sekali; selain itu `ok`.
- `status` global: `degraded` bila `cells.length === 0` atau ada sel `degraded`; `stale` bila semua sel `stale` atau `freshness.status === 'stale'`; `partial` bila sebagian sel bermasalah; selain itu `ok`.
- `limitations` maksimal 4 butir, tanpa duplikat, bahasa Indonesia, menyebut jumlah sel bila relevan.
- Umur data: `(checkedAt - retrievedAt)` dalam menit, dibulatkan ke bawah; `maxAgeMinutes` = 180 (3× siklus 60 menit; TTL cache 60 menit).
- `distanceKm` selalu `null` dan `limitations` memuat "Tidak ada stasiun ukur sungai yang terhubung; nilai berasal dari model GloFAS." — jangan mengarang jarak.
- `uncertainty` dihitung dari `daily.p25`/`daily.p75` pada `todayIdx`, dibulatkan 1 desimal untuk m³/s dan 2 desimal untuk rasio.

## 2. `GET /api/freshness` — baru

```jsonc
{
  "ok": true,
  "checkedAt": "2026-12-12T06:55:00.000Z",
  "summary": { "status": "degraded", "problemCount": 2, "problems": ["alerts", "flood"] },
  "sources": {
    "alerts": {
      "state": "degraded",              // ok | degraded | belum-dimuat
      "fresh": false,
      "retrievedAt": "2026-12-11T07:03:00.000Z",
      "ageMinutes": 1432,
      "consecutiveFailures": 4,         // dari berkas status, 0 bila belum pernah tercatat
      "firstFailureAt": "2026-12-11T09:00:00.000Z",
      "lastFailureAt": "2026-12-12T06:40:00.000Z",
      "status": "stale"                 // ok | stale | degraded | belum-dimuat
    }
  }
}
```

Ketentuan:
- Sumber yang dilaporkan sama dengan `/healthz` (11 kunci: `alerts, imerg, bmkgNowcast, airQuality, hotspots, fireDanger, hazards, quakes, volcano, flood, petabencana`).
- `status` per sumber: `degraded` bila `state === 'degraded'`; `belum-dimuat` bila belum ada cache; `stale` bila `fresh === false` atau `ageMinutes > 180`; selain itu `ok`.
- Penghitung kegagalan beruntun **dipersistensi** ke `server/data/freshness-state.json` (gitignored, boleh dihapus). Setiap pemanggilan `/api/freshness` (dan `/healthz`) mencatat satu observasi: `degraded`/`belum-dimuat` menaikkan `consecutiveFailures`, `ok` mereset ke 0 dan menghapus `firstFailureAt`.
- Tulis atomik (tulis berkas sementara lalu `rename`), tahan berkas rusak (mulai dari kosong), dan jangan pernah melempar error ke pemanggil.
- `summary.status`: `degraded` bila ada sumber `degraded`; `stale` bila ada `stale`; `partial` bila ada `belum-dimuat`; selain itu `ok`.
- Endpoint ini tidak boleh memicu fetch upstream baru; hanya membaca cache/peek yang sudah ada.

## 3. Arsip harian — provenance untuk evaluasi (A6 tahap awal)

`archiveSnapshot` menambah field aditif per snapshot:

```jsonc
{ "at": "...", "hour": 13, "location": "takengon", "worst": "waspada", "levels": {}, "active": [],
  "issuedAt": "2026-12-12T06:00:00.000Z",
  "signals": { "floodCell": "takengon", "floodRetrievedAt": "2026-12-12T05:58:00.000Z", "weatherRetrievedAt": "2026-12-12T05:55:00.000Z" } }
```

- Field `signals` boleh kosong `{}` bila tidak diketahui; **jangan** menebak nilai.
- Arsip lama tanpa field ini harus tetap terbaca (uji regresi).
- Tujuan: kelak bisa menghitung lead time (kapan prakiraan terbit vs kapan kejadian), tanpa mengklaim lead time historis sekarang.

## 4. Kontrak UI (dipakai komponen)

- `FloodCard` menampilkan, di dalam `<details>` yang sudah ada:
  1. pita p25–p75 pada grafik (ganti pita min–maks; legenda: "pita = rentang 25–75% model"), dan angka `p25–p75 m³/s` hari ini;
  2. baris integritas: satu label teks + ikon/aksen, membedakan **tidak sepakat** (belum ada, `null`), **cakupan tidak ada**, dan **sumber kedaluwarsa**;
  3. daftar `limitations` maksimal 3 butir sebagai teks kecil;
  4. catatan "ambang belum dikalibrasi" bila `thresholdsCalibrated === false`.
- Tiga keadaan wajib berbeda secara teks (bukan hanya warna): `stale` → "Pembaruan tertunda", `partial`/`degraded` → "Sebagian data tidak tersedia", `ok` → tidak menampilkan label.
- Tidak ada `text-[Npx]`, `text-xs`, `text-sm`, `truncate`; ukuran memakai token (`text-caption` hanya metadata, `text-body` untuk isi).
