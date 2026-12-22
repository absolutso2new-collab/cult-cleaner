import { app } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { runPsJson } from './ps-host'
import type { SpecsGpu, SpecsInfo } from '@shared/types'

/**
 * Характеристики ПК. Железо меняется редко, поэтому результат лежит в кэше на диске и пересобирается
 * не чаще раза в две недели, в фоне и уже после того, как окно появилось.
 */

const CACHE_VERSION = 2
const MAX_AGE_MS = 14 * 24 * 3600_000
const REFRESH_DELAY_MS = 20_000

interface CacheFile {
  v: number
  at: number
  specs: SpecsInfo
}

let cache: CacheFile | null = null
let inflight: Promise<SpecsInfo> | null = null

const cachePath = (): string => join(app.getPath('userData'), 'specs-cache.json')

function readDiskCache(): CacheFile | null {
  try {
    const parsed = JSON.parse(readFileSync(cachePath(), 'utf8')) as Partial<CacheFile> & Partial<SpecsInfo>
    if (parsed.v === CACHE_VERSION && parsed.specs) return { v: CACHE_VERSION, at: Number(parsed.at) || 0, specs: parsed.specs }
    // Кэш прежнего формата (сами характеристики без обёртки): годится для показа, но будет обновлён.
    if (typeof parsed.cpu === 'string') return { v: CACHE_VERSION, at: 0, specs: parsed as SpecsInfo }
  } catch {
    // нет файла или он повреждён
  }
  return null
}

function writeDiskCache(file: CacheFile): void {
  try {
    writeFileSync(cachePath(), JSON.stringify(file), 'utf8')
  } catch {
    // не критично
  }
}

/** Возвращает характеристики сразу из кэша; без кэша один раз собирает их. */
export async function getSystemSpecs(): Promise<SpecsInfo> {
  if (cache) return cache.specs
  const disk = readDiskCache()
  if (disk) {
    cache = disk
    if (Date.now() - disk.at > MAX_AGE_MS) setTimeout(() => void collectAndStore().catch(() => {}), REFRESH_DELAY_MS).unref()
    return disk.specs
  }
  return collectAndStore()
}

function collectAndStore(): Promise<SpecsInfo> {
  inflight ??= collectSpecs()
    .then((specs) => {
      cache = { v: CACHE_VERSION, at: Date.now(), specs }
      writeDiskCache(cache)
      return specs
    })
    .catch(() => cache?.specs ?? fallbackSpecs())
    .finally(() => {
      inflight = null
    })
  return inflight
}

/* --------------------------------- сбор данных --------------------------------- */

const SPECS_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { [string]$_.Name })
$mem = @(Get-CimInstance Win32_PhysicalMemory)
$os = Get-CimInstance Win32_OperatingSystem
$speed = 0
foreach ($m in $mem) { $s = [int]$m.ConfiguredClockSpeed; if ($s -le 0) { $s = [int]$m.Speed }; if ($s -gt $speed) { $speed = $s } }
$store = 'root/microsoft/windows/storage'
$disks = @(Get-CimInstance -Namespace $store -ClassName MSFT_PhysicalDisk | ForEach-Object { @{ name = [string]$_.FriendlyName; size = [double]$_.Size; media = [string]$_.MediaType; bus = [string]$_.BusType; number = [int]$_.DeviceId } })
$sys = -1
try { $sys = [int](Get-CimInstance -Namespace $store -ClassName MSFT_Partition -Filter ("DriveLetter='" + $env:SystemDrive.Substring(0, 1) + "'")).DiskNumber } catch {}
@{ cpu = [string]$cpu.Name; cores = [int]$cpu.NumberOfCores; threads = [int]$cpu.NumberOfLogicalProcessors; gpus = $gpus; sticks = $mem.Count; speed = $speed; os = [string]$os.Caption; ver = [string]$os.Version; disks = $disks; sys = $sys } | ConvertTo-Json -Compress -Depth 4
`

interface RawDisk {
  name: string
  size: number
  media: string
  bus: string
  number: number
}

interface RawSpecs {
  cpu: string
  cores: number
  threads: number
  gpus: string[] | string | null
  sticks: number
  speed: number
  os: string
  ver: string
  disks: RawDisk[] | RawDisk | null
  sys: number
}

const list = <T>(v: T[] | T | null | undefined): T[] => (Array.isArray(v) ? v : v == null ? [] : [v])

/** Видеокарта: дискретная, встроенная или неизвестная (по названию). */
function classifyGpu(model: string): SpecsGpu['kind'] {
  const n = model.toLowerCase()
  if (/(rx |rtx |gtx |geforce|radeon rx|vega|quadro|arc |r9 |r7 |r5 |rx vega|pro |radeon pro)/.test(n)) return 'dedicated'
  if (/(intel|uhd|hd graphics|iris|integrated|radeon.*graphics)/.test(n)) return 'igpu'
  return 'unknown'
}

const GPU_RANK: Record<SpecsGpu['kind'], number> = { dedicated: 0, igpu: 1, unknown: 2 }

const cleanCpu = (name: string): string =>
  name
    .replace(/\((R|TM)\)/gi, '')
    .replace(/\s+@.*$/, '')
    .replace(/\s+CPU\b/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim()

/** CIM отдаёт тип накопителя то словом, то числом (3 = HDD, 4 = SSD; шина 17 = NVMe, 11 = SATA, 7 = USB). */
const BUS_BY_CODE: Record<string, string> = { '17': 'NVME', '11': 'SATA', '7': 'USB' }
const MEDIA_BY_CODE: Record<string, string> = { '3': 'HDD', '4': 'SSD' }

function diskType(d: RawDisk): string {
  const bus = BUS_BY_CODE[d.bus] ?? d.bus.toUpperCase()
  const media = MEDIA_BY_CODE[d.media] ?? d.media.toUpperCase()
  if (bus === 'NVME') return 'NVMe SSD'
  if (media === 'HDD') return 'HDD'
  if (bus === 'USB') return 'USB-накопитель'
  if (media === 'SSD') return bus === 'SATA' ? 'SATA SSD' : 'SSD'
  return bus === 'SATA' ? 'SATA-диск' : 'Диск'
}

async function collectSpecs(): Promise<SpecsInfo> {
  const raw = await runPsJson<RawSpecs>(SPECS_SCRIPT, 60_000)

  const gpus: SpecsGpu[] = [...new Set(list(raw.gpus).map((m) => m.trim()).filter(Boolean))]
    .filter((model) => !/(microsoft basic|virtual|remote|hyper-v|display adapter)/i.test(model))
    .map((model) => ({ model: model.replace(/\((R|TM)\)/gi, '').replace(/\s{2,}/g, ' ').trim(), kind: classifyGpu(model) }))
    .sort((a, b) => GPU_RANK[a.kind] - GPU_RANK[b.kind])

  // Диск с Windows всегда первый, среди прочих NVMe выше остальных.
  const disks = list(raw.disks)
    .filter((d) => d.size > 0)
    .map((d) => {
      const isSystem = raw.sys >= 0 ? d.number === raw.sys : false
      const sizeGb = Math.max(1, Math.round(d.size / 1024 ** 3))
      const model = d.name?.trim() ? ` (${d.name.trim()})` : ''
      return {
        isSystem,
        isNvme: (BUS_BY_CODE[d.bus] ?? d.bus.toUpperCase()) === 'NVME',
        text: `${sizeGb} ГБ ${diskType(d)}${model} · ${isSystem ? 'Основной (Windows)' : 'Дополнительный'}`
      }
    })
    .sort((a, b) => Number(b.isSystem) - Number(a.isSystem) || Number(b.isNvme) - Number(a.isNvme))

  const osName = `${raw.os.replace(/^(Майкрософт|Microsoft)\s+/i, '')} ${raw.ver}`.trim()

  return {
    cpu: cleanCpu(raw.cpu) || 'Неизвестный процессор',
    physicalCores: raw.cores || 0,
    logicalCores: raw.threads || 0,
    gpus: gpus.length ? gpus : [{ model: 'Неизвестная видеокарта', kind: 'unknown' }],
    totalMem: os.totalmem(),
    ramSticks: Math.max(1, raw.sticks || 0),
    ramSpeed: raw.speed || 0,
    storage: disks.map((d) => d.text),
    os: osName || 'Windows'
  }
}

/** Если PowerShell недоступен, показываем хотя бы то, что знает сам Node. */
function fallbackSpecs(): SpecsInfo {
  const cpus = os.cpus()
  return {
    cpu: cleanCpu(cpus[0]?.model ?? '') || 'Неизвестный процессор',
    physicalCores: Math.max(1, Math.round(cpus.length / 2)),
    logicalCores: cpus.length,
    gpus: [{ model: 'Неизвестная видеокарта', kind: 'unknown' }],
    totalMem: os.totalmem(),
    ramSticks: 1,
    ramSpeed: 0,
    storage: [],
    os: `Windows ${os.release()}`
  }
}
