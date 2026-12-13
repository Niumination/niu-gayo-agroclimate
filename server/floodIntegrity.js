/**
 * A4 — pelengkap integritas banjir sisi server (adopsi GeoFlux, docs/dev/12-KONTRAK-INTEGRITAS-BANJIR.md).
 *
 * `decorateFlood` menambah field aditif pada payload `/api/flood` (retrievedAt, thresholdsCalibrated,
 * freshness, integrity, integrity+uncertainty per sel) tanpa mengubah field lama maupun level bahaya.
 *
 * `freshnessState` mempersistensi penghitung kegagalan beruntun per sumber ke berkas JSON
 * (gitignored, boleh dihapus): tulis atomik (tmp + rename), tahan berkas rusak, tidak pernah throw.
 */
import fs from 'node:fs'
import path from 'node:path'
import { cellIntegrity, cellUncertainty, floodFreshness, globalIntegrity } from '../src/domain/floodIntegrity.js'

/**
 * Tambah metadata integritas pada payload getFlood (aditif; field lama tidak disentuh).
 * @param {object} data hasil getFlood (retrievedAt, cells, …)
 * @param {{ now?: string }} [opsi]
 */
export function decorateFlood(data, { now = new Date().toISOString() } = {}) {
  if (!data || typeof data !== 'object') return data
  const retrievedAt = data.retrievedAt ?? null
  const freshness = floodFreshness({ retrievedAt, checkedAt: now })
  const cells = (data.cells ?? []).map((cell) => {
    const integrity = cellIntegrity(cell, { retrievedAt, checkedAt: now })
    return { ...cell, integrity, uncertainty: cellUncertainty(cell) }
  })
  const integrity = globalIntegrity({ cells, freshness, checkedAt: now })
  return { ...data, retrievedAt, thresholdsCalibrated: false, freshness, integrity, cells }
}

/** Keadaan penghitung kegagalan beruntun per sumber. */
export function loadFreshnessState(file) {
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (doc && typeof doc === 'object' && doc.sources && typeof doc.sources === 'object') return doc
  } catch { /* berkas baru / rusak → mulai kosong */ }
  return { sources: {} }
}

/**
 * Catat satu observasi keadaan sumber (dipanggil oleh /api/freshness dan /healthz).
 * `degraded`/`belum-dimuat` menaikkan consecutiveFailures; `ok` mereset ke 0 dan menghapus firstFailureAt.
 * Tulis atomik; kegagalan tulis ditelan (best-effort) — pemanggil tidak boleh gagal karena ini.
 */
export function recordFreshnessObservation(sources, file, { now = new Date().toISOString() } = {}) {
  const prev = loadFreshnessState(file)
  const next = { sources: { ...prev.sources } }
  for (const [id, s] of Object.entries(sources ?? {})) {
    const p = prev.sources[id] ?? {}
    const state = s?.state ?? 'ok'
    if (state === 'ok') {
      next.sources[id] = { consecutiveFailures: 0 }
    } else {
      const consecutiveFailures = (p.consecutiveFailures ?? 0) + 1
      next.sources[id] = {
        consecutiveFailures,
        firstFailureAt: p.firstFailureAt ?? now,
        lastFailureAt: now,
      }
    }
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next))
    fs.renameSync(tmp, file)
  } catch { /* best-effort: jangan pernah melempar error ke pemanggil */ }
  return next.sources
}

/** Gabungkan penghitung tersimpan ke tampilan per sumber (tanpa menulis). */
export function withFailureCounters(viewSources, file) {
  const saved = loadFreshnessState(file).sources
  const out = {}
  for (const [id, s] of Object.entries(viewSources ?? {})) {
    const c = saved[id] ?? {}
    out[id] = {
      ...s,
      consecutiveFailures: s?.state === 'ok' ? 0 : (c.consecutiveFailures ?? 0),
      ...(c.firstFailureAt != null && s?.state !== 'ok' ? { firstFailureAt: c.firstFailureAt } : {}),
      ...(c.lastFailureAt != null && s?.state !== 'ok' ? { lastFailureAt: c.lastFailureAt } : {}),
    }
  }
  return out
}

/** 11 kunci sumber yang dilaporkan — sama dengan /healthz. */
export const FRESHNESS_SOURCE_IDS = ['alerts', 'imerg', 'bmkgNowcast', 'airQuality', 'hotspots', 'fireDanger', 'hazards', 'quakes', 'volcano', 'flood', 'petabencana']

const MAX_AGE_MIN = 180

/**
 * Susun payload `/api/freshness` dari tampilan sumber gaya `/healthz` (tanpa fetch upstream).
 * @returns {{ ok: true, checkedAt: string, summary: object, sources: object }}
 */
export function freshnessPayload(viewSources, { now = new Date().toISOString() } = {}) {
  const sources = {}
  for (const id of FRESHNESS_SOURCE_IDS) {
    const s = viewSources?.[id]
    const state = s?.state ?? 'belum-dimuat'
    const fresh = s?.fresh === true
    const retrievedAt = s?.retrievedAt ?? null
    const age = ageMin(retrievedAt, now)
    let status
    if (state === 'degraded') status = 'degraded'
    else if (state === 'belum-dimuat') status = 'belum-dimuat'
    else if (fresh === false || (age != null && age > MAX_AGE_MIN)) status = 'stale'
    else status = 'ok'
    sources[id] = {
      state,
      fresh,
      retrievedAt,
      ageMinutes: age,
      consecutiveFailures: s?.consecutiveFailures ?? 0,
      ...(s?.firstFailureAt != null ? { firstFailureAt: s.firstFailureAt } : {}),
      ...(s?.lastFailureAt != null ? { lastFailureAt: s.lastFailureAt } : {}),
      status,
    }
  }
  const list = Object.entries(sources)
  const degraded = list.filter(([, s]) => s.status === 'degraded').map(([id]) => id)
  const stale = list.filter(([, s]) => s.status === 'stale').map(([id]) => id)
  const belum = list.filter(([, s]) => s.status === 'belum-dimuat').map(([id]) => id)
  const problems = [...degraded, ...stale, ...belum]
  const summary = {
    status: degraded.length ? 'degraded' : stale.length ? 'stale' : belum.length ? 'partial' : 'ok',
    problemCount: problems.length,
    problems,
  }
  return { ok: true, checkedAt: now, summary, sources }
}

function ageMin(fromIso, toIso) {
  if (fromIso == null || toIso == null) return null
  const from = new Date(fromIso).getTime()
  const to = new Date(toIso).getTime()
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null
  return Math.max(0, Math.floor((to - from) / 60_000))
}
