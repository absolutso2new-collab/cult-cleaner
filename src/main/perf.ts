import os from 'node:os'
import type { BrowserWindow } from 'electron'
import type { PerfData } from '@shared/types'

interface CoreSample {
  idle: number
  total: number
}

interface FullSample {
  cores: CoreSample[]
  total: CoreSample
}

let timer: NodeJS.Timeout | null = null
let activeWin: BrowserWindow | null = null
let lastSample: FullSample | null = null

/** Один вызов os.cpus() на замер: он выделяет объекты на каждое ядро, а скорость ядра берётся из того же списка. */
function readCpus(): FullSample & { speed: number } {
  const cpus = os.cpus()
  const cores: CoreSample[] = []
  let idle = 0
  let total = 0
  for (const cpu of cpus) {
    const t = cpu.times
    const cTotal = t.user + t.nice + t.sys + t.idle + t.irq
    idle += t.idle
    total += cTotal
    cores.push({ idle: t.idle, total: cTotal })
  }
  return { cores, total: { idle, total }, speed: cpus[0]?.speed ?? 0 }
}

function calculateUsage(prev: CoreSample, now: CoreSample): number {
  const idleDelta = now.idle - prev.idle
  const totalDelta = now.total - prev.total
  if (totalDelta <= 0) return 0
  return Math.max(0, Math.min(100, Math.round(((totalDelta - idleDelta) / totalDelta) * 100)))
}

function computeCpuLoad(): { cpu: number; perCore: number[]; coreSpeed: number } {
  const now = readCpus()
  const coreSpeed = now.speed
  if (!lastSample) {
    lastSample = now
    return { cpu: 0, perCore: now.cores.map(() => 0), coreSpeed }
  }
  const prev = lastSample
  const cpu = calculateUsage(prev.total, now.total)
  const perCore = now.cores.map((core, index) => calculateUsage(prev.cores[index] ?? core, core))
  lastSample = now
  return { cpu, perCore, coreSpeed }
}

export function getPerfSnapshot(): PerfData {
  const { cpu, perCore, coreSpeed } = computeCpuLoad()
  return {
    cpu,
    perCore,
    coreSpeed,
    totalMem: os.totalmem(),
    freeMem: os.freemem(),
    uptime: os.uptime()
  }
}

/** Запускает отправку нагрузки раз в интервал. Повторный запуск ничего не удваивает: таймер всегда один. */
export function startPerf(win: BrowserWindow, intervalMs = 1000): PerfData {
  activeWin = win
  if (!timer) {
    lastSample = readCpus()
    timer = setInterval(() => {
      const w = activeWin
      if (!w || w.isDestroyed() || w.webContents.isDestroyed()) {
        stopPerf()
        return
      }
      // Свёрнутое окно никто не видит: ничего не считаем и не отправляем.
      if (w.isMinimized() || !w.isVisible()) return
      w.webContents.send('perf:tick', getPerfSnapshot())
    }, intervalMs)
  }
  return getPerfSnapshot()
}

export function stopPerf(): void {
  if (timer) clearInterval(timer)
  timer = null
  activeWin = null
  lastSample = null
}
