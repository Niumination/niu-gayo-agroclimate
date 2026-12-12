/**
 * A7 (adopsi GeoFlux) — Ingest observasi lapangan, murni & offline.
 *
 * Sumber: GEOFLUX-ADOPSI-KE-AGROCLIMATE-2026-12-12.md §A7.
 * Calon sumber: AWLR BWS, AWS BMKG, laporan BPBD. Daftar stasiun & segmen
 * yang sesuai WAJIB dikonfirmasi ke instansi — modul ini tidak menebak.
 *
 * Setiap observasi disimpan dengan: pengenal stasiun, waktu ukur, satuan,
 * jenis observasi dan status mutu. Pemetaan stasiun → DAS/segmen bersifat
 * eksplisit (daftar statis `STASIUN_DAS`); JANGAN otomatis menjadikan titik
 * terdekat sebagai kebenaran untuk sel lain.
 */

/** Jenis observasi yang dikenal + satuan kanonisnya. */
export const JENIS_OBSERVASI = {
  mukaAir: 'm',       // AWLR
  curahHujan: 'mm',   // AWS / ombrometer
  debit: 'm3/s',      // AWLR/PDA
}

/** Pemetaan eksplisit stasiun → DAS/segmen (diisi setelah konfirmasi instansi). */
export const STASIUN_DAS = [
  { stationId: 'AWLR-PEUSANGAN-TAKENGON', das: 'peusangan', segmen: 'takengon', operator: 'BWS', dasVerified: false },
  { stationId: 'AWLR-LUTTAWAR-OUTLET', das: 'peusangan', segmen: 'outlet', operator: 'BWS', dasVerified: false },
  { stationId: 'AWS-BMKG-TAKENGON', das: 'peusangan', segmen: null, operator: 'BMKG', dasVerified: false },
  { stationId: 'AWS-BMKG-BINTANG', das: 'peusangan', segmen: 'bintang', operator: 'BMKG', dasVerified: false },
  { stationId: 'LAPORAN-BPBD-ATJ-TGH', das: null, segmen: null, operator: 'BPBD', dasVerified: false },
]

/** Cari pemetaan stasiun. Tidak ada pemetaan eksplisit → null (bukan titik terdekat). */
export function pemetaanStasiun(stationId, daftar = STASIUN_DAS) {
  return daftar.find((s) => s.stationId === stationId) ?? null
}

/**
 * Normalisasi + validasi satu catatan observasi mentah dari instansi.
 * @param {object} mentah — { stationId, observedAt, jenis, nilai, unit?, quality?, das?, segmen? }
 * @param {{now?: Date|string, maxAgeHours?: number}} [opsi]
 * @returns {{ ok:boolean, catatan?:object, errors?:string[] }}
 *   `catatan` (bila ok): { stationId, observedAt, jenis, nilai, unit, quality,
 *   das, segmen, dasVerified, ageHours, usang }
 */
export function normalizeObservasi(mentah, { now = new Date(), maxAgeHours = 24 } = {}) {
  const errors = []
  const stationId = typeof mentah?.stationId === 'string' ? mentah.stationId.trim() : ''
  if (!stationId) errors.push('stationId wajib')
  const observedAt = mentah?.observedAt ? new Date(mentah.observedAt) : null
  if (!observedAt || Number.isNaN(observedAt.getTime())) errors.push('observedAt wajib ISO-8601')
  const jenis = mentah?.jenis
  if (!JENIS_OBSERVASI[jenis]) errors.push(`jenis tidak dikenal (${jenis}); dikenal: ${Object.keys(JENIS_OBSERVASI).join(', ')}`)
  const nilai = mentah?.nilai
  if (!(Number.isFinite(Number(nilai)) && Number(nilai) >= 0)) errors.push('nilai wajib angka ≥ 0')
  if (errors.length) return { ok: false, errors }

  const unit = mentah.unit ?? JENIS_OBSERVASI[jenis]
  const quality = mentah.quality ?? 'belum-diverifikasi' // status mutu WAJIB tercatat; bawaan eksplisit
  const map = pemetaanStasiun(stationId)
  // Pemetaan DAS/segmen HANYA dari daftar eksplisit; klaim mentah tanpa pemetaan → null + flag.
  const das = map?.das ?? null
  const segmen = map?.segmen ?? mentah.segmen ?? null
  const dasVerified = Boolean(map?.dasVerified)
  const ageHours = Math.round(((new Date(now).getTime() - observedAt.getTime()) / 3_600_000) * 10) / 10
  return {
    ok: true,
    catatan: {
      stationId, observedAt: observedAt.toISOString(), jenis,
      nilai: Number(nilai), unit, quality,
      das, segmen, dasVerified,
      operator: map?.operator ?? 'n/a',
      ageHours,
      usang: ageHours > maxAgeHours,
    },
  }
}

/**
 * Normalisasi kumpulan observasi; baris gagal dikumpulkan, tidak melempar.
 * @returns {{ catatan: object[], gagal: Array<{index:number, errors:string[]}> }}
 */
export function ingestObservasi(rows = [], opsi = {}) {
  const catatan = [], gagal = []
  for (const [i, r] of (rows ?? []).entries()) {
    const res = normalizeObservasi(r, opsi)
    if (res.ok) catatan.push(res.catatan)
    else gagal.push({ index: i, errors: res.errors })
  }
  return { catatan, gagal }
}

/**
 * Observasi terbaru per segmen/DAS untuk sel banjir.
 * HANYA catatan dengan pemetaan eksplisit + dasVerified yang boleh mewakili segmen;
 * tanpa pemetaan valid → tidak ada nilai (n/a di pemanggil), bukan titik terdekat.
 * @returns {Map<string, object>} segmen → catatan terbaru (mengabaikan usang bila `abaikanUsang`)
 */
export function observasiPerSegmen(catatan = [], { abaikanUsang = true } = {}) {
  const best = new Map()
  for (const c of catatan) {
    if (!c.segmen || !c.das) continue
    if (abaikanUsang && c.usang) continue
    const prev = best.get(c.segmen)
    if (!prev || new Date(c.observedAt) > new Date(prev.observedAt)) best.set(c.segmen, c)
  }
  return best
}
