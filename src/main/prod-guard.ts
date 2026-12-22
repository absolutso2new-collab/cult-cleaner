import { app, type BrowserWindow } from 'electron'

/**
 * Electron production hardening. В dev-сборке (app.isPackaged === false) ничего не делает —
 * там нужны и DevTools, и возможность подключиться дебаггером.
 */

const DEBUG_FLAGS = ['--inspect', '--inspect-brk', '--remote-debugging-port', '--remote-debugging-pipe']

/** Вызывается один раз на старте, до создания окон. */
export function enforceProductionLockdown(): void {
  if (!app.isPackaged) return

  // ELECTRON_RUN_AS_NODE превращает процесс в обычный node.exe с доступом к Node API без песочницы Electron.
  if (process.env['ELECTRON_RUN_AS_NODE']) {
    app.exit(1)
    return
  }
  if (process.argv.some((a) => DEBUG_FLAGS.some((f) => a === f || a.startsWith(`${f}=`)))) {
    app.exit(1)
  }
}

/** true, если переход ведёт за пределы того же источника, что уже загружен в окне (внешний ресурс). */
function isExternalNavigation(win: BrowserWindow, url: string): boolean {
  try {
    const target = new URL(url)
    const loaded = new URL(win.webContents.getURL() || url)
    return target.origin !== loaded.origin
  } catch {
    return true
  }
}

/**
 * Отключает DevTools и их горячие клавиши в packaged-сборке, и всегда запрещает окну навигацию
 * на сторонний адрес (открытие новых окон уже обрабатывает отдельный setWindowOpenHandler).
 */
export function lockdownWindow(win: BrowserWindow): void {
  win.webContents.on('will-navigate', (event, url) => {
    if (isExternalNavigation(win, url)) event.preventDefault()
  })

  if (!app.isPackaged) return

  win.webContents.on('devtools-opened', () => win.webContents.closeDevTools())

  win.webContents.on('before-input-event', (event, input) => {
    const isF12 = input.key === 'F12'
    const isToggleDevtools = input.control && input.shift && input.key.toLowerCase() === 'i'
    const isViewSource = input.control && input.shift && input.key.toLowerCase() === 'c'
    if (isF12 || isToggleDevtools || isViewSource) {
      event.preventDefault()
      win.webContents.closeDevTools()
    }
  })
}
