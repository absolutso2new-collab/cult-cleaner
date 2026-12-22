import { Worker } from 'node:worker_threads'
import { join, resolve } from 'node:path'
import { lstat, readdir, rm, chmod, unlink } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import type { BrowserWindow } from 'electron'
import type {
  CleanResult,
  JunkCategory,
  JunkCategoryId,
  JunkCleanCategoryRequest,
  JunkCleanComplete,
  JunkCleanProgress,
  JunkCleanRequest,
  JunkDryMessage,
  JunkError
} from '@shared/types'
import { resolveJunkCategories } from './junk-paths'
import { Semaphore } from './fs-utils'
import { isInsideAllowedRoots } from './path-guard'
import { TaskBusyError, withTaskLock } from './task-lock'

const JUNK_WORKER_PATH = join(__dirname, 'junk-worker.js')
const GLOBAL_FS_SEMAPHORE = new Semaphore(16) // Строгий лимит дескрипторов
const PROGRESS_THROTTLE_MS = 80

let activeDry: { worker: Worker; id: number } | null = null
let dryNextId = 0

export function startJunkDry(win: BrowserWindow): void {
  cancelJunkDry()
  const id = ++dryNextId
  const categories = resolveJunkCategories().map((c) => ({ id: c.id, paths: c.paths, groups: c.groups }))
  // Ограничение молодого поколения кучи: подсчёт порождает много короткоживущих объектов, и без него пик памяти вдвое выше.
  const worker = new Worker(JUNK_WORKER_PATH, { workerData: { categories }, resourceLimits: { maxYoungGenerationSizeMb: 8 } })
  activeDry = { worker, id }

  const send = (channel: string, payload: unknown): void => {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }

  const finish = (): void => {
    if (activeDry?.id === id) activeDry = null
  }

  worker.on('message', (message: JunkDryMessage) => {
    if (message.type === 'progress') send('junk:dry-progress', message)
    else if (message.type === 'complete') {
      send('junk:dry-complete', message)
      finish()
    } else if (message.type === 'error') {
      send('junk:dry-error', message)
      finish()
    }
  })

  worker.on('error', (err) => {
    send('junk:dry-error', { type: 'error', message: err.message })
    finish()
  })

  worker.on('exit', () => finish())
}

export function cancelJunkDry(): void {
  if (activeDry) {
    activeDry.worker.terminate().catch(() => {})
    activeDry = null
  }
}

export function startJunkClean(win: BrowserWindow, request: JunkCleanRequest): CleanResult {
  cancelJunkDry()
  const allowed = resolveJunkCategories()
  const valid: JunkCleanCategoryRequest[] = request.categories.filter((cat) => {
    const meta = allowed.find((c) => c.id === cat.id)
    if (!meta) return false
    const allowedSet = new Set(meta.paths.map((p) => resolve(p).toLowerCase()))
    return cat.paths.length > 0 && cat.paths.every((p) => allowedSet.has(resolve(p).toLowerCase()))
  })

  if (valid.length === 0) {
    return { ok: false, error: 'Не выбраны допустимые пути для очистки.' }
  }

  // Корни, внутри которых разрешено удалять: Path Traversal Guard проверяет по ним символические
  // ссылки на каждом шаге обхода, чтобы попытка выйти за пределы кэша/временных файлов не удалась.
  const roots = allowed.flatMap((c) => c.paths.map((p) => resolve(p)))

  void withTaskLock('junk-clean', () => executeCleanPipeline(win, valid, allowed, roots)).catch(
    (error) => {
      if (error instanceof TaskBusyError && !win.isDestroyed()) {
        win.webContents.send('junk:clean-error', { type: 'error', message: error.message } as JunkError)
      }
    }
  )

  return { ok: true }
}

async function safeUnlinkTarget(filePath: string): Promise<{ bytes: number; ok: boolean }> {
  return GLOBAL_FS_SEMAPHORE.run(async () => {
    try {
      const stats = await lstat(filePath)
      if (stats.isDirectory()) return { bytes: 0, ok: false }
      const size = stats.size

      try {
        await unlink(filePath)
      } catch {
        // Попытка снять Read-Only флаг Windows и повторить
        await chmod(filePath, 0o666).catch(() => {})
        await unlink(filePath)
      }
      return { bytes: size, ok: true }
    } catch {
      return { bytes: 0, ok: false }
    }
  })
}

async function cleanSubtree(
  dirPath: string,
  roots: readonly string[],
  onFileCleaned: (bytes: number, skipped: boolean) => void
): Promise<void> {
  let entries: Dirent[] = []
  try {
    entries = await GLOBAL_FS_SEMAPHORE.run(() => readdir(dirPath, { withFileTypes: true }))
  } catch {
    return
  }

  for (const entry of entries) {
    const full = join(dirPath, entry.name)
    // Символическая ссылка или junction внутри разрешённой папки могла бы увести удаление за её
    // пределы — Path Traversal Guard проверяет настоящую (разрешённую) цель перед тем, как трогать путь.
    if (entry.isSymbolicLink() && !(await isInsideAllowedRoots(full, roots))) {
      onFileCleaned(0, true)
      continue
    }
    if (entry.isDirectory()) {
      await cleanSubtree(full, roots, onFileCleaned)
      // Пытаемся удалить опустошенную директорию
      await GLOBAL_FS_SEMAPHORE.run(() => rm(full, { recursive: false, force: true })).catch(() => {})
    } else {
      const res = await safeUnlinkTarget(full)
      if (res.ok) {
        onFileCleaned(res.bytes, false)
      } else {
        onFileCleaned(0, true)
      }
    }
  }
}

async function executeCleanPipeline(
  win: BrowserWindow,
  categories: JunkCleanCategoryRequest[],
  allowed: JunkCategory[],
  roots: readonly string[]
): Promise<void> {
  const startedAt = Date.now()
  let totalBytes = 0
  let totalItems = 0
  let totalSkipped = 0
  let lastProgressTick = 0

  // Счётчики текущей категории: окно суммирует прогресс по категориям, поэтому каждая шлёт только своё.
  let catBytes = 0
  let catItems = 0
  let catSkipped = 0

  const sendProgress = (catId: JunkCategoryId, catTotal: number, force = false): void => {
    const now = Date.now()
    if (!force && now - lastProgressTick < PROGRESS_THROTTLE_MS) return
    lastProgressTick = now
    if (!win.isDestroyed()) {
      win.webContents.send('junk:clean-progress', {
        type: 'progress',
        categoryId: catId,
        cleanedBytes: catBytes,
        cleanedItems: catItems,
        skippedItems: catSkipped,
        totalBytes: catTotal,
        elapsedMs: now - startedAt
      } as JunkCleanProgress)
    }
  }

  try {
    for (const cat of categories) {
      const meta = allowed.find((c) => c.id === cat.id)
      if (!meta) continue
      catBytes = 0
      catItems = 0
      catSkipped = 0

      for (const targetPath of cat.paths) {
        await cleanSubtree(targetPath, roots, (bytes, skipped) => {
          if (skipped) {
            totalSkipped++
            catSkipped++
          } else {
            totalBytes += bytes
            totalItems++
            catBytes += bytes
            catItems++
          }
          sendProgress(cat.id, cat.totalBytes)
        })
      }
      sendProgress(cat.id, cat.totalBytes, true)
    }

    if (!win.isDestroyed()) {
      win.webContents.send('junk:clean-complete', {
        type: 'complete',
        cleanedBytes: totalBytes,
        cleanedItems: totalItems,
        skippedItems: totalSkipped,
        elapsedMs: Date.now() - startedAt
      } as JunkCleanComplete)
    }
  } catch (error) {
    if (!win.isDestroyed()) {
      win.webContents.send('junk:clean-error', {
        type: 'error',
        message: error instanceof Error ? error.message : String(error)
      } as JunkError)
    }
  }
}
