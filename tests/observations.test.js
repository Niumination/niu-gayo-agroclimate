// A7 — ingest observasi lapangan: murni, offline.
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeObservasi, ingestObservasi, observasiPerSegmen, pemetaanStasiun, JENIS_OBSERVASI, STASIUN_DAS } from '../src/domain/observations.js'

const NOW = '2026-12-13T06:00:00Z'
const OK = { stationId: 'AWLR-PEUSANGAN-TAKENGON', observedAt: '2026-12-13T05:30:00Z', jenis: 'mukaAir', nilai: 1.42 }

test('jenis observasi dikenal + satuan kanonis', () => {
  assert.deepEqual(JENIS_OBSERVASI, { mukaAir: 'm', curahHujan: 'mm', debit: 'm3/s' })
})

test('pemetaanStasiun: eksplisit saja — stasiun tak terdaftar → null (bukan titik terdekat)', () => {
  assert.equal(pemetaanStasiun('AWLR-PEUSANGAN-TAKENGON').segmen, 'takengon')
  assert.equal(pemetaanStasiun('STASIUN-MISTERI-DEKAT-OUTLET'), null)
})

test('normalizeObservasi ok: field lengkap (stasiun, waktu, satuan, jenis, mutu) + umur', () => {
  const r = normalizeObservasi(OK, { now: NOW })
  assert.equal(r.ok, true)
  const c = r.catatan
  assert.equal(c.stationId, 'AWLR-PEUSANGAN-TAKENGON')
  assert.equal(c.observedAt, '2026-12-13T05:30:00.000Z')
  assert.equal(c.jenis, 'mukaAir')
  assert.equal(c.unit, 'm')
  assert.equal(c.nilai, 1.42)
  assert.equal(c.quality, 'belum-diverifikasi') // status mutu selalu ada
  assert.equal(c.das, 'peusangan')
  assert.equal(c.segmen, 'takengon')
  assert.equal(c.ageHours, 0.5)
  assert.equal(c.usang, false)
})

test('baris rusak dikumpulkan, tidak throw: tanpa stasiun / waktu / nilai negatif / jenis asing', () => {
  const r = ingestObservasi([
    { ...OK },
    { observedAt: '2026-12-13T05:30:00Z', jenis: 'mukaAir', nilai: 1 },
    { stationId: 'AWS-BMKG-TAKENGON', jenis: 'curahHujan', nilai: 5 }, // tanpa waktu
    { ...OK, nilai: -1 },
    { ...OK, jenis: 'salinity' },
  ], { now: NOW })
  assert.equal(r.catatan.length, 1)
  assert.equal(r.gagal.length, 4)
  assert.ok(r.gagal[0].errors.some((e) => e.includes('stationId')))
  assert.ok(r.gagal[1].errors.some((e) => e.includes('observedAt')))
})

test('stasiun tanpa pemetaan DAS → das/segmen null, dasVerified false (jangan menabrak sel lain)', () => {
  const r = normalizeObservasi({ stationId: 'AWLR-DAS-LAIN-XXX', observedAt: '2026-12-13T05:00:00Z', jenis: 'debit', nilai: 3 }, { now: NOW })
  assert.equal(r.ok, true)
  assert.equal(r.catatan.das, null)
  assert.equal(r.catatan.segmen, null)
  assert.equal(r.catatan.dasVerified, false)
})

test('pemetaan eksplisit menang atas klaim mentah (segmen mentah diabaikan bila stasiun terdaftar)', () => {
  const r = normalizeObservasi({ ...OK, segmen: 'outlet' }, { now: NOW })
  assert.equal(r.catatan.segmen, 'takengon') // dari STASIUN_DAS, bukan klaim mentah
})

test('usang: > maxAgeHours ditandai & digugurkan dari observasiPerSegmen bila abaikanUsang', () => {
  const lama = { stationId: 'AWS-BMKG-BINTANG', observedAt: '2026-12-10T05:00:00Z', jenis: 'curahHujan', nilai: 42 }
  const baru = { stationId: 'AWS-BMKG-BINTANG', observedAt: '2026-12-13T04:00:00Z', jenis: 'curahHujan', nilai: 12 }
  const { catatan } = ingestObservasi([lama, baru], { now: NOW })
  const perSeg = observasiPerSegmen(catatan)
  assert.equal(perSeg.get('bintang').nilai, 12)
  const semua = observasiPerSegmen(catatan, { abaikanUsang: false })
  assert.equal(semua.get('bintang').nilai, 12) // tetap yang terbaru yang dipilih
  const cLama = normalizeObservasi(lama, { now: NOW }).catatan
  assert.equal(cLama.usang, true)
  const perSegTanpaBaru = observasiPerSegmen([cLama])
  assert.equal(perSegTanpaBaru.size, 0) // usang digugurkan, bukan dipakai
})

test('observasiPerSegmen: hanya catatan ber-das+segmen eksplisit yang masuk; stasiun tanpa segmen → tidak ada', () => {
  const { catatan } = ingestObservasi([
    { ...OK },
    { stationId: 'AWS-BMKG-TAKENGON', observedAt: '2026-12-13T05:00:00Z', jenis: 'curahHujan', nilai: 3 },
  ], { now: NOW })
  const perSeg = observasiPerSegmen(catatan)
  assert.equal(perSeg.size, 1)
  assert.ok(perSeg.has('takengon'))
})

test('stasiun terdaftar tetap dasVerified=false sampai dikonfirmasi instansi (sikap: jangan asumsikan)', () => {
  for (const s of STASIUN_DAS) assert.equal(s.dasVerified, false, s.stationId)
})
