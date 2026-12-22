import { parentPort, workerData } from 'node:worker_threads'
import { lstat, readdir } from 'node:fs/promises'
import type { Dirent, Stats } from 'node:fs'
import { basename, join } from 'node:path'
import type {
  ScanComplete,
  ScanEntry,
  ScanError,
  ScanProgress,
  ScanMessage
} from '@shared/types'

const TOP_N = 1000
const IO_CONCURRENCY = 96
const PROGRESS_INTERVAL_MS = 100

interface HeapItem {
  name: string
  path: string
  size: number
  isDir: boolean
}

/** Bounded min-heap keyed by size — retains the largest `capacity` items. */
class MinHeap {
  private items: HeapItem[] = []

  constructor(private readonly capacity: number) {}

  push(item: HeapItem): void {
    if (this.items.length < this.capacity) {
      this.items.push(item)
      this.siftUp(this.items.length - 1)
    } else if (item.size > this.items[0].size) {
      this.items[0] = item
      this.siftDown(0)
    }
  }

  /** Попадёт ли элемент такого размера в список: так объект для мелкого файла вообще не создаётся. */
  accepts(size: number): boolean {
    return this.items.length < this.capacity || size > this.items[0].size
  }

  toSortedDesc(): HeapItem[] {
    return [...this.items].sort((a, b) => b.size - a.size)
  }

  private siftUp(index: number): void {
    while (index > 0) {
      const parent = (index - 1) >> 1
      if (this.items[index].size >= this.items[parent].size) break
      ;[this.items[index], this.items[parent]] = [
        this.items[parent],
        this.items[index]
      ]
      index = parent
    }
  }

  private siftDown(index: number): void {
    const n = this.items.length
    while (true) {
      let smallest = index
      const left = 2 * index + 1
      const right = 2 * index + 2
      if (left < n && this.items[left].size < this.items[smallest].size) {
        smallest = left
      }
      if (right < n && this.items[right].size < this.items[smallest].size) {
        smallest = right
      }
      if (smallest === index) break
      ;[this.items[index], this.items[smallest]] = [
        this.items[smallest],
        this.items[index]
      ]
      index = smallest
    }
  }
}


/** Counting semaphore that bounds the number of concurrent I/O operations. */
class Semaphore {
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

const root = (workerData as { root?: string } | undefined)?.root

let filesScanned = 0
let dirsScanned = 0
let bytesScanned = 0
let errors = 0
let currentPath = root ?? ''

const fileHeap = new MinHeap(TOP_N)
const dirHeap = new MinHeap(TOP_N)
const io = new Semaphore(IO_CONCURRENCY)

function post(message: ScanMessage): void {
  parentPort?.postMessage(message)
}

function limitedReaddir(path: string): Promise<Dirent[]> {
  return io.run(() => readdir(path, { withFileTypes: true }))
}

function limitedLstat(path: string): Promise<Stats> {
  return io.run(() => lstat(path))
}

const IGNORED_NAMES = new Set([
  'system volume information',
  '$recycle.bin',
  '$winreagent',
  'pagefile.sys',
  'hiberfil.sys',
  'swapfile.sys',
  'dumpstack.log.tmp'
])

/** Одновременно обходится столько папок; файлы каждой измеряются пачками. Память остаётся ограниченной на дисках с миллионами файлов. */
const DIR_WORKERS = 24
const STAT_BATCH = 32

interface DirNode {
  path: string
  name: string
  parent: DirNode | null
  size: number
  /** Сколько частей папки ещё не готово: её собственные файлы (1) и каждая вложенная папка. */
  open: number
}

/**
 * Обход без рекурсивного размножения задач: общий стек папок и фиксированное число исполнителей.
 * Раньше каждая папка запускала до 96 параллельных задач внутри каждой вложенной, и на диске с сотнями тысяч файлов
 * очередь ожидающих операций занимала сотни мегабайт, а на всём диске гигабайты.
 * Размер папки складывается из её файлов и итогов вложенных папок: итог папки уходит наверх, когда она измерена целиком.
 * Возвращает размер корня.
 */
async function scanTree(rootPath: string): Promise<number> {
  const rootNode: DirNode = { path: rootPath, name: basename(rootPath) || rootPath, parent: null, size: 0, open: 1 }
  const stack: DirNode[] = [rootNode]
  let busy = 0
  let sleepers: (() => void)[] = []
  const wakeAll = (): void => {
    const list = sleepers
    sleepers = []
    for (const wake of list) wake()
  }

  const settle = (node: DirNode): void => {
    let cur: DirNode | null = node
    while (cur) {
      cur.open--
      if (cur.open > 0) return
      if (cur.parent) {
        dirHeap.push({ name: cur.name, path: cur.path, size: cur.size, isDir: true })
        cur.parent.size += cur.size
      }
      cur = cur.parent
    }
  }

  const visit = async (node: DirNode): Promise<void> => {
    currentPath = node.path
    let entries: Dirent[]
    try {
      entries = await limitedReaddir(node.path)
    } catch (error) {
      if (!node.parent) throw error
      errors++
      settle(node)
      return
    }
    dirsScanned++

    const files: { path: string; name: string }[] = []
    let children = 0
    for (const entry of entries) {
      const name = entry.name
      if (IGNORED_NAMES.has(name.toLowerCase()) || entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        node.open++
        children++
        stack.push({ path: join(node.path, name), name, parent: node, size: 0, open: 1 })
      } else if (entry.isFile()) {
        files.push({ path: join(node.path, name), name })
      }
    }
    // Новые папки сразу доступны свободным исполнителям, не дожидаясь, пока здесь измерятся все файлы.
    if (children > 0) wakeAll()

    for (let i = 0; i < files.length; i += STAT_BATCH) {
      const batch = files.slice(i, i + STAT_BATCH)
      const sizes = await Promise.all(batch.map((f) => limitedLstat(f.path).then((st) => st.size, () => -1)))
      for (let j = 0; j < batch.length; j++) {
        const fSize = sizes[j]
        if (fSize < 0) {
          errors++
          continue
        }
        node.size += fSize
        filesScanned++
        bytesScanned += fSize
        if (fileHeap.accepts(fSize)) fileHeap.push({ name: batch[j].name, path: batch[j].path, size: fSize, isDir: false })
      }
    }
    settle(node)
  }

  const work = async (): Promise<void> => {
    for (;;) {
      const node = stack.pop()
      if (node === undefined) {
        if (busy === 0) {
          wakeAll()
          return
        }
        await new Promise<void>((resolve) => sleepers.push(resolve))
        continue
      }
      busy++
      try {
        await visit(node)
      } finally {
        busy--
        wakeAll()
      }
    }
  }

  await Promise.all(Array.from({ length: DIR_WORKERS }, work))
  return rootNode.size
}

const startedAt = Date.now()

const timer = setInterval(() => {
  const progress: ScanProgress = {
    type: 'progress',
    filesScanned,
    dirsScanned,
    bytesScanned,
    errors,
    elapsedMs: Date.now() - startedAt,
    currentPath,
    topFiles: fileHeap.toSortedDesc().slice(0, 20)
  }
  post(progress)
}, PROGRESS_INTERVAL_MS)

async function main(): Promise<void> {
  try {
    if (!root) {
      clearInterval(timer)
      const scanError: ScanError = { type: 'error', message: 'Не указан корень сканирования.' }
      post(scanError)
      return
    }

    const rootStats = await lstat(root)
    if (!rootStats.isDirectory()) {
      clearInterval(timer)
      const scanError: ScanError = {
        type: 'error',
        message: `Не является папкой: ${root}`
      }
      post(scanError)
      return
    }

    const totalSize = await scanTree(root)

    const rootEntry: ScanEntry = {
      name: basename(root) || root,
      path: root,
      size: totalSize,
      isDir: true
    }
    dirHeap.push(rootEntry)

    clearInterval(timer)
    const complete: ScanComplete = {
      type: 'complete',
      root,
      filesScanned,
      dirsScanned,
      bytesScanned,
      errors,
      elapsedMs: Date.now() - startedAt,
      topFiles: fileHeap.toSortedDesc(),
      topDirs: dirHeap.toSortedDesc()
    }
    post(complete)
  } catch (error) {
    clearInterval(timer)
    const message = error instanceof Error ? error.message : String(error)
    const scanError: ScanError = { type: 'error', message }
    post(scanError)
  }
}

void main()

