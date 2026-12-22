import { lstat, readdir } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { join } from 'node:path'

export class Semaphore {
  private available: number
  private waiters: (() => void)[] = []

  constructor(count: number) {
    this.available = count
  }

  async acquire(): Promise<void> {
    if (this.available > 0) {
      this.available--
      return
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve))
  }

  release(): void {
    const next = this.waiters.shift()
    if (next) {
      next()
    } else {
      this.available++
    }
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire()
    try {
      return await fn()
    } finally {
      this.release()
    }
  }
}

/** Run `fn` for each item with at most `limit` concurrent executions. */
export async function forEachLimit<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  let index = 0
  const workerCount = Math.min(limit, items.length)
  const workers = new Array(workerCount).fill(0).map(async () => {
    while (true) {
      const current = index++
      if (current >= items.length) return
      await fn(items[current])
    }
  })
  await Promise.all(workers)
}

export interface DirSum {
  bytes: number
  files: number
}

const SUM_IO = new Semaphore(64)
/** Сколько папок обходится одновременно и сколько файлов измеряется пачкой: память остаётся ограниченной даже на кэшах в сотни тысяч файлов. */
const WALK_WORKERS = 16
const STAT_BATCH = 32

/**
 * Обход без рекурсивного размножения задач: общий стек папок и несколько исполнителей, которые берут по одной.
 * Раньше каждая папка запускала до 64 параллельных задач внутри каждой вложенной, и на кэше браузера
 * очередь ожидающих операций занимала больше сотни мегабайт.
 */
async function sumDirInto(root: string, ctx: DirSum, emit: () => void): Promise<void> {
  const stack: string[] = [root]
  let busy = 0
  let sleepers: (() => void)[] = []
  const wakeAll = (): void => {
    const list = sleepers
    sleepers = []
    for (const wake of list) wake()
  }

  const visit = async (dir: string): Promise<void> => {
    let entries: import('node:fs').Dirent[]
    try {
      entries = await SUM_IO.run(() => readdir(dir, { withFileTypes: true }))
    } catch {
      return
    }
    const files: string[] = []
    let found = 0
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        stack.push(join(dir, entry.name))
        found++
      } else if (entry.isFile()) files.push(join(dir, entry.name))
    }
    // Новые папки сразу доступны свободным исполнителям, не дожидаясь, пока здесь измерятся все файлы.
    if (found > 0) wakeAll()
    for (let i = 0; i < files.length; i += STAT_BATCH) {
      await Promise.all(
        files.slice(i, i + STAT_BATCH).map(async (file) => {
          try {
            const stats = await SUM_IO.run(() => lstat(file))
            ctx.bytes += stats.size
            ctx.files++
          } catch {
            // файл исчез или закрыт: в сумму не входит
          }
        })
      )
      emit()
    }
    emit()
  }

  const work = async (): Promise<void> => {
    for (;;) {
      const dir = stack.pop()
      if (dir === undefined) {
        if (busy === 0) {
          wakeAll()
          return
        }
        await new Promise<void>((resolve) => sleepers.push(resolve))
        continue
      }
      busy++
      try {
        await visit(dir)
      } finally {
        busy--
        wakeAll()
      }
    }
  }

  await Promise.all(Array.from({ length: WALK_WORKERS }, work))
}

/**
 * Recursively sums the size of `root`. When `onProgress` is provided it is
 * invoked with the running cumulative total at most every 200 ms.
 */
export async function sumDirSize(
  root: string,
  onProgress?: (sum: DirSum) => void
): Promise<DirSum> {
  let stats: Stats
  try {
    stats = await SUM_IO.run(() => lstat(root))
  } catch {
    return { bytes: 0, files: 0 }
  }
  if (stats.isSymbolicLink()) return { bytes: 0, files: 0 }
  if (stats.isFile()) return { bytes: stats.size, files: 1 }
  if (!stats.isDirectory()) return { bytes: 0, files: 0 }

  const ctx: DirSum = { bytes: 0, files: 0 }
  let lastEmit = 0
  const emit = (): void => {
    if (!onProgress) return
    const now = Date.now()
    if (now - lastEmit >= 200) {
      lastEmit = now
      onProgress({ bytes: ctx.bytes, files: ctx.files })
    }
  }
  await sumDirInto(root, ctx, emit)
  return ctx
}
