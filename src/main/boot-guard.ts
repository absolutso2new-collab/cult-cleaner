import { app } from 'electron'
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Защита от «чёрного окна» на проблемных видеодрайверах.
 *
 * Если прошлый запуск не дошёл до отрисовки интерфейса, следующий запускается осторожнее:
 *   уровень 1: программная композиция графики;
 *   уровень 2: полностью программная отрисовка (аппаратное ускорение выключено).
 * Кэши GPU при этом очищаются. После трёх удачных запусков подряд уровень снижается сам.
 * На здоровых запусках кэши не трогаем: с ними окно открывается быстрее.
 */

interface BootState {
  /** Запуск начался и ещё не сообщил об успехе. */
  pending: boolean
  /** Уровень, на котором последний раз запустились успешно. */
  level: 0 | 1 | 2
  /** Сколько запусков подряд прошли чисто (для снижения уровня). */
  cleanCount?: number
}

const GPU_CACHE_DIR = /^(gpucache|grshadercache|shadercache|dawn.*cache|graphitedawncache)$/i

function statePath(): string {
  return join(app.getPath('userData'), 'boot-state.json')
}

function readState(): BootState {
  try {
    const parsed = JSON.parse(readFileSync(statePath(), 'utf8')) as Partial<BootState>
    const level = parsed.level === 1 || parsed.level === 2 ? parsed.level : 0
    return { pending: Boolean(parsed.pending), level, cleanCount: Number(parsed.cleanCount) || 0 }
  } catch {
    return { pending: false, level: 0, cleanCount: 0 }
  }
}

function writeState(state: BootState): void {
  try {
    writeFileSync(statePath(), JSON.stringify(state), 'utf8')
  } catch {
    // не критично
  }
}

function purgeGpuCaches(): void {
  try {
    const root = app.getPath('userData')
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && GPU_CACHE_DIR.test(entry.name)) {
        rmSync(join(root, entry.name), { recursive: true, force: true })
      }
    }
  } catch {
    // занятая папка просто останется
  }
}

/** Уровень осторожности для этого запуска: 0 = полное ускорение, 1 = мягкая композиция, 2 = программная отрисовка. */
export let bootLevel: 0 | 1 | 2 = 0
let bootDone = false

/** Нужно вызвать синхронно при старте, до `app.whenReady()`. */
export function prepareBoot(): void {
  const tracking = app.isPackaged
  const prev = tracking ? readState() : { pending: false, level: 0 as const, cleanCount: 0 }
  bootLevel = prev.pending ? (Math.min(2, prev.level + 1) as 1 | 2) : prev.level

  if (prev.pending) purgeGpuCaches()

  if (bootLevel >= 1) app.commandLine.appendSwitch('disable-gpu-compositing')
  if (bootLevel >= 2) app.disableHardwareAcceleration()

  if (tracking) writeState({ pending: true, level: prev.level, cleanCount: prev.cleanCount })
}

/** Интерфейс на экране: этот запуск (и его уровень) считается здоровым. */
export function completeBoot(): void {
  if (bootDone) return
  bootDone = true
  if (!app.isPackaged) return
  const prev = readState()
  const cleanCount = (prev.cleanCount ?? 0) + 1
  // На осторожном уровне после трёх чистых запусков подряд возвращаемся на уровень ниже.
  if (cleanCount >= 3 && bootLevel > 0) {
    writeState({ pending: false, level: (bootLevel - 1) as 0 | 1, cleanCount: 0 })
  } else {
    writeState({ pending: false, level: bootLevel, cleanCount })
  }
}

/** Видеопроцесс упал до конца первого запуска: следующий запуск будет осторожнее. */
export function markGpuFailure(): void {
  if (bootDone || !app.isPackaged) return
  writeState({ pending: true, level: bootLevel, cleanCount: 0 })
}
