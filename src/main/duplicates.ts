import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, open, readdir, chmod } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import type { BrowserWindow } from 'electron'
import { shell } from 'electron'
import type {
  DeleteDuplicatesResult,
  DuplicateFile,
  DuplicateGroup,
  DuplicateMessage
} from '@shared/types'
import { isProtectedPath } from './system'

interface ScanState {
  root: string
  cancelled: boolean
  id: number
}

let active: ScanState | null = null
let nextId = 0
let lastScanRoot: string | null = null

export function cancelDuplicateScan(): void {
  if (active) active.cancelled = true
}

export async function startDuplicateScan(
  win: BrowserWindow,
  root: string
): Promise<{ ok: boolean; error?: string }> {
  cancelDuplicateScan()
  const id = ++nextId
  active = { root: resolve(root), cancelled: false, id }
  lastScanRoot = resolve(root)
  void runScan(win, active).catch((error) => {
    if (!win.isDestroyed()) {
      const message: DuplicateMessage = {
        type: 'error',
        message: error instanceof Error ? error.message : String(error)
      }
      win.webContents.send('dup:error', message)
    }
    if (active?.id === id) active = null
  })
  return { ok: true }
}

const HEAD_CHUNK = 16 * 1024

async function readHeadHash(filePath: string, size: number): Promise<string | null> {
  const bytesToRead = Math.min(size, HEAD_CHUNK)
  let fh
  try {
    fh = await open(filePath, 'r')
    const buffer = Buffer.alloc(bytesToRead)
    const { bytesRead } = await fh.read(buffer, 0, bytesToRead, 0)
    return createHash('md5').update(buffer.subarray(0, bytesRead)).digest('hex')
  } catch {
    return null
  } finally {
    await fh?.close()
  }
}

async function runScan(win: BrowserWindow, state: ScanState): Promise<void> {
  const startedAt = Date.now()
  const send = (payload: DuplicateMessage): void => {
    if (!win.isDestroyed()) win.webContents.send('dup:progress', payload)
  }

  // Pass 1: group files by exact byte size.
  const bySize = new Map<number, DuplicateFile[]>()
  let scanned = 0

  /** Файлы папки измеряются пачками: ожидание ответа диска на каждом файле по отдельности занимало основное время обхода. */
  const STAT_BATCH = 32

  const walk = async (dir: string): Promise<void> => {
    if (state.cancelled) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    const files: { path: string; name: string }[] = []
    const dirs: string[] = []
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) dirs.push(path)
      else if (entry.isFile()) files.push({ path, name: entry.name })
    }

    for (let i = 0; i < files.length; i += STAT_BATCH) {
      if (state.cancelled) return
      const batch = files.slice(i, i + STAT_BATCH)
      const stats = await Promise.all(batch.map((f) => lstat(f.path).catch(() => null)))
      for (let j = 0; j < batch.length; j++) {
        const st = stats[j]
        // Нечитаемый или пустой файл в сравнении не участвует.
        if (!st || st.size <= 0) continue
        const item: DuplicateFile = { path: batch[j].path, name: batch[j].name, mtimeMs: st.mtimeMs }
        const list = bySize.get(st.size)
        if (list) list.push(item)
        else bySize.set(st.size, [item])
        scanned++
        if (scanned % 150 === 0) {
          send({ type: 'progress', scanned, currentPath: batch[j].path, elapsedMs: Date.now() - startedAt })
        }
      }
    }

    for (const sub of dirs) {
      if (state.cancelled) return
      await walk(sub)
    }
  }

  await walk(state.root)

  if (state.cancelled) {
    finish(win, state, [], startedAt)
    return
  }

  // Pass 2: Fast Pre-Hashing (first 16KB) for candidate files of the same size
  const byHeadHash = new Map<string, DuplicateFile[]>()
  for (const [size, files] of bySize) {
    if (files.length < 2) continue
    for (const file of files) {
      if (state.cancelled) break
      const head = await readHeadHash(file.path, size)
      if (!head) continue
      const key = `${size}:${head}`
      const list = byHeadHash.get(key)
      if (list) list.push(file)
      else byHeadHash.set(key, [file])
    }
    if (state.cancelled) break
  }

  // Pass 3: Full MD5 hash ONLY for candidates that matched both size AND head hash
  const byFullHash = new Map<string, DuplicateFile[]>()
  for (const [headKey, files] of byHeadHash) {
    if (files.length < 2) continue
    const [sizeStr] = headKey.split(':')
    const size = Number(sizeStr)

    // Optimization: if file size <= 16KB, head hash was already the full hash!
    if (size <= HEAD_CHUNK) {
      byFullHash.set(headKey, files)
      continue
    }

    for (const file of files) {
      if (state.cancelled) break
      const full = await md5File(file.path, state)
      if (!full) continue
      const fullKey = `${size}:${full}`
      const list = byFullHash.get(fullKey)
      if (list) list.push(file)
      else byFullHash.set(fullKey, [file])
    }
    if (state.cancelled) break
  }

  const groups: DuplicateGroup[] = []
  let groupIndex = 0
  for (const [key, files] of byFullHash) {
    if (files.length < 2) continue
    const [sizeStr, hash] = key.split(':')
    groups.push({
      id: `g${groupIndex++}`,
      size: Number(sizeStr),
      hash,
      files
    })
  }

  finish(win, state, groups, startedAt)
}

function finish(win: BrowserWindow, state: ScanState, groups: DuplicateGroup[], startedAt: number): void {
  if (active?.id === state.id) active = null
  if (!win.isDestroyed()) {
    const message: DuplicateMessage = {
      type: 'done',
      groups,
      elapsedMs: Date.now() - startedAt
    }
    win.webContents.send('dup:done', message)
  }
}

function md5File(path: string, state: ScanState): Promise<string | null> {
  return new Promise((resolvePromise) => {
    const hash = createHash('md5')
    const stream = createReadStream(path, { highWaterMark: 128 * 1024 })
    stream.on('data', (chunk) => {
      if (state.cancelled) {
        stream.destroy()
        return
      }
      hash.update(chunk)
    })
    stream.on('error', () => resolvePromise(null))
    stream.on('end', () => resolvePromise(hash.digest('hex')))
    // Отмена уничтожает поток без события end/error: без этого ожидание повисало бы навсегда вместе со всеми собранными файлами.
    stream.on('close', () => resolvePromise(null))
  })
}

/**
 * Deletes duplicate files to the Recycle Bin. Only paths that live inside the
 * last scanned root and are not protected system paths can be deleted.
 */
export async function deleteDuplicateFiles(paths: string[]): Promise<DeleteDuplicatesResult> {
  const deleted: string[] = []
  const failed: string[] = []
  const root = lastScanRoot

  for (const rawPath of paths) {
    const abs = resolve(rawPath)
    const inside = root ? abs === root || abs.startsWith(root + sep) : false
    if (!inside || isProtectedPath(abs)) {
      failed.push(rawPath)
      console.warn(`[Duplicates] Skipped (protected or outside scan root): ${rawPath}`)
      continue
    }

    try {
      try {
        await chmod(abs, 0o666)
      } catch {}

      await shell.trashItem(abs)
      deleted.push(rawPath)
    } catch (error: unknown) {
      const errCode = error && typeof error === 'object' && 'code' in error ? error.code : null
      console.warn(`[Duplicates] Failed to delete (${errCode || 'unknown'}): ${rawPath}`)
      failed.push(rawPath)
    }
  }

  return { ok: failed.length === 0, deleted, failed }
}
