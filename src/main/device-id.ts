import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpus, hostname, totalmem } from 'node:os'
import { promisify } from 'node:util'
import { runPs } from './ps-host'

const execFileAsync = promisify(execFile)
let cached: string | null = null
/** Последний идентификатор собран из запасных данных, а не из MachineGuid. */
let fallback = false
let lastAttempt = 0
let warnedFallback = false

/**
 * Стабильный идентификатор этого компьютера. На сервер уходит только SHA-256 от MachineGuid
 * с префиксом приложения: по нему нельзя восстановить сам MachineGuid.
 */
export async function getDeviceId(): Promise<string> {
  // Если MachineGuid получить не удалось, раз в минуту пробуем ещё раз: EDR мог заблокировать reg.exe
  // только на время старта. Пока идентификатор временный, лицензию нельзя считать недействительной.
  if (cached && !(fallback && Date.now() - lastAttempt > 60_000)) return cached
  let raw = ''
  try {
    const { stdout } = await execFileAsync(
      'reg.exe',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
      { windowsHide: true, timeout: 4000 }
    )
    raw = stdout.match(/MachineGuid\s+REG_SZ\s+([a-zA-Z0-9_-]+)/i)?.[1] ?? ''
  } catch {
    // reg.exe недоступен — падаем на запасной вариант ниже
  }
  if (!raw) {
    fallback = true
    if (!warnedFallback) {
      warnedFallback = true
      console.warn('[DeviceId] MachineGuid недоступен; использую временный идентификатор, лицензия не будет сброшена')
    }
    raw = `${hostname()}|${cpus()[0]?.model ?? 'cpu'}|${totalmem()}`
  } else {
    fallback = false
    warnedFallback = false
  }
  cached = createHash('sha256').update(`cult-cleaner:v1:${raw}`).digest('hex')
  lastAttempt = Date.now()
  return cached
}

/** true, если текущий идентификатор — запасной (MachineGuid прочитать не удалось). */
export const deviceIdIsFallback = (): boolean => fallback

/** Текущее значение без ожидания: после удачного повтора здесь уже настоящий MachineGuid. */
export const deviceIdSnapshot = (): string => cached ?? ''

const PLACEHOLDER_UUID = /^(0+|f+|0*1|03000200-0400-0500-0006-000700080009|12345678-1234-5678-1234-567812345678|11111111-1111-1111-1111-111111111111)$/i

let cachedSecond: Promise<string> | null = null
let secondFailedAt = 0

const BIOS_UUID_SCRIPT = '(Get-CimInstance -ClassName Win32_ComputerSystemProduct).UUID'

async function readBiosUuidHash(): Promise<string> {
  // Общий PowerShell уже запущен: отдельный процесс (холодный старт и загрузка CIM) на старте программы лишний.
  // Если общий хост недоступен, читаем так же, как раньше, отдельным процессом.
  let stdout: string
  try {
    stdout = await runPs(BIOS_UUID_SCRIPT, 15_000)
  } catch {
    stdout = (
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', BIOS_UUID_SCRIPT], { windowsHide: true, timeout: 15_000 })
    ).stdout
  }
  const uuid = stdout.trim().replace(/[{}]/g, '')
  if (!/^[0-9a-f-]{32,40}$/i.test(uuid) || PLACEHOLDER_UUID.test(uuid)) return ''
  return createHash('sha256').update(`cult-cleaner:v2:bios:${uuid.toLowerCase()}`).digest('hex')
}

/**
 * Второй идентификатор устройства: хэш UUID материнской платы (SMBIOS). Сервер узнаёт устройство, если совпал
 * любой из двух, поэтому замена диска или переустановка Windows лицензию не отвязывает.
 * Пустая строка, если UUID получить нельзя или он заводской-заглушка (тогда работает только первый идентификатор).
 * Удачный результат запоминается на весь запуск; после сбоя (например, нагруженный старт) повторяем не чаще раза в минуту.
 */
export function getDeviceId2(): Promise<string> {
  if (cachedSecond && (secondFailedAt === 0 || Date.now() - secondFailedAt < 60_000)) return cachedSecond
  secondFailedAt = 0
  cachedSecond = readBiosUuidHash().catch((error) => {
    console.warn('[DeviceId] не удалось получить UUID BIOS:', error instanceof Error ? error.message : error)
    secondFailedAt = Date.now()
    return ''
  })
  return cachedSecond
}

/** Короткая версия для показа пользователю. */
export const shortDeviceId = (id: string): string => id.slice(0, 12).toUpperCase()
