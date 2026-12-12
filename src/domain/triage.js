/**
 * A3 (adopsi GeoFlux) — Kerentanan & triage dua tahap, murni & offline.
 *
 * Sumber: GEOFLUX-ADOPSI-KE-AGROCLIMATE-2026-12-12.md §A3.
 *  - Tahap 1: saring wilayah dengan sinyal fisik memadai (level ≥ waspada).
 *  - Tahap 2: di dalam kelas bahaya yang sama, urutkan jumlah KK rentan terpapar
 *    yang diizinkan, diawali desil 1.
 *  - Kerentanan TIDAK PERNAH menaikkan level bahaya — hanya mengurutkan antrian.
 *  - Nilai tidak dikenal → 'n/a', BUKAN 0 (bukan berarti tidak rentan).
 *  - Data kedaluwarsa (berlakuSampai lewat) → tidak dipakai untuk urutan.
 *
 * Input kerentanan berbentuk agregat resmi per wilayah:
 *   { kampungId?, kecamatanId, sumber, periode, kkPerDesil: [d1..d4|null], berlakuSampai }
 * Tidak ada data individu, nama, NIK, atau alamat rumah — field mentah tidak pernah
 * keluar dari modul ini.
 */
import { LEVEL_ORDER, normalizeLevel } from './hazards/levels.js'

/** Jumlah KK rentan yang diizinkan: desil 1 penuh, desil 2-4 hanya bila `termasukDesilTinggi` (bawaan: tidak). */
export function kkRentan(vuln, { termasukDesilTinggi = false } = {}) {
  const d = vuln?.kkPerDesil
  if (!Array.isArray(d) || d.length === 0) return 'n/a'
  const izinkan = termasukDesilTinggi ? d.length : 1
  let total = 0
  for (let i = 0; i < Math.min(izinkan, d.length); i++) {
    const v = d[i]
    if (v == null) return 'n/a' // satu desil tidak dikenal → agregat tidak bisa dipercaya penuh
    if (!(Number.isFinite(v) && v >= 0)) return 'n/a'
    total += v
  }
  return total
}

/** Kerentanan kedaluwarsa / tanpa masa berlaku → tidak dipakai. */
export function kerentananBerlaku(vuln, now = new Date()) {
  if (!vuln || !vuln.berlakuSampai) return false
  return new Date(vuln.berlakuSampai).getTime() > new Date(now).getTime()
}

/** Kunci wilayah untuk entri kerentanan (kampung bila ada, else kecamatan). */
function kunciWilayah(v) {
  return v.kampungId ?? v.kecamatanId ?? null
}

/** Indeks kerentanan per id wilayah. Hanya entri valid (berlaku) masuk. */
export function indeksKerentanan(entries = [], { now, termasukDesilTinggi } = {}) {
  const idx = new Map()
  for (const e of entries ?? []) {
    const k = kunciWilayah(e)
    if (!k || !kerentananBerlaku(e, now)) continue
    idx.set(k, { kkRentan: kkRentan(e, { termasukDesilTinggi }), sumber: e.sumber ?? 'n/a', periode: e.periode ?? 'n/a' })
  }
  return idx
}

/**
 * Triage dua tahap.
 * @param {Array<{id:string, level:string}>} wilayah — hasil hazard per wilayah/sentra.
 * @param {Array<object>} kerentanan — entri agregat `vulnerability.json`.
 * @param {{now?:Date|string, termasukDesilTinggi?:boolean}} [opsi]
 * @returns {{ kandidat: Array<{id, level, prioritas:number|null, kkRentan, alasan: string[]}>, tersembunyi: number }}
 *   `prioritas` = peringkat di dalam kelas bahaya yang sama (1 = teratas); null bila tanpa data kerentanan.
 *   `kkRentan` = 'n/a' bila tidak ada data — BUKAN 0.
 */
export function triage(wilayah = [], kerentanan = [], { now = new Date(), termasukDesilTinggi = false } = {}) {
  const idx = indeksKerentanan(kerentanan, { now, termasukDesilTinggi })
  const tahap1 = []
  let tersembunyi = 0
  for (const w of wilayah ?? []) {
    const level = normalizeLevel(w.level)
    if (LEVEL_ORDER[level] < LEVEL_ORDER.waspada) { tersembunyi++; continue } // tahap 1: saring
    const v = idx.get(w.id)
    tahap1.push({
      id: w.id,
      level,
      kkRentan: v ? v.kkRentan : 'n/a',
      sumberKerentanan: v ? v.sumber : 'n/a',
      alasan: v ? [] : ['kerentanan n/a — tidak ada data agregat yang berlaku'],
    })
  }
  // Tahap 2: urutkan di dalam kelas bahaya yang sama. Wilayah dengan data kerentanan
  // berlaku didahulukan (KK terbanyak dulu, desil 1 sudah dominan di agregat); 'n/a' di belakang.
  const rank = (x) => {
    if (typeof x.kkRentan !== 'number') return -1 // n/a → paling belakang di kelasnya
    return x.kkRentan
  }
  tahap1.sort((a, b) => (LEVEL_ORDER[b.level] - LEVEL_ORDER[a.level]) || (rank(b) - rank(a)) || a.id.localeCompare(b.id))
  // prioritas per kelas bahaya (1 = teratas dalam kelasnya)
  let kelasSebelumnya = null, nomor = 0
  for (const x of tahap1) {
    if (x.level !== kelasSebelumnya) { kelasSebelumnya = x.level; nomor = 0 }
    x.prioritas = typeof x.kkRentan === 'number' ? ++nomor : null
  }
  return { kandidat: tahap1, tersembunyi }
}
