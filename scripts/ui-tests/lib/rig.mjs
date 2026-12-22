/**
 * Тестовый стенд на настоящем Electron. Боевой Cult Cleaner не запускается: берётся копия electron.exe из node_modules,
 * а приложение подключается junction'ами к папкам проекта (out, node_modules, resources). Окно уводится за край экрана
 * и не крадёт фокус; записывающие IPC-каналы отвечают отказом (см. rig-main.js).
 */
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const ROOT = resolve(HERE, '..', '..', '..')

/** Готовит папку стенда (один раз; дальше переиспользуется). */
export function ensureRigDir() {
  const dir = process.env.CC_RIG_DIR || join(tmpdir(), 'cc-electron-rig')
  const exe = join(dir, 'electron.exe')
  if (!existsSync(exe)) {
    const dist = join(ROOT, 'node_modules', 'electron', 'dist')
    if (!existsSync(join(dist, 'electron.exe'))) throw new Error('Нет node_modules/electron/dist: выполните npm install')
    mkdirSync(dir, { recursive: true })
    // robocopy возвращает коды 0-7 при успехе
    const r = spawnSync('robocopy.exe', [dist, dir, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { stdio: 'ignore' })
    if ((r.status ?? 99) >= 8) throw new Error('robocopy не смог скопировать Electron')
  }
  const app = join(dir, 'resources', 'app')
  mkdirSync(app, { recursive: true })
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'cult-cleaner', productName: 'Cult Cleaner', version: pkg.version, main: 'rig-main.js' }))
  copyFileSync(join(HERE, 'rig-main.js'), join(app, 'rig-main.js'))
  for (const name of ['out', 'node_modules', 'resources']) {
    const link = join(app, name)
    if (existsSync(link)) continue
    // Junction'ы только через PowerShell: cmd mklink из Git Bash раскрывает переменные неверно.
    execFileSync('powershell.exe', ['-NoProfile', '-Command', `New-Item -ItemType Junction -Path '${link}' -Target '${join(ROOT, name)}' | Out-Null`], { stdio: 'ignore' })
  }
  return dir
}

/** Запускает стенд и подключается к окну по CDP. */
export async function startRig({ port = 9444, env = {}, ctrl = true, firstRun = false } = {}) {
  const dir = ensureRigDir()
  const userData = mkdtempSync(join(tmpdir(), 'cc-rig-'))
  const logFile = join(userData, 'rig.log')
  writeFileSync(logFile, '')
  const keepRendering = ['--disable-features=CalculateNativeWinOcclusion', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling']
  const proc = spawn(join(dir, 'electron.exe'), [`--remote-debugging-port=${port}`, '--remote-allow-origins=*', `--user-data-dir=${userData}`, ...keepRendering], {
    stdio: 'ignore',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, CC_SERVER_URL: 'http://127.0.0.1:8787', CC_RIG_LOG: logFile, CC_RIG_VISIBLE: '0', CC_RIG_CTRL: ctrl ? '1' : '0', ...env }
  })
  let page
  for (let i = 0; i < 200 && !page; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url))
    } catch {
      /* ещё не поднялся */
    }
    if (!page) await new Promise((r) => setTimeout(r, 100))
  }
  if (!page) {
    try { proc.kill() } catch { /* уже закрыт */ }
    throw new Error('Electron не поднялся; лог:\n' + readFileSync(logFile, 'utf8'))
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let id = 0
  const pending = new Map()
  const events = []
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result)
    } else if (msg.method) events.push(msg)
  }
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })) })
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Page.enable')
  // Предупреждение первого запуска закрывает экран: в стенде оно по умолчанию уже принято (firstRun: true покажет его).
  if (!firstRun) {
    await send('Page.addScriptToEvaluateOnNewDocument', { source: "try { localStorage.setItem('cc.firstRunAck', '1') } catch {}" })
    await send('Page.reload')
  }

  return {
    pid: proc.pid,
    send,
    logFile,
    events,
    log: () => readFileSync(logFile, 'utf8'),
    viewport: (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }),
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
      return r.result.value
    },
    async shot(path) {
      const r = await send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(path, Buffer.from(r.data, 'base64'))
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    async stop() {
      try { ws.close() } catch { /* закрыт */ }
      try { execFileSync('taskkill.exe', ['/F', '/T', '/PID', String(proc.pid)], { stdio: 'ignore' }) } catch { /* уже завершён */ }
      await new Promise((r) => setTimeout(r, 600))
      try { rmSync(userData, { recursive: true, force: true }) } catch { /* временная папка */ }
    }
  }
}
