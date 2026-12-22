import { humanizeError } from '../shared/errors'
import type { FixChecks, FixInfo, FixResult } from '../shared/types'
import { psData, runPs, runPsJson } from './ps-host'
import { listTweaks, setTweaks } from './tweak-engine'

/**
 * «Исправления»: возвращают в рабочее состояние то, что часто ломают чистильщики и ручные твики.
 * Каждое исправление действительно что-то проверяет и меняет. Если чинить нечего, так и сказано.
 */

type Start = 'auto' | 'demand' | 'delayed-auto'
interface Svc {
  n: string
  start: Start
}

type FixCategory =
  | 'possible'
  | 'security'
  | 'virt'
  | 'display'
  | 'other'
  | 'sound'
  | 'games'
  | 'updates'
  | 'programs'
  | 'network'
  | 'system'
  | 'devices'
  | 'storage'

interface FixDef {
  id: string
  title: string
  category: FixCategory
  description: string
  services?: Svc[]
  special?: 'nvidia' | 'alttab' | 'eac' | 'wuFull' | 'icons' | 'netReset' | 'wmi'
}

const s = (n: string, start: Start = 'demand'): Svc => ({ n, start })
const listText = (services: Svc[]): string =>
  `Если эти службы отключены, они будут включены: ${services.map((x) => x.n).join(', ')}`

const FIXES: FixDef[] = [
  { id: 'fx_lastact', title: 'LastActivityView', category: 'possible', services: [s('SysMain', 'auto')], description: '' },
  { id: 'fx_printer', title: 'Принтер', category: 'possible', services: [s('Spooler', 'auto'), s('PrintNotify')], description: '' },
  { id: 'fx_net_tm', title: 'Использование сети в Диспетчере задач', category: 'possible', services: [s('DPS', 'auto'), s('DiagTrack', 'auto')], description: '' },
  { id: 'fx_ea', title: 'Запуск игр в лаунчере EA', category: 'possible', services: [s('PcaSvc', 'auto')], description: '' },
  { id: 'fx_phone', title: 'Ваш телефон', category: 'possible', services: [s('cbdhsvc'), s('camsvc'), s('DevicesFlowUserSvc')], description: '' },
  { id: 'fx_fw', title: 'Брандмауэр', category: 'security', services: [s('mpssvc', 'auto'), s('BFE', 'auto')], description: '' },
  { id: 'fx_pin', title: 'Вход по паролю / PIN', category: 'security', services: [s('NgcSvc'), s('NgcCtnrSvc')], description: '' },
  { id: 'fx_sec_ui', title: 'Центр безопасности Windows', category: 'security', services: [s('wscsvc', 'delayed-auto'), s('SecurityHealthService')], description: '' },
  { id: 'fx_bitlocker', title: 'Шифрование BitLocker', category: 'security', services: [s('BDESVC')], description: '' },
  { id: 'fx_vm', title: 'Виртуальные машины Microsoft', category: 'virt', services: [s('HvHost'), s('vmcompute')], description: '' },
  { id: 'fx_wsl', title: 'Linux (WSL2), Docker', category: 'virt', services: [s('WSLService'), s('LxssManager'), s('hns')], description: '' },
  { id: 'fx_vd', title: 'Virtual Desktop и подобные программы', category: 'display', services: [s('DisplayEnhancementService')], description: '' },
  { id: 'fx_night', title: 'Ночной свет', category: 'display', services: [s('CDPSvc', 'delayed-auto'), s('CDPUserSvc')], description: '' },
  {
    id: 'fx_nv_err',
    title: 'Ошибка «Отказано в доступе» при применении настроек NVIDIA',
    category: 'display',
    special: 'nvidia',
    description:
      'Сбрасывает права доступа папки C:\\ProgramData\\NVIDIA Corporation\\Drs к значениям по умолчанию (наследуются от родительской папки).'
  },
  { id: 'fx_bt11', title: 'Bluetooth в Windows 11', category: 'other', services: [s('bthserv'), s('BTAGService')], description: '' },
  {
    id: 'fx_alttab',
    title: 'Быстрый Alt+Tab в играх',
    category: 'other',
    special: 'alttab',
    description: 'Возвращает полноэкранные оптимизации Windows (FSO) в состояние по умолчанию, если вы их отключали.'
  },
  { id: 'fx_sound_all', title: 'Звук', category: 'sound', services: [s('Audiosrv', 'auto'), s('AudioEndpointBuilder', 'auto')], description: '' },
  { id: 'fx_mic', title: 'Микрофон', category: 'sound', services: [s('Audiosrv', 'auto'), s('camsvc')], description: '' },
  { id: 'fx_rtk', title: 'Realtek Audio Console', category: 'sound', services: [s('RtkAudioUniversalService', 'auto')], description: '' },
  { id: 'fx_nahimic', title: 'Nahimic', category: 'sound', services: [s('NahimicService', 'auto')], description: '' },
  { id: 'fx_gta', title: 'GTA Online и онлайн-режимы', category: 'games', services: [s('lmhosts'), s('iphlpsvc', 'auto')], description: '' },
  { id: 'fx_mc', title: 'Minecraft Launcher', category: 'games', services: [s('InstallService'), s('ClipSVC')], description: '' },
  { id: 'fx_xbox_g', title: 'Xbox', category: 'games', services: [s('XblAuthManager'), s('XblGameSave'), s('XboxNetApiSvc')], description: '' },
  {
    id: 'fx_eac',
    title: 'Easy Anti-Cheat: «Защита от исправлений ядра отключена»',
    category: 'games',
    special: 'eac',
    description: 'Выключает режимы загрузки Windows, которые мешают античиту: testsigning, отладку ядра и отключение проверок целостности.'
  },
  { id: 'fx_wu_fix', title: 'Службы обновления Windows', category: 'updates', services: [s('wuauserv'), s('BITS', 'delayed-auto'), s('UsoSvc', 'delayed-auto')], description: '' },
  {
    id: 'fx_wu_full',
    title: 'Полный сброс Центра обновления Windows',
    category: 'updates',
    special: 'wuFull',
    description:
      'Останавливает службы обновления, переименовывает кэш SoftwareDistribution и catroot2 и запускает службы заново. Помогает, когда обновления зависают или не скачиваются.'
  },
  { id: 'fx_msstore', title: 'Microsoft Store', category: 'programs', services: [s('ClipSVC'), s('InstallService'), s('wuauserv')], description: '' },
  { id: 'fx_ghub', title: 'Logitech G HUB', category: 'programs', services: [s('LGHUBUpdaterService', 'auto')], description: '' },
  { id: 'fx_faceit', title: 'FACEIT', category: 'programs', services: [s('FACEIT', 'auto')], description: '' },
  { id: 'fx_proxy', title: 'Автоопределение прокси', category: 'network', services: [s('WinHttpAutoProxySvc')], description: '' },
  {
    id: 'fx_net_reset',
    title: 'Сброс сети',
    category: 'network',
    special: 'netReset',
    description: 'Очищает кэш DNS и сбрасывает Winsock и стек TCP/IP. Для полного эффекта перезагрузите компьютер.'
  },
  { id: 'fx_sfc', title: 'Проверка целостности системы', category: 'system', services: [s('TrustedInstaller')], description: '' },
  { id: 'fx_clip', title: 'Журнал буфера обмена (Win+V)', category: 'system', services: [s('cbdhsvc')], description: '' },
  {
    id: 'fx_icons',
    title: 'Сломанные значки и миниатюры',
    category: 'system',
    special: 'icons',
    description: 'Удаляет кэш значков и миниатюр и перезапускает проводник: рабочий стол мигнёт на секунду.'
  },
  {
    id: 'fx_wmi',
    title: 'Репозиторий WMI',
    category: 'system',
    special: 'wmi',
    description: 'Проверяет и восстанавливает репозиторий WMI. Помогает, когда программы не видят данные о железе.'
  },
  { id: 'fx_scanner', title: 'Сканер', category: 'devices', services: [s('stisvc')], description: '' },
  { id: 'fx_defrag', title: 'Дефрагментация и оптимизация дисков', category: 'storage', services: [s('defragsvc')], description: '' },
  { id: 'fx_iso', title: 'Монтирование ISO-файлов', category: 'storage', services: [s('vds'), s('hwdetection')], description: '' }
]

const BY_ID = new Map(FIXES.map((f) => [f.id, f]))

export function listFixes(): FixInfo[] {
  return FIXES.map((f) => ({
    id: f.id,
    title: f.title,
    category: f.category,
    description: f.description || (f.services ? listText(f.services) : ''),
    needsAdmin: f.id !== 'fx_alttab'
  }))
}

/** Секунд на проверку служб, ACL, BCD и WMI одним заходом: если что-то зависло, окно не ждёт вечно. */
const CHECK_TIMEOUT_MS = 20_000

interface CheckRaw {
  svc: Record<string, number | null>
  nvidia: 'ok' | 'broken' | 'na'
  eac: 'ok' | 'broken' | 'unknown'
  wmi: 'ok' | 'broken' | 'unknown'
}

const START_NAME: Record<number, string> = { 0: 'boot', 1: 'system', 2: 'auto', 3: 'demand', 4: 'disabled' }

/**
 * bcdedit и `winmgmt /verifyrepository` — внешние процессы, самые медленные части проверки (до секунд).
 * Параметры загрузки и репозиторий WMI меняют только сами исправления, поэтому результат держим 10 минут
 * и сбрасываем при любом запуске исправления. Типы запуска служб из реестра читаются каждый раз заново.
 */
const DEEP_TTL_MS = 10 * 60_000
let deepCache: { at: number; eac: CheckRaw['eac']; wmi: CheckRaw['wmi'] } | null = null

/**
 * Проверка всех исправлений без единого изменения в системе: один сводный запрос в постоянный PowerShell
 * (типы запуска служб из реестра, ACL папки NVIDIA, параметры загрузки и репозиторий WMI при правах администратора).
 */
export async function checkFixes(isElevated: boolean): Promise<FixChecks> {
  const names = [...new Set(FIXES.flatMap((f) => (f.services ?? []).map((x) => x.n)))]
  const cachedDeep = isElevated && deepCache && Date.now() - deepCache.at < DEEP_TTL_MS ? deepCache : null
  const runDeep = isElevated && !cachedDeep
  const [raw, tweaks] = await Promise.all([
    runPsJson<CheckRaw>(
      `
$elev = ${runDeep ? '$true' : '$false'}
$names = ${psData(names)}
$svc = @{}
foreach ($n in @($names)) { $i = Cc-SvcInfo $n; $svc[$n] = if ($null -eq $i) { $null } else { [int]$i.start } }
$p = Join-Path $env:ProgramData 'NVIDIA Corporation\\Drs'
$nv = 'ok'
if (-not (Test-Path $p)) { $nv = 'na' } else { try { if ((New-Object IO.DirectoryInfo $p).GetAccessControl().AreAccessRulesProtected) { $nv = 'broken' } } catch { $nv = 'ok' } }
$eac = 'unknown'; $wmi = 'unknown'
if ($elev) {
  $e = (& bcdedit.exe /enum '{current}' 2>&1 | Out-String)
  if ($LASTEXITCODE -eq 0) { $eac = if ($e -match '(?im)^\\s*(testsigning|nointegritychecks|debug)\\s+Yes') { 'broken' } else { 'ok' } }
  $w = (& winmgmt.exe /verifyrepository 2>&1 | Out-String)
  $wmi = if ($LASTEXITCODE -ne 0 -or $w -match '(?i)inconsistent|несогласован') { 'broken' } else { 'ok' }
}
@{ svc = $svc; nvidia = $nv; eac = $eac; wmi = $wmi } | ConvertTo-Json -Compress -Depth 4
`,
      CHECK_TIMEOUT_MS
    ),
    listTweaks().catch(() => null)
  ])
  if (cachedDeep) {
    raw.eac = cachedDeep.eac
    raw.wmi = cachedDeep.wmi
  } else if (runDeep && raw.eac !== 'unknown' && raw.wmi !== 'unknown') {
    deepCache = { at: Date.now(), eac: raw.eac, wmi: raw.wmi }
  }

  const out: FixChecks = {}
  for (const f of FIXES) {
    if (f.services) {
      const present = f.services.filter((x) => raw.svc[x.n] !== null && raw.svc[x.n] !== undefined)
      const off = present.filter((x) => raw.svc[x.n] === 4)
      if (present.length === 0) out[f.id] = { status: 'na', detail: 'Этих служб нет в системе' }
      else if (off.length > 0) out[f.id] = { status: 'broken', detail: `Отключены: ${off.map((x) => x.n).join(', ')}` }
      else out[f.id] = { status: 'ok', detail: present.map((x) => `${x.n}: ${START_NAME[raw.svc[x.n] as number] ?? '?'}`).join(', ') }
      continue
    }
    switch (f.special) {
      case 'nvidia':
        out[f.id] =
          raw.nvidia === 'na'
            ? { status: 'na', detail: 'Драйвер NVIDIA не установлен' }
            : raw.nvidia === 'broken'
              ? { status: 'broken', detail: 'У папки Drs отключено наследование прав' }
              : { status: 'ok' }
        break
      case 'alttab': {
        const fso = tweaks?.tweaks.find((t) => t.id === 'fso')
        out[f.id] = !fso
          ? { status: 'unknown', detail: 'Не удалось прочитать состояние' }
          : fso.enabled
            ? { status: 'broken', detail: 'Полноэкранные оптимизации выключены вручную' }
            : { status: 'ok' }
        break
      }
      case 'eac':
        out[f.id] =
          raw.eac === 'unknown'
            ? { status: 'unknown', detail: 'Для проверки нужны права администратора' }
            : raw.eac === 'broken'
              ? { status: 'broken', detail: 'В параметрах загрузки включены testsigning, debug или nointegritychecks' }
              : { status: 'ok' }
        break
      case 'wmi':
        out[f.id] =
          raw.wmi === 'unknown'
            ? { status: 'unknown', detail: 'Для проверки нужны права администратора' }
            : raw.wmi === 'broken'
              ? { status: 'broken', detail: 'Репозиторий WMI не прошёл проверку' }
              : { status: 'ok' }
        break
      default:
        out[f.id] = { status: 'action', detail: 'Разовое действие: запускается по кнопке' }
    }
  }
  return out
}

interface ServiceReport {
  changed: string[]
  already: string[]
  missing: string[]
  failed: string[]
}

async function restoreServices(services: Svc[]): Promise<ServiceReport> {
  return runPsJson<ServiceReport>(
    `
$items = ${psData(services)}
$changed = @(); $already = @(); $missing = @(); $failed = @()
foreach ($s in @($items)) {
  $info = Cc-SvcInfo $s.n
  if ($null -eq $info) { $missing += $s.n; continue }
  if ($info.start -ne 4) { $already += $s.n; continue }
  & "$env:SystemRoot\\System32\\sc.exe" config $s.n start= $s.start | Out-Null
  # Не верим коду выхода: перечитываем тип запуска из реестра (служба могла быть защищена политикой).
  $rc = $LASTEXITCODE
  $after = Cc-SvcInfo $s.n
  if ($rc -ne 0 -or $null -eq $after -or $after.start -eq 4) { $failed += $s.n; continue }
  & "$env:SystemRoot\\System32\\sc.exe" start $s.n | Out-Null
  $changed += $s.n
}
@{ changed = @($changed); already = @($already); missing = @($missing); failed = @($failed) } | ConvertTo-Json -Compress
`,
    60_000
  )
}

function serviceMessage(r: ServiceReport): FixResult {
  if (r.failed.length > 0 && r.changed.length === 0) {
    return { ok: false, message: `Не удалось включить: ${r.failed.join(', ')}. Запустите программу от имени администратора.` }
  }
  const parts: string[] = []
  if (r.changed.length) parts.push(`включено служб: ${r.changed.length} (${r.changed.join(', ')})`)
  if (r.already.length) parts.push(`уже работали: ${r.already.join(', ')}`)
  if (r.missing.length) parts.push(`нет в этой системе: ${r.missing.join(', ')}`)
  if (r.failed.length) parts.push(`не удалось: ${r.failed.join(', ')}`)
  const nothing = r.changed.length === 0
  return {
    ok: true,
    message: nothing ? `Чинить нечего: ${parts.join('; ')}.` : `Готово: ${parts.join('; ')}.`
  }
}

const SPECIAL: Record<NonNullable<FixDef['special']>, string> = {
  nvidia: `
$p = Join-Path $env:ProgramData 'NVIDIA Corporation\\Drs'
if (-not (Test-Path $p)) { 'Папка NVIDIA Drs не найдена: драйвер NVIDIA не установлен.'; return }
& icacls.exe $p /reset /T /C | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'icacls не смог сбросить права.' }
'Права папки NVIDIA Drs сброшены к значениям по умолчанию.'`,
  eac: `
$changed = @()
foreach ($pair in @(@('testsigning', 'off'), @('debug', 'off'), @('nointegritychecks', 'off'))) {
  & bcdedit.exe /set $pair[0] $pair[1] 2>&1 | Out-Null
  if ($LASTEXITCODE -eq 0) { $changed += $pair[0] }
}
if ($changed.Count -eq 0) { throw 'bcdedit не смог изменить параметры загрузки.' }
$left = (& bcdedit.exe /enum '{current}' 2>&1 | Out-String)
if ($left -match '(?im)^\\s*(testsigning|nointegritychecks)\\s+Yes') { throw 'Windows не приняла изменение: параметры загрузки защищены (Secure Boot или политика).' }
('Отключено: ' + ($changed -join ', ') + '. Перезагрузите компьютер.')`,
  wuFull: `
$svcs = 'wuauserv', 'bits', 'cryptsvc', 'msiserver'
foreach ($n in $svcs) { & "$env:SystemRoot\\System32\\sc.exe" stop $n | Out-Null }
Start-Sleep -Seconds 3
foreach ($d in @("$env:SystemRoot\\SoftwareDistribution", "$env:SystemRoot\\System32\\catroot2")) {
  if (Test-Path $d) {
    if (Test-Path ($d + '.old')) { Remove-Item ($d + '.old') -Recurse -Force -ErrorAction SilentlyContinue }
    $leaf = Split-Path $d -Leaf
    Rename-Item $d ($leaf + '.old') -ErrorAction Stop
  }
}
foreach ($n in 'wuauserv', 'bits', 'cryptsvc') { & "$env:SystemRoot\\System32\\sc.exe" start $n | Out-Null }
Start-Sleep -Milliseconds 800
$down = @('wuauserv', 'bits', 'cryptsvc') | Where-Object { (Get-Service $_ -ErrorAction SilentlyContinue).Status -ne 'Running' }
if (@($down).Count -gt 0) { throw ('Кэш сброшен, но службы не запустились: ' + ($down -join ', ') + '. Перезагрузите компьютер.') }
'Кэш Центра обновления сброшен, службы перезапущены. Проверьте обновления ещё раз.'`,
  icons: `
$local = $env:LOCALAPPDATA
try {
  Stop-Process -Name explorer -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 600
  Remove-Item (Join-Path $local 'IconCache.db') -Force -ErrorAction SilentlyContinue
  Get-ChildItem (Join-Path $local 'Microsoft\\Windows\\Explorer') -Filter 'iconcache_*.db' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
  Get-ChildItem (Join-Path $local 'Microsoft\\Windows\\Explorer') -Filter 'thumbcache_*.db' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
} finally {
  # Даже при сбое рабочий стол должен вернуться.
  Start-Process explorer.exe
}
'Кэш значков и миниатюр удалён, проводник перезапущен.'`,
  netReset: `
& ipconfig.exe /flushdns | Out-Null
& netsh.exe winsock reset | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'netsh не смог сбросить Winsock (нужны права администратора).' }
& netsh.exe int ip reset | Out-Null
'Кэш DNS очищен, Winsock и TCP/IP сброшены. Перезагрузите компьютер.'`,
  wmi: `
& winmgmt.exe /verifyrepository | Out-Null
if ($LASTEXITCODE -eq 0) { 'Репозиторий WMI в порядке, восстановление не требуется.'; return }
& winmgmt.exe /salvagerepository | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'winmgmt не смог восстановить репозиторий (нужны права администратора).' }
'Репозиторий WMI восстановлен.'`,
  alttab: ''
}

export async function runFix(fixId: string, isElevated: boolean): Promise<FixResult> {
  const fix = BY_ID.get(fixId)
  if (!fix) return { ok: false, message: 'Неизвестное исправление.' }
  deepCache = null

  try {
    if (fix.special === 'alttab') {
      const [r] = await setTweaks([{ id: 'fso', enabled: false }], { isPro: true })
      return r.ok ? { ok: true, message: 'Полноэкранные оптимизации возвращены в состояние по умолчанию.' } : { ok: false, message: r.error ?? 'Не удалось применить.' }
    }
    if (!isElevated) {
      return { ok: false, message: 'Нужны права администратора. Перезапустите программу от имени администратора.' }
    }
    if (fix.special) {
      const out = await runPs(SPECIAL[fix.special], 180_000)
      return { ok: true, message: out.trim() || 'Готово.' }
    }
    if (fix.services) return serviceMessage(await restoreServices(fix.services))
    return { ok: false, message: 'Для этого исправления нет действий.' }
  } catch (error) {
    return { ok: false, message: humanizeError(error, 'этого исправления').text }
  }
}

/** Только для автотестов: все скрипты исправлений для проверки синтаксиса. */
export function debugFixScripts(): Record<string, string> {
  return { ...SPECIAL }
}
/** Только для автотестов: службы каждого исправления, чтобы сверить диагностику с независимым чтением системы. */
export function debugFixServices(): Record<string, string[]> {
  return Object.fromEntries(FIXES.filter((f) => f.services).map((f) => [f.id, (f.services ?? []).map((x) => x.n)]))
}
