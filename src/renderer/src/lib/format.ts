const BYTE_UNITS = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ', 'ПБ']

/** Размер по-русски: 512 КБ, 1,5 ГБ. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б'
  const magnitude = Math.min(BYTE_UNITS.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / 1024 ** magnitude
  const text = value >= 100 || magnitude === 0 ? value.toFixed(0) : value.toFixed(1)
  return `${text.replace('.', ',')} ${BYTE_UNITS[magnitude]}`
}

/** Склонение по числу: plural(1, 'файл', 'файла', 'файлов') даёт «файл», 2 даёт «файла», 5 даёт «файлов». */
export function plural(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n) % 100
  const last = abs % 10
  if (abs > 10 && abs < 20) return many
  if (last > 1 && last < 5) return few
  if (last === 1) return one
  return many
}

/** Целое число с пробелами между разрядами: 12 902. */
export function formatNumber(n: number): string {
  return n.toLocaleString('ru-RU')
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} мс`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1).replace('.', ',')} с`
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds % 60)
  return `${minutes} мин ${rest} с`
}

