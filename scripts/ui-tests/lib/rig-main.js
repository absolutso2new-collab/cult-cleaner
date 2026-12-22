// Точка входа тестового стенда: загружает настоящий out/main/index.js и пишет метки времени запуска.
const fs = require('node:fs')
const cp = require('node:child_process')

const LOG = process.env.CC_RIG_LOG
const T0 = Date.now() - process.uptime() * 1000 // момент создания процесса
const stamp = () => Math.round(Date.now() - T0)
const log = (m) => { if (LOG) try { fs.appendFileSync(LOG, `${String(stamp()).padStart(6)} мс  ${m}\n`) } catch {} }
log('rig: main.js начал выполняться'); process.on('uncaughtException', (e) => log('UNCAUGHT ' + (e && e.stack))); process.on('unhandledRejection', (e) => log('UNHANDLED ' + (e && e.stack)))

const { app, BrowserWindow, ipcMain } = require('electron')

// Не красть фокус и не мешать: окно показывается неактивным и уводится за край экрана.
if (process.env.CC_RIG_VISIBLE !== '1') {
  BrowserWindow.prototype.show = function () {
    try { this.setPosition(-6000, 60) } catch {}
    this.showInactive()
    log('окно показано (win.show)')
  }
  BrowserWindow.prototype.focus = function () {}
}

app.on('browser-window-created', (_e, win) => {
  log('окно создано')
  win.once('ready-to-show', () => log('событие ready-to-show'))
  win.webContents.on('dom-ready', () => log('dom-ready'))
  win.webContents.on('did-finish-load', () => log('did-finish-load'))
  win.webContents.on('console-message', (_ev, level, message) => { if (level >= 2) log('console[' + level + ']: ' + message.slice(0, 160)) })
})
app.whenReady().then(() => log('app ready'))

// Каналы, которые что-то меняют в системе или ходят наружу: в стенде отвечают отказом, чтобы случайный клик ничего не испортил.
const BLOCKED = new Set([
  'tuning:set-tweaks', 'tuning:revert-all', 'tuning:set-quantum', 'tuning:set-msi', 'tuning:set-input-queue', 'tuning:set-nagle',
  'tuning:set-ultimate-power', 'tuning:set-bcd-timers', 'tuning:set-game-priority', 'tuning:apply-batch', 'fixes:run',
  'sys:relaunch-admin', 'admin:activate-key', 'license:deactivate', 'app:uninstall', 'update:download', 'update:install', 'update:cancel',
  'settings:set-autorun', 'startup:set-enabled', 'startup:delete', 'junk:clean', 'junk:close-apps', 'apps:uninstall',
  'apps:delete-leftovers', 'shell:trash', 'dup:delete', 'crashes:delete', 'autoruns:toggle', 'autoruns:remove',
  'tools:set-priority', 'tools:end-process', 'tools:set-dns', 'tools:reset-dns', 'tools:app-install', 'tools:gameready-install', 'tools:game-profile', 'tools:steam-lite', 'tools:godmode',
  'sys:create-restore-point', 'perf:purge-standby-list', 'perf:trim-memory', 'ai:set-key', 'settings:clear-cache',
  'shell:open-external', 'shell:show-in-folder', 'dialog:pick-folder'
])

// длительность каждого IPC-вызова
const origHandle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, fn) =>
  origHandle(channel, async (...a) => {
    const t = Date.now()
    if (BLOCKED.has(channel) && process.env.CC_RIG_BLOCK !== '0') { log(`ipc ${channel}  ЗАБЛОКИРОВАН стендом`); return { ok: false, error: 'Стенд: действие заблокировано.' } }
    try { return await fn(...a) } finally { log(`ipc ${channel}  ${Date.now() - t} мс`) }
  })

// Канал управления: rig.mjs пишет команду в файл, главный процесс выполняет её и пишет ответ.
if (process.env.CC_RIG_CTRL === '1' && LOG) {
  const cmdFile = LOG + '.cmd', outFile = LOG + '.out'
  setInterval(async () => {
    let raw
    try { raw = fs.readFileSync(cmdFile, 'utf8') } catch { return }
    if (!raw) return
    try { fs.writeFileSync(cmdFile, '') } catch {}
    let id = 0
    try {
      const cmd = JSON.parse(raw)
      id = cmd.id
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
      const result = await new AsyncFunction('require', 'app', 'BrowserWindow', cmd.js)(require, app, BrowserWindow)
      fs.writeFileSync(outFile, JSON.stringify({ id, result: result === undefined ? null : result }))
    } catch (e) {
      fs.writeFileSync(outFile, JSON.stringify({ id, error: String(e && e.message || e) }))
    }
  }, 120)
}

// запуск дочерних процессов
for (const name of ['spawn', 'execFile']) {
  const orig = cp[name]
  cp[name] = function (...a) {
    const cmd = String(a[0]).split(/[\\/]/).pop()
    const arg = Array.isArray(a[1]) ? a[1].join(' ').slice(0, 70) : ''
    log(`процесс: ${cmd} ${arg}`)
    return orig.apply(this, a)
  }
  // чтобы util.promisify(execFile) по-прежнему отдавал { stdout, stderr }
  if (orig[require('node:util').promisify.custom]) cp[name][require('node:util').promisify.custom] = orig[require('node:util').promisify.custom]
}

require(process.env.CC_RIG_APP_OUT || './out/main/index.js')
log('rig: main-бандл загружен')
