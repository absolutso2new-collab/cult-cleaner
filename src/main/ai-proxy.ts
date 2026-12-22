import { app, net } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { Dispatcher } from 'undici'
import { maskSecret, revealSecret, wipeSecret, type MaskedSecret } from './memory-mask'
import { readSecretFile, removeSecretFile, writeSecretFile } from './secret-store'

/**
 * Прокси для запросов к нейросетям по личному ключу пользователя (Gemini, Groq, OpenRouter).
 * Нужен там, где провайдер не работает напрямую (например, Gemini из России). Поддерживаются http(s),
 * socks4 и socks5 с логином и паролем. Адрес с паролем лежит на диске только зашифрованным (DPAPI),
 * в окно отдаётся без учётных данных. Серверные запросы программы (лицензия, лимиты) через прокси не идут.
 */
export interface ProxyInfo {
  enabled: boolean
  /** Например «socks5 · 203.0.113.5:1080»: без логина и пароля. */
  label: string
}

export interface ProxyCheck {
  ok: boolean
  message: string
}

const PROXY_FILE = 'cc-proxy.bin'
const SCHEMES = ['http:', 'https:', 'socks:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:']

let masked: MaskedSecret | null = null
let loaded = false
let dispatcher: Dispatcher | null = null

/**
 * undici и fetch-socks нужны только при включённом прокси: загрузка undici занимает около 70 мс, и раньше она шла при каждом
 * запуске программы, до появления окна. Подключаем при первом обращении; через createRequire, как в updater.ts, потому что
 * динамический import() не работает внутри байткод-сборки.
 */
let libs: { undici: typeof import('undici'); socks: typeof import('fetch-socks') } | null = null
function proxyLibs(): NonNullable<typeof libs> {
  if (!libs) {
    const load = createRequire(join(app.getAppPath(), 'package.json'))
    libs = { undici: load('undici'), socks: load('fetch-socks') }
  }
  return libs
}

function parse(value: string): URL | null {
  try {
    const url = new URL(value.trim())
    return SCHEMES.includes(url.protocol) && url.hostname ? url : null
  } catch {
    return null
  }
}

function buildDispatcher(url: URL): Dispatcher {
  if (url.protocol.startsWith('socks')) {
    const type = url.protocol.startsWith('socks4') ? 4 : 5
    return proxyLibs().socks.socksDispatcher({
      type,
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(url.port) || 1080,
      userId: url.username ? decodeURIComponent(url.username) : undefined,
      password: url.password ? decodeURIComponent(url.password) : undefined
    })
  }
  return new (proxyLibs().undici.ProxyAgent)({ uri: url.toString() })
}

function apply(value: string): void {
  wipeSecret(masked)
  masked = value ? maskSecret(value) : null
  void dispatcher?.close().catch(() => {})
  const url = value ? parse(value) : null
  dispatcher = url ? buildDispatcher(url) : null
}

function load(): void {
  if (loaded) return
  loaded = true
  const stored = readSecretFile(PROXY_FILE)
  if (stored === 'bad') removeSecretFile(PROXY_FILE)
  else if (stored !== 'missing' && parse(stored.text)) apply(stored.text.trim())
}

export function getProxyInfo(): ProxyInfo {
  load()
  const url = parse(revealSecret(masked))
  if (!url) return { enabled: false, label: '' }
  return { enabled: true, label: `${url.protocol.replace(':', '')} · ${url.host}` }
}

/** Пустая строка выключает прокси. Возвращает текст ошибки, если адрес не годится или не записался. */
export function setProxy(value: string): string | null {
  load()
  const clean = (value || '').trim()
  if (!clean) {
    apply('')
    removeSecretFile(PROXY_FILE)
    return null
  }
  if (!parse(clean)) return 'Адрес прокси должен выглядеть так: socks5://логин:пароль@хост:порт или http://логин:пароль@хост:порт'
  apply(clean)
  if (!writeSecretFile(PROXY_FILE, clean)) return 'Прокси включён до закрытия программы: сохранить его на диск не удалось.'
  return null
}

/**
 * Запрос к провайдеру нейросети. С прокси идёт через него; без прокси Gemini и остальные идут
 * через сетевой стек Chromium (net.fetch понимает системный прокси и VPN, чего обычный fetch не умеет).
 */
export async function aiFetch(input: string, init?: RequestInit, via: Dispatcher | null = null): Promise<Response> {
  load()
  const d = via ?? dispatcher
  if (d) return (await proxyLibs().undici.fetch(input, { ...(init as object), dispatcher: d } as never)) as unknown as Response
  return typeof net?.fetch === 'function' ? net.fetch(input, init) : fetch(input, init)
}

/**
 * Проверка прокси: запрос к Gemini API без ключа. 403 «нет учётных данных» значит, что до Google
 * достучались и регион пропущен; 400 «location» - прокси из неподдерживаемой страны.
 */
export async function checkProxy(candidate?: string): Promise<ProxyCheck> {
  let temp: Dispatcher | null = null
  let info = getProxyInfo()
  if (candidate) {
    const url = parse(candidate)
    if (!url) return { ok: false, message: 'Адрес прокси записан неверно.' }
    temp = buildDispatcher(url)
    info = { enabled: true, label: `${url.protocol.replace(':', '')} · ${url.host}` }
  }
  try {
    const resp = await aiFetch(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
      { signal: AbortSignal.timeout(15_000) },
      temp
    )
    const text = await resp.text()
    if (/location is not supported/i.test(text)) {
      return { ok: false, message: 'Google отклоняет и этот адрес: прокси находится в стране, где Gemini недоступен.' }
    }
    if (resp.status === 403 || resp.status === 401 || resp.ok) {
      return { ok: true, message: info.enabled ? `Работает: Google доступен через ${info.label}.` : 'Работает: Google доступен напрямую.' }
    }
    return { ok: false, message: `Google ответил кодом ${resp.status}.` }
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'сбой сети'
    return { ok: false, message: info.enabled ? `Прокси не отвечает (${reason}). Проверьте адрес, логин и пароль.` : `Нет связи с Google (${reason}).` }
  } finally {
    void temp?.close().catch(() => {})
  }
}
