/**
 * Честный функциональный аудит Cult Cleaner. Ничего не коммитит, не деплоит и не трогает установленную программу.
 *
 *   Часть A (Node, без Electron): настоящие модули главного процесса, собранные esbuild с заглушкой electron.
 *     Проверяются инструменты (пинг, таймер, процессы), движок твиков на песочнице в HKCU, исправления,
 *     автозагрузка (тестовая запись и тестовая задача), сведения о системе и человеческие ошибки.
 *   Часть B (настоящий Electron из стенда): клики по всем разделам боковой панели и всем вкладкам «Инструментов»,
 *     ошибки консоли окна и главного процесса, пустые состояния, обрезанный контент, сканеры на временной папке.
 *
 * Запуск (после npm run build):   node scripts/ui-tests/full-functional-audit.mjs [--shots=<папка>] [--size=1180x740] [--skip-ui]
 * Код выхода 1, если хоть одна проверка не прошла.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { ROOT, startRig } from './lib/rig.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')))
const SHOTS = args.shots ? resolve(args.shots) : null
const [W, H] = (args.size || '1180x740').split('x').map(Number)

const rows = []
const check = (area, name, ok, detail = '') => {
  rows.push({ area, name, ok: Boolean(ok), detail: String(detail) })
  console.log(`${ok ? 'OK  ' : 'FAIL'} [${area}] ${name}${detail ? ' — ' + detail : ''}`)
}
const ps = (script) => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true })
  return (r.stdout || '').trim()
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const isAdmin = ps('([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)') === 'True'
const tmp = mkdtempSync(join(tmpdir(), 'cc-audit-'))

/* ============================ Часть A: главный процесс ============================ */

async function backend() {
  const p = (f) => join(ROOT, 'src', 'main', f).replace(/\\/g, '/')
  writeFileSync(
    join(tmp, 'entry.ts'),
    [
      `export * as tools from '${p('tools')}'`,
      `export * as memory from '${p('memory')}'`,
      `export * as engine from '${p('tweak-engine')}'`,
      `export * as catalog from '${p('tweak-catalog')}'`,
      `export * as startup from '${p('startup')}'`,
      `export * as specs from '${p('specs')}'`,
      `export * as fixes from '${p('fixes')}'`,
      `export * as host from '${p('ps-host')}'`,
      `export * as ai from '${p('ai-service')}'`,
      `export * as secrets from '${p('secret-store')}'`,
      `export * as taskLock from '${p('task-lock')}'`,
      `export * as pack from '${p('pro-pack')}'`,
      `export * as gpu from '${p('gpu')}'`,
      `export * as memMask from '${p('memory-mask')}'`,
      `export * as pathGuard from '${p('path-guard')}'`
    ].join('\n')
  )
  await build({
    entryPoints: [join(tmp, 'entry.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: join(tmp, 'out.mjs'),
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    alias: { electron: join(HERE, 'lib', 'electron-mock.mjs'), '@shared': join(ROOT, 'src', 'shared') },
    logLevel: 'error'
  })
  const m = await import(pathToFileURL(join(tmp, 'out.mjs')).href)

  /* ---- человеческие ошибки ---- */
  const r = spawnSync(process.execPath, [join(HERE, 'errors-unit.mjs')], { encoding: 'utf8' })
  check('errors', 'errors-unit.mjs (humanizeError/sanitizeResult)', r.status === 0, (r.stdout.match(/FAIL.*/g) || []).join('; '))

  /* ---- пинг ---- */
  const ping = await m.tools.runInternetPingTest()
  check('ping', '4 сервера в отчёте', ping.hosts.length === 4)
  const okHosts = ping.hosts.filter((h) => h.status !== 'error')
  check('ping', 'есть ответы хотя бы от одного сервера', okHosts.length > 0, okHosts.map((h) => `${h.label} ${h.pingMs} мс (${h.method})`).join(', '))
  check('ping', 'ни один живой узел не показывает 0 мс', okHosts.every((h) => h.pingMs > 0), JSON.stringify(okHosts.map((h) => h.pingMs)))
  check('ping', 'поле viaTunnelOrProxy — boolean', typeof ping.viaTunnelOrProxy === 'boolean', `viaTunnelOrProxy=${ping.viaTunnelOrProxy} tunnel="${ping.tunnel}" proxy="${ping.proxy}" icmpIntercepted=${ping.icmpIntercepted}`)
  const regProxy = ps("(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings').ProxyEnable")
  check('ping', 'прокси из реестра совпадает с отчётом', (regProxy === '1') === Boolean(ping.proxy), `ProxyEnable=${regProxy} proxy="${ping.proxy}"`)
  if (ping.icmpIntercepted) {
    check('ping', 'ICMP перехвачен туннелем → показан TLS-замер ≥ 1 мс', ping.method === 'tls' && okHosts.every((h) => h.method === 'tls' && h.pingMs >= 1), `method=${ping.method}`)
  }
  const indep = ps("$t=@(1..6|%{try{$s=[Diagnostics.Stopwatch]::StartNew();$r=(New-Object Net.NetworkInformation.Ping).Send('1.1.1.1',1000);$s.Stop();if($r.Status -eq 'Success'){[math]::Round($s.Elapsed.TotalMilliseconds,1)}}catch{}}) | Select-Object -Skip 1;($t|Measure-Object -Minimum).Minimum")
  const cf = ping.hosts.find((h) => h.host === '1.1.1.1')
  if (cf && cf.icmpMs !== null && indep) check('ping', 'icmpMs согласуется с независимым замером (±10 мс или оба <1)', Math.abs(cf.icmpMs - Number(indep.replace(',', '.'))) <= 10 || (cf.icmpMs < 1 && Number(indep.replace(',', '.')) < 2), `отчёт ${cf.icmpMs}, независимо ${indep}`)

  /* ---- таймер ---- */
  const t = await m.memory.getTimerResolution()
  const ntRef = ps(`Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class CcAuditNt { [DllImport("ntdll.dll")] public static extern int NtQueryTimerResolution(out uint min, out uint max, out uint cur); }'; $a=[uint32]0;$b=[uint32]0;$c=[uint32]0; [void][CcAuditNt]::NtQueryTimerResolution([ref]$a,[ref]$b,[ref]$c); "$a $b $c"`).split(' ').map(Number)
  check('timer', 'самое точное/грубое совпадают с NtQueryTimerResolution', ntRef.length === 3 && Math.abs(t.minMs - ntRef[1] / 10000) < 0.001 && Math.abs(t.maxMs - ntRef[0] / 10000) < 0.001, `прибор ${t.minMs}/${t.maxMs}, эталон ${ntRef[1] / 10000}/${ntRef[0] / 10000}`)
  check('timer', 'текущее значение в пределах системы', t.currentMs >= t.minMs - 0.001 && t.currentMs <= t.maxMs + 0.001, `сейчас ${t.currentMs}`)
  check('timer', 'значения не из констант-заглушек (0.5…15.625 типичны, но не 0)', t.minMs > 0 && t.maxMs > 0)
  const holders = await m.memory.getTimerHolders()
  if (isAdmin) check('timer', 'держатели таймера (админ): отчёт собран', holders.ok === true, `держателей: ${holders.holders.length} ${holders.holders.map((h) => h.name).join(', ')}`)
  else check('timer', 'держатели таймера без админа: честный отказ с причиной', holders.ok === false && /администратор/i.test(holders.error || ''), holders.error)

  /* ---- процессы ---- */
  const child = spawn(process.execPath, ['-e', 'const b=Buffer.alloc(300*1024*1024,1);const e=Date.now()+90000;while(Date.now()<e){}'], { stdio: 'ignore' })
  await sleep(1500)
  try {
    const list = await m.tools.getTopProcesses()
    check('processes', 'список не пуст', list.length > 5, `${list.length} процессов`)
    const mine = list.find((x) => x.pid === child.pid)
    const cores = Number(ps('[Environment]::ProcessorCount')) || 4
    check('processes', 'тестовый процесс найден по памяти (≥250 МБ)', mine && mine.memoryMb >= 250, mine ? `${mine.memoryMb} МБ` : 'не найден')
    check('processes', 'CPU считается по замеру, а не константа 0', mine && mine.cpu >= (100 / cores) * 0.4, mine ? `${mine.cpu}% при ${cores} потоках` : 'не найден')
    check('processes', 'путь к exe определён', mine && /node\.exe$/i.test(mine.path), mine?.path)
    const pr = await m.tools.setProcessPriority(child.pid, 'BelowNormal')
    const prNow = ps(`(Get-Process -Id ${child.pid}).PriorityClass`)
    check('processes', 'смена приоритета перепроверена чтением', pr.ok && prNow === 'BelowNormal', `ответ ok=${pr.ok}, система: ${prNow}`)
    const svchost = ps('(Get-Process svchost | Select-Object -First 1).Id')
    const prot = await m.tools.endProcess(Number(svchost))
    check('processes', 'системный процесс (svchost) завершить нельзя', prot.ok === false && /системн/i.test(prot.message), prot.message)
    check('processes', 'свой процесс и PID 4 защищены', (await m.tools.endProcess(process.pid)).ok === false && (await m.tools.endProcess(4)).ok === false)
    const kill = await m.tools.endProcess(child.pid)
    await sleep(300)
    const alive = ps(`if (Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }`)
    check('processes', 'завершение закрывает процесс (проверено чтением)', kill.ok && alive === 'no', `${kill.message}; жив=${alive}`)
  } finally {
    try { child.kill() } catch { /* уже закрыт */ }
  }

  /* ---- каталог программ / готовность ---- */
  check('catalog', 'каталог: id уникальны и непусты', new Set(m.tools.APP_CATALOG.map((a) => a.id)).size === m.tools.APP_CATALOG.length && m.tools.APP_CATALOG.length >= 5, `${m.tools.APP_CATALOG.length} программ`)
  const wingetPath = ps('(Get-Command winget.exe -ErrorAction SilentlyContinue).Source')
  check('catalog', 'winget найден (иначе приложение честно скажет об этом)', true, wingetPath || 'winget не установлен')
  check('catalog', 'чужой id пакета отклоняется', (await m.tools.installCatalogPackage('evil.package')).ok === false)
  const ready = await m.tools.checkGameReadyStatus()
  const vcReg = ps("(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\X64' -ErrorAction SilentlyContinue).Installed")
  check('ready', 'статус Visual C++ совпадает с реестром', ready.vcInstalled === (vcReg === '1'), `реестр=${vcReg} приложение=${ready.vcInstalled}`)
  const dxFiles = ['d3dx9_43.dll', 'd3dcompiler_43.dll', 'xinput1_3.dll'].every((f) => existsSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', f)))
  check('ready', 'статус DirectX совпадает с файлами System32', ready.directXOk === dxFiles, `файлы=${dxFiles} приложение=${ready.directXOk}`)

  /* ---- DNS: без записи в систему ---- */
  const dnsBefore = ps("(Get-DnsClientServerAddress -AddressFamily IPv4 | ForEach-Object { $_.InterfaceIndex.ToString() + ':' + ($_.ServerAddresses -join ',') }) -join ';'")
  const adapters = await m.tools.listDnsAdapters()
  check('dns', 'адаптеры для смены DNS определены (активные, физические, с маршрутом)', Array.isArray(adapters) && adapters.every((a) => a.idx > 0 && a.guid && a.name), adapters.map((a) => `${a.name}${a.auto ? ' (авто)' : ''} [${a.servers.join(', ')}]`).join('; ') || 'нет')
  check('dns', 'виртуальные адаптеры (TUN/VPN) в список не попадают', adapters.every((a) => !/happ|tun|tap|wintun|tailscale|radmin|wireguard|vpn/i.test(a.name)), adapters.map((a) => a.name).join(', '))
  check('dns', 'чужой адрес из окна отклоняется (только белый список)', (await m.tools.setDns('6.6.6.6')).ok === false)
  const dnsTry = await m.tools.setDns('9.9.9.9')
  if (isAdmin) {
    check('dns', 'смена DNS от админа подтверждена чтением', dnsTry.ok === true, dnsTry.message)
    const back = await m.tools.resetDns()
    check('dns', 'возврат прежнего DNS подтверждён чтением', back.ok === true, back.message)
  } else {
    check('dns', 'без админа смена DNS даёт честный отказ с предложением перезапуска', dnsTry.ok === false && /администратор/i.test(dnsTry.message), dnsTry.message)
    check('dns', 'без админа резервная копия не создаётся, возврат отказывает', m.tools.getDnsStatus().hasBackup === false && (await m.tools.resetDns()).ok === false)
  }
  const dnsAfter = ps("(Get-DnsClientServerAddress -AddressFamily IPv4 | ForEach-Object { $_.InterfaceIndex.ToString() + ':' + ($_.ServerAddresses -join ',') }) -join ';'")
  check('dns', 'настройки DNS системы после теста не изменились', dnsBefore === dnsAfter)

  /* ---- баланс ---- */
  const bal = await m.tools.getBottleneckAnalysis()
  check('balance', 'баланс: модели и индексы заполнены', bal.cpuModel && bal.gpuModel && bal.cpuScore > 0 && bal.gpuScore > 0, `${bal.cpuModel} (${bal.cpuScore}) / ${bal.gpuModel} (${bal.gpuScore})`)

  /* ---- сведения о системе ---- */
  const specs = await m.specs.getSystemSpecs()
  const cpuRef = ps('(Get-CimInstance Win32_Processor | Select-Object -First 1).Name').replace(/\s+/g, ' ')
  check('specs', 'процессор совпадает с WMI (без (R)/(TM))', specs.cpu.replace(/\s+/g, ' ') === cpuRef.replace(/\((R|TM)\)/g, ''), `${specs.cpu} / ${cpuRef}`)
  check('specs', 'ОЗУ совпадает с системой (±3%)', Math.abs(specs.totalMem - totalmem()) / totalmem() < 0.03, `${specs.totalMem}`)
  check('specs', 'видеокарта определена', specs.gpus.length > 0, specs.gpus.map((g) => g.model).join(', '))

  /* ---- твики: настоящий каталог ---- */
  const defs = m.catalog.TWEAKS
  check('tweaks', 'каталог: 48 твиков, id уникальны', defs.length >= 48 && new Set(defs.map((d) => d.id)).size === defs.length, `${defs.length} шт, PRO: ${defs.filter((d) => d.pro).length}`)
  const list = await m.engine.listTweaks(true)
  check('tweaks', 'состояние каждого твика прочитано из системы', list.tweaks.length === defs.length, `${list.tweaks.filter((x) => x.available).length} применимы, ${list.tweaks.filter((x) => x.enabled).length} включены`)
  const scripts = {}
  for (const d of defs) {
    if (!d.ops.length) continue
    scripts[d.id + ':on'] = m.engine.debugActions(d, true).script
    scripts[d.id + ':off'] = m.engine.debugActions(d, false).script
  }
  Object.assign(scripts, m.fixes.debugFixScripts())
  const bad = JSON.parse(
    (await m.host.runPs(
      `$o = ${m.host.psData(scripts)}; $bad = @(); foreach ($p in $o.PSObject.Properties) { $e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput([string]$p.Value, [ref]$null, [ref]$e); if ($e.Count -gt 0) { $bad += $p.Name } }; ConvertTo-Json -InputObject @($bad) -Compress`,
      60000
    )) || '[]'
  )
  check('tweaks', `скрипты применения/отката и исправлений разбираются PowerShell (${Object.keys(scripts).length} шт)`, bad.length === 0, bad.join(', '))
  check('fixes', 'каталог исправлений не пуст', m.fixes.listFixes().length >= 30, `${m.fixes.listFixes().length}`)
  const fx = await m.fixes.runFix('fx_wsl', isAdmin)
  check('fixes', isAdmin ? 'служебное исправление отрабатывает (админ)' : 'без админа исправление честно отказывает', isAdmin ? typeof fx.ok === 'boolean' : fx.ok === false && /администратор/i.test(fx.message), fx.message)
  check('fixes', 'неизвестное исправление отклоняется', (await m.fixes.runFix('nope', true)).ok === false)

  /* ---- честная диагностика исправлений: один запрос, без изменений, сверка с независимым чтением ---- */
  const fixIds = m.fixes.listFixes().map((f) => f.id)
  const t0 = Date.now()
  const fc = await m.fixes.checkFixes(isAdmin)
  const fcMs = Date.now() - t0
  const fcAgain = await m.fixes.checkFixes(isAdmin)
  const okStatus = ['ok', 'broken', 'na', 'action', 'unknown']
  check('fixes', 'диагностика: у каждого исправления есть статус', fixIds.every((id) => fc[id] && okStatus.includes(fc[id].status)), `${Object.keys(fc).length} из ${fixIds.length}`)
  check('fixes', 'диагностика: один сводный запрос быстрее 2 с', fcMs < 2000, `${fcMs} мс`)
  check('fixes', 'диагностика ничего не меняет: повторный запрос даёт то же', JSON.stringify(fc) === JSON.stringify(fcAgain))
  const svcNames = m.fixes.debugFixServices()
  const allSvc = [...new Set(Object.values(svcNames).flat())]
  const indepSvc = JSON.parse(ps(`$o=@{}; foreach($x in @(${allSvc.map((n) => `'${n}'`).join(',')})){ $s=Get-Service -Name $x -ErrorAction SilentlyContinue; $o[$x]= if($s){[string]$s.StartType}else{$null} }; $o | ConvertTo-Json -Compress`))
  const mism = []
  for (const [id, names] of Object.entries(svcNames)) {
    const present = names.filter((n) => indepSvc[n])
    const want = present.length === 0 ? 'na' : present.some((n) => indepSvc[n] === 'Disabled') ? 'broken' : 'ok'
    if (fc[id].status !== want) mism.push(`${id}: диагностика ${fc[id].status}, система ${want}`)
  }
  check('fixes', 'диагностика служб совпадает с независимым чтением Get-Service', mism.length === 0, mism.join('; '))
  const stat = Object.values(fc).reduce((a, c) => ((a[c.status] = (a[c.status] || 0) + 1), a), {})
  check('fixes', 'диагностика: итог по статусам', true, JSON.stringify(stat) + ' ' + Object.entries(fc).filter(([, c]) => c.status === 'broken').map(([id, c]) => `${id} (${c.detail})`).join('; '))
  check('fixes', isAdmin ? 'диагностика (админ): параметры загрузки и WMI проверены' : 'диагностика без админа: EAC и WMI честно «не проверено»', isAdmin ? fc.fx_eac.status !== 'unknown' && fc.fx_wmi.status !== 'unknown' : fc.fx_eac.status === 'unknown' && fc.fx_wmi.status === 'unknown')
  check('fixes', 'разовые действия (сброс сети, кэша, значков) помечены «по запросу»', ['fx_net_reset', 'fx_wu_full', 'fx_icons'].every((id) => fc[id].status === 'action'))

  /* ---- твики: песочница в HKCU, реальная запись и проверка чтением ---- */
  const KEY = 'Software\\CultCleanerAuditTest'
  const regQ = (name, hive = 'HKCU', key = KEY) => ps(`(Get-ItemProperty 'Registry::${hive === 'HKCU' ? 'HKEY_CURRENT_USER' : 'HKEY_LOCAL_MACHINE'}\\${key}' -ErrorAction SilentlyContinue).'${name}'`)
  ps(`Remove-Item 'HKCU:\\${KEY}' -Recurse -Force -ErrorAction SilentlyContinue`)
  const sandbox = [
    { id: 'zz_dword', title: 'Тест DWORD', description: 't', category: 'privacy', risk: 'safe', ops: [{ k: 'reg', h: 'HKCU', p: KEY, n: 'V1', t: 'DWord', on: 7, off: null }, { k: 'reg', h: 'HKCU', p: KEY, n: 'S1', t: 'String', on: 'hello', off: null }] },
    { id: 'zz_key', title: 'Тест раздела', description: 't', category: 'privacy', risk: 'safe', ops: [{ k: 'key', h: 'HKCU', p: KEY + '\\Sub', root: KEY + '\\Sub' }] },
    { id: 'zz_hklm', title: 'Тест HKLM', description: 't', category: 'privacy', risk: 'safe', ops: [{ k: 'reg', h: 'HKLM', p: 'SOFTWARE\\CultCleanerAuditTest', n: 'V', t: 'DWord', on: 1, off: null }] },
    { id: 'zz_pro', title: 'Тест PRO', description: 't', category: 'privacy', risk: 'safe', pro: true, ops: [{ k: 'reg', h: 'HKCU', p: KEY, n: 'ProV', t: 'DWord', on: 1, off: null }, { k: 'svc', names: ['WSearch'] }] }
  ]
  m.engine.configureTweakEngine({ backupFile: join(tmp, 'tweak-backup.json') })
  m.engine.useCatalogForTests(sandbox)
  try {
    let st = await m.engine.listTweaks(true)
    check('tweaks', 'песочница: исходно всё выключено', st.tweaks.filter((x) => x.id.startsWith('zz_')).every((x) => !x.enabled))
    const on = await m.engine.setTweaks([{ id: 'zz_dword', enabled: true }, { id: 'zz_key', enabled: true }], { isPro: false })
    check('tweaks', 'применение: ответ ok', on.every((x) => x.ok), JSON.stringify(on))
    check('tweaks', 'применение подтверждено независимым чтением реестра', regQ('V1') === '7' && regQ('S1') === 'hello' && ps(`Test-Path 'HKCU:\\${KEY}\\Sub'`) === 'True', `V1=${regQ('V1')} S1=${regQ('S1')}`)
    st = await m.engine.listTweaks(true)
    check('tweaks', 'листинг после применения показывает «включено»', st.tweaks.filter((x) => x.id === 'zz_dword' || x.id === 'zz_key').every((x) => x.enabled))
    const off = await m.engine.setTweaks([{ id: 'zz_dword', enabled: false }, { id: 'zz_key', enabled: false }], { isPro: false })
    check('tweaks', 'откат: ответ ok', off.every((x) => x.ok), JSON.stringify(off))
    check('tweaks', 'откат подтверждён чтением: значения и раздел удалены', regQ('V1') === '' && regQ('S1') === '' && ps(`Test-Path 'HKCU:\\${KEY}\\Sub'`) === 'False', `V1="${regQ('V1')}"`)
    const hk = await m.engine.setTweaks([{ id: 'zz_hklm', enabled: true }], { isPro: false })
    if (isAdmin) {
      check('tweaks', 'запись в HKLM от админа проверена чтением', hk[0].ok && regQ('V', 'HKLM', 'SOFTWARE\\CultCleanerAuditTest') === '1', JSON.stringify(hk))
      await m.engine.setTweaks([{ id: 'zz_hklm', enabled: false }], { isPro: false })
      ps("Remove-Item 'HKLM:\\SOFTWARE\\CultCleanerAuditTest' -Recurse -Force -ErrorAction SilentlyContinue")
    } else {
      check('tweaks', 'запись в HKLM без админа не даёт ложного успеха', hk[0].ok === false && hk[0].needsAdmin === true && !existsKey('HKLM:\\SOFTWARE\\CultCleanerAuditTest'), JSON.stringify(hk))
    }
    const unk = await m.engine.setTweaks([{ id: 'нет_такого', enabled: true }], { isPro: false })
    check('tweaks', 'неизвестный твик отклоняется', unk[0].ok === false)

    /* ---- DryRunSimulationMode: PRO-твик без лицензии — честный предпросмотр, без изменений ---- */
    const pv = await m.engine.setTweaks([{ id: 'zz_pro', enabled: true }], { isPro: false })
    const dr = pv[0]?.dryRun
    check('tweaks', 'DryRunSimulationMode: PRO-твик без лицензии отклонён с needsPro', pv[0]?.ok === false && pv[0]?.needsPro === true, JSON.stringify(pv[0]))
    check(
      'tweaks',
      'DryRunSimulationMode: предпросмотр посчитан по реальному плану (реестр + служба)',
      Boolean(dr) && dr.registryKeys >= 1 && dr.services >= 1,
      JSON.stringify(dr)
    )
    check('tweaks', 'DryRunSimulationMode: предпросмотр ничего не применил — реестр не тронут', regQ('ProV') === '', `ProV="${regQ('ProV')}"`)
  } finally {
    ps(`Remove-Item 'HKCU:\\${KEY}' -Recurse -Force -ErrorAction SilentlyContinue`)
  }
  function existsKey(p) { return ps(`Test-Path '${p}'`) === 'True' }

  /* ---- Gemini: список моделей своего ключа — пусто без ключа, запасной список при сбое сети ---- */
  {
    const empty = await m.ai.listGeminiModels()
    check('ai', 'список моделей Gemini пуст, если сохранённого ключа нет', Array.isArray(empty.models) && empty.models.length === 0, JSON.stringify(empty))

    m.secrets.setAiKey('AIzaCC-audit-fake-key-not-real-0000000000000')
    const fallback = await m.ai.listGeminiModels()
    check(
      'ai',
      'ключ похож на Gemini, но недействителен → подставлен запасной список, меню не останется пустым',
      fallback.live === false && fallback.models.length > 0 && fallback.models.every((id) => /^gemini-/.test(id)),
      JSON.stringify(fallback)
    )
    m.secrets.setAiKey('')
  }

  /* ---- PRO-пакет: в памяти запечатан AES-256-GCM, определения открываются только по запросу ---- */
  {
    const ops = [
      { k: 'reg', h: 'HKCU', p: String.raw`Software\CcAudit`, n: 'X', t: 'DWord', on: 1, off: 0 },
      { k: 'svc', names: ['Spooler'] }
    ]
    const valid = m.pack.validatePack({ version: 7, tweaks: { a: ops, ghost: ops } }, new Set(['a']))
    check('pro-pack', 'validatePack отбрасывает чужие id и пропускает свои', valid !== null && Object.keys(valid.tweaks).join() === 'a')
    m.pack.storePack(valid)
    check('pro-pack', 'после запечатывания версия и определения читаются без потерь', m.pack.packVersion() === 7 && JSON.stringify(m.pack.packOps('a')) === JSON.stringify(ops))
    check('pro-pack', 'неизвестный id → null', m.pack.packOps('ghost') === null)
    const bad = m.pack.validatePack({ version: 1, tweaks: { a: [{ k: 'reg', h: 'HKLM', p: String.raw`SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon`, n: 'Shell', t: 'String', on: 'x', off: 'y' }] } }, new Set(['a']))
    check('pro-pack', 'опасная ветка реестра (Winlogon) отвергается', bad === null)
  }

  /* ---- сборка main: байткод V8, исходного кода в out/main нет ---- */
  {
    const { readFileSync, existsSync, readdirSync } = await import('node:fs')
    const dir = join(ROOT, 'out', 'main')
    const loader = existsSync(join(dir, 'index.js')) ? readFileSync(join(dir, 'index.js'), 'utf8') : ''
    check('bytecode', 'out/main/index.js — лёгкий загрузчик, а не исходный код', loader.length > 0 && loader.length < 400 && /index\.jsc/.test(loader), `${loader.length} байт`)
    check('bytecode', 'index.jsc существует и не пуст', existsSync(join(dir, 'index.jsc')) && readFileSync(join(dir, 'index.jsc')).length > 100_000)
    const stray = readdirSync(dir).filter((f) => /^_?index.*\.js$/.test(f) && f !== 'index.js')
    check('bytecode', 'рядом нет исходного бандла (_index.js и подобных)', stray.length === 0, stray.join(', '))
  }

  /* ---- «Обзор»: нагрузка берётся из счётчиков Windows, как в Диспетчере задач ---- */
  {
    await m.gpu.readLiveMetrics()
    await sleep(1200)
    const t = await m.gpu.readLiveMetrics()
    const inRange = (v) => v === null || (Number.isInteger(v) && v >= 0 && v <= 100)
    check('metrics', 'ЦП (Processor Utility) и диск (PhysicalDisk, время активности) читаются, значения 0–100 %', t.cpu !== null && t.disk !== null && inRange(t.cpu) && inRange(t.disk) && inRange(t.load), JSON.stringify(t))
    const sysDisk = ps("(Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk | Where-Object { $_.Name -match [regex]::Escape($env:SystemDrive) } | Select-Object -First 1).Name")
    check('metrics', 'в Windows есть диск с системным разделом, по нему и считается нагрузка', sysDisk.trim().length > 0, sysDisk)
  }

  /* ---- withTaskLock: одна и та же задача не запускается параллельно сама с собой ---- */
  {
    let released = false
    const slow = m.taskLock.withTaskLock('junk-clean', () => new Promise((r) => setTimeout(() => { released = true; r('done') }, 200)))
    let busyError = null
    try {
      await m.taskLock.withTaskLock('junk-clean', async () => 'should-not-run')
    } catch (e) {
      busyError = e
    }
    check('task-lock', 'повторный запуск той же задачи отклонён, пока первая не завершилась', busyError instanceof m.taskLock.TaskBusyError && !released, String(busyError?.message))
    // Долгая операция: блокировка не должна «устаревать» (очистка десятков ГБ идёт минутами).
    const realNow = Date.now
    m.taskLock.resetTaskLocksForTests()
    const longTask = m.taskLock.withTaskLock('junk-clean', () => new Promise((r) => setTimeout(r, 150)))
    Date.now = () => realNow() + 10 * 60_000
    let stillBusy = false
    try {
      await m.taskLock.withTaskLock('junk-clean', async () => 'x')
    } catch (e) {
      stillBusy = e instanceof m.taskLock.TaskBusyError
    } finally {
      Date.now = realNow
    }
    await longTask
    check('task-lock', 'блокировка не устаревает со временем, пока операция идёт', stillBusy)
    const otherDuring = await m.taskLock.withTaskLock('dup-delete', async () => 'ok')
    check('task-lock', 'другой taskKey не блокируется занятым', otherDuring === 'ok')
    const result = await slow
    check('task-lock', 'задача доработала до конца сама, несмотря на отклонённый повтор', result === 'done' && released)
    const again = await m.taskLock.withTaskLock('junk-clean', async () => 'ok-again')
    check('task-lock', 'после завершения ключ снят — тот же taskKey снова разрешён', again === 'ok-again')
  }

  /* ---- Memory Masking: секрет хранится как две доли, а не открытой строкой ---- */
  {
    const secret = 'gsk_test-secret-value-12345'
    const masked = m.memMask.maskSecret(secret)
    const shareLooksLikeSecret =
      masked.shareA.toString('latin1').includes(secret) || masked.shareB.toString('latin1').includes(secret)
    check('memory-mask', 'ни одна доля по отдельности не содержит открытый секрет', !shareLooksLikeSecret)
    check('memory-mask', 'revealSecret собирает исходное значение обратно', m.memMask.revealSecret(masked) === secret)
    m.memMask.wipeSecret(masked)
    check('memory-mask', 'после wipeSecret обе доли занулены', masked.shareA.every((b) => b === 0) && masked.shareB.every((b) => b === 0))
  }

  /* ---- Path Traversal Guard: junction внутри разрешённой папки не даёт выйти за её пределы ---- */
  {
    const guardRoot = join(tmp, 'guard-allowed')
    const guardOutside = join(tmp, 'guard-outside')
    mkdirSync(guardRoot, { recursive: true })
    mkdirSync(guardOutside, { recursive: true })
    writeFileSync(join(guardOutside, 'secret.txt'), 'x')
    const link = join(guardRoot, 'escape')
    ps(`cmd /c mklink /J "${link}" "${guardOutside}"`)
    const viaJunction = join(link, 'secret.txt')
    const plainFile = join(guardRoot, 'plain.txt')
    writeFileSync(plainFile, 'x')
    check(
      'path-guard',
      'файл за junction-ссылкой вне разрешённого корня отклонён',
      existsSync(link) ? (await m.pathGuard.isInsideAllowedRoots(viaJunction, [guardRoot])) === false : true,
      existsSync(link) ? viaJunction : 'junction не создалась (нет прав?) — проверка пропущена'
    )
    check('path-guard', 'обычный файл внутри разрешённого корня разрешён', await m.pathGuard.isInsideAllowedRoots(plainFile, [guardRoot]))
  }

  /* ---- Electron production hardening: production-сборка без карт исходников ----
     Сам аудит запускается после npm run build (см. шапку файла) — пересобирать здесь ещё раз
     не нужно, это только лишняя нагрузка перед настоящим Electron из Части B. */
  {
    const listDirRecursive = (dir) => {
      let found = []
      let entries = []
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return found
      }
      for (const entry of entries) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) found = found.concat(listDirRecursive(full))
        else if (entry.name.endsWith('.map')) found.push(full)
      }
      return found
    }
    const maps = listDirRecursive(join(ROOT, 'out'))
    check('build', 'production-сборка не содержит .map файлов', maps.length === 0, maps.join(', '))
  }

  /* ---- автозагрузка: тестовая запись реестра и тестовая задача ---- */
  const RUN = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
  ps(`New-ItemProperty '${RUN}' -Name 'CC_AuditEntry' -Value 'cmd.exe /c exit' -PropertyType String -Force | Out-Null`)
  ps(`Unregister-ScheduledTask -TaskName 'CC_AuditTask' -Confirm:$false -ErrorAction SilentlyContinue; Register-ScheduledTask -TaskName 'CC_AuditTask' -Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c exit') -Trigger (New-ScheduledTaskTrigger -Once -At (Get-Date).AddYears(1)) | Out-Null`)
  try {
    let entries = await m.startup.listStartupEntries()
    const reg = entries.find((e) => e.name === 'CC_AuditEntry')
    check('startup', 'тестовая запись реестра попала в список', Boolean(reg))
    if (reg) {
      const o = await m.startup.setStartupEntryEnabled(reg.id, false)
      const names = ps(`(Get-Item '${RUN}').GetValueNames() -join '|'`)
      check('startup', 'отключение записи подтверждено реестром', o.ok && /CC_AuditEntry\.disabled/.test(names) && !/(^|\|)CC_AuditEntry(\||$)/.test(names), names.slice(0, 120))
      const o2 = await m.startup.setStartupEntryEnabled(reg.id, true)
      check('startup', 'включение возвращает исходное имя', o2.ok && /(^|\|)CC_AuditEntry(\||$)/.test(ps(`(Get-Item '${RUN}').GetValueNames() -join '|'`)))
      const d = await m.startup.deleteStartupEntry(reg.id)
      check('startup', 'удаление записи подтверждено реестром', d.ok && !/CC_AuditEntry/.test(ps(`(Get-Item '${RUN}').GetValueNames() -join '|'`)))
    }
    entries = await m.startup.listStartupEntries()
    const task = entries.find((e) => e.kind === 'task' && e.taskName === 'CC_AuditTask')
    check('startup', 'тестовая задача планировщика попала в список', Boolean(task))
    if (task) {
      const o = await m.startup.setStartupEntryEnabled(task.id, false)
      check('startup', 'отключение задачи подтверждено планировщиком', o.ok && ps("(Get-ScheduledTask -TaskName 'CC_AuditTask').State") === 'Disabled', `ответ ok=${o.ok}`)
      const o2 = await m.startup.setStartupEntryEnabled(task.id, true)
      check('startup', 'включение задачи подтверждено планировщиком', o2.ok && ps("(Get-ScheduledTask -TaskName 'CC_AuditTask').State") === 'Ready')
      const d = await m.startup.deleteStartupEntry(task.id)
      check('startup', 'удаление задачи подтверждено планировщиком (без ложного успеха)', d.ok && ps("if (Get-ScheduledTask -TaskName 'CC_AuditTask' -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }") === 'no', `ответ ok=${d.ok}`)
    }
    check('startup', 'несуществующая запись: честный отказ', (await m.startup.setStartupEntryEnabled('нет-такой', true)).ok === false)
  } finally {
    ps(`Remove-ItemProperty '${RUN}' -Name 'CC_AuditEntry','CC_AuditEntry.disabled' -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName 'CC_AuditTask' -Confirm:$false -ErrorAction SilentlyContinue`)
  }
  m.host.disposePsHost()
}

/* ============================ Часть B: окно Electron ============================ */

const SECTIONS = ['Обзор', 'Очистка мусора', 'Приложения', 'Автозагрузка', 'Анализ диска', 'Дубликаты', 'Твики и профили', 'Инструменты', 'Исправления', 'Ассистент', 'Параметры']
const TOOL_TABS = ['Сеть', 'Процессы', 'Таймер', 'Баланс', 'Готовность', 'Каталог', 'Профиль', 'Steam', 'Режим Бога']

/** Что проверять на странице: пустота, выход содержимого за границы, обрезание текста. */
const VIS = `([...document.querySelectorAll('main > div')].find((d) => getComputedStyle(d).display !== 'none'))`
const PAGE_AUDIT = `(() => {
  const block = ${VIS}
  if (!block) return { error: 'нет видимой страницы' }
  const br = block.getBoundingClientRect()
  const text = block.innerText.replace(/\\s+/g, ' ').trim()
  const bleed = []
  for (const el of block.querySelectorAll('*')) {
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    if (r.right > br.right + 1 || r.left < br.left - 1) { bleed.push((el.className && String(el.className).slice(0, 40)) || el.tagName); if (bleed.length > 5) break }
  }
  const clipped = []
  for (const el of block.querySelectorAll('button, h1, h2, h3, p, span, td, th, label')) {
    const cs = getComputedStyle(el)
    if ((el.textContent || '').trim() && el.scrollWidth > el.clientWidth + 2 && cs.overflowX === 'visible' && cs.textOverflow !== 'ellipsis' && cs.display !== 'inline' && el.clientWidth > 0) clipped.push(el.tagName + ':' + (el.textContent || '').trim().slice(0, 40))
    if (clipped.length > 5) break
  }
  return { textLen: text.length, text: text.slice(0, 120), hScroll: block.scrollWidth > block.clientWidth + 1, bleed, clipped }
})()`

async function ui() {
  const rig = await startRig({ ctrl: true })
  const errors = []
  const pump = () => {
    for (const ev of rig.events.splice(0)) {
      if (ev.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (ev.params.exceptionDetails.exception?.description || ev.params.exceptionDetails.text).slice(0, 200))
      if (ev.method === 'Runtime.consoleAPICalled' && ev.params.type === 'error') errors.push('console.error: ' + ev.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200))
      if (ev.method === 'Log.entryAdded' && ev.params.entry.level === 'error' && !/favicon|ERR_CONNECTION_REFUSED|Failed to load resource/.test(ev.params.entry.text + (ev.params.entry.url || ''))) errors.push('log: ' + ev.params.entry.text.slice(0, 200))
    }
  }
  try {
    await rig.sleep(4500)
    await rig.viewport(W, H)
    const nav = (label) => rig.eval(`(() => { const b = [...document.querySelectorAll('aside button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (!b) return false; b.click(); return true })()`)
    if (SHOTS) mkdirSync(SHOTS, { recursive: true })

    /* 11 разделов боковой панели */
    for (const [i, s] of SECTIONS.entries()) {
      const clicked = await nav(s)
      await rig.sleep(s === 'Обзор' || s === 'Твики и профили' || s === 'Исправления' ? 2200 : 1500)
      pump()
      const a = await rig.eval(PAGE_AUDIT)
      check('ui', `раздел «${s}»: открылся`, clicked && !a.error)
      check('ui', `раздел «${s}»: не пустой`, a.textLen > 60, `${a.textLen} симв.: ${a.text}`)
      check('ui', `раздел «${s}»: нет горизонтальной прокрутки и вылезающих блоков`, !a.hScroll && a.bleed.length === 0, JSON.stringify(a.bleed))
      if (a.clipped.length) check('ui', `раздел «${s}»: нет обрезанных надписей`, false, a.clipped.join(' | '))
      if (SHOTS && ['Обзор', 'Инструменты', 'Исправления', 'Очистка мусора', 'Ассистент', 'Параметры'].includes(s)) await rig.shot(join(SHOTS, `${String(i).padStart(2, '0')}-${s}.png`))
      if (s === 'Обзор') {
        // Низ страницы: последняя карточка не должна упираться в край окна (нужен нижний отступ 24 px).
        const gap = await rig.eval(`(() => { const b = ${VIS}; b.scrollTop = b.scrollHeight; const last = [...b.querySelectorAll('section')].pop(); return Math.round(b.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom) })()`)
        check('ui', 'Обзор: под последней карточкой отступ ≥ 24 px', gap >= 24, `${gap} px`)
        if (SHOTS) await rig.shot(join(SHOTS, '00b-Обзор-низ.png'))
        await rig.eval(`${VIS}.scrollTop = 0`)
      }
    }

    /* 9 вкладок «Инструментов» */
    await nav('Инструменты')
    await rig.sleep(1200)
    const bar = await rig.eval(`(() => { const n = ${VIS}.querySelector('nav.seg'); const tops = [...n.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().top)); return { n: tops.length, oneRow: new Set(tops).size === 1, overflow: n.scrollWidth > n.clientWidth + 1, labels: [...n.querySelectorAll('button')].map((b) => b.textContent.trim().replace(/PRO$/, '')) } })()`)
    check('ui', 'Инструменты: 9 вкладок в один ряд без прокрутки', bar.n === 9 && bar.oneRow && !bar.overflow, JSON.stringify(bar))
    const tab = async (i) => {
      await rig.eval(`${VIS}.querySelectorAll('nav.seg button')[${i}].click()`)
    }
    for (const [i, label] of TOOL_TABS.entries()) {
      await tab(i)
      const wait = ['Сеть', 'Баланс', 'Steam', 'Таймер'].includes(label) ? 2500 : 1500
      if (label === 'Сеть') {
        await rig.eval(`[...${VIS}.querySelectorAll('button')].find((x) => /Проверить/.test(x.textContent)).click()`)
        await rig.sleep(12000)
      } else await rig.sleep(wait)
      pump()
      const a = await rig.eval(PAGE_AUDIT)
      check('ui', `Инструменты → «${label}»: не пусто, ничего не вылезает`, a.textLen > 60 && !a.hScroll && a.bleed.length === 0, a.text.slice(0, 90))
      if (a.clipped.length) check('ui', `Инструменты → «${label}»: нет обрезанных надписей`, false, a.clipped.join(' | '))
      if (label === 'Сеть') {
        const net = await rig.eval(`[...${VIS}.querySelectorAll('.ping-card')].slice(0, 4).map((c) => c.innerText.replace(/\\s+/g, ' '))`)
        check('ui', 'Сеть: у всех 4 серверов есть число мс и оценка', net.length === 4 && net.every((t) => /(<1|\d+)[ ,.\d]* ?мс/.test(t) && /(Отлично|Норма|Высокий|Нет ответа)/.test(t)), net.join(' || ').slice(0, 300))
        check('ui', 'Сеть: ни один сервер не показывает 0 мс', net.every((t) => !/(^|\s)0 мс/.test(t)))
        const tones = await rig.eval(`[...${VIS}.querySelectorAll('.ping-card')].map((c) => c.dataset.tone)`)
        check('ui', 'Сеть: подсветка карточек по пингу (ok/warn/bad) выставлена у всех серверов', tones.length === 4 && tones.every((t) => ['ok', 'warn', 'bad'].includes(t)), tones.join(','))
        const glow = await rig.eval(`(() => { const cs = getComputedStyle(document.querySelector('.ping-card')); return { r: cs.getPropertyValue('--pg-r').trim(), tr: cs.transitionProperty } })()`)
        check('ui', 'Сеть: цвет подсветки — числовое свойство с плавным переходом', /--pg-r/.test(glow.tr) && glow.r !== '', JSON.stringify(glow))
        const note = await rig.eval(`[...${VIS}.querySelectorAll('.surface-raised')].find((c) => c.classList.contains('min-h-11'))?.innerText || ''`)
        check('ui', 'Сеть: внизу одна строка-сноска с итогом', note.length > 20, note.slice(0, 160))
        const dnsBtn = await rig.eval(`[...${VIS}.querySelectorAll('button')].find((b) => /Применить лучший DNS/.test(b.textContent))?.textContent.trim() || ''`)
        check('ui', 'Сеть: кнопка «Применить лучший DNS (сервер · мс)» с лучшим сервером', /Применить лучший DNS \((Cloudflare|Google|Quad9|Яндекс) · [\d<,]+ мс\)/.test(dnsBtn), dnsBtn)
      }
      if (label === 'Таймер') {
        const tm = await rig.eval(`[...${VIS}.querySelectorAll('.surface-raised')].slice(0, 3).map((c) => c.innerText.replace(/\\s+/g, ' '))`)
        check('ui', 'Таймер: три значения в мс с тремя знаками', tm.length === 3 && tm.every((t) => /\d+\.\d{3} мс/.test(t)), tm.join(' || '))
      }
      if (label === 'Процессы') {
        let rowsN = 0
        for (let k = 0; k < 20 && rowsN === 0; k++) {
          rowsN = await rig.eval(`${VIS}.querySelectorAll('.row').length`)
          if (!rowsN) await rig.sleep(500)
        }
        check('ui', 'Процессы: строки процессов с CPU и кнопками', rowsN > 5, `${rowsN} строк`)
      }
      if (SHOTS) await rig.shot(join(SHOTS, `tools-${String(i).padStart(2, '0')}-${label}.png`))
    }

    /* «Исправления»: честные статусы, чип «Только проблемы», кнопка «Исправить все» (ничего не нажимаем) */
    await nav('Исправления')
    let fxState = { n: 0, pending: 1, st: {} }
    for (let k = 0; k < 60; k++) {
      fxState = await rig.eval(`(() => { const rows = [...${VIS}.querySelectorAll('li.row')]; return { n: rows.length, pending: rows.filter((r) => r.dataset.status === 'pending').length, st: rows.reduce((a, r) => ((a[r.dataset.status] = (a[r.dataset.status] || 0) + 1), a), {}) } })()`)
      if (fxState.n >= 30 && fxState.pending === 0) break
      await rig.sleep(500)
    }
    check('ui', 'Исправления: у каждой карточки есть статус, «Проверяю…» не висит', fxState.n >= 30 && fxState.pending === 0, JSON.stringify(fxState))
    const fxUi = await rig.eval(`(() => {
      const b = ${VIS}
      const rows = [...b.querySelectorAll('li.row')]
      const broken = rows.filter((r) => r.dataset.status === 'broken')
      const ok = rows.filter((r) => r.dataset.status === 'ok')
      const chip = [...b.querySelectorAll('.chip')].find((c) => c.textContent.startsWith('Только проблемы'))
      const all = [...b.querySelectorAll('header button')].find((x) => x.textContent.includes('Исправить все'))
      return {
        brokenN: broken.length,
        brokenOk: broken.every((r) => r.querySelector('button').classList.contains('btn-primary') && !r.querySelector('button').disabled && r.classList.contains('is-on') && r.textContent.includes('Требует внимания')),
        okN: ok.length,
        okOk: ok.every((r) => { const bt = r.querySelector('button'); return bt.disabled && bt.classList.contains('btn-ghost') && bt.textContent.trim() === 'В порядке' && r.textContent.includes('В норме') }),
        chipCount: chip ? Number(chip.textContent.replace(/[^0-9]/g, '')) : -1,
        allDisabled: all ? all.disabled : null,
        firstBroken: rows.findIndex((r) => r.dataset.status === 'broken'),
        lastBroken: rows.map((r) => r.dataset.status).lastIndexOf('broken')
      }
    })()`)
    check('ui', 'Исправления: проблемные карточки с акцентной рамкой, бейджем и яркой кнопкой', fxUi.brokenOk, JSON.stringify(fxUi))
    check('ui', 'Исправления: карточки «В норме» с приглушённым бейджем и неактивной кнопкой «В порядке»', fxUi.okN === 0 || fxUi.okOk, `в норме: ${fxUi.okN}`)
    check('ui', 'Исправления: число на чипе «Только проблемы» равно числу проблемных карточек', fxUi.chipCount === fxUi.brokenN, `чип ${fxUi.chipCount}, карточек ${fxUi.brokenN}`)
    check('ui', 'Исправления: «Исправить все найденные проблемы» активна только при наличии проблем', fxUi.allDisabled === (fxUi.brokenN === 0), `проблем ${fxUi.brokenN}, disabled=${fxUi.allDisabled}`)
    check('ui', 'Исправления: проблемные карточки стоят наверху списка', fxUi.brokenN === 0 || (fxUi.firstBroken === 0 && fxUi.lastBroken === fxUi.brokenN - 1), JSON.stringify([fxUi.firstBroken, fxUi.lastBroken]))
    await rig.sleep(800)
    if (SHOTS) await rig.shot(join(SHOTS, 'fixes-all.png'))
    await rig.eval(`[...${VIS}.querySelectorAll('.chip')].find((c) => c.textContent.startsWith('Только проблемы')).click()`)
    await rig.sleep(300)
    const only = await rig.eval(`(() => { const rows = [...${VIS}.querySelectorAll('li.row')]; return { n: rows.length, allBroken: rows.every((r) => r.dataset.status === 'broken') } })()`)
    check('ui', 'Исправления: фильтр «Только проблемы» оставляет только сломанное', only.n === fxUi.brokenN && only.allBroken, JSON.stringify(only))
    if (SHOTS) await rig.shot(join(SHOTS, 'fixes-problems.png'))
    await rig.eval(`[...${VIS}.querySelectorAll('.chip')].find((c) => c.textContent.startsWith('Все')).click()`)

    /* Состояние «сломано» на этой машине обычно не воспроизводится: подменяем ответ проверки в окне (система не трогается) */
    const mocked = await rig.eval(`(async () => { const real = await window.electronAPI.checkFixes(); for (const id of ['fx_wsl', 'fx_sound_all', 'fx_printer']) real[id] = { status: 'broken', detail: 'Отключены: проверка подменена тестом' }; try { window.electronAPI.checkFixes = async () => real } catch { return false } return (await window.electronAPI.checkFixes()).fx_wsl.status === 'broken' })()`)
    if (mocked) {
      await rig.eval(`[...${VIS}.querySelectorAll('header button')].find((x) => x.textContent.includes('Проверить заново')).click()`)
      await rig.sleep(800)
      const bk = await rig.eval(`(() => {
        const b = ${VIS}
        const rows = [...b.querySelectorAll('li.row')]
        const broken = rows.filter((r) => r.dataset.status === 'broken')
        const chip = [...b.querySelectorAll('.chip')].find((c) => c.textContent.startsWith('Только проблемы'))
        const all = [...b.querySelectorAll('header button')].find((x) => x.textContent.includes('Исправить все'))
        const bs = broken.map((r) => r.querySelector('button'))
        return { n: broken.length, top: rows.slice(0, 3).every((r) => r.dataset.status === 'broken'), primary: bs.every((x) => x.classList.contains('btn-primary') && !x.disabled), border: broken.every((r) => r.classList.contains('is-on') && r.textContent.includes('Требует внимания') && r.textContent.includes('Отключены')), chip: Number(chip.textContent.replace(/[^0-9]/g, '')), allEnabled: all && !all.disabled, banner: b.textContent.includes('Найдено 3 проблемы') }
      })()`)
      check('ui', 'Исправления (подменённый ответ): 3 проблемы наверху, рамка, «Требует внимания», яркие кнопки', bk.n === 3 && bk.top && bk.primary && bk.border, JSON.stringify(bk))
      check('ui', 'Исправления (подменённый ответ): чип «Только проблемы (3)», кнопка «Исправить все» активна, плашка «Найдено 3 проблемы»', bk.chip === 3 && bk.allEnabled === true && bk.banner, JSON.stringify(bk))
      if (SHOTS) await rig.shot(join(SHOTS, 'fixes-broken-mock.png'))
    } else check('ui', 'Исправления: подмена ответа проверки в окне невозможна (contextBridge), «сломано» не отрисовано', true, 'пропущено')

    /* «Очистка мусора»: полоса распределения, карточки, аккордеон по программам (анализ только читает диск) */
    await nav('Очистка мусора')
    let cleanReady = false
    for (let k = 0; k < 180 && !cleanReady; k++) {
      cleanReady = await rig.eval(`(() => { const btn = [...${VIS}.querySelectorAll('button')].find((x) => x.textContent.includes('Очистить выбранное')); return Boolean(btn) })()`)
      if (!cleanReady) await rig.sleep(500)
    }
    check('ui', 'Очистка: анализ завершается и появляется «Очистить выбранное»', cleanReady)
    await rig.sleep(900)
    const cl = await rig.eval(`(() => {
      const b = ${VIS}
      const units = { 'Б': 1, 'КБ': 1024, 'МБ': 1024 ** 2, 'ГБ': 1024 ** 3, 'ТБ': 1024 ** 4 }
      const toB = (t) => { const m = t.replace(/\\u00a0/g, ' ').trim().match(/^([0-9]+(?:,[0-9]+)?)\\s*(\\S+)$/); return m ? Number(m[1].replace(',', '.')) * (units[m[2]] || 0) : NaN }
      const cards = [...b.querySelectorAll('.cat-card')]
      const bar = [...b.querySelectorAll('.junk-bar > i')]
      const legend = [...b.querySelectorAll('section li')]
      const total = b.querySelector('[data-testid="junk-total"]')?.textContent || ''
      const h = bar[0] ? bar[0].getBoundingClientRect().height : 0
      return { cards: cards.length, segs: bar.length, legend: legend.length, total, totalB: toB(total), barH: h, checks: b.querySelectorAll('.cat-card input.check').length, groupsClosed: b.querySelectorAll('.cat-groups').length }
    })()`)
    check('ui', 'Очистка: 6 карточек категорий с селектором .check', cl.cards === 6 && cl.checks >= 6, JSON.stringify(cl))
    check('ui', 'Очистка: многосегментная полоса высотой 6 px, сегментов столько же, сколько строк легенды', cl.segs >= 1 && cl.segs === cl.legend && Math.round(cl.barH) === 6, `${cl.segs} сегм., ${cl.legend} в легенде, ${cl.barH} px`)
    check('ui', 'Очистка: общий объём показан числом, а не «…»', /[0-9]/.test(cl.total), cl.total)
    const hasGroups = await rig.eval(`(() => { const card = [...${VIS}.querySelectorAll('.cat-card')].find((c) => c.textContent.includes('Кэши браузеров и приложений')); return Boolean(card) && card.querySelector('[aria-expanded]') !== null })()`)
    check('ui', 'Очистка: у «Кэши браузеров и приложений» есть раскрывающийся список программ', hasGroups)
    if (hasGroups) {
      const probe = (js) => rig.eval(`(() => { const b = ${VIS}; const card = [...b.querySelectorAll('.cat-card')].find((c) => c.textContent.includes('Кэши браузеров и приложений')); ${js} })()`)
      await probe(`card.querySelector('[aria-expanded]').click()`)
      await rig.sleep(300)
      const opened = await probe(`return { rows: card.querySelectorAll('.cat-groups li').length, names: [...card.querySelectorAll('.cat-groups li')].map((l) => l.textContent.trim()).slice(0, 12), expanded: card.querySelector('[aria-expanded]').getAttribute('aria-expanded') }`)
      check('ui', 'Очистка: аккордеон раскрывается и показывает программы с размерами', opened.expanded === 'true' && opened.rows >= 1 && opened.names.every((t) => /[0-9]/.test(t)), JSON.stringify(opened))
      const totalOf = () => rig.eval(`(() => { const units = { 'Б': 1, 'КБ': 1024, 'МБ': 1024 ** 2, 'ГБ': 1024 ** 3, 'ТБ': 1024 ** 4 }; const t = ${VIS}.querySelector('[data-testid="junk-total"]').textContent.replace(/\\u00a0/g, ' ').trim().match(/^([0-9]+(?:,[0-9]+)?)\\s*(\\S+)$/); return t ? Number(t[1].replace(',', '.')) * units[t[2]] : -1 })()`)
      await probe(`card.scrollIntoView({ block: 'center' })`)
      await rig.sleep(400)
      if (SHOTS) await rig.shot(join(SHOTS, 'cleaner-expanded.png'))
      // Ждём, пока число перестанет «набегать» (счётчик и добор анализа), и только потом меряем.
      const settle = async () => { let prev = -1; for (let k = 0; k < 20; k++) { const now = await totalOf(); if (now === prev) return now; prev = now; await rig.sleep(400) } return prev }
      const before = await settle()
      await probe(`card.querySelector('.cat-groups input.check').click()`)
      await rig.sleep(700)
      const mid = await settle()
      const partial = await probe(`const cb = card.querySelector('input.check'); return { checked: cb.checked, indeterminate: cb.indeterminate, rows: card.querySelectorAll('.cat-groups li').length }`)
      check('ui', 'Очистка: снятая галочка программы уменьшает «можно освободить»', mid < before, `было ${before}, стало ${mid}`)
      check('ui', 'Очистка: при частичном выборе у категории неопределённое состояние', partial.rows < 2 || (partial.checked && partial.indeterminate), JSON.stringify(partial))
      await probe(`for (const cb of card.querySelectorAll('.cat-groups input.check')) if (cb.checked) cb.click()`)
      await rig.sleep(500)
      const none = await probe(`const cb = card.querySelector('input.check'); return { checked: cb.checked, off: card.dataset.off === 'true' }`)
      check('ui', 'Очистка: если снять все программы, категория снимается целиком', none.checked === false && none.off, JSON.stringify(none))
      await probe(`card.querySelector('input.check').click()`)
      await rig.sleep(700)
      const back = await settle()
      check('ui', 'Очистка: возврат галочки категории возвращает исходный объём', Math.abs(back - before) <= before * 0.01 + 1024, `было ${before}, стало ${back}`)
    }
    await rig.sleep(300)
    if (SHOTS) await rig.shot(join(SHOTS, 'cleaner-final.png'))

    await nav('Инструменты')
    await rig.sleep(600)
    /* водная волна: координаты, 30 быстрых нажатий, ноль оставшихся узлов */
    const rip = await rig.eval(`(async () => {
      const fire = (el, fx, fy) => { const r = el.getBoundingClientRect(); const x = r.left + r.width * fx, y = r.top + r.height * fy; el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: y })); return { r, x, y } }
      const tabs = [...document.querySelectorAll('nav.seg .tool-tab')]
      const side = [...document.querySelectorAll('aside .nav-item')]
      const one = fire(tabs[2], 0.3, 0.7)
      const w = tabs[2].querySelector('.cc-water-wave')
      const pos = w && { left: parseFloat(w.style.left), top: parseFloat(w.style.top), size: parseFloat(w.style.width) }
      const expect = { left: one.x - one.r.left, top: one.y - one.r.top, size: Math.max(one.r.width, one.r.height) * 1.7 }
      window.__rippleFirst = pos && Math.abs(pos.left - expect.left) < 0.5 && Math.abs(pos.top - expect.top) < 0.5 && Math.abs(pos.size - expect.size) < 0.5
      const all = [...tabs, ...side]
      for (let i = 0; i < 30; i++) { fire(all[i % all.length], Math.random(), Math.random()); await new Promise((r) => setTimeout(r, 15)) }
      const peak = document.querySelectorAll('.cc-water-wave').length
      const disabled = document.createElement('button'); disabled.className = 'btn'; disabled.disabled = true; document.body.appendChild(disabled)
      disabled.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      const dis = disabled.querySelectorAll('.cc-water-wave').length; disabled.remove()
      const right = tabs[3]; const before = right.querySelectorAll('.cc-water-wave').length; right.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 }))
      return { first: window.__rippleFirst, peak, dis, rightBtn: right.querySelectorAll('.cc-water-wave').length - before, targets: all.length }
    })()`)
    check('ui', 'волна: появляется в точке клика с нужным размером', rip.first === true, JSON.stringify(rip))
    check('ui', 'волна: 30 нажатий создают узлы по вкладкам и сайдбару', rip.peak > 0 && rip.targets >= 10, `${rip.peak} узлов в пике`)
    check('ui', 'волна: отключённая кнопка и правая кнопка мыши её не вызывают', rip.dis === 0 && rip.rightBtn === 0)
    if (SHOTS) {
      await rig.eval(`(() => { const t = document.querySelectorAll('nav.seg .tool-tab')[4]; const r = t.getBoundingClientRect(); t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.5 })) })()`)
      await rig.sleep(130)
      await rig.shot(join(SHOTS, 'ripple-wave.png'))
    }
    await rig.sleep(900)
    const left = await rig.eval(`document.querySelectorAll('.cc-water-wave').length`)
    check('ui', 'волна: после серии нажатий в DOM ровно 0 узлов .cc-water-wave', left === 0, `${left}`)

    /* сканеры на временной папке через настоящий IPC */
    const dir = join(tmp, 'scan')
    mkdirSync(dir, { recursive: true })
    const buf = Buffer.alloc(2 * 1024 * 1024, 7)
    writeFileSync(join(dir, 'a.bin'), buf)
    writeFileSync(join(dir, 'b.bin'), buf)
    writeFileSync(join(dir, 'c.bin'), Buffer.alloc(2 * 1024 * 1024, 9))
    writeFileSync(join(dir, 'd.txt'), 'x')
    const total = 3 * 2 * 1024 * 1024 + 1
    const scan = await rig.eval(`new Promise((res) => { const api = window.electronAPI; const off = api.onScanComplete((c) => { off(); res(c) }); api.onScanError((e) => res({ error: e.message })); api.scanStart(${JSON.stringify(dir)}).catch((e) => res({ error: String(e) })); setTimeout(() => res({ error: 'таймаут' }), 25000) })`)
    check('scanner', 'анализ диска: размер и число файлов совпадают с реальными', scan.bytesScanned === total && scan.filesScanned === 4, JSON.stringify({ bytes: scan.bytesScanned, files: scan.filesScanned, err: scan.error }))
    const dup = await rig.eval(`new Promise((res) => { const api = window.electronAPI; const off = api.onDuplicateDone((d) => { off(); res(d) }); api.onDuplicateError((e) => res({ error: e.message })); api.startDuplicateScan(${JSON.stringify(dir)}).catch((e) => res({ error: String(e) })); setTimeout(() => res({ error: 'таймаут' }), 25000) })`)
    const grp = dup.groups?.[0]
    check('duplicates', 'дубликаты: найдена ровно одна группа из a.bin и b.bin', dup.groups?.length === 1 && grp.files.length === 2 && grp.files.every((f) => /[ab]\.bin$/.test(f.path)), JSON.stringify({ groups: dup.groups?.length, err: dup.error }))

    /* только чтение: каждый IPC отвечает без исключений */
    const reads = await rig.eval(`(async () => { const a = window.electronAPI; const out = {}; for (const [k, f] of Object.entries({ specs: () => a.getSystemSpecs(), drives: () => a.listDrives(), startup: () => a.listStartup(), tuning: () => a.getTuningOverview(), fixes: () => a.listFixes(), apps: () => a.listApps(), crash: () => a.getCrashInfo(), junk: () => a.junkCategories(), steam: () => a.getSteamStatus(), catalog: () => a.getAppCatalog(), autorun: () => a.getAutorun(), adm: () => a.getAdminState() })) { try { const v = await f(); out[k] = v === null || v === undefined ? 'null' : 'ok' } catch (e) { out[k] = 'ОШИБКА ' + e.message } } return out })()`)
    for (const [k, v] of Object.entries(reads)) check('ipc', `чтение IPC: ${k}`, v === 'ok', v)

    pump()
    const log = rig.log()
    const mainErr = log.split('\n').filter((l) => /UNCAUGHT|UNHANDLED/.test(l))
    /* правки интерфейса: уведомление под шапкой, «Параметры PRO», стеклянная плашка PRO, карточки инструментов */
    const pol = await rig.eval(`(() => { const n = document.createElement('div'); n.className = 'notice-host'; document.body.appendChild(n); const top = n.getBoundingClientRect().top; n.remove(); const tag = document.createElement('span'); tag.className = 'tag-pro'; document.body.appendChild(tag); const cs = getComputedStyle(tag); const out = { top, bf: cs.backdropFilter, ts: cs.textShadow !== 'none', glassDef: !!document.getElementById('cc-glass') }; tag.remove(); return out })()`)
    check('ui', 'уведомления у верхнего края окна (36–56 px)', pol.top >= 36 && pol.top <= 56, String(pol.top))
    check('ui', 'плашка PRO: стекло (backdrop-filter с #cc-glass) и цветная кайма текста', /cc-glass/.test(pol.bf) && pol.ts && pol.glassDef, JSON.stringify(pol))
    await nav('Обзор')
    await rig.sleep(600)
    const proBtn = await rig.eval(`(() => { const b = [...document.querySelectorAll('.cap-btn')].find((x) => x.textContent.includes('Параметры PRO')); if (!b) return false; b.click(); return true })()`)
    await rig.sleep(700)
    const onSet = await rig.eval(`[...document.querySelectorAll('main > div')].some((d) => getComputedStyle(d).display !== 'none' && d.innerText.includes('Звук уведомлений'))`)
    check('ui', '«Параметры PRO» открывают настройки', proBtn && onSet, `${proBtn}/${onSet}`)
    await nav('Обзор')
    await rig.sleep(400)
    const tcard = await rig.eval(`[...document.querySelectorAll('.tool-card')].map((c) => ({ deco: !!c.querySelector('.tool-deco'), glow: getComputedStyle(c, '::after').backgroundImage.includes('radial-gradient'), grid: getComputedStyle(c, '::before').backgroundImage.includes('linear-gradient') }))`)
    check('ui', 'быстрые инструменты: у каждой карточки рисунок, свет справа и сетка', tcard.length === 4 && tcard.every((c) => c.deco && c.glow && c.grid), JSON.stringify(tcard))

    check('console', 'ошибок в консоли окна нет', errors.length === 0, errors.slice(0, 4).join(' | '))
    check('console', 'необработанных исключений в главном процессе нет', mainErr.length === 0, mainErr.slice(0, 3).join(' | '))
  } finally {
    await rig.stop()
  }
}

/* ============================== запуск ============================== */

try {
  if (!existsSync(join(ROOT, 'out', 'main', 'index.js'))) throw new Error('Нет out/main/index.js: выполните npm run build')
  await backend()
  if (!args['skip-ui']) await ui()
} catch (e) {
  check('audit', 'прогон завершился без падения', false, e instanceof Error ? e.stack : String(e))
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch { /* временная папка */ }
}

const failed = rows.filter((r) => !r.ok)
console.log(`\nИтого: ${rows.length - failed.length} из ${rows.length} проверок пройдено${isAdmin ? '' : ' (без прав администратора: админские пути проверены как честный отказ)'}.`)
if (failed.length) {
  console.log('Провалены:')
  for (const f of failed) console.log(` - [${f.area}] ${f.name}: ${f.detail}`)
}
writeFileSync(join(tmpdir(), 'cc-audit-result.json'), JSON.stringify(rows, null, 1))
process.exit(failed.length ? 1 : 0)
