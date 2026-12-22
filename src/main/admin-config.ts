import { userInfo } from 'node:os'
import type { ActivateKeyResult, AdminState } from '../shared/types'
import { detectProvider } from './ai-service'
import { deviceIdIsFallback, deviceIdSnapshot, getDeviceId, shortDeviceId } from './device-id'
import { resolveLicense } from './license'
import { isSuspended } from './pro-gate'
import { getState, patchState } from './local-store'
import { getAiKey, getKeyNote, maskKey, setAiKey } from './secret-store'
import { activateOnServer, deactivateOnServer, isServerOnline } from './server-sync'
import { app } from 'electron'

/**
 * Состояние для интерфейса: лицензия, счётчики, новости. Источник правды — сервер,
 * а здесь только проверка подписи и локальный кэш. Ничего из этого не лежит рядом с exe.
 */

let ready: Promise<void> = Promise.resolve()

/** Определяет идентификатор устройства. Вызывается без ожидания: окно открывается параллельно, а запросы лицензии ждут `licensingReady()`. */
export function initLicensing(): Promise<void> {
  ready = getDeviceId().then(() => {})
  return ready
}

/**
 * Ждём идентификатор. Если MachineGuid в прошлый раз не прочитался (EDR заблокировал reg.exe),
 * пробуем ещё раз: device-id сам ограничивает повторы раз в минуту. Снимок идентификатора
 * читается из device-id, поэтому после удачного повтора все проверки сразу видят настоящий HWID.
 */
export function licensingReady(): Promise<void> {
  if (deviceIdSnapshot() && !deviceIdIsFallback()) return Promise.resolve()
  ready = getDeviceId().then(() => {})
  return ready
}

export function getSystemUsername(): string {
  try {
    const envUser = process.env['USERNAME'] || process.env['USER']
    if (envUser && envUser.trim().length > 0) return envUser.trim()
    const info = userInfo()
    if (info?.username) return info.username.trim()
  } catch {
    // ниже вернём запасное имя
  }
  return 'User'
}

export function isPro(): boolean {
  return resolveLicense(deviceIdSnapshot()).status === 'pro' && !isSuspended()
}

/** Версия для экрана: 1.0.0-beta.1 → «1.0 beta», 2.47.5 → «2.47.5». Серверу и обновлениям уходит исходная. */
export function displayVersion(raw: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+)(?:\.(\d+))?)?$/.exec(raw.trim())
  if (!m) return raw
  const core = m[3] === '0' ? `${m[1]}.${m[2]}` : `${m[1]}.${m[2]}.${m[3]}`
  if (!m[4]) return core
  return `${core} ${m[4]}${m[5] && m[5] !== '1' ? ` ${m[5]}` : ''}`
}

export function getAdminState(): AdminState {
  const local = getState()
  const deviceId = deviceIdSnapshot()
  const license = resolveLicense(deviceId)
  // Ключ читаем один раз за вызов: каждый getAiKey() собирает новую строку из масок в куче.
  const aiKey = getAiKey()
  return {
    username: getSystemUsername(),
    isPro: license.status === 'pro' && !isSuspended(),
    license,
    machineId: shortDeviceId(deviceId),
    totalUsers: local.cache.totalUsers,
    totalOptimizations: local.cache.totalOptimizations + local.pendingOptimizations,
    aiKeyMask: maskKey(aiKey),
    aiKeyNote: getKeyNote(),
    aiProvider: aiKey ? local.aiProvider : 'pollinations',
    version: displayVersion(app.getVersion()),
    autoUpdate: local.autoUpdate,
    shareUsage: local.shareUsage,
    serverOnline: isServerOnline(),
    news: local.cache.news
  }
}

type Notify = (state: AdminState) => void

export function incrementOptimization(count = 1, onNotify?: Notify): AdminState {
  const add = Math.min(1000, Math.max(1, Math.trunc(count) || 1))
  patchState({ pendingOptimizations: getState().pendingOptimizations + add })
  const fresh = getAdminState()
  onNotify?.(fresh)
  return fresh
}

export async function setAiApiKey(apiKey: string, onNotify?: Notify): Promise<AdminState> {
  const clean = (apiKey || '').trim()
  const provider = await detectProvider(clean)
  setAiKey(clean)
  patchState({ aiProvider: provider })
  const fresh = getAdminState()
  onNotify?.(fresh)
  return fresh
}

export function setAutoUpdate(enabled: boolean, onNotify?: Notify): AdminState {
  patchState({ autoUpdate: enabled })
  const fresh = getAdminState()
  onNotify?.(fresh)
  return fresh
}

export function setShareUsage(enabled: boolean, onNotify?: Notify): AdminState {
  patchState({ shareUsage: enabled })
  const fresh = getAdminState()
  onNotify?.(fresh)
  return fresh
}

export async function activateLicenseKey(key: string, onNotify?: Notify): Promise<ActivateKeyResult> {
  const result = await activateOnServer(key)
  if (result.ok) onNotify?.(getAdminState())
  return result
}

export async function deactivateLicense(onNotify?: Notify): Promise<ActivateKeyResult> {
  const result = await deactivateOnServer()
  if (result.ok) onNotify?.(getAdminState())
  return result
}
