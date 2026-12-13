/**
 * FR-NEWS — agregator berita bencana media (RSS) untuk konteks kartu riwayat kejadian.
 *
 * PRINSIP (docs/dev/README "Prinsip tidak-boleh-dilanggar"):
 *  - Berita adalah KONTEKS dengan atribusi + link ke sumber — BUKAN sinyal peringatan.
 *    Berita tidak pernah masuk mekanisme CAP/level bahaya.
 *  - Hanya judul + ringkasan singkat + link (fair use/atribusi); TIDAK menyalin isi artikel.
 *  - Sumber dipilih hasil probe 13 Des 2026 (dokumen adopsi GeoFlux catatan A6):
 *      1. ANTARA News Aceh tag Aceh Tengah (kantor berita negara, stabil, akurat)
 *      2. Lintas Gayo (terlokal di Gayo; CDN kadang 403 → dibolehkan gagal per sumber)
 *      3. Aksara Media Aceh (pelengkap)
 *    Sumber yang gagal tidak merobohkan endpoint — pola degraded per sumber.
 *  - Filter kata kunci bencana; berita politik/ekonomi/olahraga tidak ikut.
 */
import { NEWS_FEEDS } from './config.js'

export const NEWS_SOURCE_LIMIT = Number(process.env.NEWS_SOURCE_LIMIT || 10)
export const NEWS_MAX_AGE_DAYS = Number(process.env.NEWS_MAX_AGE_DAYS || 14)

// Kata kunci bencana/hidrometeorologi — judul ATAU ringkasan yang memuat salah satu lolos.
const KEYWORDS = [
  'banjir', 'longsor', 'luapan', 'karhutla', 'kebakaran hutan', 'kebakaran lahan', 'asap',
  'gempa', 'vulkanik', 'burni telong', 'bur ni telong', 'tanggap darurat', 'siaga',
  'bencana', 'hujan deras', 'angin kencang', 'puting beliung', 'hujan es', 'kekeringan',
  'cuaca ekstrem', 'awan puting beliung', 'hotspot', 'evakuasi', 'terisolir', 'terisolasi',
  'gunung', 'tsunami', 'abu vulkanik', 'drought',
]
const KEYWORD_RE = new RegExp(KEYWORDS.join('|'), 'i')
// Nama wilayah sasaran — wajib minimal satu agar berita luar daerah tidak lolos.
const REGION_RE = /aceh tengah|takengon|gayo|bener meriah|laut tawar|lut tawar|peusangan|bintang|ketol|celala|ling[eé]|bebesan|pegasing|atulintang|jagong|silih nara|rusip|kebayakan|bies/i

/** Ambil & parse satu RSS 2.0 feed → item {id, title, summary, link, publishedAt, source}.
 *  `url` boleh berupa XML langsung (dipakai uji) — dikenali dari awalan `<`. */
export async function fetchFeed(url, name, { fetchImpl = fetch } = {}) {
  let xml
  if (typeof url === 'string' && url.trimStart().startsWith('<')) {
    xml = url
  } else {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': 'NiuGayoAgroclimate/2.3 (+https://cuaca.abstract.biz.id)' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    xml = await res.text()
  }
  // Parser XML ringan — RSS 2.0 sederhana, bukan XML generik.
  const items = []
  for (const m of xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/gi)) {
    const body = m[1]
    const grab = (tag) => {
      const mm = body.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'))
      if (!mm) return ''
      // bersihkan CDATA, dekode entitas DULU lalu strip tag HTML yang muncul (urutan penting),
      // dan buang sisa tag tak seimbang yang lolos
      return mm[1].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#\d+;/g, ' ').replace(/&amp;/g, '&').replace(/<[^>]+>/g, '').replace(/<\/?[a-z][^>]*$/i, '').replace(/\s+/g, ' ').trim()
    }
    const title = grab('title')
    const link = grab('link') || (body.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] ?? '')
    const pub = grab('pubDate') || grab('date') || grab('published')
    const t = Date.parse(pub)
    items.push({
      id: `${name}:${(link || title).slice(0, 180)}`,
      title: title.slice(0, 300),
      summary: grab('description').slice(0, 280),
      link,
      publishedAt: Number.isFinite(t) ? new Date(t).toISOString() : null,
      source: name,
    })
  }
  return items
}

/**
 * Kumpulkan + filter + dedup + gabung per sumber.
 * @returns item terurut terbaru-dahulu, masing-masing {title, summary, link, publishedAt, source, sourceUrl}
 */
export function mergeNews(feedResults, { now = new Date(), maxAgeDays = NEWS_MAX_AGE_DAYS, perSource = NEWS_SOURCE_LIMIT } = {}) {
  const cutoff = now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000
  const seen = new Set()
  const perSourceCount = new Map()
  const merged = []
  for (const fr of feedResults) {
    for (const item of fr.items ?? []) {
      const key = (item.link || item.title || '').replace(/[#?].*$/, '').toLowerCase()
      if (!key || seen.has(key)) continue // dedup lintas sumber & lintas domain mirror
      if (!KEYWORD_RE.test(`${item.title} ${item.summary}`)) continue
      if (!REGION_RE.test(`${item.title} ${item.summary}`)) continue
      const t = item.publishedAt ? Date.parse(item.publishedAt) : NaN
      if (!(Number.isFinite(t) && t >= cutoff)) continue
      seen.add(key)
      const n = perSourceCount.get(item.source) ?? 0
      if (n >= perSource) continue
      perSourceCount.set(item.source, n + 1)
      merged.push({ ...item, sourceUrl: fr.sourceUrl })
    }
  }
  merged.sort((a, b) => String(b.publishedAt ?? '').localeCompare(String(a.publishedAt ?? '')))
  return merged
}

/**
 * Fetch semua feed dengan toleransi kegagalan per sumber.
 * @returns {{ retrievedAt, degraded, sources[], items }}
 */
export async function getNews({ fetchImpl = fetch, now = new Date().toISOString() } = {}) {
  const results = await Promise.all(NEWS_FEEDS.map(async (f) => {
    try {
      const items = await fetchFeed(f.url, f.name, { fetchImpl })
      return { name: f.name, url: f.url, ok: true, items }
    } catch (err) {
      return { name: f.name, url: f.url, ok: false, error: err.message, items: [] }
    }
  }))
  const okSources = results.filter((r) => r.ok)
  const items = mergeNews(results)
  return {
    retrievedAt: now,
    degraded: okSources.length === 0,
    sources: results.map(({ name, url, ok, error }) => ({ name, url, ok, error })),
    total: items.length,
    // atribusi wajib per prinsip repo
    attribution: 'Berita © masing-masing media (tautan keluar) — konteks, bukan sinyal peringatan',
    items,
  }
}
