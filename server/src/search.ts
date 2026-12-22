import type { Env } from './types'

/**
 * Поиск в интернете для ассистента. Бесплатного поискового API без ключа нет, поэтому порядок такой:
 * 1) Tavily, если в секретах Worker лежит TAVILY_API_KEY (стабильно, есть бесплатный тариф);
 * 2) облегчённая выдача DuckDuckGo, 3) обычная выдача Brave (ключ не нужен, но разметка может измениться, а при частых запросах бывает 429).
 */

export interface SearchHit {
  title: string
  url: string
  snippet: string
}

const MAX_HITS = 5
const CACHE_MS = 10 * 60_000
const cache = new Map<string, { exp: number; hits: SearchHit[] }>()

export async function webSearch(env: Env, rawQuery: string): Promise<SearchHit[]> {
  const query = rawQuery.replace(/\s+/g, ' ').trim().slice(0, 200)
  if (query.length < 2) return []
  const key = query.toLowerCase()
  const hit = cache.get(key)
  if (hit && hit.exp > Date.now()) return hit.hits

  const tavily = env.TAVILY_API_KEY?.replace(/[^!-~]/g, '')
  let hits = tavily ? await viaTavily(tavily, query) : []
  if (hits.length === 0) hits = await viaDuckDuckGo(query)
  if (hits.length === 0) hits = await viaBrave(query)

  if (hits.length > 0) {
    if (cache.size > 200) cache.clear()
    cache.set(key, { exp: Date.now() + CACHE_MS, hits })
  }
  return hits
}

/** Выдача в виде короткого текста для модели: заголовок, адрес сайта и выдержка. */
export function formatHits(query: string, hits: SearchHit[]): string {
  const lines = hits.map((h, i) => `${i + 1}. ${h.title} (${hostOf(h.url)})\n${h.snippet}`)
  return `Результаты поиска по запросу «${query}»:\n\n${lines.join('\n\n')}\n\nОтветь по этим данным коротко. Ссылки в текст не вставляй. Если данных мало или они противоречат друг другу, так и скажи.`
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url.slice(0, 40)
  }
}

async function viaTavily(key: string, query: string): Promise<SearchHit[]> {
  try {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ query, max_results: MAX_HITS, search_depth: 'basic', include_answer: false }),
      signal: AbortSignal.timeout(9000)
    })
    if (!res.ok) {
      console.warn('tavily', res.status)
      return []
    }
    const data = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[] }
    return (data.results ?? [])
      .filter((r) => r.url && r.title)
      .slice(0, MAX_HITS)
      .map((r) => ({ title: clean(r.title ?? '', 140), url: r.url as string, snippet: clean(r.content ?? '', 320) }))
  } catch (e) {
    console.warn('tavily failed', String(e))
    return []
  }
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

async function viaDuckDuckGo(query: string): Promise<SearchHit[]> {
  try {
    const res = await fetch('https://lite.duckduckgo.com/lite/', {
      method: 'POST',
      headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded', 'accept-language': 'ru-RU,ru;q=0.9,en;q=0.7' },
      body: new URLSearchParams({ q: query, kl: 'wt-wt' }),
      signal: AbortSignal.timeout(9000)
    })
    if (!res.ok) {
      console.warn('ddg', res.status)
      return []
    }
    return parseDuckDuckGo(await res.text())
  } catch (e) {
    console.warn('ddg failed', String(e))
    return []
  }
}

/** Разбор облегчённой выдачи DuckDuckGo: ссылка ведёт через их редирект, настоящий адрес лежит в параметре uddg. */
export function parseDuckDuckGo(html: string): SearchHit[] {
  const hits: SearchHit[] = []
  const re = /<a[^>]*href="([^"]+)"[^>]*class='result-link'[^>]*>([\s\S]*?)<\/a>[\s\S]*?class='result-snippet'>([\s\S]*?)<\/td>/g
  for (const m of html.matchAll(re)) {
    let url = decodeEntities(m[1])
    try {
      const u = new URL(url.startsWith('//') ? `https:${url}` : url)
      if (u.hostname.endsWith('duckduckgo.com')) {
        if (u.pathname.startsWith('/y.js')) continue // реклама
        url = u.searchParams.get('uddg') ?? ''
      }
    } catch {
      continue
    }
    if (!/^https?:\/\//.test(url)) continue
    hits.push({ title: clean(m[2], 140), url, snippet: clean(m[3], 320) })
    if (hits.length >= MAX_HITS) break
  }
  return hits
}

async function viaBrave(query: string): Promise<SearchHit[]> {
  try {
    const res = await fetch(`https://search.brave.com/search?q=${encodeURIComponent(query)}&source=web&spellcheck=0`, {
      headers: { 'user-agent': UA, 'accept-language': 'ru-RU,ru;q=0.9,en;q=0.7', accept: 'text/html' },
      signal: AbortSignal.timeout(9000)
    })
    if (!res.ok) {
      console.warn('brave', res.status)
      return []
    }
    return parseBrave(await res.text())
  } catch (e) {
    console.warn('brave failed', String(e))
    return []
  }
}

/** Разбор выдачи Brave. Имена классов у них содержат хэши, поэтому привязка только к началу имён. */
export function parseBrave(html: string): SearchHit[] {
  const hits: SearchHit[] = []
  const blocks = html.split('data-type="web"').slice(1)
  for (const block of blocks) {
    const url = /<a href="(https?:\/\/[^"]+)"/.exec(block)?.[1]
    if (!url || /(^|\.)brave\.com\//.test(url.replace(/^https?:\/\//, ''))) continue
    const title = /class="title[^"]*"[^>]*>([^<]+)</.exec(block)?.[1]
    const snippet = /class="content[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(block)?.[1]
    if (!title) continue
    hits.push({ title: clean(title, 140), url: decodeEntities(url), snippet: clean(snippet ?? '', 320) })
    if (hits.length >= MAX_HITS) break
  }
  return hits
}

function clean(s: string, max: number): string {
  return decodeEntities(s.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
}
