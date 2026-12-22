import { realpath } from 'node:fs/promises'
import { resolve, sep } from 'node:path'

/** true, если target (уже resolve()) совпадает с base или лежит строго внутри него. Без учёта регистра — как файловая система Windows. */
function isWithin(base: string, target: string): boolean {
  const b = resolve(base).toLowerCase()
  const t = target.toLowerCase()
  return t === b || t.startsWith(b + sep.toLowerCase())
}

/**
 * Path Traversal Guard: убеждается, что путь остаётся внутри одной из разрешённых корневых
 * директорий (временные файлы, кэш и т. п.), даже если внутри нет символической ссылки или junction,
 * указывающей наружу. Обычные дочерние пути из readdir() не нуждаются в этой проверке — они не
 * содержат «..» и уже лежат внутри уже проверенного родителя; она нужна только там, где путь может
 * быть символической ссылкой.
 */
export async function isInsideAllowedRoots(target: string, roots: readonly string[]): Promise<boolean> {
  const abs = resolve(target)
  if (!roots.some((r) => isWithin(r, abs))) return false
  try {
    const real = resolve(await realpath(abs))
    return roots.some((r) => isWithin(r, real))
  } catch {
    // Путь уже не существует (удалён параллельно другим процессом) — защищать нечего.
    return true
  }
}
