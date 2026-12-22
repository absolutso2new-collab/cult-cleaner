import { hashIp, readOwnToken } from '../crypto'
import type { Env } from '../types'
import { HttpError } from '../types'
import { dayOf, json, nowSec, readJson, str } from '../util'
import { formatHits, hostOf, webSearch } from '../search'
import { hashHwid, hashHwid2, findDeviceLicense } from '../device'
import { licenseState } from './client'

/**
 * ИИ-ассистент через сервер: ключ Groq лежит только в секретах Worker и в программу не попадает.
 * Сервер выбирает модель по уровню, считает дневные лимиты и при сбое Groq сам переключается на резервный сервис.
 */

type TierId = 'lite' | 'flash' | 'pro'

interface TierDef {
  id: TierId
  /** Название, которое видит пользователь. */
  label: string
  /** Модель Groq (меняется здесь, без выпуска новой версии программы). */
  model: string
  effort?: 'low' | 'medium'
  /** Потолок ответа. У моделей gpt-oss в него входят и «мысли», поэтому запас большой. */
  maxTokens: number
  /** Запросов в день на устройство: без лицензии и с PRO. */
  free: number
  pro: number
  /** Общий дневной запас ключа по этой модели (у Groq на модель около 1000 запросов в день). */
  globalCap: number
}

export const TIERS: Record<TierId, TierDef> = {
  lite: { id: 'lite', label: 'Flash Lite', model: 'openai/gpt-oss-20b', effort: 'low', maxTokens: 1500, free: 30, pro: 200, globalCap: 900 },
  flash: { id: 'flash', label: 'Flash', model: 'qwen/qwen3.8-27b', maxTokens: 1500, free: 15, pro: 100, globalCap: 900 },
  pro: { id: 'pro', label: 'Pro', model: 'openai/gpt-oss-120b', effort: 'medium', maxTokens: 2500, free: 0, pro: 50, globalCap: 900 }
}
const TIER_IDS = Object.keys(TIERS) as TierId[]

/** Всего запросов в сутки с одного IP (защита от подмены идентификатора устройства). */
const IP_DAILY_CAP = 300
const MAX_MESSAGES = 12
const MAX_MESSAGE_CHARS = 4000
const MAX_TOTAL_CHARS = 10_000

/** Поиск в интернете: сколько раз в день на устройство, общий запас на всех и сколько кругов «поиск → ответ» за один вопрос. */
const SEARCH_FREE = 10
const SEARCH_PRO = 60
const SEARCH_GLOBAL = 1500
const MAX_SEARCH_ROUNDS = 2

interface ChatMsg {
  role: 'user' | 'assistant'
  content: string
}

export async function handleAi(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Только POST.')
  const body = await readJson(request)
  return url.pathname === '/api/v1/ai/usage' ? usage(env, body) : chat(request, env, body)
}

/* ------------------------------------ лимиты ------------------------------------ */

/**
 * PRO-лимиты получает устройство с действующей лицензией. Если клиент прислал токен, он обязан быть подписан нами,
 * выдан именно этому устройству и этой лицензии. Без токена (старые версии программы) пускаем по базе,
 * пока не включён AI_REQUIRE_TOKEN=1.
 */
async function isProDevice(env: Env, body: Record<string, unknown>, hwid: string, hash: string, now: number): Promise<boolean> {
  const found = await findDeviceLicense(env, hash, await hashHwid2(env, body))
  if (!found || licenseState(found.lic, now) !== 'pro') return false
  const raw = str(body.token, 2048)
  if (raw) {
    const token = await readOwnToken(env, raw, now)
    return token !== null && token.hwid === hwid && token.lid === found.lic.id
  }
  return env.AI_REQUIRE_TOKEN !== '1'
}

/** Атомарно занимает одну единицу лимита: вставка или +1 проходят, только пока счётчик меньше limit. */
async function reserve(env: Env, day: string, subject: string, tier: string, limit: number): Promise<boolean> {
  if (limit <= 0) return false
  const r = await env.DB.prepare(
    `INSERT INTO ai_usage (day, subject, tier, n) VALUES (?, ?, ?, 1)
     ON CONFLICT (day, subject, tier) DO UPDATE SET n = n + 1 WHERE n < ?`
  )
    .bind(day, subject, tier, limit)
    .run()
  return (r.meta.changes ?? 0) > 0
}

async function refund(env: Env, day: string, subject: string, tier: string): Promise<void> {
  await env.DB.prepare('UPDATE ai_usage SET n = n - 1 WHERE day = ? AND subject = ? AND tier = ? AND n > 0')
    .bind(day, subject, tier)
    .run()
}

async function usageOf(env: Env, day: string, hash: string, pro: boolean) {
  const { results } = await env.DB.prepare('SELECT tier, n FROM ai_usage WHERE day = ? AND subject = ?')
    .bind(day, `d:${hash}`)
    .all<{ tier: string; n: number }>()
  const used = new Map(results.map((r) => [r.tier, r.n]))
  return {
    pro,
    tiers: TIER_IDS.map((id) => {
      const limit = pro ? TIERS[id].pro : TIERS[id].free
      return { id, label: TIERS[id].label, limit, used: Math.min(used.get(id) ?? 0, limit), locked: limit === 0 }
    })
  }
}

async function usage(env: Env, body: Record<string, unknown>): Promise<Response> {
  const { hwid, hash } = await hashHwid(env, body)
  const now = nowSec()
  const pro = await isProDevice(env, body, hwid, hash, now)
  return json({ ok: true, ...(await usageOf(env, dayOf(now), hash, pro)) })
}

/* ------------------------------------- чат ------------------------------------- */

async function chat(request: Request, env: Env, body: Record<string, unknown>): Promise<Response> {
  const { hwid, hash } = await hashHwid(env, body)
  const tierId = str(body.tier, 8) as TierId
  const def = TIERS[tierId]
  if (!def) throw new HttpError(400, 'bad_tier', 'Неизвестный уровень модели.')
  const messages = cleanMessages(body.messages)
  const wantWeb = body.web === true

  const now = nowSec()
  const day = dayOf(now)
  const pro = await isProDevice(env, body, hwid, hash, now)
  const limit = pro ? def.pro : def.free
  if (limit === 0) throw new HttpError(403, 'needs_pro', `Уровень ${def.label} доступен с лицензией PRO.`)

  const subject = `d:${hash}`
  if (!(await reserve(env, day, subject, tierId, limit))) {
    const u = await usageOf(env, day, hash, pro)
    return json(
      {
        ok: false,
        error: 'limit',
        message: `Дневной лимит уровня ${def.label} исчерпан (${limit} из ${limit}). Он обновится в 03:00 по Москве, а пока можно выбрать другой уровень.`,
        usage: u
      },
      429
    )
  }
  const ip = `ip:${await hashIp(env, request)}`
  if (!(await reserve(env, day, ip, '*', IP_DAILY_CAP))) {
    await refund(env, day, subject, tierId)
    throw new HttpError(429, 'ip_limit', 'С вашего адреса сегодня слишком много запросов к ассистенту. Попробуйте завтра.')
  }

  const web: WebCtx | null = wantWeb ? makeWeb(env, day, subject, pro) : null
  const result = await generate(env, def, {
    web: buildSystemPrompt(body.context, tierId, wantWeb),
    plain: buildSystemPrompt(body.context, tierId, false)
  }, messages, day, web)
  if (!result) {
    // ничего не получилось: запрос пользователю не засчитываем
    await Promise.all([refund(env, day, subject, tierId), refund(env, day, ip, '*')])
    return json({ ok: false, error: 'unavailable', message: 'Нейросеть сейчас недоступна. Попробуйте через минуту.' }, 502)
  }

  if (Math.random() < 0.02) {
    await env.DB.prepare('DELETE FROM ai_usage WHERE day < ?').bind(dayOf(now - 3 * 86400)).run()
  }
  return json({
    ok: true,
    reply: result.reply,
    provider: result.provider,
    modelLabel: result.provider === 'groq' ? result.label : 'резервный сервис',
    sources: result.provider === 'groq' && web ? web.sources : [],
    usage: await usageOf(env, day, hash, pro)
  })
}

/* --------------------------------- поиск в интернете --------------------------------- */

interface WebCtx {
  /** Источники, на которые опирался ответ (для подписи под сообщением). */
  sources: { title: string; url: string; host: string }[]
  search: (query: string) => Promise<string>
}

const WEB_TOOL = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Поиск в интернете. Нужен для свежих или точных данных: версии и новости драйверов и игр, цены, конкретная модель железа или код ошибки, то, что пользователь просит найти. Для общих знаний не используй.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Короткий конкретный запрос, лучше с моделью устройства или номером ошибки.' } },
      required: ['query']
    }
  }
} as const

function makeWeb(env: Env, day: string, subject: string, pro: boolean): WebCtx {
  const sources: WebCtx['sources'] = []
  return {
    sources,
    async search(query) {
      const q = query.trim()
      if (!q) return 'Пустой запрос. Ответь без поиска.'
      if (!(await reserve(env, day, subject, 'web', pro ? SEARCH_PRO : SEARCH_FREE))) {
        return 'Дневной лимит поиска в интернете исчерпан. Ответь без поиска и коротко скажи об этом.'
      }
      if (!(await reserve(env, day, 'search', 'web', SEARCH_GLOBAL))) {
        await refund(env, day, subject, 'web')
        return 'Поиск сейчас перегружен. Ответь без поиска и коротко скажи об этом.'
      }
      const hits = await webSearch(env, q)
      if (hits.length === 0) {
        await Promise.all([refund(env, day, subject, 'web'), refund(env, day, 'search', 'web')])
        return 'Поиск ничего не нашёл или недоступен. Ответь без него и коротко скажи об этом.'
      }
      for (const h of hits.slice(0, 3)) {
        if (sources.length < 4 && !sources.some((s) => s.url === h.url)) sources.push({ title: h.title, url: h.url, host: hostOf(h.url) })
      }
      return formatHits(q, hits)
    }
  }
}

function queryOf(call: ToolCall): string {
  try {
    const q = (JSON.parse(call.function.arguments || '{}') as { query?: unknown }).query
    return typeof q === 'string' ? q : ''
  } catch {
    return ''
  }
}

function cleanMessages(raw: unknown): ChatMsg[] {
  if (!Array.isArray(raw)) throw new HttpError(400, 'bad_messages', 'Нет сообщений.')
  let list: ChatMsg[] = []
  for (const m of raw) {
    if (!m || typeof m !== 'object') continue
    const role = (m as { role?: unknown }).role
    const content = str((m as { content?: unknown }).content, MAX_MESSAGE_CHARS)
    if ((role === 'user' || role === 'assistant') && content) list.push({ role, content })
  }
  list = list.slice(-MAX_MESSAGES)
  let total = list.reduce((n, m) => n + m.content.length, 0)
  while (list.length > 1 && total > MAX_TOTAL_CHARS) total -= (list.shift() as ChatMsg).content.length
  if (list.length === 0 || list[list.length - 1].role !== 'user') {
    throw new HttpError(400, 'bad_messages', 'Последним должно быть сообщение пользователя.')
  }
  return list
}

/** Правила ответа и формат: чат узкий и не рисует таблицы, поэтому модель должна писать коротко и простым текстом. */
function buildSystemPrompt(rawContext: unknown, tier: TierId, web: boolean): string {
  const c = (rawContext && typeof rawContext === 'object' ? rawContext : {}) as Record<string, unknown>
  const cpu = str(c.cpu, 80) || 'неизвестен'
  const gpus = str(c.gpus, 140) || 'неизвестна'
  const os = str(c.os, 60) || 'Windows'
  const ram = int0(c.ramGb, 1, 1024)
  const score = int0(c.score, 0, 100)
  const mode =
    tier === 'pro'
      ? 'Глубже разбирай причины и порядок действий, но без воды; объём зависит от вопроса.'
      : tier === 'lite'
        ? 'Совсем коротко: не больше 4 пунктов.'
        : 'По делу и без воды.'
  const internet = web
    ? 'Интернет: у тебя есть инструмент web_search. Вызывай его, когда нужны свежие или точные данные: версии и новости драйверов и игр, цены, конкретная модель железа или код ошибки, то, что просят найти. На общие вопросы отвечай без поиска. Запрос пиши коротко и конкретно, с моделью устройства. После поиска отвечай по найденному, коротко и без ссылок в тексте: источники приложение покажет само. Никогда не говори, что у тебя нет доступа в интернет.'
    : 'Доступа в интернет сейчас нет. Если без свежих данных не ответить, скажи это одной фразой и предложи включить поиск кнопкой с глобусом под полем ввода.'
  return `Ты — ассистент Cult Cleaner, утилиты для чистки и настройки Windows. Сегодня ${new Date().toISOString().slice(0, 10)}.
ПК пользователя: процессор ${cpu}; видеокарта ${gpus}; ОЗУ ${ram ? `${ram} ГБ` : 'неизвестно'}; ОС ${os}; применено рекомендованных настроек в программе: ${score ?? 0}%.
Режим: ${mode}

Как отвечать:
1. Коротко. Обычный ответ — 1–4 предложения или до 5 пунктов. Подробно и пошагово пиши, только если об этом просят («подробно», «пошагово», «разбери»).
2. Сначала суть, потом детали. Без вступлений вроде «Конечно» и «Отличный вопрос», без пересказа вопроса и без итогов в конце.
3. Оформление: простой текст. Короткие абзацы и, если нужно, список из строк, начинающихся с «- » или «1. ». Жирным (**…**) выделяй только названия настроек, кнопок и программ, короткие команды пиши в строке в \`обратных кавычках\`. Запрещены: таблицы, символы | и ---, заголовки с #, горизонтальные линии, эмодзи, HTML-теги вроде <br> и вложенные списки.
4. Скрипты, конфиги и команды длиннее одной строки всегда отдавай блоком из трёх обратных кавычек с названием языка (powershell, bat, python, json, reg и т.д.): приложение покажет его карточкой с кнопками «Копировать» и «Скачать». Пояснения пиши до или после блока, а внутри только код и короткие комментарии на русском. Текст-пояснение никогда не помещай внутрь блока без символа комментария.
5. Окно чата узкое: никаких длинных строк и разметки ради красоты.
6. Железо пользователя упоминай, только когда это важно для ответа, и не пересказывай его характеристики.
7. Не знаешь или не уверен — скажи одной фразой. Не выдумывай версии, цены, характеристики и пункты меню.
8. Отвечай только про Windows, компьютер, игры, драйверы, сеть и работу Cult Cleaner. На остальное коротко откажи.
9. В программе есть разделы: «Обзор», «Очистка мусора», «Приложения», «Автозагрузка», «Анализ диска», «Дубликаты», «Твики и профили», «Инструменты», «Исправления», «Ассистент» и «Параметры». Других не называй.
${internet}`
}

function int0(v: unknown, min: number, max: number): number | null {
  const n = typeof v === 'number' ? v : Number.parseInt(String(v ?? ''), 10)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : null
}

/* ----------------------------- Groq и резервный сервис ----------------------------- */

/** Пока модель или ключ «отдыхают» после ошибки, к ним не обращаемся (память изолята Worker). */
const pausedUntil = new Map<string, number>()
const ALL_PAUSE = 'all'

interface Generated {
  reply: string
  provider: 'groq' | 'reserve'
  label: string
}

interface Prompts {
  /** Для Groq: с правилами про поиск, если он включён. */
  web: string
  /** Для резервного сервиса: он искать не умеет, поэтому правила про поиск там другие. */
  plain: string
}

async function generate(env: Env, def: TierDef, prompts: Prompts, messages: ChatMsg[], day: string, web: WebCtx | null): Promise<Generated | null> {
  const key = env.GROQ_API_KEY?.replace(/[^!-~]/g, '') // защита от BOM/пробелов в секрете
  if (key && (pausedUntil.get(ALL_PAUSE) ?? 0) < Date.now()) {
    // Сначала выбранная модель, при сбое остальные модели Groq по близости уровня.
    const order = [def, ...TIER_IDS.filter((t) => t !== def.id).sort((a, b) => Math.abs(TIER_IDS.indexOf(a) - TIER_IDS.indexOf(def.id)) - Math.abs(TIER_IDS.indexOf(b) - TIER_IDS.indexOf(def.id))).map((t) => TIERS[t])]
    for (const d of order) {
      if ((pausedUntil.get(d.id) ?? 0) > Date.now()) continue
      if (!(await reserve(env, day, 'groq', d.id, d.globalCap))) continue // общий запас этой модели на сегодня выбран
      const r = await askGroq(env, key, d, prompts.web, messages, day, web)
      if (r.ok) return { reply: r.text, provider: 'groq', label: def.label }
      await refund(env, day, 'groq', d.id)
      if (r.status === 401 || r.status === 403) {
        pausedUntil.set(ALL_PAUSE, Date.now() + 10 * 60_000) // ключ не принимается: Groq не долбим
        break
      }
      if (r.status === 429) pausedUntil.set(d.id, Date.now() + Math.max(30, Math.min(r.retryAfter, 600)) * 1000)
    }
  }
  const reply = await callReserve(prompts.plain, messages)
  return reply ? { reply, provider: 'reserve', label: 'резервный сервис' } : null
}

interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}
/** Сообщение в формате OpenAI: обычное, с вызовом инструмента или с его результатом. */
type Turn = Record<string, unknown>
type GroqResult = { ok: true; text: string; toolCalls: ToolCall[] } | { ok: false; status: number; retryAfter: number }

/** Один вопрос пользователя: модель может сама позвать поиск до MAX_SEARCH_ROUNDS раз, затем обязана ответить. */
async function askGroq(
  env: Env,
  key: string,
  d: TierDef,
  system: string,
  messages: ChatMsg[],
  day: string,
  web: WebCtx | null
): Promise<{ ok: true; text: string } | { ok: false; status: number; retryAfter: number }> {
  const turns: Turn[] = messages.map((m) => ({ role: m.role, content: m.content }))
  let tools = web !== null
  for (let round = 0; ; round++) {
    const useTools = tools && round < MAX_SEARCH_ROUNDS
    if (round > 0) await reserve(env, day, 'groq', d.id, Number.MAX_SAFE_INTEGER) // повторные обращения тоже считаются у Groq
    let r = await callGroq(key, d, system, turns, useTools)
    if (!r.ok && useTools && r.status === 400) {
      // модель не справилась с инструментом: отвечаем без поиска
      tools = false
      r = await callGroq(key, d, system, turns, false)
    }
    if (!r.ok) return r
    if (!web || !useTools || r.toolCalls.length === 0) {
      return r.text ? { ok: true, text: r.text } : { ok: false, status: 502, retryAfter: 0 }
    }
    turns.push({ role: 'assistant', content: r.text || null, tool_calls: r.toolCalls })
    const calls = r.toolCalls.slice(0, 2)
    const results = await Promise.all(calls.map((c) => web.search(queryOf(c))))
    calls.forEach((c, i) => turns.push({ role: 'tool', tool_call_id: c.id, content: results[i] }))
  }
}

async function callGroq(key: string, d: TierDef, system: string, turns: Turn[], withSearch: boolean): Promise<GroqResult> {
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: d.model,
        messages: [{ role: 'system', content: system }, ...turns],
        temperature: 0.5,
        max_completion_tokens: d.maxTokens,
        ...(d.effort ? { reasoning_effort: d.effort } : {}),
        ...(withSearch ? { tools: [WEB_TOOL], tool_choice: 'auto' } : {})
      }),
      signal: AbortSignal.timeout(25_000)
    })
    if (!res.ok) console.warn('groq', d.id, res.status)
    if (!res.ok) return { ok: false, status: res.status, retryAfter: Number(res.headers.get('retry-after')) || 0 }
    const data = (await res.json()) as { choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] } }[] }
    const msg = data.choices?.[0]?.message
    const toolCalls = (msg?.tool_calls ?? []).filter((c) => c?.function?.name === 'web_search')
    const text = cleanReply(msg?.content)
    return text || toolCalls.length ? { ok: true, text, toolCalls } : { ok: false, status: 502, retryAfter: 0 }
  } catch (e) {
    console.warn('groq', d.id, 'fetch failed', String(e))
    return { ok: false, status: 0, retryAfter: 0 }
  }
}

/** Бесплатный сервис без ключа: включается, когда Groq недоступен или запас ключа на сегодня выбран. */
async function callReserve(system: string, messages: ChatMsg[]): Promise<string | null> {
  try {
    const res = await fetch('https://text.pollinations.ai/openai', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'openai', messages: [{ role: 'system', content: system }, ...messages], temperature: 0.7 }),
      signal: AbortSignal.timeout(25_000)
    })
    if (!res.ok) console.warn('reserve', res.status)
    if (!res.ok) return null
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    return cleanReply(data.choices?.[0]?.message?.content) || null
  } catch (e) {
    console.warn('reserve fetch failed', String(e))
    return null
  }
}

function cleanReply(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim().slice(0, 12_000)
}
