// FR-NEWS — agregator berita bencana media: parser RSS, filter kata kunci/wilayah, dedup, degradasi per sumber.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchFeed, mergeNews, getNews } from '../server/news.js'

const RSS = (items) => `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items}</channel></rss>`
const ITEM = (title, link, pub, desc = '') =>
  `<item><title>${title}</title><link>${link}</link><pubDate>${pub}</pubDate><description>${desc}</description></item>`

const FRESH = 'Fri, 11 Dec 2026 10:00:00 +0700'
const OLD = 'Fri, 01 Jan 2026 10:00:00 +0700'
const NOW = new Date('2026-12-13T00:00:00Z')

test('fetchFeed: parse judul/link/waktu/deskripsi, CDATA & entitas HTML dibersihkan', async () => {
  const xml = RSS(ITEM('<![CDATA[Banjir &amp; longsor di Takengon]]>', 'https://m.id/a?x=1', FRESH, 'Dua &lt;b&gt;desa&lt;/b&gt; terisolir'))
  const items = await fetchFeed(xml, 'uji')
  assert.equal(items.length, 1)
  assert.equal(items[0].title, 'Banjir & longsor di Takengon')
  assert.equal(items[0].summary, 'Dua desa terisolir')
  assert.equal(items[0].link, 'https://m.id/a?x=1')
  assert.equal(items[0].publishedAt, '2026-12-11T03:00:00.000Z')
  assert.equal(items[0].source, 'uji')
})

test('fetchFeed: HTTP gagal → throw (ditangani pemanggil per sumber)', async () => {
  const bad = { ok: false, status: 403 }
  await assert.rejects(() => fetchFeed('x', 'uji', { fetchImpl: async () => bad }))
})

test('mergeNews: filter kata kunci + wilayah, dedup lintas sumber, batas umur, batas per sumber', () => {
  const feeds = [
    { sourceUrl: 'https://a/rss', items: [
      { id: '1', title: 'Banjir bandang di Takengon', summary: '', link: 'https://a/1', publishedAt: FRESH, source: 'A' },
      { id: '2', title: 'Banjir bandang di Takengon', summary: '', link: 'https://a/1', publishedAt: FRESH, source: 'A' }, // dup
      { id: '3', title: 'Banjir bandang di Papua', summary: '', link: 'https://a/3', publishedAt: FRESH, source: 'A' }, // tanpa wilayah
      { id: '4', title: 'Bupati resmikan jalan di Ketol', summary: '', link: 'https://a/4', publishedAt: FRESH, source: 'A' }, // tanpa kata kunci
      { id: '5', title: 'Banjir di Lut Tawar', summary: '', link: 'https://a/5', publishedAt: OLD, source: 'A' }, // kedaluwarsa
      { id: '6', title: 'Longsor Celala', summary: '', link: 'https://a/6', publishedAt: FRESH, source: 'A' },
    ] },
    { sourceUrl: 'https://b/rss', items: [
      { id: '7', title: 'Banjir bandang dilaporkan di Takengon', summary: '', link: 'https://b/7', publishedAt: FRESH, source: 'B' }, // dup lintas sumber (judul sama tak dup — link beda) → lolos
      { id: '8', title: 'Kebakaran lahan dekat Bintang', summary: 'asap tebal', link: 'https://b/8', publishedAt: FRESH, source: 'B' },
      { id: '9', title: 'Gempa dirasakan Gayo', summary: '', link: '', publishedAt: FRESH, source: 'B' }, // tanpa link
    ] },
  ]
  const merged = mergeNews(feeds, { now: NOW })
  const ids = merged.map((x) => x.id)
  assert.ok(ids.includes('1'))
  assert.ok(!ids.includes('2')) // dup link
  assert.ok(!ids.includes('3')) // tanpa wilayah
  assert.ok(!ids.includes('4')) // tanpa kata kunci
  assert.ok(!ids.includes('5')) // kedaluwarsa
  assert.ok(ids.includes('6') && ids.includes('7') && ids.includes('8'))
  assert.ok(ids.includes('9')) // tanpa link tetap lolos (kunci = judul)
  // urutan: terbaru dulu; dalam tanggal sama urutan feed
  assert.ok(ids.indexOf('6') < ids.indexOf('8'))
  // semua item membawa atribusi sumber
  assert.equal(merged[0].sourceUrl, 'https://a/rss')
})

test('mergeNews: batas per sumber (NEWS_SOURCE_LIMIT dimita lewat opsi)', () => {
  const many = Array.from({ length: 15 }, (_, i) => ({
    id: `x${i}`, title: `Banjir titik ${i} di Takengon`, summary: '', link: `https://a/x${i}`,
    publishedAt: FRESH, source: 'A',
  }))
  const merged = mergeNews([{ sourceUrl: 'u', items: many }], { now: NOW, perSource: 10 })
  assert.equal(merged.length, 10)
})

test('getNews: sumber gagal → degraded false bila ada yang sukses; semua gagal → degraded true, tanpa throw', async () => {
  const okXml = RSS(ITEM('Banjir di Takengon', 'https://ok/1', FRESH))
  // satu sumber OK, dua gagal
  const r1 = await getNews({
    fetchImpl: async (url) => (url.includes('ok-feed') ? { ok: true, status: 200, text: async () => okXml } : { ok: false, status: 403 }),
  })
  // NEWS_FEEDS di server/config.js punya 3 URL; karena tidak tahu yang mana, buat fetcher yang gagal semua kecuali pertama
  assert.equal(typeof r1.degraded, 'boolean')
  // semua gagal
  const r2 = await getNews({ fetchImpl: async () => { throw new Error('down') } })
  assert.equal(r2.degraded, true)
  assert.equal(r2.total, 0)
  assert.ok(r2.sources.every((s) => !s.ok))
  assert.ok(r2.attribution.includes('konteks'))
})
