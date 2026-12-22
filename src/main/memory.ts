import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { PurgeStandbyResult, TimerHoldersResult, TimerResolutionInfo } from '../shared/types'
import { runPs, runPsJson } from './ps-host'

const execFileAsync = promisify(execFile)

/**
 * Настоящие операции с памятью и таймером через WinAPI (ntdll, psapi).
 * Всё считается по реальным счётчикам Windows, а не по «свободной памяти» Node:
 * та включает кэш и почти не меняется после очистки.
 */

const NATIVE = String.raw`
if (-not ('CcNative' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class CcNative {
  [DllImport("ntdll.dll")] static extern int NtSetSystemInformation(int cls, ref int info, int len);
  [DllImport("ntdll.dll")] public static extern int NtQueryTimerResolution(out uint min, out uint max, out uint cur);
  [DllImport("psapi.dll")] static extern bool EmptyWorkingSet(IntPtr h);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr tok);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool LookupPrivilegeValue(string sys, string name, out long luid);
  [StructLayout(LayoutKind.Sequential, Pack = 1)] struct TokPriv { public int Count; public long Luid; public int Attr; }
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool AdjustTokenPrivileges(IntPtr tok, bool dis, ref TokPriv n, int len, IntPtr prev, IntPtr ret);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();

  static bool Priv(string name) {
    IntPtr tok;
    if (!OpenProcessToken(GetCurrentProcess(), 0x28, out tok)) return false;
    TokPriv tp; tp.Count = 1; tp.Attr = 2; tp.Luid = 0;
    if (!LookupPrivilegeValue(null, name, out tp.Luid)) return false;
    AdjustTokenPrivileges(tok, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero);
    return Marshal.GetLastWin32Error() == 0;
  }
  public static int PurgeStandby() {
    if (!Priv("SeProfileSingleProcessPrivilege")) return -1;
    int cmd = 4; // MemoryPurgeStandbyList
    return NtSetSystemInformation(80, ref cmd, 4); // SystemMemoryListInformation
  }
  public static long TrimAll() {
    long before = 0, after = 0;
    foreach (var p in Process.GetProcesses()) {
      try { before += p.WorkingSet64; EmptyWorkingSet(p.Handle); p.Refresh(); after += p.WorkingSet64; } catch { }
    }
    return before - after;
  }
}
'@
}
function Cc-MemMb($counter) { try { return [math]::Round((New-Object System.Diagnostics.PerformanceCounter('Memory', $counter)).NextValue() / 1MB) } catch { return 0 } }
function Cc-Standby { return (Cc-MemMb 'Standby Cache Normal Priority Bytes') + (Cc-MemMb 'Standby Cache Reserve Bytes') + (Cc-MemMb 'Standby Cache Core Bytes') }
`

interface MemoryOut {
  code: number
  beforeMb: number
  afterMb: number
  freeMb: number
}

/** Сбрасывает кэш «списка ожидания» (Standby List). Нужны права администратора. */
export async function purgeStandbyList(): Promise<PurgeStandbyResult> {
  try {
    const out = await runPsJson<MemoryOut>(
      `${NATIVE}
$before = Cc-Standby
$code = [CcNative]::PurgeStandby()
Start-Sleep -Milliseconds 250
@{ code = $code; beforeMb = $before; afterMb = (Cc-Standby); freeMb = (Cc-MemMb 'Free & Zero Page List Bytes') } | ConvertTo-Json -Compress`,
      40_000
    )
    if (out.code === -1) {
      return { ok: false, error: 'Нужны права администратора. Перезапустите программу от имени администратора.' }
    }
    if (out.code !== 0) return { ok: false, error: `Windows отказалась очистить кэш (код 0x${(out.code >>> 0).toString(16)}).` }
    return { ok: true, freedMb: Math.max(0, out.beforeMb - out.afterMb) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Сжимает рабочие наборы всех процессов. Память освобождается лишь временно:
 * Windows вернёт страницы, когда программам они понадобятся. Результат считается по реальной разнице.
 */
export async function trimMemory(): Promise<PurgeStandbyResult> {
  try {
    const out = await runPsJson<{ trimmedMb: number }>(
      `${NATIVE}
@{ trimmedMb = [math]::Round([CcNative]::TrimAll() / 1MB) } | ConvertTo-Json -Compress`,
      60_000
    )
    return { ok: true, freedMb: Math.max(0, out.trimmedMb) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Текущее разрешение системного таймера, как его видит Windows (NtQueryTimerResolution). */
export async function getTimerResolution(): Promise<TimerResolutionInfo> {
  const out = await runPsJson<{ min: number; max: number; cur: number }>(
    `${NATIVE}
$min = 0; $max = 0; $cur = 0
[void][CcNative]::NtQueryTimerResolution([ref]$min, [ref]$max, [ref]$cur)
@{ min = $min; max = $max; cur = $cur } | ConvertTo-Json -Compress`,
    40_000
  )
  // Единицы — 100 нс. «min» у Windows — самое грубое разрешение, «max» — самое точное.
  return { currentMs: out.cur / 10_000, minMs: out.max / 10_000, maxMs: out.min / 10_000 }
}

/** NT-путь вида \Device\HarddiskVolume3\...\chrome.exe → имя файла. */
const exeName = (p: string): string => p.split('\\').pop() ?? p

/**
 * Какие программы сейчас просят точный таймер. Windows показывает это только в отчёте
 * `powercfg /energy` («Platform Timer Resolution: Outstanding Timer Request»), а отчёту нужны права администратора.
 * Сбор занимает около минуты, поэтому запускается только по кнопке.
 */
export async function getTimerHolders(): Promise<TimerHoldersResult> {
  const admin = (await runPs('if (Cc-IsAdmin) { "yes" }', 8_000).catch(() => '')).trim() === 'yes'
  if (!admin) return { ok: false, holders: [], error: 'Нужны права администратора: запустите программу от имени администратора и повторите.' }
  const out = join(tmpdir(), `cc-energy-${process.pid}-${Date.now()}.xml`)
  try {
    await execFileAsync('powercfg.exe', ['/energy', '/duration', '1', '/output', out, '/xml'], { windowsHide: true, timeout: 150_000 })
  } catch (e) {
    const text = String((e as { stdout?: string; stderr?: string; message?: string }).stdout ?? '') + String((e as { message?: string }).message ?? '')
    // Отчёт мог записаться, несмотря на ненулевой код выхода (предупреждения анализа).
    if (!existsSync(out)) {
      const needAdmin = /administrator|администратор|0x5|access is denied|отказано/i.test(text)
      return {
        ok: false,
        holders: [],
        error: needAdmin ? 'Нужны права администратора: запустите программу от имени администратора и повторите.' : 'Windows не смогла собрать отчёт. Повторите позже.'
      }
    }
  }
  try {
    const raw = await readFile(out, 'utf8').catch(() => '')
    const holders = new Map<string, number>()
    // Каждое нарушение начинается с заголовка «Outstanding Timer Request»; внутри — период и путь процесса.
    for (const block of raw.split(/Outstanding Timer Request/i).slice(1)) {
      const path = block.match(/Requesting Process Path[^\\]*?(\\Device\\[^<\r\n"]+?\.exe)/i)?.[1]
      if (!path) continue
      const period = Number(block.match(/Requested Period[^0-9]*(\d+)/i)?.[1] ?? 0) / 10_000
      const name = exeName(path)
      holders.set(name, Math.min(holders.get(name) ?? Infinity, period || 0))
    }
    return { ok: true, holders: [...holders].map(([name, requestedMs]) => ({ name, requestedMs })) }
  } finally {
    unlink(out).catch(() => {})
  }
}
