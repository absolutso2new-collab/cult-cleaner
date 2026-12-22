import { app } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { aiFetch } from './ai-proxy'
import type { AiChatResponse, AiSource, AiTier, AiUsage, ChatMessage, SpecsInfo } from '../shared/types'
import { getDeviceId, getDeviceId2 } from './device-id'
import { getState } from './local-store'
import { getAiKey } from './secret-store'
import { getServerUrl } from './server-url'

/** Google не отдаёт Gemini API в ряде стран (в том числе в России) без VPN: объясняем это прямо. */
function geminiFail(status: number, text: string): AiChatResponse {
  if (/location is not supported/i.test(text)) {
    return { ok: false, reply: '', error: 'Google не принимает запросы из вашего региона. Подключите прокси в «Ключ нейросети» или выберите Flash/Pro.' }
  }
  return providerFail('Gemini', status, text)
}

/**
 * Ошибка провайдера по личному ключу: короткая русская фраза без JSON. Длинный сырой ответ окно всё равно
 * заменило бы на «Не удалось выполнить действие», и причина (квота, ключ, модель) терялась.
 */
function providerFail(name: string, status: number, text: string): AiChatResponse {
  const say = (error: string): AiChatResponse => ({ ok: false, reply: '', error })
  if (status === 429) return say(`Превышена квота ${name} (код 429). Подождите или выберите другую модель.`)
  if (status === 401 || status === 403 || /api key not valid|invalid api key|api_key_invalid/i.test(text)) {
    return say(`${name} не принял ключ (код ${status}). Проверьте, что ключ скопирован целиком и не отозван.`)
  }
  if (status === 404) return say(`Модель недоступна для вашего ключа (код 404). Выберите другую.`)
  if (status >= 500) return say(`Сервис ${name} временно недоступен (код ${status}). Повторите позже.`)
  return say(`Ошибка ${name} (код ${status}). Проверьте ключ и выбранную модель.`)
}

const TIER_HINT: Record<AiTier, string> = {
  lite: 'Совсем коротко: не больше 4 пунктов.',
  flash: 'По делу и без воды.',
  pro: 'Глубже разбирай причины и порядок действий, но без воды; объём зависит от вопроса.'
}

/** Тот же свод правил, что и на сервере: коротко, простым текстом, без таблиц (чат узкий и их не рисует). */
function buildSystemPrompt(tier: AiTier, specs?: SpecsInfo | null, score: number = 0): string {
  const cpu = specs?.cpu || 'неизвестен'
  const gpu = specs?.gpus?.map((g) => g.model).join(', ') || 'неизвестна'
  const ram = specs?.totalMem ? Math.round(specs.totalMem / (1024 * 1024 * 1024)) : 0
  return `Ты — ассистент Cult Cleaner, утилиты для чистки и настройки Windows. Сегодня ${new Date().toISOString().slice(0, 10)}.
ПК пользователя: процессор ${cpu}; видеокарта ${gpu}; ОЗУ ${ram ? `${ram} ГБ` : 'неизвестно'}; ОС ${specs?.os || 'Windows'}; применено рекомендованных настроек в программе: ${score}%.
Режим: ${TIER_HINT[tier]}

Как отвечать:
1. Коротко. Обычный ответ — 1–4 предложения или до 5 пунктов. Подробно и пошагово пиши, только если об этом просят («подробно», «пошагово», «разбери»).
2. Сначала суть, потом детали. Без вступлений вроде «Конечно» и «Отличный вопрос», без пересказа вопроса и без итогов в конце.
3. Оформление: простой текст. Короткие абзацы и, если нужно, список из строк, начинающихся с «- » или «1. ». Жирным (**…**) выделяй только названия настроек, кнопок и программ, короткие команды пиши в строке в \`обратных кавычках\`. Запрещены: таблицы, символы | и ---, заголовки с #, горизонтальные линии, эмодзи, HTML-теги вроде <br> и вложенные списки.
4. Скрипты, конфиги и команды длиннее одной строки всегда отдавай блоком из трёх обратных кавычек с названием языка (powershell, bat, python, json, reg и т.д.): приложение покажет его карточкой с кнопками «Копировать» и «Скачать». Пояснения пиши до или после блока, а внутри только код и короткие комментарии на русском.
5. Окно чата узкое: никаких длинных строк и разметки ради красоты.
6. Железо пользователя упоминай, только когда это важно для ответа, и не пересказывай его характеристики.
7. Не знаешь или не уверен — скажи одной фразой. Не выдумывай версии, цены, характеристики и пункты меню.
8. Отвечай только про Windows, компьютер, игры, драйверы, сеть и работу Cult Cleaner. На остальное коротко откажи.
9. В программе есть разделы: «Обзор», «Очистка мусора», «Приложения», «Автозагрузка», «Анализ диска», «Дубликаты», «Твики и профили», «Инструменты», «Исправления», «Ассистент» и «Параметры». Других не называй.
Доступа в интернет в этом режиме нет. Если без свежих данных не ответить, скажи это одной фразой.`
}

/**
 * Используется, если свой ключ Gemini есть, но список моделей получить не удалось (сеть, прокси, регион).
 * Сначала берём последний список, который Google отдавал этому компьютеру; если его нет, то псевдонимы
 * `*-latest`: Google сам переводит их на актуальные модели, поэтому они не устаревают, как номера версий.
 */
const GEMINI_STATIC_FALLBACK = ['gemini-pro-latest', 'gemini-flash-latest', 'gemini-flash-lite-latest']

export const GEMINI_DEFAULT_MODEL = 'gemini-flash-latest'

const MODELS_CACHE = 'cc-gemini-models.json'
const MODEL_ID = /^gemini-[a-z0-9.-]+$/i

function cachedGeminiModels(): string[] {
  try {
    const raw = JSON.parse(readFileSync(join(app.getPath('userData'), MODELS_CACHE), 'utf-8')) as unknown
    const list = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && MODEL_ID.test(x)) : []
    return list.length > 0 ? list : GEMINI_STATIC_FALLBACK
  } catch {
    return GEMINI_STATIC_FALLBACK
  }
}

function rememberGeminiModels(list: string[]): void {
  try {
    writeFileSync(join(app.getPath('userData'), MODELS_CACHE), JSON.stringify(list))
  } catch {
    /* кэш не критичен */
  }
}

interface GeminiModelEntry {
  name?: string
  supportedGenerationMethods?: string[]
}

/** Вместо имени модели: пользователь выбрал уровень Cult Cleaner, свой ключ в этом запросе не трогаем. */
const SERVER_ONLY = 'server'

/** Ключ Gemini: по привычному началу AIza или по тому, что провайдер определён при сохранении (формат ключей Google менялся). */
function isGeminiKey(apiKey: string): boolean {
  return apiKey.startsWith('AIza') || apiKey.startsWith('AQ.') || getState().aiProvider === 'gemini'
}

/**
 * Определяет провайдера по ключу. Известные начала (gsk_, sk-or-, AIza) решают сразу; ключ незнакомого вида
 * проверяем живым запросом к Gemini: если Google его принял, значит это ключ Gemini.
 */
export async function detectProvider(apiKey: string): Promise<'groq' | 'gemini' | 'openrouter' | 'pollinations'> {
  if (apiKey.startsWith('gsk_')) return 'groq'
  if (apiKey.startsWith('sk-or-')) return 'openrouter'
  if (apiKey.startsWith('AIza') || apiKey.startsWith('AQ.')) return 'gemini'
  if (!apiKey) return 'pollinations'
  try {
    const resp = await aiFetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(10_000)
    })
    return resp.ok ? 'gemini' : 'pollinations'
  } catch {
    return 'pollinations'
  }
}

/**
 * Список доступных моделей Gemini для сохранённого ключа пользователя: только генеративные
 * (умеют generateContent). При сетевой ошибке или если ключ не Gemini — пустой список не возвращаем,
 * подставляем проверенный запасной набор, чтобы меню выбора модели появлялось всегда, когда ключ есть.
 */
export interface GeminiModelList {
  models: string[]
  /** true: список получен от Google для этого ключа; false: запасной набор (Google не ответил). */
  live: boolean
  error?: string
}

/** Не чат-модели (озвучка, картинки, эмбеддинги, live-аудио) и закреплённые версии вида -001 в меню не нужны. */
const NOT_CHAT = /(tts|image|embedding|live|audio|robotics|computer-use|aqa|learnlm|-exp|-\d{3}$|latest$)/i

/** Новые модели выше: gemini-3.x раньше 2.5, внутри версии pro, потом flash, потом flash-lite. */
function compareModels(a: string, b: string): number {
  const ver = (id: string): number => Number(/gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1] ?? 0)
  const tier = (id: string): number => (id.includes('lite') ? 2 : id.includes('flash') ? 1 : 0)
  return ver(b) - ver(a) || tier(a) - tier(b) || a.localeCompare(b)
}

export async function listGeminiModels(): Promise<GeminiModelList> {
  const apiKey = getAiKey().trim()
  if (!apiKey || !isGeminiKey(apiKey)) return { models: [], live: false }
  const fallback = (error: string): GeminiModelList => ({ models: cachedGeminiModels(), live: false, error })
  try {
    const resp = await aiFetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(15_000)
    })
    if (!resp.ok) {
      const text = await resp.text()
      return fallback(/location is not supported/i.test(text) ? 'region' : `Google ответил кодом ${resp.status}`)
    }
    const data = (await resp.json()) as { models?: GeminiModelEntry[] }
    const live = [
      ...new Set(
        (data.models ?? [])
          .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
          .map((m) => (m.name ?? '').replace(/^models\//, ''))
          .filter((id) => id.startsWith('gemini') && !NOT_CHAT.test(id))
      )
    ].sort(compareModels)
    if (live.length === 0) return fallback('Google вернул пустой список')
    rememberGeminiModels(live)
    return { models: live, live: true }
  } catch (err) {
    console.warn('[AI Service] не удалось получить список моделей Gemini, использован запасной набор:', err)
    return fallback('Нет связи с Google')
  }
}

/** Запрос к серверу Cult Cleaner: ключ Groq и лимиты живут там, в приложении их нет. */
async function postServer<T>(path: string, body: Record<string, unknown>): Promise<{ status: number; data: T }> {
  const res = await fetch(`${getServerUrl()}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // Токен лицензии (если есть) доказывает серверу, что PRO выдан именно этому устройству.
    body: JSON.stringify({ hwid: await getDeviceId(), hwid2: await getDeviceId2(), token: getState().license?.token ?? '', ...body }),
    signal: AbortSignal.timeout(40_000)
  })
  return { status: res.status, data: (await res.json()) as T }
}

export async function getAiUsage(): Promise<AiUsage | null> {
  try {
    const { status, data } = await postServer<AiUsage & { ok?: boolean }>('/api/v1/ai/usage', {})
    return status === 200 && Array.isArray(data.tiers) ? { pro: data.pro, tiers: data.tiers } : null
  } catch {
    return null
  }
}

interface ServerChatReply {
  ok: boolean
  reply?: string
  message?: string
  error?: string
  modelLabel?: string
  sources?: AiSource[]
  usage?: AiUsage
}

export async function askAiAssistant(
  messages: ChatMessage[],
  tier: AiTier = 'flash',
  specs?: SpecsInfo | null,
  score: number = 0,
  web: boolean = false,
  geminiModel?: string
): Promise<AiChatResponse> {
  const apiKey = getAiKey().trim()
  const system = buildSystemPrompt(tier, specs, score)

  // 1. Собственный ключ пользователя: напрямую к его провайдеру, без наших лимитов.
  if (apiKey && geminiModel !== SERVER_ONLY) {
    const own = await askWithOwnKey(apiKey, system, messages, geminiModel)
    if (own) return own
  }

  // 2. Сервер Cult Cleaner: Groq по выбранному уровню, при сбое он сам берёт резерв.
  try {
    const { status, data } = await postServer<ServerChatReply>('/api/v1/ai', {
      tier,
      web,
      messages: messages.filter((m) => m.role !== 'system'),
      context: {
        cpu: specs?.cpu,
        gpus: specs?.gpus?.map((g) => g.model).join(', '),
        ramGb: specs?.totalMem ? Math.round(specs.totalMem / (1024 * 1024 * 1024)) : undefined,
        os: specs?.os,
        score
      }
    })
    if (data.ok && data.reply) {
      return { ok: true, reply: data.reply, modelLabel: data.modelLabel, sources: data.sources, usage: data.usage }
    }
    // Лимит и закрытый уровень — это ответ по существу, резерв тут не нужен.
    if (status === 429 || status === 403 || status === 400) {
      return { ok: false, reply: '', error: data.message || 'Запрос отклонён сервером.', usage: data.usage }
    }
  } catch (err) {
    console.warn('[AI Service] сервер недоступен, пробуем бесплатный сервис напрямую:', err)
  }

  // 3. Сервер не ответил: бесплатный сервис напрямую с компьютера пользователя.
  const reserve = await askPollinations(system, messages)
  if (reserve) return { ok: true, reply: reserve, modelLabel: 'резервный сервис' }

  // 4. Совсем нет связи: общие подсказки по разделам программы, честно сказав об этом.
  return { ok: true, reply: offlineReply(messages, specs), modelLabel: 'без сети' }
}

async function askWithOwnKey(apiKey: string, system: string, messages: ChatMessage[], geminiModel?: string): Promise<AiChatResponse | null> {
  const full = [{ role: 'system', content: system }, ...messages]
  try {
    if (apiKey.startsWith('gsk_') || apiKey.startsWith('sk-or-')) {
      const groq = apiKey.startsWith('gsk_')
      const resp = await aiFetch(groq ? 'https://api.groq.com/openai/v1/chat/completions' : 'https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...(groq ? {} : { 'HTTP-Referer': 'https://cultcleaner.app', 'X-Title': 'Cult Cleaner' })
        },
        body: JSON.stringify({
          model: groq ? 'llama-3.3-70b-versatile' : 'deepseek/deepseek-chat:free',
          messages: full,
          temperature: 0.6,
          max_tokens: 1500
        }),
        signal: AbortSignal.timeout(25_000)
      })
      if (!resp.ok) return providerFail(groq ? 'Groq' : 'OpenRouter', resp.status, await resp.text())
      const data = (await resp.json()) as any
      return { ok: true, reply: data.choices?.[0]?.message?.content || 'Нет ответа от модели', modelLabel: 'свой ключ' }
    }
    if (isGeminiKey(apiKey)) {
      // Модель приходит из окна (выбор пользователя): проверяем форму перед тем, как подставить в URL.
      const model = geminiModel && MODEL_ID.test(geminiModel) ? geminiModel : GEMINI_DEFAULT_MODEL
      const resp = await aiFetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: system }] },
            contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
            generationConfig: { temperature: 0.6, maxOutputTokens: 1500 }
          }),
          signal: AbortSignal.timeout(25_000)
        }
      )
      if (!resp.ok) return geminiFail(resp.status, await resp.text())
      const data = (await resp.json()) as any
      return { ok: true, reply: data.candidates?.[0]?.content?.parts?.[0]?.text || 'Нет ответа от модели', modelLabel: `свой ключ · ${model}` }
    }
  } catch (e) {
    return { ok: false, reply: '', error: e instanceof Error ? e.message : 'Сбой сети' }
  }
  return null // ключ незнакомого вида: работаем как без него
}

async function askPollinations(system: string, messages: ChatMessage[]): Promise<string | null> {
  try {
    const resp = await fetch('https://text.pollinations.ai/openai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'openai', messages: [{ role: 'system', content: system }, ...messages], temperature: 0.7 }),
      signal: AbortSignal.timeout(25_000)
    })
    if (!resp.ok) return null
    const data = (await resp.json()) as any
    const reply = data.choices?.[0]?.message?.content
    return typeof reply === 'string' && reply.trim() ? reply : null
  } catch (err) {
    console.warn('[AI Service] бесплатный сервис недоступен:', err)
    return null
  }
}

function offlineReply(messages: ChatMessage[], specs?: SpecsInfo | null): string {
  const last = messages[messages.length - 1]?.content?.toLowerCase() || ''
  const gpu = specs?.gpus?.map((g) => g.model).join(', ') || 'видеокарта не определена'
  const ram = specs?.totalMem ? Math.round(specs.totalMem / (1024 * 1024 * 1024)) : 16
  let reply = `**Нейросеть сейчас недоступна, поэтому это общие подсказки без анализа вашего вопроса.** Железо: ${specs?.cpu || 'процессор не определён'}, ${gpu}, ${ram} ГБ ОЗУ.\n\n`

  if (/input lag|задержк|cs2|valorant|фриз|пинг/.test(last)) {
    reply += '- В разделе **«Твики и профили»** примените профиль **«Игровой»**: он отключает фоновую запись игр и ускоряет отклик системы.\n'
    reply += '- В **«Инструментах»** проверьте **«Сеть и пинг»**: если пинг скачет, дело может быть в провайдере или Wi-Fi.\n'
    reply += '- Для соревновательных игр в PRO есть блок **«Ядро и устройства»**: кванты планировщика, режим MSI и приоритеты игр.'
  } else if (/служб|сервис|телеметр/.test(last)) {
    reply += '- **Телеметрию** и отправку отчётов безопасно отключить: твики «Минимум диагностических данных» и «Отправка отчётов об ошибках».\n'
    reply += '- Службы печати, Bluetooth и Xbox отключайте только если не пользуетесь ими: перед отключением программа покажет последствия.\n'
    reply += '- Всё отключённое можно вернуть кнопкой **«Откатить мои изменения»**.'
  } else if (/памят|озу|подкачк|swap|ram/.test(last)) {
    reply += '- В **«Инструментах»** откройте **«Процессы и память»**: там видно, какие программы занимают больше всего памяти.\n'
    reply += '- Кнопка **«Сбросить кэш Standby»** (нужны права администратора) освобождает кэш перед тяжёлой игрой.\n'
    reply += '- Файл подкачки лучше оставить под управлением Windows, если нет явной причины его менять.'
  } else {
    reply += '- Начните с профиля **«Рекомендуемый»** в разделе **«Твики и профили»**: он безопасен и обратим.\n'
    reply += '- Затем проверьте **«Очистку мусора»** и **«Автозагрузку»**: лишние программы при входе в Windows замедляют запуск.\n'
    reply += '- Проверьте подключение к интернету и повторите вопрос: ответы нейросети приходят через сервер.'
  }
  return reply
}
