import type { BrowserWindow } from 'electron'
import type { GpuTick } from '@shared/types'
import { runPs } from './ps-host'

/**
 * Живые показатели «Обзора»: видеокарта, процессор и системный диск. Читаем те же счётчики Windows, что и Диспетчер задач,
 * напрямую в общем PowerShell-хосте: одно чтение стоит миллисекунды, отдельный процесс и запросы CIM не нужны.
 *
 *  - Видеокарта: «GPU Engine» только у адаптера с самой большой занятой видеопамятью (дискретная карта, а не встроенная),
 *    берётся самый занятый движок (3D, видео, копирование), как в Диспетчере задач.
 *  - Процессор: «Processor Information → % Processor Utility» (с учётом текущей частоты, это и показывает Диспетчер задач;
 *    простая доля времени простоя даёт другие цифры).
 *  - Диск: «PhysicalDisk → % Idle Time» диска с системным разделом; нагрузка = 100 − простой (графа «Время активности»).
 */

const METRICS_SCRIPT = String.raw`
$o = @{ first = $false; g = $null; c = $null; d = $null }
try {
  if (-not $script:CcCpuCtr) {
    try { $script:CcCpuCtr = New-Object Diagnostics.PerformanceCounter('Processor Information', '% Processor Utility', '_Total'); [void]$script:CcCpuCtr.NextValue() } catch { $script:CcCpuCtr = $null; $script:CcCpuBad = $true }
  }
  if (-not $script:CcDiskCtr) {
    try {
      $drv = $env:SystemDrive; if (-not $drv) { $drv = 'C:' }
      $inst = $null
      try { $inst = (New-Object Diagnostics.PerformanceCounterCategory('PhysicalDisk')).GetInstanceNames() | Where-Object { $_ -ne '_Total' -and $_ -match [regex]::Escape($drv) } | Select-Object -First 1 } catch { }
      if (-not $inst) { $inst = '_Total' }
      $script:CcDiskCtr = New-Object Diagnostics.PerformanceCounter('PhysicalDisk', '% Idle Time', $inst)
      [void]$script:CcDiskCtr.NextValue()
    } catch { $script:CcDiskCtr = $null; $script:CcDiskBad = $true }
  }
  if (-not $script:CcGpuCat) { try { $script:CcGpuCat = New-Object Diagnostics.PerformanceCounterCategory('GPU Engine') } catch { $script:CcGpuBad = $true } }
  if (-not $script:CcGpuMemCat -and -not $script:CcGpuMemBad) { try { $script:CcGpuMemCat = New-Object Diagnostics.PerformanceCounterCategory('GPU Adapter Memory') } catch { $script:CcGpuMemBad = $true } }

  $cur = @{}
  if ($script:CcGpuCat) {
    $col = $script:CcGpuCat.ReadCategory()['Utilization Percentage']
    if ($null -ne $col) { foreach ($k in $col.Keys) { $cur[$k] = $col[$k].Sample } }
  }
  $prev = $script:CcGpuPrev
  $script:CcGpuPrev = $cur
  if ($null -eq $prev -and -not $script:CcPrimed) { $script:CcPrimed = $true; $o.first = $true; $o | ConvertTo-Json -Compress; return }

  if ($script:CcCpuCtr) { $o.c = [math]::Min(100, [math]::Max(0, [math]::Round($script:CcCpuCtr.NextValue()))) }
  if ($script:CcDiskCtr) { $o.d = [math]::Min(100, [math]::Max(0, [math]::Round(100 - $script:CcDiskCtr.NextValue()))) }

  if ($cur.Count -gt 0 -and $prev) {
    # LUID дискретного адаптера меняется только при смене GPU/драйвера. Читать
    # GPU Adapter Memory каждый тик незачем: обновляем раз в ~8 замеров.
    $script:CcLuidTick = [int]$script:CcLuidTick + 1
    if (-not $script:CcLuid -or ($script:CcLuidTick % 8) -eq 0) {
      try {
        if ($script:CcGpuMemCat) {
          $mem = $script:CcGpuMemCat.ReadCategory()['Dedicated Usage']
          if ($null -ne $mem) {
            $best = -1
            $bestLuid = $null
            foreach ($k in $mem.Keys) {
              $v = $mem[$k].RawValue
              if ($v -gt $best) { $best = $v; $bestLuid = [regex]::Match($k, 'luid_0x[0-9A-Fa-f]+_0x[0-9A-Fa-f]+').Value }
            }
            if ($bestLuid) { $script:CcLuid = $bestLuid }
          }
        }
      } catch { }
    }
    $luid = $script:CcLuid
    $eng = @{}
    foreach ($k in $cur.Keys) {
      if (-not $prev.ContainsKey($k)) { continue }
      if ($luid -and $k -notlike "*$luid*") { continue }
      $v = [Diagnostics.CounterSample]::Calculate($prev[$k], $cur[$k])
      $e = $k -replace '^pid_\d+_', ''
      if ($eng.ContainsKey($e)) { $eng[$e] += $v } else { $eng[$e] = $v }
    }
    $max = 0
    foreach ($v in $eng.Values) { if ($v -gt $max) { $max = $v } }
    $o.g = [math]::Min(100, [math]::Round($max))
  }
} catch { }
$o | ConvertTo-Json -Compress
`

interface Metrics {
  first: boolean
  g: number | null
  c: number | null
  d: number | null
}

const pct = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : null)

let timer: NodeJS.Timeout | null = null
let generation = 0

/** Один замер всех трёх показателей (для автотестов и первого кадра). `first: true` — счётчики только прогреты. */
export async function readLiveMetrics(): Promise<GpuTick & { first: boolean }> {
  const raw = JSON.parse((await runPs(METRICS_SCRIPT, 8_000)).trim()) as Metrics
  return { load: pct(raw.g), cpu: pct(raw.c), disk: pct(raw.d), first: raw.first === true }
}

export function startGpuPoll(win: BrowserWindow, intervalMs = 2000): void {
  stopGpuPoll()
  const mine = ++generation
  const every = Math.max(1000, intervalMs)

  const tick = async (): Promise<void> => {
    if (mine !== generation) return
    if (win.isDestroyed() || win.webContents.isDestroyed()) {
      stopGpuPoll()
      return
    }
    let next = every
    // Пока окно свёрнуто, ничего не читаем.
    if (win.isVisible() && !win.isMinimized()) {
      try {
        const m = await readLiveMetrics()
        if (mine !== generation) return
        if (m.first) {
          next = 700 // для расчёта нужны два замера: второй делаем быстро
        } else {
          const payload: GpuTick = { load: m.load, cpu: m.cpu, disk: m.disk }
          win.webContents.send('gpu:tick', payload)
        }
      } catch {
        // PowerShell занят или перезапускается: попробуем в следующий раз
      }
    }
    if (mine === generation) timer = setTimeout(() => void tick(), next)
  }

  timer = setTimeout(() => void tick(), 250)
}

export function stopGpuPoll(): void {
  generation++
  if (timer) clearTimeout(timer)
  timer = null
}
