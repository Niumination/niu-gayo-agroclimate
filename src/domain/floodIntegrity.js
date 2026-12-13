/**
 * A4 — kontrak integritas banjir (adopsi GeoFlux, dokumen docs/dev/12-KONTRAK-INTEGRITAS-BANJIR.md).
 *
 * Semua fungsi di sini MURNI (tanpa jaringan, tanpa berkas, tanpa jam global wajib) dan
 * ADDITIF: tidak ada output yang mengubah level bahaya, skor, atau isi CAP/Telegram.
 * Angka baru = keterangan (metadata), bukan sinyal alarm baru.
 *
 * Aturan kunci:
 *  - `distanceKm` selalu null — tidak ada stasiun ukur sungai yang terhubung; jangan mengarang jarak.
 *  - Umur data = (checkedAt - retrievedAt) dalam menit, dibulatkan ke bawah.
 *  - `limitations` maksimal 4 butir, tanpa duplikat, bahasa Indonesia.
 */

export const FLOOD_MAX_AGE_MIN = 180 // 3× siklus GloFAS 60 menit; ambang dokumentasi, bukan alarm

export const NO_GAUGE_NOTE = 'Tidak ada stasiun ukur sungai yang terhubung; nilai berasal dari model GloFAS.'
export const STALE_NOTE = 'Memakai nilai terakhir karena pengambilan data gagal.'

const fmt1 = (v) => Number(v).toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10)
const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100)

/** Umur data dalam menit (dibulatkan ke bawah); null bila salah satu waktu tidak terbaca. */
export function ageMinutes(fromIso, toIso) {
  if (fromIso == null || toIso == null) return null
  const from = new Date(fromIso).getTime()
  const to = new Date(toIso).getTime()
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null
  return Math.max(0, Math.floor((to - from) / 60_000))
}

/**
 * Kesegaran global `/api/flood`.
 * @returns {{ status: 'ok'|'stale'|'degraded', ageMinutes: number|null, maxAgeMinutes: number, checkedAt: string }}
 */
export function floodFreshness({ retrievedAt, checkedAt, maxAgeMinutes = FLOOD_MAX_AGE_MIN } = {}) {
  const age = ageMinutes(retrievedAt, checkedAt)
  return {
    status: age == null ? 'degraded' : age > maxAgeMinutes ? 'stale' : 'ok',
    ageMinutes: age,
    maxAgeMinutes,
    checkedAt,
  }
}

/**
 * Ketidakpastian ensemble p25–p75 hari ini (todayIdx), dibulatkan 1 desimal (m³/s) dan 2 desimal (rasio).
 * `widthRatio` = (p75 − p25) / p50 (median model) bila p50 > 0.
 * @returns {{ p25, p75, p25Ratio, p75Ratio, widthRatio, interpretation: string|null } | null} null bila sel kosong
 */
export function cellUncertainty(cell) {
  const d = cell?.daily
  if (!d?.time?.length) return null
  const i = Math.max(0, Math.min(d.time.length - 1, cell.todayIdx ?? 0))
  const p25 = d.p25?.[i] ?? null
  const p75 = d.p75?.[i] ?? null
  const median = d.median?.[i] ?? null
  const climMedian = d.climMedian?.[i] ?? null
  const tersedia = p25 != null && p75 != null
  return {
    p25: r1(p25),
    p75: r1(p75),
    p25Ratio: tersedia && climMedian > 0 ? r2(p25 / climMedian) : null,
    p75Ratio: tersedia && climMedian > 0 ? r2(p75 / climMedian) : null,
    widthRatio: tersedia && median > 0 ? r2((p75 - p25) / median) : null,
    interpretation: tersedia
      ? `Rentang 25–75% model: ${fmt1(p25)}–${fmt1(p75)} m³/s. Lebar rentang menunjukkan ketidakpastian model, bukan peluang banjir.`
      : null,
  }
}

/**
 * Integritas satu sel. `degraded` bila sel tidak punya data sama sekali; `stale` bila memakai nilai
 * terakhir; selain itu `ok`. `distanceKm` selalu null (tidak ada telemetri sungai — jangan mengarang).
 * @returns {{ status: 'ok'|'stale'|'degraded', distanceKm: null, limitations: string[], ageMinutes: number|null }}
 */
export function cellIntegrity(cell, { retrievedAt, checkedAt } = {}) {
  const hasData = !!cell?.daily?.time?.length
  const limitations = []
  let status = 'ok'
  if (!hasData) {
    status = 'degraded'
    limitations.push(`Data debit untuk sel ${cell?.name ?? cell?.id ?? '?'} tidak tersedia.`)
  } else if (cell.stale) {
    status = 'stale'
    limitations.push(STALE_NOTE)
  }
  limitations.push(NO_GAUGE_NOTE)
  if (hasData && cellUncertainty(cell)?.interpretation == null) limitations.push('Rentang ketidakpastian p25–p75 belum tersedia dari model.')
  return {
    status,
    distanceKm: null,
    limitations: [...new Set(limitations)].slice(0, 4),
    ageMinutes: ageMinutes(retrievedAt, checkedAt),
  }
}

/**
 * Integritas global `/api/flood` dari keadaan sel + kesegaran.
 * `degraded` bila tidak ada sel atau ada sel degraded; `stale` bila semua sel stale atau kesegaran stale;
 * `partial` bila sebagian sel bermasalah; selain itu `ok`.
 * @returns {{ status: 'ok'|'partial'|'stale'|'degraded', limitations: string[], checkedAt: string }}
 */
export function globalIntegrity({ cells = [], freshness, checkedAt } = {}) {
  const limitations = []
  let status = 'ok'
  const degraded = cells.filter((c) => c.integrity?.status === 'degraded')
  const stale = cells.filter((c) => c.integrity?.status === 'stale')
  const bermasalah = cells.length - cells.filter((c) => c.integrity?.status === 'ok').length
  if (cells.length === 0 || degraded.length > 0) status = 'degraded'
  else if (stale.length === cells.length || freshness?.status === 'stale') status = 'stale'
  else if (bermasalah > 0) status = 'partial'
  if (stale.length > 0) limitations.push(`${stale.length} dari ${cells.length} sel memakai nilai terakhir.`)
  if (degraded.length > 0) limitations.push(`${degraded.length} dari ${cells.length} sel tidak punya data debit.`)
  if (cells.length === 0) limitations.push('Tidak ada sel GloFAS yang berhasil dimuat.')
  return { status, limitations: [...new Set(limitations)].slice(0, 4), checkedAt }
}

/**
 * A4 §3 — provenance untuk arsip harian (dari hasil evaluasi satu sentra).
 * Hanya nilai yang benar-benar tercatat pada sumber modul `banjir`; kosong `{}` bila tidak diketahui — jangan menebak.
 * @param {{ hazards?: Array<object> }} row baris `_full` dari getHazardsAll
 * @returns {{ floodCell?: string, floodRetrievedAt?: string, weatherRetrievedAt?: string }}
 */
export function snapshotSignals(row) {
  const banjir = (row?.hazards ?? []).find((h) => h?.id === 'banjir')
  if (!banjir) return {}
  const sources = banjir.sources ?? []
  const flood = sources.find((s) => /GloFAS/.test(s?.name ?? ''))
  const weather = sources.find((s) => /Open-Meteo/.test(s?.name ?? '') && !/GloFAS/.test(s?.name ?? ''))
  return {
    ...(banjir.flags?.cell ? { floodCell: banjir.flags.cell } : {}),
    ...(flood?.retrievedAt ? { floodRetrievedAt: flood.retrievedAt } : {}),
    ...(weather?.retrievedAt ? { weatherRetrievedAt: weather.retrievedAt } : {}),
  }
}
