import { execFile, spawn } from 'node:child_process'
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { connect as tlsConnect } from 'node:tls'
import { promisify } from 'node:util'
import type {
  BottleneckInfo,
  PingHostResult,
  PingReport,
  ProcessItem,
  SteamFlag,
  SteamStatus,
  ToolActionResult,
  WindowsPanelId,
  WingetPackage
} from '../shared/types'
import { humanizeError } from '../shared/errors'
import { PING_TARGETS } from '../shared/ping-targets'
import { psData, runPs, runPsJson } from './ps-host'
import { getSystemSpecs } from './specs'
import { isElevatedAdmin } from './system'
import { setBcdTimers, setUltimatePowerPlan } from './tuning'

const execFileAsync = promisify(execFile)

/* ------------------------------ Пинг и джиттер ------------------------------ */

const TARGET_HOSTS = PING_TARGETS

interface IcmpRaw {
  host: string
  times: number[]
  sent: number
}

interface RouteRaw {
  proxy: string
  tunnel: string
}

const median = (a: number[]): number => {
  const s = [...a].sort((x, y) => x - y)
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0
}
const round1 = (n: number): number => Math.round(n * 10) / 10
/** Джиттер: медиана разниц соседних замеров (одно «залипание» не раздувает цифру, как это делает среднее). */
const jitterOf = (t: number[]): number => (t.length > 1 ? median(t.slice(1).map((v, i) => Math.abs(v - t[i]))) : 0)

/**
 * ICMP через .NET и маршрут по умолчанию: через какой адаптер уходит интернет и включён ли системный прокси.
 * RoundtripTime у .NET целое число миллисекунд, поэтому для ответов быстрее 1 мс берём Stopwatch.
 */
async function icmpAndRoute(): Promise<{ icmp: IcmpRaw[]; route: RouteRaw }> {
  const samples = 5
  try {
    return await runPsJson<{ icmp: IcmpRaw[]; route: RouteRaw }>(
      `
$hosts = ${psData(TARGET_HOSTS.map((h) => h.host))}
$icmp = foreach ($h in @($hosts)) {
  $times = @(); $sent = 0; $fails = 0
  for ($i = 0; $i -lt ${samples}; $i++) {
    $sent++
    try {
      # На каждую отправку нужен новый объект Ping: один не умеет работать параллельно.
      $sw = [Diagnostics.Stopwatch]::StartNew()
      $r = (New-Object System.Net.NetworkInformation.Ping).Send($h, 1000)
      $sw.Stop()
      if ($r.Status -eq 'Success') {
        $ms = if ([int]$r.RoundtripTime -ge 1) { [double]$r.RoundtripTime } else { [math]::Min(0.99, [math]::Round($sw.Elapsed.TotalMilliseconds, 2)) }
        $times += $ms; $fails = 0
      } else { $fails++ }
    } catch { $fails++ }
    if ($fails -ge 2) { break }
    Start-Sleep -Milliseconds 60
  }
  @{ host = $h; sent = $sent; times = @($times) }
}
$proxy = ''
try {
  $is = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -ErrorAction Stop
  if ($is.ProxyEnable -eq 1 -and $is.ProxyServer) { $proxy = [string]$is.ProxyServer }
  elseif ($is.AutoConfigURL) { $proxy = 'PAC' }
} catch { }
$tunnel = ''
try {
  # Побеждает маршрут с наименьшей суммарной метрикой; split-default (0/1 и 128/1) у VPN считается тоже.
  $best = Get-NetRoute -AddressFamily IPv4 -ErrorAction Stop | Where-Object { $_.DestinationPrefix -in @('0.0.0.0/0', '0.0.0.0/1', '128.0.0.0/1') } |
    ForEach-Object { $m = (Get-NetIPInterface -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue).InterfaceMetric; @{ idx = $_.InterfaceIndex; metric = [int]$_.RouteMetric + [int]$m } } |
    Sort-Object { $_.metric } | Select-Object -First 1
  if ($best) {
    $ad = Get-NetAdapter -InterfaceIndex $best.idx -ErrorAction SilentlyContinue
    if ($ad) {
      $txt = ($ad.Name + ' ' + $ad.InterfaceDescription)
      $virt = ($ad.Virtual -eq $true) -or ($ad.HardwareInterface -eq $false) -or ($txt -match 'tun|tap|wintun|wireguard|vpn|xray|happ|sing-?box|v2ray|clash|nekoray|openvpn|nordlynx|proton|warp|outline')
      if ($virt) { $tunnel = [string]$ad.Name }
    }
  }
} catch { }
@{ icmp = @($icmp); route = @{ proxy = $proxy; tunnel = $tunnel } } | ConvertTo-Json -Compress -Depth 5
`,
      45_000
    )
  } catch {
    return { icmp: [], route: { proxy: '', tunnel: '' } }
  }
}

/**
 * Время TLS-рукопожатия до хоста:443. Рукопожатие нельзя «подделать» локально: ответ сервера придёт только
 * после настоящей поездки пакета по маршруту, поэтому цифра честная даже когда ICMP отвечает сам туннель.
 * Node ходит напрямую и системный прокси из реестра не использует.
 */
function tlsProbe(host: string, timeoutMs = 2500): Promise<number | null> {
  return new Promise((resolve) => {
    let tcpDone = performance.now()
    let settled = false
    const done = (v: number | null): void => {
      if (settled) return
      settled = true
      sock.destroy()
      resolve(v)
    }
    const sock = tlsConnect({ host, port: 443, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] })
    sock.setTimeout(timeoutMs, () => done(null))
    sock.once('connect', () => (tcpDone = performance.now()))
    sock.once('secureConnect', () => done(performance.now() - tcpDone))
    sock.once('error', () => done(null))
  })
}

export async function runInternetPingTest(): Promise<PingReport> {
  const { icmp, route } = await icmpAndRoute()
  const tlsSamples = 5
  const tlsByHost = new Map<string, number[]>()
  const tlsFails = new Map<string, number>()
  await Promise.all(
    TARGET_HOSTS.map(async (t) => {
      const list: number[] = []
      for (let i = 0; i < tlsSamples; i++) {
        const v = await tlsProbe(t.host)
        if (v !== null) list.push(v)
        else tlsFails.set(t.host, (tlsFails.get(t.host) ?? 0) + 1)
        await new Promise((r) => setTimeout(r, 40))
      }
      // Первое рукопожатие через туннель включает установку соединения до выходного узла: это прогрев, а не задержка.
      tlsByHost.set(t.host, list.length >= 4 ? list.slice(1) : list)
    })
  )

  const icmpOf = (host: string): { times: number[]; sent: number } => {
    const r = icmp.find((x) => x.host === host)
    return { times: r?.times ?? [], sent: r?.sent ?? 0 }
  }
  // ICMP «слишком быстрый»: до публичного IP быстрее 1 мс не бывает, значит отвечает сам локальный драйвер.
  const answered = TARGET_HOSTS.map((t) => icmpOf(t.host).times).filter((t) => t.length > 0)
  const icmpIntercepted = answered.length > 0 && answered.every((t) => median(t) < 1)
  const viaTunnelOrProxy = Boolean(route.tunnel || route.proxy) || icmpIntercepted
  const useIcmp = answered.length > 0 && !icmpIntercepted

  const hosts: PingHostResult[] = TARGET_HOSTS.map((target) => {
    const ic = icmpOf(target.host)
    const tl = tlsByHost.get(target.host) ?? []
    const icmpMs = ic.times.length ? round1(median(ic.times)) : null
    const tlsMs = tl.length ? round1(median(tl)) : null
    // Основной источник: ICMP, а при перехвате туннелем или закрытом ICMP — TLS-рукопожатие.
    const source = useIcmp && ic.times.length ? 'icmp' : tl.length ? 'tls' : ic.times.length ? 'icmp' : null
    if (!source) {
      return { host: target.host, label: target.label, pingMs: 0, jitterMs: 0, lossPercent: 100, status: 'error' as const, method: 'icmp' as const, icmpMs, tlsMs }
    }
    const times = source === 'icmp' ? ic.times : tl
    const sent = source === 'icmp' ? ic.sent : tlsSamples
    const pingMs = round1(median(times))
    const jitterMs = round1(jitterOf(times))
    const lost = source === 'icmp' ? sent - times.length : (tlsFails.get(target.host) ?? 0)
    const lossPercent = Math.round((lost / Math.max(1, sent)) * 100)
    let status: PingHostResult['status'] = 'good'
    if (lossPercent > 0 || pingMs > 75) status = 'bad'
    else if (pingMs >= 35 || jitterMs > 10) status = 'medium'
    return { host: target.host, label: target.label, pingMs, jitterMs, lossPercent, status, method: source, icmpMs, tlsMs }
  })

  const method: PingReport['method'] = hosts.some((h) => h.status !== 'error' && h.method === 'tls') ? 'tls' : 'icmp'
  return { hosts, viaTunnelOrProxy, tunnel: route.tunnel, proxy: route.proxy, method, icmpIntercepted }
}

/* ------------------------------------- DNS ------------------------------------- */

interface DnsBackupEntry {
  guid: string
  name: string
  /** Раньше DNS выдавал роутер/DHCP (в реестре адаптера NameServer пуст). */
  auto: boolean
  servers: string[]
}

const dnsBackupPath = (): string => join(app.getPath('userData'), 'dns-backup.json')

function readDnsBackup(): DnsBackupEntry[] {
  try {
    const list = JSON.parse(readFileSync(dnsBackupPath(), 'utf8')) as DnsBackupEntry[]
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

/** Активные физические адаптеры с маршрутом в интернет: виртуальные (TUN, VPN) настраивает сам VPN-клиент, их не трогаем. */
const DNS_ADAPTERS_PS = `
$idx = @(Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -ErrorAction Stop | Select-Object -ExpandProperty InterfaceIndex -Unique)
$res = foreach ($i in $idx) {
  $a = Get-NetAdapter -InterfaceIndex $i -ErrorAction SilentlyContinue
  if (-not $a -or $a.Status -ne 'Up') { continue }
  if ($a.Virtual -eq $true -or $a.HardwareInterface -eq $false) { continue }
  $ns = [string](Get-ItemProperty ('HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces\\' + $a.InterfaceGuid) -ErrorAction SilentlyContinue).NameServer
  $cur = @((Get-DnsClientServerAddress -InterfaceIndex $i -AddressFamily IPv4).ServerAddresses)
  @{ idx = [int]$i; guid = [string]$a.InterfaceGuid; name = [string]$a.Name; auto = [string]::IsNullOrWhiteSpace($ns); servers = $cur }
}
`

interface DnsAdapter extends DnsBackupEntry {
  idx: number
}

export async function listDnsAdapters(): Promise<DnsAdapter[]> {
  const out = await runPsJson<DnsAdapter[] | DnsAdapter | null>(`${DNS_ADAPTERS_PS}\nConvertTo-Json -InputObject @($res) -Compress -Depth 4`, 20_000)
  return (Array.isArray(out) ? out : out ? [out] : []).filter(Boolean)
}

const dnsAdminError = (): ToolActionResult => ({ ok: false, message: humanizeError('Access is denied', 'смены DNS').text, details: { needsAdmin: true } })

/** Есть ли сохранённые прежние настройки DNS (тогда можно вернуть как было). */
export function getDnsStatus(): { hasBackup: boolean } {
  return { hasBackup: readDnsBackup().length > 0 }
}

/**
 * Меняет DNS активных физических адаптеров на выбранный публичный сервер.
 * Адреса берутся из белого списка по ключу хоста, из окна приходит только он. Прежние настройки сохраняются,
 * результат проверяется повторным чтением, кэш DNS сбрасывается.
 */
export async function setDns(host: string): Promise<ToolActionResult> {
  const target = PING_TARGETS.find((t) => t.host === host)
  if (!target) return { ok: false, message: 'Неизвестный DNS-сервер.' }
  if (!(await isElevatedAdmin())) return dnsAdminError()
  try {
    const adapters = await listDnsAdapters()
    if (adapters.length === 0) return { ok: false, message: 'Не найдено активное подключение к интернету. VPN-адаптеры не изменяются.' }

    // Первую (исходную) копию не перезаписываем: иначе «вернуть как было» вернуло бы наш же DNS.
    const saved = readDnsBackup()
    const merged = [...saved]
    for (const a of adapters) {
      if (!merged.some((b) => b.guid === a.guid)) merged.push({ guid: a.guid, name: a.name, auto: a.auto, servers: a.servers })
    }
    writeFileSync(dnsBackupPath(), JSON.stringify(merged, null, 1))

    await runPs(
      `${'$'}want = ${psData(target.dns)}
foreach ($i in ${psData(adapters.map((a) => a.idx))}) { Set-DnsClientServerAddress -InterfaceIndex $i -ServerAddresses @($want) -ErrorAction Stop }
Clear-DnsClientCache
& "$env:SystemRoot\\System32\\ipconfig.exe" /flushdns | Out-Null`,
      30_000
    )
    // Проверка чтением: Windows могла принять команду, но оставить прежние адреса (политика, защита).
    const after = await listDnsAdapters()
    const ok = adapters.every((a) => {
      const now = after.find((x) => x.guid === a.guid)
      return now && target.dns.every((d) => now.servers.includes(d))
    })
    if (!ok) return { ok: false, message: 'Windows не приняла новый DNS: параметр защищён политикой или драйвером.' }
    return { ok: true, message: `DNS изменён на ${target.label} (${target.dns[0]})`, details: { adapters: adapters.map((a) => a.name) } }
  } catch (e) {
    const h = humanizeError(e, 'смены DNS')
    return h.needsAdmin ? dnsAdminError() : { ok: false, message: h.text }
  }
}

/** Возвращает DNS, которые были до первой смены (автоматические или прежние адреса). */
export async function resetDns(): Promise<ToolActionResult> {
  const backup = readDnsBackup()
  if (backup.length === 0) return { ok: false, message: 'Нет сохранённых прежних настроек DNS.' }
  if (!(await isElevatedAdmin())) return dnsAdminError()
  try {
    await runPs(
      `${'$'}items = ${psData(backup)}
foreach ($b in @($items)) {
  $a = Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.InterfaceGuid -eq $b.guid } | Select-Object -First 1
  if (-not $a) { continue }
  if ($b.auto -or @($b.servers).Count -eq 0) { Set-DnsClientServerAddress -InterfaceIndex $a.InterfaceIndex -ResetServerAddresses -ErrorAction Stop }
  else { Set-DnsClientServerAddress -InterfaceIndex $a.InterfaceIndex -ServerAddresses @($b.servers) -ErrorAction Stop }
}
Clear-DnsClientCache
& "$env:SystemRoot\\System32\\ipconfig.exe" /flushdns | Out-Null`,
      30_000
    )
    // Проверка чтением по адаптерам, которые удалось найти.
    const now = await listDnsAdapters()
    const bad = backup.filter((b) => {
      const cur = now.find((x) => x.guid === b.guid)
      if (!cur) return false
      return b.auto ? !cur.auto : !b.servers.every((s) => cur.servers.includes(s))
    })
    if (bad.length) return { ok: false, message: 'Windows не вернула прежний DNS: параметр защищён политикой.' }
    unlinkSync(dnsBackupPath())
    return { ok: true, message: 'DNS возвращён к прежним настройкам.' }
  } catch (e) {
    const h = humanizeError(e, 'возврата DNS')
    return h.needsAdmin ? dnsAdminError() : { ok: false, message: h.text }
  }
}

/* ------------------------- Оценка баланса CPU и GPU ------------------------- */

/**
 * Индекс игровой производительности процессора по модели, шкала 0–100 общая с видеокартой:
 * одинаковые числа означают сбалансированную пару. Это оценка по названию модели, а не замер.
 */
export function cpuIndex(name: string, threads: number): number {
  const n = name.replace(/\s+/g, ' ')
  const intel = n.match(/Core\(?T?M?\)? ?(?:i([3579])-(\d{4,5})([A-Z]*))/i)
  if (intel) {
    const tier = { '3': 25, '5': 40, '7': 55, '9': 68 }[intel[1] as '3'] ?? 40
    const num = Number(intel[2])
    const gen = Math.floor(num / 1000)
    const bonus = Math.max(-6, Math.min(22, (gen - 8) * 3))
    return clamp(tier + bonus + (/K/i.test(intel[3]) ? 3 : 0))
  }
  if (/Core\(?T?M?\)? Ultra ([579])/i.test(n)) return clamp({ '5': 58, '7': 72, '9': 84 }[(n.match(/Ultra ([579])/i) as RegExpMatchArray)[1] as '5'] ?? 60)
  const amd = n.match(/Ryzen ([3579]) (?:PRO )?(\d{4})(X3D|X|G|GE|F)?/i)
  if (amd) {
    const tier = { '3': 25, '5': 40, '7': 55, '9': 68 }[amd[1] as '3'] ?? 40
    const gen = Math.floor(Number(amd[2]) / 1000)
    const bonus = Math.max(0, (gen - 3) * 4) + (/X3D/i.test(amd[3] ?? '') ? 12 : 0)
    return clamp(tier + bonus)
  }
  // Неизвестная модель: грубо по числу потоков.
  return clamp(Math.min(60, threads * 4))
}

/** Индекс видеокарты по названию, шкала 0–100 (см. cpuIndex). Порядок важен: сначала более конкретные модели. */
export function gpuIndex(name: string): number {
  const rules: [RegExp, number][] = [
    [/5090/, 100], [/5080/, 95], [/5070\s*ti/i, 88], [/5070/, 78], [/5060\s*ti/i, 64], [/5060/, 56],
    [/4090/, 100], [/4080/, 90], [/4070\s*ti/i, 80], [/4070\s*super/i, 76], [/4070/, 70], [/4060\s*ti/i, 58], [/4060/, 52],
    [/3090/, 84], [/3080/, 72], [/3070\s*ti/i, 64], [/3070/, 62], [/3060\s*ti/i, 54], [/3060/, 46], [/3050/, 34],
    [/2080/, 56], [/2070/, 50], [/2060/, 40], [/1660/, 34], [/1650/, 24], [/1080\s*ti/i, 50], [/1080/, 44], [/1070/, 38], [/1060/, 30],
    [/9070\s*xt/i, 82], [/9070/, 74], [/7900\s*xtx/i, 90], [/7900\s*xt/i, 84], [/7900\s*gre/i, 74], [/7800/, 72], [/7700/, 64], [/7600/, 50],
    [/6950|6900/, 74], [/6800/, 70], [/6750|6700\s*xt/i, 58], [/6700/, 54], [/6650|6600\s*xt/i, 48], [/6600/, 44], [/6500|6400/, 22],
    [/5700\s*xt/i, 50], [/5700/, 46], [/5600/, 40], [/5500/, 32], [/rx\s*5[78]0/i, 30], [/rx\s*4[78]0/i, 26],
    [/Arc.*B580/i, 52], [/Arc.*B570/i, 48], [/Arc.*A770/i, 46], [/Arc.*A750/i, 42], [/Arc.*A380/i, 18],
    [/uhd|intel.*iris|hd graphics|vega|radeon\(?T?M?\)? graphics|radeon 7[46]0m|880m|890m/i, 12]
  ]
  for (const [re, v] of rules) if (re.test(name)) return v
  return 35
}

const clamp = (v: number): number => Math.max(5, Math.min(100, Math.round(v)))

/** Оценка по модели железа, а не замер под нагрузкой. В интерфейсе подписана как оценка. */
export async function getBottleneckAnalysis(): Promise<BottleneckInfo> {
  const specs = await getSystemSpecs()
  const cpuName = specs.cpu || 'Неизвестный процессор'
  const discrete = specs.gpus.find((g) => g.kind === 'dedicated')
  const primaryGpu = discrete?.model || specs.gpus[0]?.model || 'Базовый видеоадаптер'
  const ramGb = Math.round(specs.totalMem / (1024 * 1024 * 1024))

  const cpuScore = cpuIndex(cpuName, specs.logicalCores)
  const gpuScore = gpuIndex(primaryGpu)
  // Положительная разница: видеокарта сильнее процессора, и наоборот.
  const diff = gpuScore - cpuScore

  const target: BottleneckInfo['target'] = gpuScore >= 80 ? 'uhd' : gpuScore >= 58 ? 'qhd' : gpuScore >= 28 ? 'fhd' : 'hd'
  let bottleneckComponent: BottleneckInfo['bottleneckComponent'] = 'balanced'
  let bottleneckPercent = 0
  const recommendations: string[] = []

  if (diff < -12) {
    // В играх упор в видеокарту нормален: так вся мощность видеокарты используется.
    bottleneckComponent = 'gpu'
    bottleneckPercent = Math.min(35, Math.round(Math.abs(diff) * 0.6))
    recommendations.push(
      diff < -30
        ? 'Видеокарта заметно слабее процессора: снизьте тени, SSAO и отражения или разрешение.'
        : 'Игры упираются в видеокарту: это нормально, процессор в запасе.'
    )
  } else if (diff > 12) {
    bottleneckComponent = 'cpu'
    bottleneckPercent = Math.min(35, Math.round(diff * 0.6))
    recommendations.push('Процессор может сдерживать видеокарту в Full HD: закрывайте тяжёлые фоновые программы перед игрой.')
  } else {
    recommendations.push('Процессор и видеокарта подобраны ровно: ограничьте FPS частотой монитора для стабильного фреймтайма.')
  }
  if (ramGb < 16) recommendations.push('Оперативной памяти меньше 16 ГБ: закрывайте браузер и лаунчеры перед игрой.')

  return { cpuModel: cpuName, gpuModel: primaryGpu, ramGb, bottleneckPercent, bottleneckComponent, cpuScore, gpuScore, target, recommendations }
}

/* ---------------------------------- Процессы ---------------------------------- */

/** Самые тяжёлые процессы: объединение топа по памяти и по загрузке процессора (CPU считается по двум замерам). */
export async function getTopProcesses(): Promise<ProcessItem[]> {
  try {
    const list = await runPsJson<{ Id: number; ProcessName: string; WS_MB: number; Cpu: number; PriorityClass: string | null; Path: string | null }[]>(
      `
$cores = [Environment]::ProcessorCount
$t1 = @{}
foreach ($p in Get-Process) { try { $t1[$p.Id] = $p.TotalProcessorTime.TotalSeconds } catch { } }
$sw = [Diagnostics.Stopwatch]::StartNew()
Start-Sleep -Milliseconds 600
$rows = foreach ($p in Get-Process) {
  $cpu = 0.0
  try { if ($t1.ContainsKey($p.Id)) { $cpu = ($p.TotalProcessorTime.TotalSeconds - $t1[$p.Id]) / $sw.Elapsed.TotalSeconds / $cores * 100 } } catch { }
  $prio = $null; $path = $null
  try { $prio = [string]$p.PriorityClass } catch { }
  try { $path = [string]$p.Path } catch { }
  @{ Id = $p.Id; ProcessName = $p.ProcessName; WS_MB = [math]::Round($p.WorkingSet64 / 1MB); Cpu = [math]::Round([math]::Max(0, $cpu), 1); PriorityClass = $prio; Path = $path }
}
$byMem = @($rows | Sort-Object { $_.WS_MB } -Descending | Select-Object -First 18)
$byCpu = @($rows | Where-Object { $_.Cpu -ge 0.5 } | Sort-Object { $_.Cpu } -Descending | Select-Object -First 8)
$ids = @{}
$out = foreach ($r in @($byCpu) + @($byMem)) { if (-not $ids.ContainsKey($r.Id)) { $ids[$r.Id] = 1; $r } }
ConvertTo-Json -InputObject @($out) -Compress -Depth 3
`,
      25_000
    )
    return list.map((p) => ({
      pid: Number(p.Id),
      name: String(p.ProcessName),
      cpu: Number(p.Cpu || 0),
      memoryMb: Number(p.WS_MB || 0),
      priority: p.PriorityClass || 'недоступно',
      path: p.Path || ''
    }))
  } catch {
    return []
  }
}

const PRIORITIES = ['High', 'AboveNormal', 'Normal', 'BelowNormal', 'Idle'] as const
export type ProcessPriority = (typeof PRIORITIES)[number]

/** Системные процессы: их завершение роняет Windows (синий экран) или рабочий стол, трогать нельзя. */
const PROTECTED_PROCESSES = new Set([
  'system', 'idle', 'registry', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'lsm', 'svchost', 'dwm', 'fontdrvhost',
  'memory compression', 'secure system', 'sihost', 'ctfmon', 'audiodg', 'wudfhost', 'spoolsv', 'msmpeng', 'securityhealthservice'
])

export async function setProcessPriority(pid: number, priority: ProcessPriority): Promise<ToolActionResult> {
  if (!Number.isInteger(pid) || pid <= 4 || !PRIORITIES.includes(priority)) {
    return { ok: false, message: 'Недопустимый процесс или приоритет.' }
  }
  try {
    // Меняем и тут же перечитываем: Windows молча игнорирует часть запросов для защищённых процессов.
    const now = (
      await runPs(`$p = Get-Process -Id ${pid} -ErrorAction Stop; $p.PriorityClass = '${priority}'; $p.Refresh(); [string]$p.PriorityClass`, 10_000)
    ).trim()
    if (now !== priority) return { ok: false, message: 'Windows не приняла новый приоритет: процесс защищён.' }
    return { ok: true, message: `Приоритет процесса ${pid} изменён на «${priority}». Он действует до закрытия процесса.` }
  } catch (e) {
    const h = humanizeError(e, 'смены приоритета')
    return { ok: false, message: h.needsAdmin ? 'Не удалось изменить приоритет: процесс защищён или нужны права администратора.' : h.text }
  }
}

/** Завершает процесс и проверяет, что он действительно исчез. Системные процессы и сама программа защищены. */
export async function endProcess(pid: number): Promise<ToolActionResult> {
  if (!Number.isInteger(pid) || pid <= 4 || pid === process.pid) return { ok: false, message: 'Этот процесс завершать нельзя.' }
  try {
    const name = (await runPs(`(Get-Process -Id ${pid} -ErrorAction Stop).ProcessName`, 8_000)).trim()
    if (!name) return { ok: false, message: 'Процесс уже закрыт.' }
    if (PROTECTED_PROCESSES.has(name.toLowerCase()) || /^cult cleaner$/i.test(name)) {
      return { ok: false, message: `«${name}» — системный процесс: его завершение нарушит работу Windows.` }
    }
    await runPs(`Stop-Process -Id ${pid} -Force -ErrorAction Stop`, 10_000)
    await new Promise((r) => setTimeout(r, 400))
    const alive = (await runPs(`if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { 'yes' }`, 8_000)).trim() === 'yes'
    return alive ? { ok: false, message: `«${name}» не закрылся: процесс защищён или перезапускается.` } : { ok: true, message: `«${name}» закрыт.` }
  } catch (e) {
    if (/Cannot find a process|не удается найти процесс|not found/i.test(String(e))) return { ok: true, message: 'Процесс уже закрыт.' }
    const h = humanizeError(e, 'завершения процесса')
    return { ok: false, message: h.text }
  }
}

/* ----------------------------- Каталог программ ----------------------------- */

export const APP_CATALOG: WingetPackage[] = [
  { id: 'Valve.Steam', name: 'Steam', category: 'Игры', description: 'Игровой клиент Valve' },
  { id: 'Discord.Discord', name: 'Discord', category: 'Связь', description: 'Голосовой и текстовый чат' },
  { id: 'OBSProject.OBSStudio', name: 'OBS Studio', category: 'Медиа', description: 'Запись видео и стриминг' },
  { id: '7zip.7zip', name: '7-Zip', category: 'Утилиты', description: 'Архиватор с высокой степенью сжатия' },
  { id: 'Telegram.TelegramDesktop', name: 'Telegram', category: 'Связь', description: 'Мессенджер' },
  { id: 'Guru3D.Afterburner', name: 'MSI Afterburner', category: 'Разгон', description: 'Мониторинг FPS и температуры, настройка GPU' },
  { id: 'Notepad++.Notepad++', name: 'Notepad++', category: 'Утилиты', description: 'Лёгкий редактор текста и кода' },
  { id: 'VideoLAN.VLC', name: 'VLC', category: 'Медиа', description: 'Плеер со встроенными кодеками' },
  { id: 'Microsoft.VisualStudioCode', name: 'Visual Studio Code', category: 'Разработка', description: 'Редактор кода' }
]

const WINGET_ALREADY = new Set([0x8a150061, 0x8a15002b]) // уже установлено / нечего обновлять

const exitCode = (err: unknown): number => {
  const c = (err as { code?: unknown }).code
  return typeof c === 'number' ? c >>> 0 : -1
}

/** Стоит ли пакет на компьютере: `winget list` возвращает 0 только если нашёл установленный пакет. */
async function wingetInstalled(id: string): Promise<boolean> {
  try {
    await execFileAsync('winget.exe', ['list', '--id', id, '--exact', '--accept-source-agreements'], { windowsHide: true, timeout: 60_000 })
    return true
  } catch {
    return false
  }
}

/** Ставит пакет и перечитывает результат. Бросает ENOENT, если winget нет. */
async function winget(id: string): Promise<'installed' | 'already'> {
  if (await wingetInstalled(id)) return 'already'
  try {
    await execFileAsync(
      'winget.exe',
      ['install', '--id', id, '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements'],
      { windowsHide: true, timeout: 600_000 }
    )
  } catch (err) {
    if (WINGET_ALREADY.has(exitCode(err))) return 'already'
    throw err
  }
  if (!(await wingetInstalled(id))) throw new Error('winget сообщил об успехе, но пакет не найден среди установленных')
  return 'installed'
}

export async function installCatalogPackage(packageId: string): Promise<ToolActionResult> {
  // Идентификатор приходит из интерфейса: ставим только то, что есть в каталоге.
  const pkg = APP_CATALOG.find((p) => p.id === packageId)
  if (!pkg) return { ok: false, message: 'Этой программы нет в каталоге.' }
  try {
    const res = await winget(pkg.id)
    return { ok: true, message: res === 'already' ? `${pkg.name} уже установлен.` : `${pkg.name} установлен.` }
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      message: /ENOENT/.test(text)
        ? 'На этом компьютере нет winget (установщика приложений Microsoft). Установите «Установщик приложений» из Microsoft Store.'
        : /timed out|ETIMEDOUT|killed/i.test(text)
          ? `Установка ${pkg.name} заняла слишком много времени. Проверьте интернет и повторите.`
          : `Не удалось установить ${pkg.name}. Проверьте подключение к интернету и повторите.`
    }
  }
}

/* ----------------------------- Игровая готовность ----------------------------- */

export async function checkGameReadyStatus(): Promise<{ vcInstalled: boolean; directXOk: boolean }> {
  try {
    return await runPsJson<{ vcInstalled: boolean; directXOk: boolean }>(
      `
$vc = Cc-GetReg 'HKLM' 'SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\X64' 'Installed'
$sys = Join-Path $env:SystemRoot 'System32'
$dx = (Test-Path (Join-Path $sys 'd3dx9_43.dll')) -and (Test-Path (Join-Path $sys 'd3dcompiler_43.dll')) -and (Test-Path (Join-Path $sys 'xinput1_3.dll'))
@{ vcInstalled = ($vc -eq 1); directXOk = [bool]$dx } | ConvertTo-Json -Compress
`,
      10_000
    )
  } catch {
    return { vcInstalled: false, directXOk: false }
  }
}

export async function installGameReadyLibraries(): Promise<ToolActionResult> {
  const status = await checkGameReadyStatus()
  const done: string[] = []
  try {
    if (!status.vcInstalled) {
      await winget('Microsoft.VCRedist.2015+.x64')
      done.push('Visual C++ 2015–2022 x64')
    }
    if (!status.directXOk) {
      await winget('Microsoft.DirectX')
      done.push('DirectX (June 2010)')
    }
    return {
      ok: true,
      message: done.length ? `Установлено: ${done.join(', ')}.` : 'Всё нужное уже установлено.'
    }
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      message: /ENOENT/.test(text)
        ? 'На этом компьютере нет winget. Установите «Установщик приложений» из Microsoft Store.'
        : `Не удалось завершить установку${done.length ? ` (уже установлено: ${done.join(', ')})` : ''}.`
    }
  }
}

/* ------------------------------- Игровой профиль ------------------------------- */

export async function activateGameProfile(): Promise<ToolActionResult> {
  const power = await setUltimatePowerPlan()
  const bcd = await setBcdTimers(true)
  if (power.ok && bcd.ok) {
    return { ok: true, message: 'Включена схема «Максимальная производительность» и точные таймеры ядра. Таймеры заработают после перезагрузки.' }
  }
  const errors = [power.error, bcd.error].filter(Boolean).join(' ')
  return { ok: false, message: errors || 'Не удалось включить игровой профиль.' }
}

/* ----------------------------------- Steam ----------------------------------- */

const STEAM_ARGS: Record<SteamFlag, string> = { 'no-browser': '-no-browser', silent: '-silent', 'no-friends': '-nofriendsui' }

async function findSteamExe(): Promise<string> {
  const fromReg = (await runPs(`$v = Cc-GetReg 'HKCU' 'Software\\Valve\\Steam' 'SteamExe'; if ($v) { [string]$v }`, 8_000).catch(() => '')).trim()
  const candidates = [fromReg, 'C:\\Program Files (x86)\\Steam\\steam.exe', 'C:\\Program Files\\Steam\\steam.exe'].filter(Boolean)
  return candidates.map((p) => p.replace(/\//g, '\\')).find((p) => existsSync(p)) ?? ''
}

/** Установлен ли Steam, запущен ли сейчас и сколько памяти занимают его процессы. */
export async function getSteamStatus(): Promise<SteamStatus> {
  const path = await findSteamExe()
  let running = false
  let ramMb = 0
  try {
    const out = (
      await runPs(
        `$p = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -in @('steam','steamwebhelper','steamservice') }); if ($p.Count) { '{0}|{1}' -f $p.Count, [math]::Round((($p | Measure-Object WorkingSet64 -Sum).Sum) / 1MB) }`,
        8_000
      )
    ).trim()
    const m = out.match(/^(\d+)\|(\d+)/)
    if (m) {
      running = Number(m[1]) > 0
      ramMb = Number(m[2])
    }
  } catch {
    // состояние неизвестно: считаем, что Steam не запущен
  }
  return { installed: Boolean(path), path, running, ramMb }
}

export async function launchSteamLite(flags: SteamFlag[] = ['no-browser']): Promise<ToolActionResult> {
  try {
    const steamPath = await findSteamExe()
    if (!steamPath) return { ok: false, message: 'Клиент Steam не найден на этом компьютере.' }
    // Параметры только из белого списка: произвольные строки в командную строку не попадают.
    const args = [...new Set(flags)].filter((f): f is SteamFlag => f in STEAM_ARGS).map((f) => STEAM_ARGS[f])
    spawn(steamPath, args, { detached: true, stdio: 'ignore' }).unref()
    return { ok: true, message: args.length ? `Steam запущен с параметрами: ${args.join(' ')}.` : 'Steam запущен.' }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Не удалось запустить Steam.' }
  }
}

/* ------------------------------ Быстрый доступ к настройкам ------------------------------ */

const PANELS: Record<WindowsPanelId, { args: string[]; name: string }> = {
  devmgmt: { args: ['devmgmt.msc'], name: 'Диспетчер устройств' },
  network: { args: ['ncpa.cpl'], name: 'Сетевые подключения' },
  power: { args: ['powercfg.cpl'], name: 'Электропитание' },
  system: { args: ['sysdm.cpl'], name: 'Свойства системы' },
  services: { args: ['services.msc'], name: 'Службы' },
  tasks: { args: ['taskschd.msc'], name: 'Планировщик заданий' },
  apps: { args: ['appwiz.cpl'], name: 'Программы и компоненты' },
  disks: { args: ['diskmgmt.msc'], name: 'Управление дисками' }
}

export async function openWindowsPanel(id: WindowsPanelId): Promise<ToolActionResult> {
  const panel = PANELS[id]
  if (!panel) return { ok: false, message: 'Неизвестный раздел.' }
  try {
    // Только файлы из белого списка, запуск через оболочку Windows.
    spawn('cmd.exe', ['/c', 'start', '', ...panel.args], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
    return { ok: true, message: `Открыто: ${panel.name}.` }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Не удалось открыть раздел.' }
  }
}

/* ------------------------------------ Режим Бога ------------------------------------ */

export async function openGodMode(): Promise<ToolActionResult> {
  try {
    const folder = join(homedir(), 'Desktop', 'GodMode.{ED7BA470-8E54-465E-825C-99712043E01C}')
    if (!existsSync(folder)) mkdirSync(folder, { recursive: true })
    spawn('explorer.exe', ['shell:::{ED7BA470-8E54-465E-825C-99712043E01C}'], { detached: true, stdio: 'ignore' }).unref()
    return { ok: true, message: 'Папка «GodMode» создана на рабочем столе и открыта.' }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Не удалось открыть режим Бога.' }
  }
}
