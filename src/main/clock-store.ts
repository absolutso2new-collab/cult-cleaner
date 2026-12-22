import { getState, patchState } from './local-store'
import { canEncrypt, readSecretFile, writeSecretFile } from './secret-store'

/**
 * Нижняя граница «текущего времени»: перевод часов назад не продлевает лицензию.
 * Лежит в зашифрованном файле (DPAPI), так что поправить число в обычном текстовом файле нельзя.
 * Если шифрования нет, остаётся запасной вариант: поле в cc-state.json.
 */
const FILE = 'cc-clock.bin'
/** Обычный ход часов подтягивает границу, но не дальше чем на 30 дней за раз: скачок вперёд её не «заклинивает». */
const MAX_LOCAL_STEP_SEC = 30 * 24 * 3600
const WRITE_STEP_SEC = 3600

let floor: number | null = null

function load(): number {
  if (floor !== null) return floor
  let value = 0
  const stored = readSecretFile(FILE)
  if (stored !== 'missing' && stored !== 'bad') value = Number.parseInt(stored.text, 10) || 0
  // Значение из старого открытого файла переносим один раз.
  const legacy = getState().clockFloor
  if (legacy > value) value = legacy
  floor = value
  if (legacy && canEncrypt() && writeSecretFile(FILE, String(value))) patchState({ clockFloor: 0 })
  return floor
}

function save(value: number): void {
  floor = value
  if (canEncrypt() && writeSecretFile(FILE, String(value))) return
  patchState({ clockFloor: value })
}

export const getClockFloor = (): number => load()

/** Часы компьютера продвинули границу вперёд (редко пишем на диск). */
export function advanceFromLocal(real: number): void {
  const current = load()
  if (current === 0 || (real > current + WRITE_STEP_SEC && real - current <= MAX_LOCAL_STEP_SEC)) save(real)
}

/** Время, пришедшее в подписанном ответе сервера, главнее часов компьютера: границу можно и опустить. */
export function setFromServer(serverTime: number): void {
  if (serverTime > 0 && serverTime !== load()) save(serverTime)
}
