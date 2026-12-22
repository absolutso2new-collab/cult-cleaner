import type {
  BatchResult,
  GamePriorityPreset,
  MsiDevice,
  PendingOptimizationItem,
  QuantumPresetId,
  StartupToggleResult,
  SurveyAnswers,
  TuningOverview,
  TweakResult
} from '@shared/types'
import { psData, runPs, runPsJson } from './ps-host'
import { SERVICE_GROUP_TWEAK } from './tweak-catalog'
import { invalidateTweakCache, listTweaks, setTweaks, type TweakContext } from './tweak-engine'

/**
 * Продвинутые параметры ядра и устройств, которые не укладываются в «включено/выключено»:
 * кванты планировщика, схема питания, MSI-режим, очереди ввода, алгоритм Нейгла, приоритеты игр.
 * Всё читается одним запросом к системе и кэшируется на несколько секунд.
 */

const PRIORITY_CONTROL = 'SYSTEM\\CurrentControlSet\\Control\\PriorityControl'
const IFEO = 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options'
const ULTIMATE_GUID = 'e9a42b02-d5df-448d-aa00-03f14749eb61'
const HIGH_PERF_GUID = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'

const POPULAR_GAMES: { id: string; title: string; exeName: string }[] = [
  { id: 'cs2', title: 'Counter-Strike 2', exeName: 'cs2.exe' },
  { id: 'valorant', title: 'VALORANT', exeName: 'VALORANT-Win64-Shipping.exe' },
  { id: 'dota2', title: 'Dota 2', exeName: 'dota2.exe' },
  { id: 'fortnite', title: 'Fortnite', exeName: 'FortniteClient-Win64-Shipping.exe' },
  { id: 'apex', title: 'Apex Legends', exeName: 'r5apex.exe' },
  { id: 'rust', title: 'Rust', exeName: 'RustClient.exe' },
  { id: 'pubg', title: 'PUBG: BATTLEGROUNDS', exeName: 'TslGame.exe' },
  { id: 'warzone', title: 'Call of Duty: Warzone', exeName: 'cod.exe' }
]

const NEEDS_ADMIN = 'Нужны права администратора. Перезапустите программу от имени администратора.'

/* ------------------------------ чтение одним запросом ------------------------------ */

interface Extras {
  quantum: number | null
  mouseQ: number | null
  kbdQ: number | null
  plan: string
  bcd: string | null
  nagle: { withIp: number; disabled: number }
  games: Record<string, number | null>
  msi: { path: string; name: string; cls: string; msi: number; prio: number }[]
}

const EXTRAS_SCRIPT = `
$games = ${psData(POPULAR_GAMES.map((g) => g.exeName))}
$o = @{}
$o.quantum = Cc-GetReg 'HKLM' '${PRIORITY_CONTROL}' 'Win32PrioritySeparation'
$o.mouseQ = Cc-GetReg 'HKLM' 'SYSTEM\\CurrentControlSet\\Services\\mouclass\\Parameters' 'MouseDataQueueSize'
$o.kbdQ = Cc-GetReg 'HKLM' 'SYSTEM\\CurrentControlSet\\Services\\kbdclass\\Parameters' 'KeyboardDataQueueSize'
try { $o.plan = (& powercfg.exe /getactivescheme | Out-String) } catch { $o.plan = '' }
$o.bcd = $null
if (Cc-IsAdmin) { try { $o.bcd = (& bcdedit.exe /enum '{current}' | Out-String) } catch { } }

$withIp = 0; $disabled = 0
$ifs = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces')
if ($ifs) {
  foreach ($n in $ifs.GetSubKeyNames()) {
    $k = $ifs.OpenSubKey($n)
    if ($null -eq $k) { continue }
    $ip = [string]$k.GetValue('DhcpIPAddress', '')
    if (-not $ip) { $ip = (@($k.GetValue('IPAddress', @())) -join '') }
    if ($ip -and $ip -ne '0.0.0.0') {
      $withIp++
      if ([int]$k.GetValue('TCPNoDelay', 0) -eq 1 -and [int]$k.GetValue('TcpAckFrequency', 0) -eq 1) { $disabled++ }
    }
    $k.Close()
  }
  $ifs.Close()
}
$o.nagle = @{ withIp = $withIp; disabled = $disabled }

$g = @{}
foreach ($exe in @($games)) { $g[$exe] = Cc-GetReg 'HKLM' ('${IFEO}\\' + $exe + '\\PerfOptions') 'CpuPriorityClass' }
$o.games = $g

$msi = New-Object System.Collections.ArrayList
$pci = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\\CurrentControlSet\\Enum\\PCI')
if ($pci) {
  foreach ($dev in $pci.GetSubKeyNames()) {
    $dk = $pci.OpenSubKey($dev)
    if ($null -eq $dk) { continue }
    foreach ($inst in $dk.GetSubKeyNames()) {
      $ik = $dk.OpenSubKey($inst)
      if ($null -eq $ik) { continue }
      $m = $ik.OpenSubKey('Device Parameters\\Interrupt Management\\MessageSignaledInterruptProperties')
      if ($m) {
        $desc = [string]$ik.GetValue('FriendlyName', '')
        if (-not $desc) { $desc = [string]$ik.GetValue('DeviceDesc', '') }
        if ($desc -match ';') { $desc = $desc.Split(';')[-1] }
        $cls = ([string]$ik.GetValue('Class', '')).ToLower()
        $wanted = @('display', 'net', 'media', 'hdc', 'usb') -contains $cls -or $desc -match 'NVIDIA|Radeon|GeForce|Intel|Realtek|Ethernet|Wi-Fi|Audio|NVMe'
        if ($desc -and $wanted) {
          $aff = $ik.OpenSubKey('Device Parameters\\Interrupt Management\\Affinity Policy')
          $prio = 0
          if ($aff) { $prio = [int]$aff.GetValue('DevicePriority', 0); $aff.Close() }
          [void]$msi.Add(@{ path = ('SYSTEM\\CurrentControlSet\\Enum\\PCI\\' + $dev + '\\' + $inst); name = $desc; cls = $cls; msi = [int]$m.GetValue('MSISupported', 0); prio = $prio })
        }
        $m.Close()
      }
      $ik.Close()
    }
    $dk.Close()
  }
  $pci.Close()
}
$o.msi = $msi
$o | ConvertTo-Json -Compress -Depth 6
`

let extrasCache: { at: number; value: Extras } | null = null
let extrasInflight: Promise<Extras> | null = null

function readExtras(force: boolean): Promise<Extras> {
  if (!force && extrasCache && Date.now() - extrasCache.at < 5_000) return Promise.resolve(extrasCache.value)
  extrasInflight ??= runPsJson<Extras>(EXTRAS_SCRIPT, 30_000)
    .then((value) => {
      extrasCache = { at: Date.now(), value }
      return value
    })
    .finally(() => {
      extrasInflight = null
    })
  return extrasInflight
}

function invalidateAll(): void {
  extrasCache = null
  invalidateTweakCache()
}

const asNum = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

function parsePlan(raw: string): { guid: string; name: string } {
  const m = raw.match(/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\s*\((.+?)\)\s*$/m)
  return m ? { guid: m[1].toLowerCase(), name: m[2].trim() } : { guid: '', name: 'Неизвестно' }
}

export async function getTuningOverview(force = false): Promise<TuningOverview> {
  const t0 = performance.now()
  const [list, ex] = await Promise.all([listTweaks(force), readExtras(force)])

  const plan = parsePlan(ex.plan ?? '')
  const bcd = (ex.bcd ?? '').toLowerCase()
  const msiDevices: MsiDevice[] = (ex.msi ?? []).map((d, idx) => {
    const name = String(d.name)
    let kind: MsiDevice['kind'] = 'controller'
    if (d.cls === 'display' || /nvidia|geforce|radeon|arc|uhd/i.test(name)) kind = 'gpu'
    else if (d.cls === 'net' || /ethernet|wi-fi|wireless|realtek.*gbe|intel.*i2/i.test(name)) kind = 'network'
    else if (d.cls === 'media' || /audio|sound/i.test(name)) kind = 'audio'
    const prio: Record<number, MsiDevice['priority']> = { 0: 'undefined', 1: 'low', 2: 'normal', 3: 'high' }
    return {
      id: `msi-${idx}-${d.path}`,
      name,
      kind,
      regPath: `HKLM\\${d.path}`,
      msiEnabled: d.msi === 1,
      priority: prio[d.prio] ?? 'undefined'
    }
  })

  const gamePriorities: GamePriorityPreset[] = POPULAR_GAMES.map((g) => ({
    ...g,
    highPriority: ex.games?.[g.exeName] === 3
  }))

  const quantumVal = asNum(ex.quantum, 2)
  return {
    elevated: list.elevated,
    windowsBuild: list.build,
    score: list.score,
    privacyScore: list.privacyScore,
    quantumHex: '0x' + quantumVal.toString(16).toUpperCase().padStart(2, '0'),
    powerPlanName: plan.name,
    isUltimatePower: plan.guid === ULTIMATE_GUID || /ultimate|максимальн/i.test(plan.name),
    bcdKnown: ex.bcd !== null,
    bcdPlatformTick: /useplatformtick\s+yes/.test(bcd),
    bcdDynamicTickDisabled: /disabledynamictick\s+yes/.test(bcd),
    mouseQueueSize: asNum(ex.mouseQ, 100),
    keyboardQueueSize: asNum(ex.kbdQ, 100),
    nagleDisabled: (ex.nagle?.withIp ?? 0) > 0 && ex.nagle.disabled === ex.nagle.withIp,
    msiDevices,
    gamePriorities,
    tweaks: list.tweaks,
    readMs: Math.round(performance.now() - t0)
  }
}

/* ------------------------------------ запись ------------------------------------ */

let elevatedCache: boolean | null = null
async function isElevated(): Promise<boolean> {
  elevatedCache ??= (await runPs('(Cc-IsAdmin).ToString()')).trim() === 'True'
  return elevatedCache
}

async function guarded(script: string, timeoutMs = 30_000): Promise<StartupToggleResult> {
  if (!(await isElevated())) return { ok: false, error: NEEDS_ADMIN }
  try {
    await runPs(script, timeoutMs)
    invalidateAll()
    return { ok: true }
  } catch (error) {
    invalidateAll()
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function setQuantumPreset(preset: QuantumPresetId): Promise<StartupToggleResult> {
  const map: Record<QuantumPresetId, number> = { default: 2, esports_26: 38, smooth_28: 40, balanced_16: 22 }
  return guarded(`Cc-SetReg 'HKLM' '${PRIORITY_CONTROL}' 'Win32PrioritySeparation' 'DWord' ${map[preset] ?? 2}`)
}

export function setInputQueueSize(size: number): Promise<StartupToggleResult> {
  const v = Math.max(16, Math.min(100, Math.round(size)))
  return guarded(
    `Cc-SetReg 'HKLM' 'SYSTEM\\CurrentControlSet\\Services\\mouclass\\Parameters' 'MouseDataQueueSize' 'DWord' ${v}\n` +
      `Cc-SetReg 'HKLM' 'SYSTEM\\CurrentControlSet\\Services\\kbdclass\\Parameters' 'KeyboardDataQueueSize' 'DWord' ${v}`
  )
}

export function setMsiDeviceState(
  regPath: string,
  msiEnabled: boolean,
  priority: MsiDevice['priority']
): Promise<StartupToggleResult> {
  const path = regPath.replace(/^HKLM\\/i, '')
  if (!/^SYSTEM\\CurrentControlSet\\Enum\\PCI\\[^\\]+\\[^\\]+$/i.test(path)) {
    return Promise.resolve({ ok: false, error: 'Недопустимый путь устройства.' })
  }
  const prio: Record<MsiDevice['priority'], number> = { undefined: 0, low: 1, normal: 2, high: 3 }
  const base = `${path}\\Device Parameters\\Interrupt Management`
  return guarded(
    `Cc-SetReg 'HKLM' ${psq(`${base}\\MessageSignaledInterruptProperties`)} 'MSISupported' 'DWord' ${msiEnabled ? 1 : 0}\n` +
      (priority === 'undefined'
        ? `Cc-DelReg 'HKLM' ${psq(`${base}\\Affinity Policy`)} 'DevicePriority'`
        : `Cc-SetReg 'HKLM' ${psq(`${base}\\Affinity Policy`)} 'DevicePriority' 'DWord' ${prio[priority]}`)
  )
}

const psq = (s: string): string => `'${s.replace(/'/g, "''")}'`

export function setNagleAlgorithmDisabled(disabled: boolean): Promise<StartupToggleResult> {
  return guarded(`
$ifs = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces')
foreach ($n in $ifs.GetSubKeyNames()) {
  $p = 'SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces\\' + $n
  if (${disabled ? '$true' : '$false'}) { Cc-SetReg 'HKLM' $p 'TcpAckFrequency' 'DWord' 1; Cc-SetReg 'HKLM' $p 'TCPNoDelay' 'DWord' 1 }
  else { Cc-DelReg 'HKLM' $p 'TcpAckFrequency'; Cc-DelReg 'HKLM' $p 'TCPNoDelay' }
}
$ifs.Close()`)
}

export function setUltimatePowerPlan(): Promise<StartupToggleResult> {
  return guarded(`
$list = (& powercfg.exe /list | Out-String)
$guid = $null
foreach ($line in ($list -split "\\r?\\n")) {
  if ($line -match '([0-9a-fA-F-]{36})\\s*\\((.+?)\\)') {
    $found = $Matches[1]; $planName = $Matches[2]
    if ($planName -match 'Ultimate|Максимальн') { $guid = $found; break }
  }
}
if (-not $guid) {
  $dup = (& powercfg.exe -duplicatescheme ${ULTIMATE_GUID} | Out-String)
  if ($dup -match '([0-9a-fA-F-]{36})') { $guid = $Matches[1] }
}
if (-not $guid) { $guid = '${HIGH_PERF_GUID}' }
& powercfg.exe /setactive $guid
if ($LASTEXITCODE -ne 0) { throw 'powercfg не смог переключить схему питания.' }`)
}

export function setBcdTimers(optimize: boolean): Promise<StartupToggleResult> {
  return guarded(
    optimize
      ? `& bcdedit.exe /set disabledynamictick yes | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'bcdedit не смог изменить disabledynamictick.' }
& bcdedit.exe /set useplatformtick yes | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'bcdedit не смог изменить useplatformtick.' }`
      : `& bcdedit.exe /deletevalue disabledynamictick | Out-Null
& bcdedit.exe /deletevalue useplatformtick | Out-Null`
  )
}

export function setGameHighPriority(exeName: string, high: boolean): Promise<StartupToggleResult> {
  if (!/^[\w.-]+\.exe$/i.test(exeName)) return Promise.resolve({ ok: false, error: 'Недопустимое имя файла.' })
  const key = `${IFEO}\\${exeName}\\PerfOptions`
  return guarded(
    high
      ? `Cc-SetReg 'HKLM' ${psq(key)} 'CpuPriorityClass' 'DWord' 3\nCc-SetReg 'HKLM' ${psq(key)} 'IoPriority' 'DWord' 3`
      : `try { [Microsoft.Win32.Registry]::LocalMachine.DeleteSubKeyTree(${psq(key)}, $false) } catch { }`
  )
}

/* -------------------------- опросник и пакетное применение -------------------------- */

export function buildSurveyOptimizationPlan(answers: SurveyAnswers): PendingOptimizationItem[] {
  const items: PendingOptimizationItem[] = []
  const svc = (id: string, group: keyof typeof SERVICE_GROUP_TWEAK, title: string, reason: string, safety: PendingOptimizationItem['safety']): void => {
    items.push({ id, warningTitle: title, reasonService: reason, actionType: 'tweak', payload: SERVICE_GROUP_TWEAK[group], safety })
  }

  if (!answers.usePrinter) svc('srv-printer', 'printer', 'Печать и принтеры перестанут работать, так как отключается:', 'Диспетчер печати (Spooler)', 'safe')
  if (!answers.useBluetooth) svc('srv-bt', 'bluetooth', 'Bluetooth-устройства перестанут подключаться, так как отключается:', 'Служба поддержки Bluetooth (bthserv)', 'moderate')
  if (!answers.useXboxStore) svc('srv-xbox', 'xbox', 'Вход в Xbox Live и облачные сохранения Xbox перестанут работать, так как отключаются:', 'Службы Xbox Live', 'safe')
  if (!answers.useBiometrics) svc('srv-bio', 'biometrics', 'Вход по отпечатку и лицу перестанет работать, так как отключается:', 'Биометрическая служба Windows (WbioSrvc)', 'safe')
  if (!answers.useWiFi) svc('srv-wifi', 'wlan', 'Wi-Fi полностью перестанет работать, так как отключаются:', 'WLAN AutoConfig и Windows Connection Manager', 'extreme')
  if (!answers.useHibernation) {
    items.push({
      id: 'twk-hiber',
      warningTitle: 'Гибернация и быстрый запуск будут отключены:',
      reasonService: 'powercfg: гибернация (hiberfil.sys)',
      actionType: 'tweak',
      payload: 'hibernation',
      safety: 'safe'
    })
  }
  svc('srv-remote', 'remote', 'Смарт-карты и удалённый реестр перестанут работать, так как отключаются:', 'Смарт-карты и удалённый реестр', 'safe')

  if (answers.isEsportsPlayer) {
    items.push(
      {
        id: 'qnt-esports',
        warningTitle: 'Планировщик процессора перейдёт на короткие фиксированные кванты (0x26):',
        reasonService: 'Win32PrioritySeparation = 0x26',
        actionType: 'quantum',
        payload: 'esports_26',
        safety: 'safe'
      },
      {
        id: 'pwr-ultimate',
        warningTitle: 'Энергосбережение процессора будет отключено:',
        reasonService: 'Схема питания «Максимальная производительность»',
        actionType: 'power',
        payload: 'ultimate',
        safety: 'safe'
      },
      {
        id: 'net-nagle',
        warningTitle: 'Буферизация мелких TCP-пакетов (алгоритм Нейгла) будет отключена:',
        reasonService: 'TCPNoDelay = 1, TcpAckFrequency = 1',
        actionType: 'nagle',
        payload: 'disable',
        safety: 'safe'
      }
    )
  }
  return items
}

/** Какие пункты пакета входят только в PRO. */
export function isProBatchItem(item: PendingOptimizationItem): boolean {
  if (item.actionType === 'power' || item.actionType === 'bcd') return true
  if (item.actionType === 'quantum') return item.payload === 'esports_26' || item.payload === 'smooth_28'
  return false
}

export async function applyOptimizationBatch(items: PendingOptimizationItem[], ctx: TweakContext): Promise<BatchResult> {
  const results: TweakResult[] = []
  const skipped: string[] = []
  const tweakIds: string[] = []
  const errors: string[] = []

  for (const item of items) {
    if (isProBatchItem(item) && !ctx.isPro) {
      skipped.push(item.warningTitle)
      continue
    }
    if (item.actionType === 'tweak') tweakIds.push(item.payload)
    else if (item.actionType === 'service_group') {
      const id = SERVICE_GROUP_TWEAK[item.payload]
      if (id) tweakIds.push(id)
    }
  }

  if (tweakIds.length > 0) results.push(...(await setTweaks(tweakIds.map((id) => ({ id, enabled: true })), ctx)))

  for (const item of items) {
    if (isProBatchItem(item) && !ctx.isPro) continue
    let res: StartupToggleResult | null = null
    if (item.actionType === 'quantum') res = await setQuantumPreset(item.payload as QuantumPresetId)
    else if (item.actionType === 'power') res = await setUltimatePowerPlan()
    else if (item.actionType === 'bcd') res = await setBcdTimers(true)
    else if (item.actionType === 'nagle') res = await setNagleAlgorithmDisabled(true)
    if (res && !res.ok) errors.push(`${item.reasonService}: ${res.error ?? 'ошибка'}`)
  }

  for (const r of results) if (!r.ok && !r.needsPro) errors.push(`${r.id}: ${r.error ?? 'ошибка'}`)
  invalidateAll()
  return {
    ok: errors.length === 0,
    error: errors.length ? errors.join('\n') : undefined,
    results,
    skipped: skipped.length ? skipped : undefined
  }
}
