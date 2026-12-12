// A3 — loader kerentanan server + endpoint /api/triage (urutan prioritas, tanpa nilai mentah).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadVulnerability } from '../server/vulnerability.js'
import { createHandler } from '../server/routes.js'

function fakeRes() {
  return {
    status: null,
    headers: null,
    body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers; return this },
    end(data) { this.body = data ?? ''; return this },
  }
}

test('loadVulnerability: berkas hilang/JSON rusak/bukan array → [] (tahan rusak, tidak throw)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vuln-'))
  assert.deepEqual(loadVulnerability(path.join(dir, 'tak-ada.json')), [])
  fs.writeFileSync(path.join(dir, 'rusak.json'), '{"kampungId": "terpotong')
  assert.deepEqual(loadVulnerability(path.join(dir, 'rusak.json')), [])
  fs.writeFileSync(path.join(dir, 'objek.json'), '{"kecamatanId": "bukan-array"}')
  assert.deepEqual(loadVulnerability(path.join(dir, 'objek.json')), [])
})

test('loadVulnerability: entri tanpa kunci wilayah / tanpa kkPerDesil array dibuang', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vuln-'))
  const file = path.join(dir, 'vulnerability.json')
  fs.writeFileSync(file, JSON.stringify([
    { kecamatanId: 'bintang', sumber: 'Pemkab', kkPerDesil: [10, 5, 2, 1], berlakuSampai: '2027-06-30' },
    { kkPerDesil: [10, 5, 2, 1] }, // tanpa kunci wilayah → dibuang
    { kecamatanId: 'ketol' }, // tanpa kkPerDesil array → dibuang
    null,
  ]))
  const list = loadVulnerability(file)
  assert.equal(list.length, 1)
  assert.equal(list[0].kecamatanId, 'bintang')
})

function triageHandler(loadVulnerability) {
  return createHandler({
    loadVulnerability,
    hazardsAllGet: async () => ({
      retrievedAt: '2026-12-13T00:00:00.000Z',
      worst: 'n/a',
      locations: [
        { id: 'celala', worst: 'rendah', levels: { banjir: 'rendah' } },
        { id: 'bintang', worst: 'bahaya', levels: { banjir: 'bahaya' } },
        { id: 'ketol', worst: 'bahaya', levels: { banjir: 'bahaya' } },
        { id: 'takengon', worst: 'waspada', levels: { banjir: 'waspada' } },
        { id: 'linge', worst: 'ekstrem', levels: { banjir: 'ekstrem' } },
        { id: 'bies', worst: 'n/a', levels: { banjir: 'n/a' } },
      ],
    }),
  })
}

const KER = [
  { kecamatanId: 'bintang', sumber: 'Pemkab', periode: '2026', kkPerDesil: [300, 90, 30, 5], berlakuSampai: '2027-06-30' },
  { kecamatanId: 'ketol', sumber: 'BPBD', periode: '2026', kkPerDesil: [500, 60, 20, 2], berlakuSampai: '2027-06-30' },
]

test('/api/triage: hanya id + prioritas + n/a — nilai mentah KK/desil tidak pernah keluar', async () => {
  const handler = triageHandler(() => KER)
  const res = fakeRes()
  await handler({ url: '/api/triage', method: 'GET', headers: {} }, res)
  const body = JSON.parse(res.body)
  assert.equal(res.status, 200)
  assert.equal(body.count, body.kandidat.length)
  // urutan: ekstrem dulu, lalu bahaya (ketol 500 > bintang 300), waspada
  assert.deepEqual(body.kandidat.map((k) => k.id), ['linge', 'ketol', 'bintang', 'takengon'])
  assert.deepEqual(body.kandidat.map((k) => k.prioritas), ['n/a', 1, 2, 'n/a'])
  assert.equal(body.tersembunyi, 2) // rendah + n/a tersaring tahap 1
  for (const k of body.kandidat) {
    assert.deepEqual(Object.keys(k).sort(), ['id', 'level', 'prioritas'])
    assert.ok(!('kkRentan' in k) && !('kkPerDesil' in k))
  }
})

test('/api/triage: loader bawaan (berkas runtime tidak ada) → semua prioritas n/a, tetap 200', async () => {
  // Tanpa injeksi loader: handler memakai loadVulnerability default yang membaca
  // server/data/vulnerability.json (gitignored, tidak ada di lingkungan uji).
  const res = fakeRes()
  await triageHandler()({ url: '/api/triage?levelMin=bahaya', method: 'GET', headers: {} }, res)
  const body = JSON.parse(res.body)
  assert.equal(res.status, 200)
  // semua 'n/a' → urutan dalam kelas jatuh ke urutan id (bintang < ketol)
  assert.deepEqual(body.kandidat.map((k) => k.id), ['linge', 'bintang', 'ketol'])
  for (const k of body.kandidat) assert.equal(k.prioritas, 'n/a')
})

test('/api/triage: ?hazard= memakai level bahaya itu, bukan worst', async () => {
  const handler = createHandler({
    loadVulnerability: () => [],
    hazardsAllGet: async () => ({ locations: [
      { id: 'bintang', worst: 'rendah', levels: { longsor: 'bahaya', banjir: 'rendah' } },
      { id: 'ketol', worst: 'waspada', levels: { longsor: 'waspada', banjir: 'bahaya' } },
    ] }),
  })
  const res = fakeRes()
  await handler({ url: '/api/triage?hazard=longsor', method: 'GET', headers: {} }, res)
  const body = JSON.parse(res.body)
  assert.deepEqual(body.kandidat.map((k) => k.id), ['bintang', 'ketol'])
  assert.deepEqual(body.kandidat.map((k) => k.level), ['bahaya', 'waspada'])
})

test('/api/triage: levelMin tak dikenal → 400', async () => {
  const res = fakeRes()
  await triageHandler()({ url: '/api/triage?levelMin=punya-sendiri', method: 'GET', headers: {} }, res)
  assert.equal(res.status, 400)
})
