import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AdminNewsItem } from '../shared/types'

/** Всё, что программа помнит между запусками. Лежит в %APPDATA%, а не рядом с exe. */
export interface LocalState {
  aiApiKey: string
  aiProvider: string
  autoUpdate: boolean
  /** Отправлять ли на сервер число выполненных оптимизаций (установка и версия отправляются всегда). */
  shareUsage: boolean
  /** Оптимизации, ещё не отправленные на сервер. */
  pendingOptimizations: number
  /**
   * Лицензия: подписанный токен и МАСКА ключа. Сам ключ в открытом виде здесь не хранится —
   * он лежит в cc-secrets.bin, зашифрованный через safeStorage (DPAPI).
   */
  license: { key: string; token: string } | null
  /** Если сервер сообщил, что лицензия закончилась или отозвана. */
  licenseNote: 'expired' | 'revoked' | null
  /** Сервер временно не подтвердил лицензию (например, из-за fallback HWID): повторим без удаления. */
  licenseNeedsRetry: boolean
  /** Нижняя граница «текущего времени»: защита от перевода часов назад. */
  clockFloor: number
  cache: {
    news: AdminNewsItem[]
    totalUsers: number
    totalOptimizations: number
    lastSync: number
  }
}

const DEFAULTS: LocalState = {
  aiApiKey: '',
  aiProvider: 'pollinations',
  autoUpdate: true,
  shareUsage: true,
  pendingOptimizations: 0,
  license: null,
  licenseNote: null,
  licenseNeedsRetry: false,
  clockFloor: 0,
  cache: { news: [], totalUsers: 0, totalOptimizations: 0, lastSync: 0 }
}

let state: LocalState | null = null
let filePath: string | null = null

function path(): string {
  filePath ??= join(app.getPath('userData'), 'cc-state.json')
  return filePath
}

export function getState(): LocalState {
  if (state) return state
  let loaded: Partial<LocalState> = {}
  try {
    if (existsSync(path())) loaded = JSON.parse(readFileSync(path(), 'utf-8')) as Partial<LocalState>
  } catch (error) {
    console.warn('[LocalStore] Не удалось прочитать состояние, начинаем с чистого:', error)
  }
  state = { ...DEFAULTS, ...loaded, cache: { ...DEFAULTS.cache, ...(loaded.cache ?? {}) } }
  return state
}

export function patchState(patch: Partial<LocalState>): LocalState {
  const next = { ...getState(), ...patch }
  state = next
  try {
    mkdirSync(dirname(path()), { recursive: true })
    const tmp = `${path()}.tmp`
    writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8')
    renameSync(tmp, path())
  } catch (error) {
    console.error('[LocalStore] Не удалось сохранить состояние:', error)
  }
  return next
}
