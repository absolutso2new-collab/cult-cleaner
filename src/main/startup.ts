import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { psData, runPs, runPsJson } from './ps-host'
import type { StartupEntry, StartupToggleResult } from '@shared/types'
import { humanizeError } from '@shared/errors'
import { isElevatedAdmin } from './system'

const execFileAsync = promisify(execFile)

const DISABLED_SUFFIX = '.disabled'

const AUTORUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const AUTORUN_NAME = 'CultCleaner'

const RUN_KEYS: { key: string; location: string }[] = [
  { key: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', location: 'HKCU · Run' },
  { key: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce', location: 'HKCU · RunOnce' },
  { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', location: 'HKLM · Run' },
  { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce', location: 'HKLM · RunOnce' },
  { key: 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run', location: 'HKLM (WOW64) · Run' },
  { key: 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\RunOnce', location: 'HKLM (WOW64) · RunOnce' }
]

function regAdd(key: string, name: string, value: string, type = 'REG_SZ'): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('reg.exe', ['add', key, '/v', name, '/t', type, '/d', value, '/f'], {
      windowsHide: true
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`reg add exited with code ${code}`))
        return
      }
      resolvePromise()
    })
  })
}

function regDelete(key: string, name: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('reg.exe', ['delete', key, '/v', name, '/f'], { windowsHide: true })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`reg delete exited with code ${code}`))
        return
      }
      resolvePromise()
    })
  })
}

/* ------------------------------------- чтение ------------------------------------- */

/**
 * Реестр, службы и планировщик читаем одним запросом к общему PowerShell: раньше это были 8 отдельных
 * процессов (cmd, reg и два PowerShell), которые вместе занимали около секунды. Системные службы Windows
 * и папка задач \Microsoft пропускаются.
 */
const listScript = (): string => String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$keys = ${psData(RUN_KEYS.map((r) => r.key))}
$reg = New-Object System.Collections.ArrayList
for ($i = 0; $i -lt $keys.Count; $i++) {
  $full = [string]$keys[$i]
  $cut = $full.IndexOf('\')
  $k = (Cc-Hive $full.Substring(0, $cut)).OpenSubKey($full.Substring($cut + 1))
  if ($null -eq $k) { continue }
  try {
    foreach ($n in $k.GetValueNames()) {
      if ($n -eq '') { continue }
      $v = $k.GetValue($n, $null, 'DoNotExpandEnvironmentNames')
      if ($v -is [byte[]]) { continue }
      if ($v -is [string[]]) { $v = $v -join ' ' }
      [void]$reg.Add(@{ k = $i; n = [string]$n; v = [string]$v })
    }
  } finally { $k.Close() }
}

$svc = New-Object System.Collections.ArrayList
$root = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Services')
if ($null -ne $root) {
  foreach ($name in $root.GetSubKeyNames()) {
    $k = $root.OpenSubKey($name)
    if ($null -eq $k) { continue }
    try {
      if (([int]$k.GetValue('Type', 0) -band 0x30) -eq 0) { continue }
      $start = [int]$k.GetValue('Start', 3)
      if ($start -ne 2 -and $start -ne 3) { continue }
      $img = [string]$k.GetValue('ImagePath', '', 'DoNotExpandEnvironmentNames')
      if (-not $img) { continue }
      # Службы самой Windows (в том числе записанные через %SystemRoot% и защитник) в этот список не попадают.
      if ($img -match '^"?%(SystemRoot|windir)%' -or $img -like '*\Windows\*' -or $img -like '*\System32\*' -or $img -like '*\SysWow64\*' -or $img -like '*\servicing\*' -or $img -like '*\Windows Defender\*' -or $img -like '*\Windows Media Player\*') { continue }
      $disp = [string]$k.GetValue('DisplayName', '')
      if (-not $disp -or $disp.StartsWith('@')) { $disp = $name }
      [void]$svc.Add(@{ n = $name; d = $disp; p = $img; a = ($start -eq 2) })
    } finally { $k.Close() }
  }
  $root.Close()
}

$tsk = New-Object System.Collections.ArrayList
try {
  $ts = New-Object -ComObject Schedule.Service
  $ts.Connect()
  $stack = New-Object System.Collections.Stack
  $stack.Push($ts.GetFolder('\'))
  while ($stack.Count -gt 0) {
    $f = $stack.Pop()
    $fp = [string]$f.Path
    if ($fp -eq '\Microsoft' -or $fp.StartsWith('\Microsoft\')) { continue }
    $base = $fp.TrimEnd('\') + '\'
    foreach ($t in $f.GetTasks(1)) { [void]$tsk.Add(@{ n = [string]$t.Name; p = $base; e = [bool]$t.Enabled }) }
    foreach ($sf in $f.GetFolders(0)) { $stack.Push($sf) }
  }
} catch {}

@{ reg = $reg; svc = $svc; tsk = $tsk } | ConvertTo-Json -Compress -Depth 4
`

interface RawList {
  reg?: { k: number; n: string; v: string }[] | null
  svc?: { n: string; d: string; p: string; a: boolean }[] | null
  tsk?: { n: string; p: string; e: boolean }[] | null
}

async function listSystemEntries(): Promise<StartupEntry[]> {
  const raw = await runPsJson<RawList>(listScript(), 30_000).catch(() => ({}) as RawList)
  const entries: StartupEntry[] = []

  for (const r of raw.reg ?? []) {
    const def = RUN_KEYS[r.k]
    if (!def) continue
    const enabled = !r.n.endsWith(DISABLED_SUFFIX)
    entries.push({
      id: `${def.key}\\${r.n}`,
      name: enabled ? r.n : r.n.slice(0, -DISABLED_SUFFIX.length),
      command: r.v,
      location: def.location,
      kind: 'registry',
      category: 'Реестр',
      enabled,
      regKey: def.key,
      regName: r.n
    })
  }

  for (const s of raw.svc ?? []) {
    entries.push({
      id: `service:${s.n}`,
      name: s.d,
      command: s.p,
      location: 'Автозапуск · служба',
      kind: 'service',
      category: 'Службы Windows',
      enabled: s.a,
      serviceName: s.n
    })
  }

  for (const t of raw.tsk ?? []) {
    entries.push({
      id: `task:${t.p}${t.n}`,
      name: t.n,
      command: t.p,
      location: 'Планировщик задач',
      kind: 'task',
      category: 'Планировщик задач',
      enabled: t.e,
      taskName: t.n,
      taskPath: t.p
    })
  }
  return entries
}

async function listStartupFolder(): Promise<StartupEntry[]> {
  const folders = [
    process.env.APPDATA
      ? join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
      : '',
    process.env.ProgramData
      ? join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
      : ''
  ].filter(Boolean)

  const entries: StartupEntry[] = []
  for (const folder of folders) {
    let files: string[]
    try {
      files = await readdir(folder)
    } catch {
      continue
    }
    for (const name of files) {
      if (name.toLowerCase().startsWith('desktop.ini')) continue
      const enabled = !name.endsWith(DISABLED_SUFFIX)
      entries.push({
        id: `file:${join(folder, name)}`,
        name: enabled ? name : name.slice(0, -DISABLED_SUFFIX.length),
        command: join(folder, name),
        location: folder.includes('ProgramData')
          ? 'Общая папка автозагрузки'
          : 'Папка автозагрузки',
        kind: 'file' as const,
        category: 'Папка автозагрузки',
        enabled,
        filePath: join(folder, name)
      })
    }
  }
  return entries
}

/* ------------------------------------- запись ------------------------------------- */

const nounFor = (kind: StartupEntry['kind']): string =>
  kind === 'service' ? 'службы' : kind === 'task' ? 'задачи планировщика' : kind === 'file' ? 'файла автозагрузки' : 'записи реестра'

/** Ошибка команды Windows -> короткая фраза; не хватило прав — окно предложит перезапуск от администратора. */
function failure(error: unknown, what: string): StartupToggleResult {
  const h = humanizeError(error, what)
  return h.needsAdmin ? { ok: false, error: h.text, needsAdmin: true } : { ok: false, error: h.text }
}

async function setServiceEnabled(name: string, enabled: boolean): Promise<void> {
  await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Set-Service -Name '${name.replace(/'/g, "''")}' -StartupType (${enabled ? "'Automatic'" : "'Manual'"})`
    ],
    { windowsHide: true, timeout: 20000 }
  )
}

const taskDir = (taskPath: string): string => {
  const p = taskPath || '\\'
  return p.endsWith('\\') ? p : p + '\\'
}

async function setTaskEnabled(
  taskPath: string,
  taskName: string,
  enabled: boolean
): Promise<void> {
  const verb = enabled ? 'Enable-ScheduledTask' : 'Disable-ScheduledTask'
  await runPs(
    `
$t = ${psData({ n: taskName, p: taskDir(taskPath) })}
${verb} -TaskName $t.n -TaskPath $t.p -ErrorAction Stop | Out-Null
# Проверка чтением: планировщик мог принять команду, но оставить задачу как была (защита, групповая политика).
if ((Cc-Task ($t.p + $t.n)) -ne ${enabled ? '$true' : '$false'}) { throw 'Планировщик не изменил состояние задачи.' }
`,
    20_000
  )
}

/** Удаляет задачу планировщика и проверяет, что её больше нет. */
async function deleteTask(taskPath: string, taskName: string): Promise<void> {
  await runPs(
    `
$t = ${psData({ n: taskName, p: taskDir(taskPath) })}
Unregister-ScheduledTask -TaskName $t.n -TaskPath $t.p -Confirm:$false -ErrorAction Stop
if ($null -ne (Cc-Task ($t.p + $t.n))) { throw 'Планировщик не удалил задачу.' }
`,
    20_000
  )
}

let cachedStartupEntries: StartupEntry[] = []
let listInflight: Promise<StartupEntry[]> | null = null

/** Полный список автозагрузки. Одновременные запросы получают один и тот же результат. */
export function listStartupEntries(): Promise<StartupEntry[]> {
  listInflight ??= Promise.all([listSystemEntries(), listStartupFolder()])
    .then(([system, files]) => {
      // Порядок как раньше: реестр, папки, службы, планировщик.
      const registry = system.filter((e) => e.kind === 'registry')
      const rest = system.filter((e) => e.kind !== 'registry')
      cachedStartupEntries = [
        ...registry,
        ...files,
        ...rest.filter((e) => e.kind === 'service'),
        ...rest.filter((e) => e.kind === 'task')
      ]
      return cachedStartupEntries
    })
    .finally(() => {
      listInflight = null
    })
  return listInflight
}

export async function setStartupEntryEnabled(
  entryId: string,
  enabled: boolean
): Promise<StartupToggleResult> {
  let entry = cachedStartupEntries.find((e) => e.id === entryId)
  if (!entry) {
    const all = await listStartupEntries()
    entry = all.find((e) => e.id === entryId)
  }
  if (!entry) return { ok: false, error: 'Запись не найдена.' }

  try {
    if (entry.kind === 'file' && entry.filePath) {
      const target = entry.filePath.endsWith(DISABLED_SUFFIX)
        ? entry.filePath.slice(0, -DISABLED_SUFFIX.length)
        : `${entry.filePath}${DISABLED_SUFFIX}`
      await rename(entry.filePath, target)
      entry.filePath = target
      entry.enabled = enabled
      return { ok: true }
    }

    if (entry.kind === 'registry' && entry.regKey && entry.regName) {
      const baseName = entry.name
      const currentName = entry.regName
      const nextName = enabled ? baseName : `${baseName}${DISABLED_SUFFIX}`
      if (currentName === nextName) return { ok: true }
      const regType = entry.command.includes('%') ? 'REG_EXPAND_SZ' : 'REG_SZ'
      await regAdd(entry.regKey, nextName, entry.command, regType)
      await regDelete(entry.regKey, currentName)
      entry.regName = nextName
      entry.enabled = enabled
      return { ok: true }
    }

    if (entry.kind === 'service' && entry.serviceName) {
      await setServiceEnabled(entry.serviceName, enabled)
      entry.enabled = enabled
      return { ok: true }
    }

    if (entry.kind === 'task' && entry.taskName) {
      await setTaskEnabled(entry.taskPath ?? '\\', entry.taskName, enabled)
      entry.enabled = enabled
      return { ok: true }
    }

    return { ok: false, error: 'Неизвестный тип записи.' }
  } catch (error) {
    return failure(error, `изменения ${nounFor(entry.kind)}`)
  }
}

export async function deleteStartupEntry(entryId: string): Promise<StartupToggleResult> {
  let entry = cachedStartupEntries.find((e) => e.id === entryId)
  if (!entry) {
    const all = await listStartupEntries()
    entry = all.find((e) => e.id === entryId)
  }
  if (!entry) return { ok: false, error: 'Запись не найдена.' }

  try {
    if (entry.kind === 'file' && entry.filePath) {
      await rm(entry.filePath, { force: true })
      cachedStartupEntries = cachedStartupEntries.filter((e) => e.id !== entryId)
      return { ok: true }
    }

    if (entry.kind === 'registry' && entry.regKey && entry.regName) {
      await regDelete(entry.regKey, entry.regName)
      cachedStartupEntries = cachedStartupEntries.filter((e) => e.id !== entryId)
      return { ok: true }
    }

    if (entry.kind === 'service' && entry.serviceName) {
      await setServiceEnabled(entry.serviceName, false)
      cachedStartupEntries = cachedStartupEntries.filter((e) => e.id !== entryId)
      return { ok: true }
    }

    if (entry.kind === 'task' && entry.taskName) {
      await deleteTask(entry.taskPath ?? '\\', entry.taskName)
      cachedStartupEntries = cachedStartupEntries.filter((e) => e.id !== entryId)
      return { ok: true }
    }

    return { ok: false, error: 'Неизвестный тип записи.' }
  } catch (error) {
    return failure(error, `удаления ${nounFor(entry.kind)}`)
  }
}

/**
 * Автозапуск самой программы. Установленная сборка требует прав администратора, а Windows не запускает такие программы
 * из ключа Run, поэтому при повышенных правах автозапуск делается задачей планировщика («при входе», с наивысшими правами).
 * Без повышения (обычный запуск из исходников) остаётся прежний ключ Run.
 */
const AUTORUN_TASK = 'CultCleaner'

const regAutorunExists = (): Promise<boolean> =>
  new Promise((resolvePromise) => {
    const child = spawn('reg.exe', ['query', AUTORUN_KEY, '/v', AUTORUN_NAME], { windowsHide: true })
    child.on('close', (code) => resolvePromise(code === 0))
    child.on('error', () => resolvePromise(false))
  })

const taskAutorunExists = (): Promise<boolean> =>
  new Promise((resolvePromise) => {
    const child = spawn('schtasks.exe', ['/Query', '/TN', AUTORUN_TASK], { windowsHide: true })
    child.on('close', (code) => resolvePromise(code === 0))
    child.on('error', () => resolvePromise(false))
  })

export async function getAutorunEnabled(): Promise<boolean> {
  const [reg, task] = await Promise.all([regAutorunExists(), taskAutorunExists()])
  return reg || task
}

async function createAutorunTask(): Promise<void> {
  const exe = process.execPath.replace(/'/g, "''")
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$a = New-ScheduledTaskAction -Execute '${exe}'`,
    '$u = [Security.Principal.WindowsIdentity]::GetCurrent().Name',
    '$t = New-ScheduledTaskTrigger -AtLogOn -User $u',
    '$p = New-ScheduledTaskPrincipal -UserId $u -LogonType Interactive -RunLevel Highest',
    '$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)',
    `Register-ScheduledTask -TaskName '${AUTORUN_TASK}' -Action $a -Trigger $t -Principal $p -Settings $s -Force | Out-Null`
  ].join('; ')
  await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20000 })
}

const removeAutorunTask = (): Promise<void> =>
  execFileAsync('schtasks.exe', ['/Delete', '/TN', AUTORUN_TASK, '/F'], { windowsHide: true, timeout: 10000 }).then(
    () => undefined,
    () => undefined
  )

export async function setAutorunEnabled(enabled: boolean): Promise<StartupToggleResult> {
  try {
    if (enabled) {
      if (!process.defaultApp && (await isElevatedAdmin())) {
        await createAutorunTask()
        await regDelete(AUTORUN_KEY, AUTORUN_NAME).catch(() => undefined)
      } else {
        const exe = process.execPath
        const appPath = process.defaultApp ? ` "${process.cwd()}"` : ''
        await regAdd(AUTORUN_KEY, AUTORUN_NAME, `"${exe}"${appPath}`)
      }
    } else {
      await regDelete(AUTORUN_KEY, AUTORUN_NAME).catch(() => undefined)
      await removeAutorunTask()
    }
    return { ok: true }
  } catch (error) {
    return failure(error, 'изменения автозапуска программы')
  }
}

/** После обновления до сборки с правами администратора старый ключ Run перестаёт работать: переносим его в задачу. */
export async function migrateAutorun(): Promise<void> {
  try {
    if (process.defaultApp || !(await isElevatedAdmin())) return
    if ((await regAutorunExists()) && !(await taskAutorunExists())) {
      await createAutorunTask()
      await regDelete(AUTORUN_KEY, AUTORUN_NAME).catch(() => undefined)
    }
  } catch {
    // автозапуск не критичен: пользователь может включить его заново в параметрах
  }
}
