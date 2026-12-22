import { app } from 'electron'
import { randomBytes } from 'node:crypto'
import { release } from 'node:os'
import type { ActivateKeyResult, AdminNewsItem } from '../shared/types'
import { deviceIdIsFallback, getDeviceId, getDeviceId2 } from './device-id'
import { setFromServer } from './clock-store'
import { openSealed, readToken, trustedNow } from './license'
import { getState, patchState } from './local-store'
import { packVersion, storePack, validatePack } from './pro-pack'
import { getLicenseKey, isMaskedLicenseKey, maskLicenseKey, setLicenseKey } from './secret-store'
import { invalidateTweakCache, proTweakIds } from './tweak-engine'
import { getServerUrl } from './server-url'
import { clearOffer, offerUpdate } from './updater'

interface ServerNews {
  title: string
  lines: string[]
  createdAt: number
}

/** Содержимое подписанного ответа heartbeat: только ему можно верить. */
interface HeartbeatResponse {
  nonce: string
  serverTime: number
  nextCheckSec?: number
  license: { status: 'pro' | 'free' | 'expired' | 'revoked'; token?: string }
  update: { version: string; notes: string; mandatory: boolean; url?: string; sha512?: string; size?: number } | null
  news: ServerNews[]
  stats: { totalUsers: number; totalOptimizations: number }
  /** Версия набора PRO-определений на сервере (0, если у устройства нет лицензии). */
  proPack?: number
}

/** Если сервер временно не подтвердил лицензию, повторяем обмен через 15 минут, ничего не удаляя. */
const RETRY_SEC = 15 * 60

let online = false
let timer: NodeJS.Timeout | null = null
let onChange: () => void = () => {}
let inFlight: Promise<void> | null = null

export const isServerOnline = (): boolean => online
export const serverConfigured = (): boolean => getServerUrl() !== ''

const osLabel = (): string => `Windows ${release()}`

async function post<T>(path: string, body: Record<string, unknown>): Promise<{ status: number; data: T }> {
  const res = await fetch(`${getServerUrl()}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000)
  })
  return { status: res.status, data: (await res.json()) as T }
}

const formatNews = (n: ServerNews): AdminNewsItem => ({
  date: `${new Date(n.createdAt * 1000).toLocaleDateString('ru-RU')} - ${n.title}`,
  lines: n.lines
})

/** Локальный токен ещё криптографически валиден и не вышел из grace-периода. */
function localTokenUsable(token: string | undefined, deviceId: string): boolean {
  if (!token) return false
  const payload = readToken(token, deviceId)
  if (!payload) return false
  const now = trustedNow(payload.iat)
  return (payload.exp === 0 || now < payload.exp) && now < payload.grace
}

/** Маска ключа для состояния: старая открытая версия маскируется, новая берётся из DPAPI. */
function licenseKeyMask(current: { key: string } | null): string {
  if (current?.key) return isMaskedLicenseKey(current.key) ? current.key : maskLicenseKey(current.key)
  return maskLicenseKey(getLicenseKey())
}

export async function activateOnServer(rawKey: string): Promise<ActivateKeyResult> {
  const key = rawKey.trim()
  if (!key) return { ok: false, message: 'Введите лицензионный ключ.' }
  if (!serverConfigured()) {
    return { ok: false, message: 'Сервер лицензий не настроен в этой сборке программы.' }
  }
  try {
    const deviceId = await getDeviceId()
    const { data } = await post<{
      ok: boolean
      message?: string
      license?: { token?: string }
    }>('/api/v1/activate', { key, hwid: deviceId, hwid2: await getDeviceId2(), version: app.getVersion() })

    if (!data.ok || !data.license?.token) {
      return { ok: false, message: data.message ?? 'Не удалось активировать ключ.' }
    }
    if (!readToken(data.license.token, deviceId)) {
      return { ok: false, message: 'Ответ сервера не прошёл проверку подписи. Обновите программу и повторите.' }
    }
    const fullKey = key.toUpperCase()
    if (!setLicenseKey(fullKey)) {
      console.warn('[Sync] ключ лицензии не сохранён в DPAPI; активация продолжится до закрытия программы')
    }
    online = true
    patchState({
      license: { key: maskLicenseKey(fullKey), token: data.license.token },
      licenseNote: null,
      licenseNeedsRetry: false
    })
    onChange()
    // PRO-определения нужны сразу, не дожидаясь следующего обмена с сервером.
    void syncProPack(deviceId, data.license.token).catch(() => {})
    return { ok: true, message: data.message ?? 'Лицензия PRO активирована.' }
  } catch {
    online = false
    return { ok: false, message: 'Нет связи с сервером. Проверьте интернет и повторите.' }
  }
}

export async function deactivateOnServer(): Promise<ActivateKeyResult> {
  const { license } = getState()
  if (!license) return { ok: true, message: 'Лицензия не была активирована.' }

  // Сырой ключ лежит в DPAPI; в cc-state.json осталась только маска.
  const storedKey = getLicenseKey()
  const key = storedKey || (!isMaskedLicenseKey(license.key) ? license.key : '')
  if (!key.trim()) {
    return { ok: false, message: 'Не удалось прочитать ключ лицензии. Активируйте его заново и повторите.' }
  }
  try {
    await post('/api/v1/deactivate', {
      key: key.trim().toUpperCase(),
      hwid: await getDeviceId(),
      hwid2: await getDeviceId2()
    })
  } catch {
    return { ok: false, message: 'Нет связи с сервером: отвязать устройство можно только онлайн.' }
  }
  setLicenseKey('')
  patchState({ license: null, licenseNote: null, licenseNeedsRetry: false })
  onChange()
  return { ok: true, message: 'Устройство отвязано. Ключ можно активировать на другом компьютере.' }
}

/** Один обмен с сервером: лицензия, обновление, новости, счётчики. Без сети тихо ничего не меняет. */
export function heartbeat(): Promise<void> {
  inFlight ??= runHeartbeat().finally(() => {
    inFlight = null
  })
  return inFlight
}

async function runHeartbeat(): Promise<void> {
  if (!serverConfigured()) return
  // Если пользователь отказался делиться статистикой, число оптимизаций не отправляем и не копим.
  const sent = getState().shareUsage ? getState().pendingOptimizations : 0
  try {
    const deviceId = await getDeviceId()
    const fallback = deviceIdIsFallback()
    const nonce = randomBytes(18).toString('base64url')
    const { status, data: raw } = await post<{ ok: boolean; sealed?: string; sig?: string; kid?: string }>('/api/v1/heartbeat', {
      hwid: deviceId,
      hwid2: await getDeviceId2(),
      nonce,
      version: app.getVersion(),
      os: osLabel(),
      optimizations: sent
    })
    if (status !== 200 || !raw.ok) throw new Error(`heartbeat ${status}`)
    // Ответ без подписи или не на наш запрос не принимаем: ни лицензию, ни время, ни обновление, ни новости.
    const data = openSealed<HeartbeatResponse>(raw.sealed, raw.sig, nonce, raw.kid)
    if (!data) throw new Error('heartbeat: ответ не прошёл проверку подписи')
    online = true

    const patch: Parameters<typeof patchState>[0] = {
      pendingOptimizations: getState().shareUsage ? Math.max(0, getState().pendingOptimizations - sent) : 0,
      cache: {
        news: data.news.map(formatNews),
        totalUsers: data.stats.totalUsers,
        totalOptimizations: data.stats.totalOptimizations,
        lastSync: data.serverTime
      }
    }
    setFromServer(data.serverTime)

    // Старая версия могла оставить сырой ключ в cc-state.json: до любых решений переносим его в DPAPI.
    const beforeSync = getState().license
    if (beforeSync?.key && !isMaskedLicenseKey(beforeSync.key)) getLicenseKey()
    const current = getState().license
    let retry = false

    if (data.license.status === 'pro' && data.license.token && readToken(data.license.token, deviceId)) {
      patch.license = { key: licenseKeyMask(current), token: data.license.token }
      patch.licenseNote = null
      patch.licenseNeedsRetry = false
    } else if (data.license.status === 'pro') {
      // Сервер считает лицензию активной, но токен не подтвердился (например, временный HWID).
      // Старый токен оставляем: он может быть ещё валиден, а следующий обмен всё исправит.
      patch.licenseNote = null
      patch.licenseNeedsRetry = true
      retry = true
      console.warn('[Sync] сервер вернул PRO без валидного токена; лицензия сохранена, повтор через 15 минут.')
    } else if (data.license.status === 'revoked') {
      // Только явный отзыв администратором удаляет лицензию с этого компьютера.
      setLicenseKey('')
      patch.license = null
      patch.licenseNote = 'revoked'
      patch.licenseNeedsRetry = false
    } else if (data.license.status === 'expired') {
      // Срок истёк: токен больше не даёт PRO, но ключ не стираем — вдруг сервер/часы ошибутся.
      patch.licenseNote = 'expired'
      patch.licenseNeedsRetry = false
    } else {
      // status === 'free': сервер не знает устройство (частая причина — fallback HWID после сбоя reg.exe).
      if (!current) {
        patch.licenseNote = null
        patch.licenseNeedsRetry = false
      } else {
        const valid = localTokenUsable(current.token, deviceId)
        patch.licenseNote = null
        patch.licenseNeedsRetry = true
        retry = true
        console.warn(
          `[Sync] сервер не подтвердил лицензию (free), локальный токен ${
            valid ? 'ещё действует' : 'не подтверждён'
          }${fallback ? ', HWID временный' : ''}; лицензия сохранена, повтор через 15 минут.`
        )
      }
    }
    patchState(patch)

    if (data.update) offerUpdate(data.update)
    else clearOffer()
    schedule(retry ? RETRY_SEC : data.nextCheckSec)

    // Определения PRO-твиков: подтягиваем, если на сервере версия новее сохранённой.
    const token = getState().license?.token
    if (data.license.status === 'pro' && token && !retry && (data.proPack ?? 0) > packVersion()) {
      await syncProPack(deviceId, token).catch(() => {})
    }
  } catch {
    online = false
    schedule(5 * 60)
  }
  onChange()
}

/** Скачивает и сохраняет набор PRO-определений. Ответ подписан сервером и привязан к nonce, форма проверяется отдельно. */
async function syncProPack(deviceId: string, token: string): Promise<void> {
  const nonce = randomBytes(18).toString('base64url')
  const { status, data: raw } = await post<{ ok: boolean; sealed?: string; sig?: string; kid?: string }>('/api/v1/pro/pack', {
    hwid: deviceId,
    hwid2: await getDeviceId2(),
    nonce,
    token
  })
  if (status !== 200 || !raw.ok) return
  const opened = openSealed<{ nonce: string; version: number; tweaks: unknown }>(raw.sealed, raw.sig, nonce, raw.kid)
  const valid = opened ? validatePack({ version: opened.version, tweaks: opened.tweaks }, proTweakIds()) : null
  if (valid) {
    storePack(valid)
    invalidateTweakCache()
  }
}

function schedule(sec?: number): void {
  if (timer) clearTimeout(timer)
  const delay = Math.min(6 * 3600, Math.max(10 * 60, sec ?? 30 * 60)) * 1000
  timer = setTimeout(() => void heartbeat(), delay)
  timer.unref()
}

/** Первый обмен через несколько секунд после старта, чтобы не мешать загрузке окна. */
export function startSync(onStateChanged: () => void): void {
  onChange = onStateChanged
  if (!serverConfigured()) return
  setTimeout(() => void heartbeat(), 4000).unref()
}
