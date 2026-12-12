// A3 — triage dua tahap: murni, offline (tanpa jaringan, tanpa jam nyata lewat `now`).
import test from 'node:test'
import assert from 'node:assert/strict'
import { triage, kkRentan, kerentananBerlaku, indeksKerentanan } from '../src/domain/triage.js'
import { normalizeLevel } from '../src/domain/hazards/levels.js'

const NOW = '2026-12-13T00:00:00Z'
const V = (id, kk, berlakuSampai = '2027-06-30') => ({
  kecamatanId: id, sumber: 'Pemkab (agregat resmi)', periode: '2026',
  kkPerDesil: kk, berlakuSampai,
})

test('kkRentan: desil 1 bawaan; null di desil manapun → n/a (bukan 0); bentuk rusak → n/a', () => {
  assert.equal(kkRentan({ kkPerDesil: [120, 40, 20, 10] }), 120)
  assert.equal(kkRentan({ kkPerDesil: [120, 40, 20, 10] }, { termasukDesilTinggi: true }), 190)
  assert.equal(kkRentan({ kkPerDesil: [120, null, 20, 10] }), 120) // desil >1 tak dibaca bawaan
  assert.equal(kkRentan({ kkPerDesil: [120, null, 20, 10] }, { termasukDesilTinggi: true }), 'n/a')
  assert.equal(kkRentan({ kkPerDesil: [] }), 'n/a')
  assert.equal(kkRentan({}), 'n/a')
  assert.equal(kkRentan({ kkPerDesil: [null] }), 'n/a')
  assert.equal(kkRentan({ kkPerDesil: [-5] }), 'n/a')
})

test('kerentanan kedaluwarsa tidak dipakai (bukan dianggap 0 KK rentan)', () => {
  assert.equal(kerentananBerlaku(V('bintang', [10]), NOW), true)
  assert.equal(kerentananBerlaku(V('bintang', [10], '2026-11-30'), NOW), false)
  assert.equal(kerentananBerlaku({}, NOW), false)
})

test('triage tahap 1: level < waspada tersaring; tahap 2: urut KK rentan di dalam kelas sama', () => {
  const wilayah = [
    { id: 'celala', level: 'rendah' },
    { id: 'bintang', level: 'bahaya' },
    { id: 'ketol', level: 'bahaya' },
    { id: 'takengon', level: 'waspada' },
    { id: 'linge', level: 'ekstrem' },
  ]
  const ker = [
    V('bintang', [300, 90, 30, 5]),
    V('ketol', [500, 60, 20, 2]),
    V('linge', [80, 10, 0, 0]),
    V('takengon', [200, 50, 10, 0], '2026-11-30'), // kedaluwarsa → n/a
  ]
  const r = triage(wilayah, ker, { now: NOW })
  // celala (rendah) tersaring; ekstrem (linge) di atas bahaya; ketol (500) sebelum bintang (300)
  assert.deepEqual(r.kandidat.map((x) => x.id), ['linge', 'ketol', 'bintang', 'takengon'])
  assert.equal(r.tersembunyi, 1)
  assert.deepEqual(r.kandidat.map((x) => x.prioritas), [1, 1, 2, null]) // takengon kedaluwarsa → prioritas null
  assert.equal(r.kandidat[3].kkRentan, 'n/a')
  assert.ok(r.kandidat[3].alasan.some((a) => a.includes('kerentanan n/a')))
})

test('kerentanan tidak pernah menaikkan level: level keluaran = level hazard, bukan dari KK', () => {
  const r = triage(
    [{ id: 'bies', level: 'rendah' }],
    [V('bies', [9999, 0, 0, 0])],
    { now: NOW },
  )
  assert.equal(r.kandidat.length, 0) // tetap tersaring walau sangat rentan
  assert.equal(r.tersembunyi, 1)
})

test('tanpa pemetaan kampung (sentra tak cocok) → n/a, tidak error', () => {
  const r = triage([{ id: 'rusipantara', level: 'bahaya' }], [V('bintang', [10])], { now: NOW })
  assert.equal(r.kandidat[0].kkRentan, 'n/a')
  assert.equal(r.kandidat[0].prioritas, null)
})

test('bidang mentah (sumber/periode/kkPerDesil) tidak bocor ke kandidat publik', () => {
  const r = triage([{ id: 'bintang', level: 'bahaya' }], [V('bintang', [10, 2, 1, 0])], { now: NOW })
  const k = r.kandidat[0]
  const izin = new Set(['id', 'level', 'kkRentan', 'prioritas', 'sumberKerentanan', 'alasan'])
  for (const key of Object.keys(k)) assert.ok(izin.has(key), `field tak diizinkan: ${key}`)
  assert.ok(!('kkPerDesil' in k) && !('berlakuSampai' in k))
})

test('indeksKerentanan: kunci kampungId menang atas kecamatanId; entri ganda terakhir dipakai', () => {
  const idx = indeksKerentanan(
    [
      { kecamatanId: 'x', kampungId: 'k1', kkPerDesil: [5], berlakuSampai: '2027-01-01' },
      { kecamatanId: 'x', kkPerDesil: [9], berlakuSampai: '2027-01-01' },
    ],
    { now: NOW },
  )
  assert.equal(idx.get('k1').kkRentan, 5)
  assert.equal(idx.get('x').kkRentan, 9)
})

test('prioritas konsisten walau urutan input wilayah diacak', () => {
  const wil = (arr) => arr.map((id) => ({ id, level: 'bahaya' }))
  const ker = [V('a', [10]), V('b', [20]), V('c', [30])]
  const r1 = triage(wil(['a', 'b', 'c']), ker, { now: NOW })
  const r2 = triage(wil(['c', 'b', 'a']), ker, { now: NOW })
  assert.deepEqual(r1.kandidat.map((x) => x.id), ['c', 'b', 'a'])
  assert.deepEqual(r2.kandidat.map((x) => x.id), ['c', 'b', 'a'])
})

test('normalizeLevel dari modul levels tetap sumber kebenaran (tidak duplikasi skala)', () => {
  assert.equal(normalizeLevel('Bahaya Tinggi'), 'bahaya')
})
