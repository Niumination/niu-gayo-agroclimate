// A4 — kontrak integritas banjir (adopsi GeoFlux, docs/dev/12-KONTRAK-INTEGRITAS-BANJIR.md).
// Fungsi murni domain, pelengkap server (/api/flood aditif + /api/freshness stateful),
// arsip provenance, dan kontrak UI FloodCard.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { register } from 'node:module'
import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'

register('./helpers/jsx-hooks.mjs', import.meta.url)
const { FloodCard } = await import('../src/components/HazardFocusCards.jsx')
import {
  ageMinutes, floodFreshness, cellUncertainty, cellIntegrity, globalIntegrity, snapshotSignals,
  FLOOD_MAX_AGE_MIN, NO_GAUGE_NOTE,
} from '../src/domain/floodIntegrity.js'
import { decorateFlood, loadFreshnessState, recordFreshnessObservation, withFailureCounters, freshnessPayload, FRESHNESS_SOURCE_IDS } from '../server/floodIntegrity.js'
import { archiveSnapshot, getHazardsForLocation } from '../server/hazards.js'
import { createHandler } from '../server/routes.js'

const T0 = '2026-12-12T06:43:00.000Z'
const T1 = '2026-12-12T06:55:00.000Z'

function mkCell(over = {}) {
  const time = ['2026-12-11', '2026-12-12', '2026-12-13']
  return {
    id: 'takengon', name: 'Takengon', stale: false, todayIdx: 1,
    daily: {
      time,
      discharge: [10, 12.45, 14],
      median: [10, 11, 12],
      p25: [8, 12.44, 10],
      p75: [12, 18.9, 16],
      min: [7, 7, 7],
      max: [13, 20, 17],
      climMedian: [11, 12.2, 12],
      climP95: [20, 22, 22],
    },
    today: { date: '2026-12-12', discharge: 12.45, ratio: 1.02, level: 'rendah', exceedsP95: false },
    peak: { date: '2026-12-12', discharge: 12.45, ratio: 1.02, level: 'rendah' },
    levelNext7: 'rendah',
    hasClimatology: true,
    ...over,
  }
}

test('ageMinutes: dibulatkan ke bawah; null bila waktu tidak terbaca', () => {
  assert.equal(ageMinutes(T0, T1), 12)
  assert.equal(ageMinutes('2026-12-12T06:43:59.900Z', '2026-12-12T06:44:00.000Z'), 0)
  assert.equal(ageMinutes(null, T1), null)
  assert.equal(ageMinutes('bukan-iso', T1), null)
})

test('floodFreshness: ok / stale (> 180 menit) / degraded (retrievedAt tak terbaca)', () => {
  assert.equal(FLOOD_MAX_AGE_MIN, 180)
  const f = floodFreshness({ retrievedAt: T0, checkedAt: T1 })
  assert.deepEqual(f, { status: 'ok', ageMinutes: 12, maxAgeMinutes: 180, checkedAt: T1 })
  assert.equal(floodFreshness({ retrievedAt: '2026-12-12T00:00:00.000Z', checkedAt: T1 }).status, 'stale')
  assert.equal(floodFreshness({ retrievedAt: null, checkedAt: T1 }).status, 'degraded')
  assert.equal(floodFreshness({ retrievedAt: null, checkedAt: T1 }).ageMinutes, null)
})

test('cellUncertainty: p25/p75 1 desimal, rasio 2 desimal, widthRatio vs median model, interpretasi Indonesia', () => {
  const u = cellUncertainty(mkCell())
  assert.deepEqual(u, {
    p25: 12.4, p75: 18.9,
    p25Ratio: 1.02, p75Ratio: 1.55,
    widthRatio: 0.59,
    interpretation: 'Rentang 25–75% model: 12,4–18,9 m³/s. Lebar rentang menunjukkan ketidakpastian model, bukan peluang banjir.',
  })
  // tanpa p25/p75 → null semuanya, tanpa interpretasi
  const kosong = cellUncertainty(mkCell({ daily: { time: ['2026-12-12'], discharge: [1] } }))
  assert.equal(kosong.p25, null)
  assert.equal(kosong.interpretation, null)
  assert.equal(cellUncertainty(null), null)
})

test('cellIntegrity: ok / stale (nilai terakhir) / degraded (tanpa data); distanceKm selalu null + catatan tanpa telemetri', () => {
  const ok = cellIntegrity(mkCell(), { retrievedAt: T0, checkedAt: T1 })
  assert.equal(ok.status, 'ok')
  assert.equal(ok.distanceKm, null)
  assert.equal(ok.ageMinutes, 12)
  assert.ok(ok.limitations.includes(NO_GAUGE_NOTE))
  assert.ok(ok.limitations.length <= 4)

  const stale = cellIntegrity(mkCell({ stale: true }), { retrievedAt: T0, checkedAt: T1 })
  assert.equal(stale.status, 'stale')
  assert.ok(stale.limitations.some((l) => /nilai terakhir/.test(l)))

  const deg = cellIntegrity(mkCell({ daily: null }), { retrievedAt: T0, checkedAt: T1 })
  assert.equal(deg.status, 'degraded')
  assert.ok(deg.limitations.some((l) => /tidak tersedia/.test(l)))
})

test('globalIntegrity: degraded / stale / partial / ok + limitations menyebut jumlah sel', () => {
  const ok1 = { integrity: { status: 'ok' } }
  const stale1 = { integrity: { status: 'stale' } }
  const deg1 = { integrity: { status: 'degraded' } }
  assert.equal(globalIntegrity({ cells: [ok1, ok1], freshness: { status: 'ok' }, checkedAt: T1 }).status, 'ok')
  const g1 = globalIntegrity({ cells: [stale1, stale1], freshness: { status: 'ok' }, checkedAt: T1 })
  assert.equal(g1.status, 'stale')
  assert.ok(g1.limitations.some((l) => l.includes('2 dari 2 sel memakai nilai terakhir')))
  assert.equal(globalIntegrity({ cells: [ok1, stale1], freshness: { status: 'ok' }, checkedAt: T1 }).status, 'partial')
  assert.equal(globalIntegrity({ cells: [ok1, deg1], freshness: { status: 'ok' }, checkedAt: T1 }).status, 'degraded')
  assert.equal(globalIntegrity({ cells: [ok1], freshness: { status: 'stale' }, checkedAt: T1 }).status, 'stale')
  assert.equal(globalIntegrity({ cells: [], freshness: { status: 'degraded' }, checkedAt: T1 }).status, 'degraded')
  assert.ok(globalIntegrity({ cells: [], freshness: {}, checkedAt: T1 }).limitations.length > 0)
})

test('decorateFlood: aditif — field lama tetap, tambah thresholdsCalibrated=false, freshness, integrity, per sel', () => {
  const base = { retrievedAt: T0, degraded: false, degradedCells: [], cells: [mkCell()], worst: null, label: 'x', climatology: null }
  const d = decorateFlood(base, { now: T1 })
  // field lama tidak berubah bentuk
  assert.equal(d.label, 'x')
  assert.equal(d.degraded, false)
  assert.deepEqual(d.worst, null)
  assert.equal(d.thresholdsCalibrated, false)
  assert.deepEqual(d.freshness, { status: 'ok', ageMinutes: 12, maxAgeMinutes: 180, checkedAt: T1 })
  assert.equal(d.integrity.status, 'ok')
  assert.deepEqual(d.integrity.limitations, [])
  assert.equal(d.integrity.checkedAt, T1)
  assert.equal(d.cells[0].id, 'takengon')
  assert.deepEqual(d.cells[0].integrity.status, 'ok')
  assert.equal(d.cells[0].uncertainty.p25, 12.4)
  assert.equal(d.cells[0].distanceKm, undefined) // distanceKm hidup di integrity, bukan di akar sel
  assert.equal(d.cells[0].integrity.distanceKm, null)
  // sel stale → global partial, limitation menyebut jumlah
  const s = decorateFlood({ ...base, cells: [mkCell({ stale: true }), mkCell({ id: 'takengon', name: 'Takengon' })] }, { now: T1 })
  assert.equal(s.integrity.status, 'partial')
  assert.ok(s.integrity.limitations.some((l) => l.includes('1 dari 2 sel')))
})

function tmpFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-fresh-'))
  return path.join(dir, name)
}

test('freshness state: dipersistensi, atomik, tahan berkas rusak; ok mereset; degraded menaikkan beruntun', () => {
  const file = tmpFile('freshness-state.json')
  const s1 = { alerts: { state: 'degraded' }, flood: { state: 'ok' } }
  recordFreshnessObservation(s1, file, { now: T0 })
  assert.equal(loadFreshnessState(file).sources.alerts.consecutiveFailures, 1)
  recordFreshnessObservation(s1, file, { now: T1 })
  const saved = loadFreshnessState(file).sources
  assert.equal(saved.alerts.consecutiveFailures, 2)
  assert.equal(saved.alerts.firstFailureAt, T0)
  assert.equal(saved.alerts.lastFailureAt, T1)
  assert.equal(saved.flood.consecutiveFailures, 0)
  assert.equal(saved.flood.firstFailureAt, undefined)
  // ok mereset & menghapus firstFailureAt
  recordFreshnessObservation({ alerts: { state: 'ok' } }, file, { now: '2026-12-12T07:00:00.000Z' })
  const after = loadFreshnessState(file).sources.alerts
  assert.equal(after.consecutiveFailures, 0)
  assert.equal(after.firstFailureAt, undefined)
  // berkas rusak → mulai kosong, tidak throw
  fs.writeFileSync(file, '{bukan json')
  assert.deepEqual(loadFreshnessState(file), { sources: {} })
  recordFreshnessObservation({ flood: { state: 'ok' } }, file)
  assert.equal(loadFreshnessState(file).sources.flood.consecutiveFailures, 0)
})

test('withFailureCounters: gabung penghitung tersimpan; sumber ok selalu 0', () => {
  const file = tmpFile('freshness-state-2.json')
  recordFreshnessObservation({ quakes: { state: 'degraded' }, flood: { state: 'ok' } }, file, { now: T0 })
  recordFreshnessObservation({ quakes: { state: 'degraded' }, flood: { state: 'ok' } }, file, { now: T1 })
  const view = { quakes: { state: 'degraded', fresh: false, retrievedAt: T1 }, flood: { state: 'ok', fresh: true, retrievedAt: T1 } }
  const out = withFailureCounters(view, file)
  assert.equal(out.quakes.consecutiveFailures, 2)
  assert.equal(out.quakes.firstFailureAt, T0)
  assert.equal(out.flood.consecutiveFailures, 0)
})

test('freshnessPayload: 11 kunci, status per sumber, summary; tanpa fetch upstream (view-only)', () => {
  assert.deepEqual([...FRESHNESS_SOURCE_IDS].sort(), ['airQuality', 'alerts', 'bmkgNowcast', 'fireDanger', 'flood', 'hazards', 'hotspots', 'imerg', 'petabencana', 'quakes', 'volcano'])
  const now = '2026-12-12T07:00:00.000Z'
  const view = {
    alerts: { state: 'degraded', fresh: false, retrievedAt: '2026-12-11T07:03:00.000Z', consecutiveFailures: 4, firstFailureAt: '2026-12-11T09:00:00.000Z', lastFailureAt: '2026-12-12T06:40:00.000Z' },
    flood: { state: 'ok', fresh: true, retrievedAt: '2026-12-12T06:55:00.000Z' },
    quakes: { state: 'belum-dimuat' },
  }
  const p = freshnessPayload(view, { now })
  assert.equal(p.ok, true)
  assert.equal(p.checkedAt, now)
  assert.equal(Object.keys(p.sources).length, 11)
  const a = p.sources.alerts
  assert.deepEqual([a.state, a.fresh, a.ageMinutes, a.consecutiveFailures, a.status], ['degraded', false, 1437, 4, 'degraded'])
  assert.equal(a.firstFailureAt, '2026-12-11T09:00:00.000Z')
  assert.equal(a.lastFailureAt, '2026-12-12T06:40:00.000Z')
  assert.equal(p.sources.flood.status, 'ok')
  assert.equal(p.sources.quakes.status, 'belum-dimuat')
  // stale bila fresh=false atau umur > 180 menit
  const p2 = freshnessPayload({ flood: { state: 'ok', fresh: false, retrievedAt: '2026-12-12T06:00:00.000Z' } }, { now })
  assert.equal(p2.sources.flood.status, 'stale')
  assert.equal(p2.summary.status, 'stale')
  assert.ok(p2.summary.problems.includes('flood'))
  const p3 = freshnessPayload({ flood: { state: 'ok', fresh: true, retrievedAt: '2026-12-12T02:00:00.000Z' } }, { now })
  assert.equal(p3.sources.flood.status, 'stale')
  // sumber kosong → belum-dimuat
  const p4 = freshnessPayload({}, { now })
  assert.equal(p4.sources.volcano.status, 'belum-dimuat')
  assert.equal(p4.summary.status, 'partial')
})

test('GET /api/freshness: JSON + header keamanan, tanpa ctx → 503', async () => {
  const fakeRes = () => ({ status: null, headers: null, body: '', writeHead(s, h) { this.status = s; this.headers = h; return this }, end(d) { this.body = d ?? ''; return this } })
  const res = fakeRes()
  await createHandler({ VALID_LOCATIONS: new Set(), LOCATIONS: [] })({ url: '/api/freshness', method: 'GET', headers: {} }, res)
  assert.equal(res.status, 503)
  // dengan ctx minimal
  const file = tmpFile('freshness-state-route.json')
  const handler = createHandler({
    VALID_LOCATIONS: new Set(), LOCATIONS: [],
    freshnessSourcesGet: () => {
      const view = { flood: { state: 'ok', fresh: true, retrievedAt: new Date().toISOString() } }
      recordFreshnessObservation(view, file) // seperti di server/index.js
      return withFailureCounters(view, file)
    },
  })
  const res2 = fakeRes()
  await handler({ url: '/api/freshness', method: 'GET', headers: {} }, res2)
  assert.equal(res2.status, 200)
  const body = JSON.parse(res2.body)
  assert.equal(body.ok, true)
  assert.equal(body.sources.flood.status, 'ok')
  assert.equal(Object.keys(body.sources).length, 11)
  assert.equal(res2.headers['X-Content-Type-Options'], 'nosniff')
  assert.ok(Object.keys(loadFreshnessState(file).sources).length > 0) // observasi tercatat ke berkas
})

test('snapshotSignals: floodCell + retrievedAt dari sumber modul banjir; kosong bila tidak diketahui', () => {
  const row = {
    id: 'takengon',
    hazards: [
      { id: 'cuaca', sources: [{ name: 'Open-Meteo ECMWF IFS', retrievedAt: '2026-12-12T05:55:00.000Z' }] },
      { id: 'banjir', flags: { cell: 'takengon' }, sources: [{ name: 'GloFAS v4 (Copernicus EMS) via Open-Meteo Flood API — debit model', retrievedAt: '2026-12-12T05:58:00.000Z' }, { name: 'Open-Meteo ECMWF IFS (indeks hujan, bukan muka air)', retrievedAt: '2026-12-12T05:55:00.000Z' }] },
    ],
  }
  assert.deepEqual(snapshotSignals(row), { floodCell: 'takengon', floodRetrievedAt: '2026-12-12T05:58:00.000Z', weatherRetrievedAt: '2026-12-12T05:55:00.000Z' })
  assert.deepEqual(snapshotSignals({ hazards: [{ id: 'banjir', flags: {}, sources: [] }] }), {})
  assert.deepEqual(snapshotSignals(null), {})
  assert.deepEqual(snapshotSignals({ hazards: [{ id: 'gempa' }] }), {})
})

test('archiveSnapshot: snapshot baru memuat signals provenance; arsip lama tanpa signals tetap terbaca', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-arch-'))
  const now = '2026-10-15T17:30:00Z' // 00:30 WIB 16 Okt
  const all = {
    retrievedAt: now,
    locations: [{ id: 'takengon', name: 'Takengon', worst: 'waspada', levels: { banjir: 'waspada' }, active: ['banjir'], degraded: false }],
    _full: [{ id: 'takengon', hazards: [{ id: 'banjir', flags: { cell: 'takengon' }, sources: [{ name: 'GloFAS v4 (Copernicus EMS) via Open-Meteo Flood API — debit model', retrievedAt: '2026-12-12T05:58:00.000Z' }, { name: 'Open-Meteo ECMWF IFS (indeks hujan, bukan muka air)', retrievedAt: '2026-12-12T05:55:00.000Z' }] }] }],
  }
  const { file } = archiveSnapshot(all, { now, dir })
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  const snap = doc.snapshots.find((s) => s.location === 'takengon')
  assert.deepEqual(snap.signals, { floodCell: 'takengon', floodRetrievedAt: '2026-12-12T05:58:00.000Z', weatherRetrievedAt: '2026-12-12T05:55:00.000Z' })
  // regresi: snapshot lama tanpa field signals tetap terbaca
  const old = { date: doc.date, snapshots: [{ at: now, hour: 1, location: 'linge', worst: 'rendah', levels: {}, active: [] }] }
  fs.writeFileSync(file, JSON.stringify(old))
  const again = archiveSnapshot({ ...all, locations: [{ id: 'linge', name: 'Linge', worst: 'rendah', levels: {}, active: [], degraded: false }], _full: [{ id: 'linge' }] }, { now, dir })
  const doc2 = JSON.parse(fs.readFileSync(again.file, 'utf8'))
  assert.equal(doc2.snapshots.length, 2) // jam sama → snapshot lama tidak diduplikasi
  assert.ok(doc2.snapshots[0].worst === 'rendah') // snapshot lama utuh
})

test('getHazardsForLocation: modul banjir membawa cell + retrievedAt sehingga provenance terisi (offline, floodGet disuntikkan)', async () => {
  const flood = { retrievedAt: T0, cells: [mkCell()], worst: null }
  const weatherRaw = { current: { time: '2026-12-12T13:00', precipitation: 0, temperature_2m: 20, relative_humidity_2m: 80, wind_gusts_10m: 10, wind_speed_10m: 5 }, hourly: { time: Array.from({ length: 48 }, (_, i) => `2026-12-12T${String(i % 24).padStart(2, '0')}:00`), precipitation: Array(48).fill(0), soil_moisture_0_to_7cm: Array(48).fill(0.3), wind_speed_10m: Array(48).fill(5), wind_gusts_10m: Array(48).fill(10), leaf_wetness_probability: Array(48).fill(0), temperature_2m: Array(48).fill(20) }, daily: { time: ['2026-12-12', '2026-12-13', '2026-12-14'], precipitation_sum: [0, 0, 0], temperature_2m_max: [24, 24, 24], temperature_2m_min: [14, 14, 14] } }
  const data = await getHazardsForLocation('takengon', {
    weatherGet: async () => ({ raw: weatherRaw }),
    floodGet: async () => flood,
    enabled: ['banjir'],
  })
  const banjir = data.hazards.find((h) => h.id === 'banjir')
  assert.ok(banjir)
  assert.equal(banjir.flags.cell, 'takengon')
  const signals = snapshotSignals(data)
  assert.equal(signals.floodCell, 'takengon')
  assert.equal(signals.floodRetrievedAt, T0)
})

test('FloodCard (A4 §4): label integritas berbeda per keadaan, p25–p75 hari ini, catatan ambang, limitations ≤ 3', () => {
  const hazards = { active: [{ id: 'banjir' }], results: [{ id: 'banjir', level: 'waspada', headline: 'h', detail: 'd', advice: {}, flags: { cell: 'takengon' } }] }
  const unc = { p25: 12.4, p75: 18.9, interpretation: 'Rentang 25–75% model: 12,4–18,9 m³/s. Lebar rentang menunjukkan ketidakpastian model, bukan peluang banjir.' }
  const ok = render(h(FloodCard, {
    hazards,
    flood: { cells: [{ ...mkCell(), integrity: { status: 'ok', distanceKm: null, limitations: [] }, uncertainty: unc }], thresholdsCalibrated: false, integrity: { status: 'ok', limitations: [] }, label: 'L' },
  }))
  assert.ok(ok.includes('Rentang 25–75% model'))
  assert.ok(ok.includes('Rentang 25–75% hari ini'))
  assert.ok(ok.includes('12,4–18,9'))
  assert.ok(ok.includes('pita = rentang 25–75% model'))
  assert.ok(ok.includes('Ambang banjir belum dikalibrasi'))
  assert.ok(ok.includes('Tidak ada stasiun ukur sungai'))
  assert.ok(!ok.includes('>Pembaruan tertunda<')) // status ok → tidak ada label integritas
  const stale = render(h(FloodCard, {
    hazards,
    flood: { cells: [{ ...mkCell({ stale: true }), uncertainty: unc }], thresholdsCalibrated: false, integrity: { status: 'stale', limitations: ['1 dari 1 sel memakai nilai terakhir.'] }, label: 'L' },
  }))
  assert.ok(stale.includes('Pembaruan tertunda'))
  assert.ok(stale.includes('1 dari 1 sel memakai nilai terakhir'))
  const partial = render(h(FloodCard, {
    hazards,
    flood: { cells: [{ ...mkCell(), uncertainty: unc }], integrity: { status: 'partial', limitations: ['1 dari 2 sel tidak punya data debit.'] }, label: 'L' },
  }))
  assert.ok(partial.includes('Sebagian data tidak tersedia'))
  // tanpa metadata integritas (payload lama) → tetap render, tidak throw
  const legacy = render(h(FloodCard, { hazards, flood: { cells: [mkCell()], label: 'L' } }))
  assert.ok(legacy.includes('pita = rentang 25–75% model'))
})
