import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'

/**
 * Один долгоживущий процесс PowerShell для всех чтений и записей в систему.
 * Запуск PowerShell стоит 300–500 мс, поэтому держим его открытым и шлём команды по очереди.
 * Через 2 минуты простоя процесс закрывается сам и поднимается заново при следующем запросе.
 */

const PS_EXE = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const IDLE_MS = 120_000
/** Длина самого длинного маркера `<<CC-END:id>>` с запасом. */
const MARKER_MAX = 40

/** Общие функции: определяются один раз при старте процесса и доступны всем командам. */
const PRELUDE = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

function Cc-Hive($h) { if ($h -eq 'HKLM') { [Microsoft.Win32.Registry]::LocalMachine } else { [Microsoft.Win32.Registry]::CurrentUser } }

# DWORD приходит как Int32 со знаком: приводим к беззнаковому, чтобы 0xFFFFFFFF не стал -1.
function Cc-Norm($v) {
  if ($v -is [int]) { return [double][BitConverter]::ToUInt32([BitConverter]::GetBytes($v), 0) }
  if ($v -is [string] -or $v -is [string[]] -or $v -is [byte[]]) { return $v }
  return $v
}

function Cc-GetReg($h, $p, $n) {
  try {
    $k = (Cc-Hive $h).OpenSubKey($p)
    if ($null -eq $k) { return $null }
    try { return (Cc-Norm $k.GetValue($n, $null, 'DoNotExpandEnvironmentNames')) } finally { $k.Close() }
  } catch { return $null }
}

# Значение вместе с типом: нужно и для проверки состояния, и для точного отката.
function Cc-GetRegX($h, $p, $n) {
  try {
    $k = (Cc-Hive $h).OpenSubKey($p)
    if ($null -eq $k) { return $null }
    try {
      if ($k.GetValueNames() -notcontains $n) { return $null }
      return @{ v = (Cc-Norm $k.GetValue($n, $null, 'DoNotExpandEnvironmentNames')); kind = [string]$k.GetValueKind($n) }
    } finally { $k.Close() }
  } catch { return $null }
}

function Cc-SvcInfo($name) {
  try {
    $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Services\' + $name)
    if ($null -eq $k) { return $null }
    try { return @{ start = [int]$k.GetValue('Start', 3); delayed = [int]$k.GetValue('DelayedAutostart', 0) } } finally { $k.Close() }
  } catch { return $null }
}

function Cc-KeyExists($h, $p) {
  try { $k = (Cc-Hive $h).OpenSubKey($p); if ($null -eq $k) { return $false }; $k.Close(); return $true } catch { return $false }
}

function Cc-SvcStart($name) {
  try {
    $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Services\' + $name)
    if ($null -eq $k) { return $null }
    try { return [int]$k.GetValue('Start', 3) } finally { $k.Close() }
  } catch { return $null }
}

$script:CcTaskSvc = $null
function Cc-Task($full) {
  try {
    if ($null -eq $script:CcTaskSvc) { $script:CcTaskSvc = New-Object -ComObject Schedule.Service; $script:CcTaskSvc.Connect() }
    $i = $full.LastIndexOf('\')
    $folder = if ($i -le 0) { '\' } else { $full.Substring(0, $i) }
    $t = $script:CcTaskSvc.GetFolder($folder).GetTask($full.Substring($i + 1))
    return [bool]$t.Enabled
  } catch { return $null }
}

function Cc-IsAdmin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  return ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Cc-ToInt32($v) {
  $d = [double]$v
  if ($d -gt 2147483647) { return [BitConverter]::ToInt32([BitConverter]::GetBytes([uint32]$d), 0) }
  return [int]$d
}

function Cc-SetReg($h, $p, $n, $type, $v) {
  $k = (Cc-Hive $h).CreateSubKey($p)
  try {
    if ($type -eq 'DWord') { $k.SetValue($n, (Cc-ToInt32 $v), [Microsoft.Win32.RegistryValueKind]::DWord) }
    else { $k.SetValue($n, [string]$v, [Microsoft.Win32.RegistryValueKind]::String) }
  } finally { $k.Close() }
}

function Cc-DelReg($h, $p, $n) {
  $k = (Cc-Hive $h).OpenSubKey($p, $true)
  if ($null -ne $k) { try { $k.DeleteValue($n, $false) } finally { $k.Close() } }
}

function Cc-Sc { param([string[]]$a) $o = & "$env:SystemRoot\System32\sc.exe" @a 2>&1 | Out-String; return $o }
`

interface Job {
  id: number
  script: string
  lib: boolean
  timeoutMs: number
  resolve: (out: string) => void
  reject: (error: Error) => void
}

let proc: ChildProcessWithoutNullStreams | null = null
let buffer = ''
let current: Job | null = null
let currentTimer: NodeJS.Timeout | null = null
let idleTimer: NodeJS.Timeout | null = null
let nextId = 1
let preludeReady: Promise<void> | null = null
/** Общие функции Cc-* загружены в текущий процесс. После перезапуска (таймаут, сбой) их надо загрузить заново. */
let preludeLoaded = false
const queue: Job[] = []

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64')

function clearTimers(): void {
  if (currentTimer) clearTimeout(currentTimer)
  currentTimer = null
}

function failCurrent(error: Error): void {
  clearTimers()
  const job = current
  current = null
  job?.reject(error)
}

function spawnHost(): ChildProcessWithoutNullStreams {
  const child = spawn(PS_EXE, ['-NoProfile', '-NonInteractive', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command', '-'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  child.stdout.setEncoding('utf8')
  child.stderr.on('data', () => {})
  child.stdout.on('data', (chunk: string) => {
    // Маркер конца не может начаться раньше чем за его длину до старого края буфера: уже просмотренное не сканируем заново.
    const scanFrom = Math.max(0, buffer.length - MARKER_MAX)
    buffer += chunk
    drain(scanFrom)
  })
  // События от уже заменённого процесса (после таймаута или dispose) игнорируем,
  // иначе они оборвали бы задачу, которая идёт на новом процессе.
  child.on('error', (error) => {
    if (proc !== child) return
    proc = null
    preludeReady = null
    failCurrent(error)
  })
  child.on('exit', () => {
    if (proc !== child) return
    proc = null
    preludeReady = null
    buffer = ''
    failCurrent(new Error('Процесс PowerShell завершился.'))
    pump()
  })
  child.stdin.on('error', () => {})
  return child
}

function drain(scanFrom = 0): void {
  if (!current) {
    buffer = ''
    return
  }
  const marker = `<<CC-END:${current.id}>>`
  const at = buffer.indexOf(marker, scanFrom)
  if (at < 0) return
  const body = buffer.slice(0, at).replace(/\r/g, '')
  buffer = buffer.slice(at + marker.length)
  clearTimers()
  const job = current
  current = null
  const text = body.trim()
  if (text.startsWith('<<CC-ERR>>')) job.reject(new Error(text.slice('<<CC-ERR>>'.length).trim()))
  else {
    if (job.lib) preludeLoaded = true
    job.resolve(text)
  }
  pump()
}

function send(job: Job): void {
  const invoke = job.lib
    ? `. ([scriptblock]::Create($__s))`
    : `$__o = & ([scriptblock]::Create($__s)) | Out-String -Width 1000000; [Console]::Out.Write($__o)`
  const line =
    `$__s = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(job.script)}')); ` +
    `try { ${invoke} } catch { [Console]::Out.WriteLine('<<CC-ERR>>' + ($_.Exception.Message -replace '\\r?\\n', ' ')) }; ` +
    `[Console]::Out.WriteLine(''); [Console]::Out.WriteLine('<<CC-END:${job.id}>>')\n`
  proc?.stdin.write(line)
}

function pump(): void {
  if (current || queue.length === 0) {
    scheduleIdle()
    return
  }
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = null
  if (!proc) {
    proc = spawnHost()
    buffer = ''
    preludeLoaded = false
  }
  let job = queue.shift() as Job
  // Процесс перезапустился (таймаут или сбой), а следующая задача в очереди ждёт уже загруженных функций Cc-*: сначала грузим их.
  if (!job.lib && !preludeLoaded) {
    queue.unshift(job)
    job = { id: nextId++, script: PRELUDE, lib: true, timeoutMs: 15_000, resolve: () => {}, reject: () => {} }
  }
  current = job
  currentTimer = setTimeout(() => {
    const dead = proc
    proc = null
    preludeReady = null
    dead?.kill()
    failCurrent(new Error('PowerShell не ответил вовремя.'))
    pump()
  }, job.timeoutMs)
  send(job)
}

function scheduleIdle(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (!current && queue.length === 0) disposePsHost()
  }, IDLE_MS)
  idleTimer.unref()
}

function enqueue(script: string, lib: boolean, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    queue.push({ id: nextId++, script, lib, timeoutMs, resolve, reject })
    pump()
  })
}

/** Поднимает PowerShell заранее, пока окно ещё рисуется: первый запрос из интерфейса не ждёт холодного старта. */
export function warmPsHost(): void {
  void runPs('$null', 15_000).catch(() => {})
}

/** Выполняет скрипт и возвращает всё, что он вывел. Общие функции Cc-* уже определены. */
export async function runPs(script: string, timeoutMs = 20_000): Promise<string> {
  preludeReady ??= enqueue(PRELUDE, true, 15_000).then(() => undefined)
  try {
    await preludeReady
  } catch (error) {
    preludeReady = null
    throw error
  }
  return enqueue(script, false, timeoutMs)
}

export async function runPsJson<T>(script: string, timeoutMs?: number): Promise<T> {
  const out = await runPs(script, timeoutMs)
  return JSON.parse(out) as T
}

/** Кодирует данные для безопасной вставки в скрипт (без экранирования кавычек). */
export const psData = (value: unknown): string =>
  `([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(JSON.stringify(value))}')) | ConvertFrom-Json)`

export function disposePsHost(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = null
  const dead = proc
  proc = null
  preludeReady = null
  buffer = ''
  try {
    dead?.stdin.end()
    dead?.kill()
  } catch {
    // уже закрыт
  }
}
