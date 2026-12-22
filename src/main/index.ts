import { app, BrowserWindow, dialog, ipcMain, Menu, screen, session, shell } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { cancelScan, startScan } from './scanner'
import { createSystemRestorePoint, isProtectedPath, listDrives } from './system'
import { cancelJunkDry, startJunkClean, startJunkDry } from './junk-controller'
import { resolveJunkCategories } from './junk-paths'
import { listInstalledApps } from './apps'
import { deleteLeftovers, getAppIconDataUrl, startUninstall } from './uninstall'
import {
  deleteStartupEntry,
  getAutorunEnabled,
  migrateAutorun,
  listStartupEntries,
  setAutorunEnabled,
  setStartupEntryEnabled
} from './startup'
import { startPerf, stopPerf } from './perf'
import { startGpuPoll, stopGpuPoll } from './gpu'
import { getSystemSpecs } from './specs'
import { completeBoot, markGpuFailure, prepareBoot } from './boot-guard'
import {
  cancelDuplicateScan,
  deleteDuplicateFiles,
  startDuplicateScan
} from './duplicates'
import { deleteCrashDumps, getCrashInfo } from './crashes'
import {
  applyOptimizationBatch,
  buildSurveyOptimizationPlan,
  getTuningOverview,
  setBcdTimers,
  setGameHighPriority,
  setInputQueueSize,
  setMsiDeviceState,
  setNagleAlgorithmDisabled,
  setQuantumPreset,
  setUltimatePowerPlan
} from './tuning'
import { configureTweakEngine, listTweaks, revertAllTweaks, setTweaks } from './tweak-engine'
import { checkFixes, listFixes, runFix } from './fixes'
import { purgeStandbyList, trimMemory, getTimerResolution, getTimerHolders } from './memory'
import { disposePsHost, warmPsHost } from './ps-host'
import {
  activateLicenseKey,
  deactivateLicense,
  getAdminState,
  incrementOptimization,
  initLicensing,
  isPro,
  licensingReady,
  setAiApiKey,
  setAutoUpdate,
  setShareUsage
} from './admin-config'
import { gate, GENERIC_FAIL } from './pro-gate'
import { TaskBusyError, withTaskLock, type AllowedTaskId } from './task-lock'
import { enforceProductionLockdown, lockdownWindow } from './prod-guard'
import { heartbeat, isServerOnline, startSync } from './server-sync'
import {
  cancelUpdate,
  downloadUpdate,
  emitUpdateStatus,
  ensureUpdater,
  getUpdateState,
  installUpdate,
  logUpdaterError,
  setUpdateEmitter,
  setUpdateStatusEmitter
} from './updater'
import { checkProxy, getProxyInfo, setProxy } from './ai-proxy'
import { askAiAssistant, getAiUsage, listGeminiModels } from './ai-service'
import {
  activateGameProfile,
  APP_CATALOG,
  checkGameReadyStatus,
  getBottleneckAnalysis,
  getTopProcesses,
  endProcess,
  getDnsStatus,
  resetDns,
  setDns,
  installCatalogPackage,
  installGameReadyLibraries,
  getSteamStatus,
  launchSteamLite,
  openWindowsPanel,
  openGodMode,
  runInternetPingTest,
  setProcessPriority,
  type ProcessPriority
} from './tools'
import type {
  AiTier,
  ChatMessage,
  InstalledApp,
  JunkCleanRequest,
  MsiDevice,
  PendingOptimizationItem,
  QuantumPresetId,
  SteamFlag,
  SurveyAnswers,
  UpdateCheckResult,
  WindowsPanelId
} from '@shared/types'
import { humanizeError, sanitizeResult } from '@shared/errors'

/**
 * Общий перехватчик ответов IPC: в окно никогда не уходит сырой вывод PowerShell или стек Node.
 * Результаты вида `{ ok:false, error }` получают короткий текст (и признак needsAdmin), а брошенные ошибки переписываются.
 */
const rawHandle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = ((channel: string, listener: (...args: never[]) => unknown) =>
  rawHandle(channel, async (...args: unknown[]) => {
    try {
      return sanitizeResult(await (listener as (...a: unknown[]) => unknown)(...args))
    } catch (error) {
      console.warn(`[ipc] ${channel}:`, error instanceof Error ? error.message : error)
      throw new Error(humanizeError(error).text)
    }
  })) as typeof ipcMain.handle

/** Размер окна по умолчанию и самый маленький допустимый размер (в пикселях интерфейса, с учётом масштаба Windows). */
const DEFAULT_SIZE = { width: 1180, height: 740 }
const MIN_SIZE = { width: 900, height: 580 }
const WINDOW_BG = '#09090c'

/** Закрытие окна: сначала даём интерфейсу проиграть анимацию, потом прячем окно. */
let allowWindowClose = false
let appQuitting = false

/** Рассылает событие всем открытым окнам. */
function broadcast(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, payload)
  }
}

const notifyAdminState = (): void => broadcast('admin:state-changed', getAdminState())

const PRO_REQUIRED = 'Эта функция доступна в PRO. Активируйте лицензию в разделе «Параметры».'

/** Проверка PRO ждёт, пока определится идентификатор устройства: он нужен для проверки подписи лицензии. */
async function pro(): Promise<boolean> {
  await licensingReady()
  return isPro()
}

/** Каждая PRO-функция сама сверяет токен (pro-gate), а не только общий флаг: см. комментарий в pro-gate.ts. */
const proGuard = async <T>(feature: string, run: () => Promise<T>): Promise<T | { ok: false; error: string }> => {
  const verdict = await gate(feature, await pro())
  if (verdict === 'ok') return run()
  return { ok: false as const, error: verdict === 'silent' ? GENERIC_FAIL : PRO_REQUIRED }
}

/**
 * Выполняет разрушительную операцию под именованной блокировкой из белого списка (task-lock.ts):
 * повторный вызов, пока первый не закончился, не запускает её второй раз, а получает обычный ответ
 * с ошибкой, как при любом другом отказе.
 */
async function lockedOrBusy<T>(taskKey: AllowedTaskId, fn: () => Promise<T>): Promise<T | { ok: false; error: string }> {
  try {
    return await withTaskLock(taskKey, fn)
  } catch (error) {
    if (error instanceof TaskBusyError) return { ok: false, error: error.message }
    throw error
  }
}

/** Перезапускает программу с правами администратора (UAC). Если пользователь отказался, остаёмся в текущем окне. */
async function relaunchElevated(): Promise<{ ok: boolean; error?: string }> {
  const exe = process.execPath
  const args = app.isPackaged ? process.argv.slice(1) : [app.getAppPath()]
  const q = (s: string): string => `'${s.replace(/'/g, "''")}'`
  const command =
    `Start-Process -FilePath ${q(exe)} ` +
    (args.length ? `-ArgumentList @(${args.map((a) => q(`"${a}"`)).join(',')}) ` : '') +
    `-Verb RunAs`
  // Новый экземпляр не запустится, пока наш держит блокировку: отпускаем её на время запроса UAC.
  app.releaseSingleInstanceLock()
  try {
    await promisify(execFile)(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command],
      { windowsHide: true, timeout: 120_000 }
    )
  } catch {
    app.requestSingleInstanceLock()
    return { ok: false, error: 'Запуск от имени администратора отменён.' }
  }
  setTimeout(terminateApp, 400)
  return { ok: true }
}

/** Запускает деинсталлятор установленной версии и закрывает программу. */
function uninstallSelf(): { ok: boolean; error?: string } {
  if (!app.isPackaged) return { ok: false, error: 'Удаление работает только в установленной версии программы.' }
  if (process.env['PORTABLE_EXECUTABLE_FILE']) {
    return { ok: false, error: 'Это переносная версия: просто удалите её файл.' }
  }
  const uninstaller = join(dirname(process.execPath), 'Uninstall Cult Cleaner.exe')
  if (!existsSync(uninstaller)) return { ok: false, error: 'Деинсталлятор не найден. Удалите программу через «Приложения» Windows.' }
  spawn(uninstaller, [], { detached: true, stdio: 'ignore' }).unref()
  setTimeout(terminateApp, 300)
  return { ok: true }
}

/** Единственное место, где программа по-настоящему завершается: гасим фоновые опросы и PowerShell, затем выходим. */
function terminateApp(): void {
  try {
    stopGpuPoll()
    stopPerf()
    disposePsHost()
  } catch {}
  app.exit(0)
}

/**
 * Размер и положение окна: по умолчанию 1180×740, но не больше рабочей области экрана, где сейчас курсор.
 * На ноутбуках с масштабом 125–150% окно прежнего размера просто не помещалось.
 */
function initialBounds(): Electron.Rectangle & { minWidth: number; minHeight: number } {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const margin = 16
  const minWidth = Math.min(MIN_SIZE.width, area.width)
  const minHeight = Math.min(MIN_SIZE.height, area.height)
  const width = Math.max(minWidth, Math.min(DEFAULT_SIZE.width, area.width - margin * 2))
  const height = Math.max(minHeight, Math.min(DEFAULT_SIZE.height, area.height - margin * 2))
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
    minWidth,
    minHeight
  }
}

function createWindow(): void {
  const win = new BrowserWindow({
    ...initialBounds(),
    show: false,
    frame: false,
    icon: join(__dirname, '../../resources/icon.png'),
    // Обычное непрозрачное окно: система сама рисует тень, скруглённые углы Windows 11 и рамку для изменения размера.
    backgroundColor: WINDOW_BG,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged
    }
  })

  lockdownWindow(win)

  // Окно показываем, когда интерфейс уже нарисован: без белой вспышки и пустого кадра.
  let revealed = false
  const revealWindow = (): void => {
    if (revealed || win.isDestroyed()) return
    revealed = true
    clearTimeout(showFallback)
    win.show()
    win.focus()
  }
  win.once('ready-to-show', revealWindow)
  // Запасной вариант: окно не должно остаться скрытым, даже если событие не придёт.
  const showFallback = setTimeout(revealWindow, 2500)

  win.on('maximize', () => win.webContents.send('window:maximized', true))
  win.on('unmaximize', () => win.webContents.send('window:maximized', false))

  // Окно исчезает сразу при закрытии; остановка Chromium и PowerShell продолжается уже без него.
  // Перед скрытием отдаём интерфейсу короткий кадр на анимацию закрытия.
  win.on('close', (event) => {
    if (allowWindowClose || appQuitting) {
      win.hide()
      return
    }
    event.preventDefault()
    if (!win.webContents.isDestroyed()) win.webContents.send('app:close-request')
    // Если renderer занят/упал, окно всё равно должно закрыться.
    setTimeout(() => {
      if (!win.isDestroyed() && !allowWindowClose) {
        allowWindowClose = true
        win.close()
      }
    }, 900)
  })

  // Если процесс отрисовки упал, перезагружаем страницу, а не оставляем пустое окно.
  win.webContents.on('render-process-gone', () => {
    stopPerf()
    stopGpuPoll()
    if (!win.isDestroyed()) win.webContents.reloadIgnoringCache()
  })

  // Внешние ссылки открываем в браузере, а не в окне программы.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url).catch(() => {})
    return { action: 'deny' }
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerWindowControls(): void {
  ipcMain.on('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })

  ipcMain.on('window:toggle-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    if (win.isMaximized()) {
      win.unmaximize()
    } else {
      win.maximize()
    }
  })

  ipcMain.on('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })

  // Интерфейс доиграл анимацию закрытия — теперь можно прятать окно.
  ipcMain.on('window:close-now', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) {
      allowWindowClose = true
      win.close()
    }
  })

  // Интерфейс запустился: этот запуск считается здоровым.
  ipcMain.on('app:boot-complete', () => completeBoot())

  ipcMain.handle('window:is-maximized', (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false
  })
}

function registerScannerIpc(): void {
  ipcMain.handle('scan:start', async (event, rootPath: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { ok: false, error: 'Нет контекста окна.' }
    const abs = resolve(rootPath)
    try {
      const targetStats = await stat(abs)
      if (!targetStats.isDirectory()) {
        return { ok: false, error: 'Выбранный путь не является папкой.' }
      }
    } catch {
      return { ok: false, error: 'Выбранный путь не существует или недоступен.' }
    }
    startScan(win, abs)
    return { ok: true }
  })

  ipcMain.handle('scan:cancel', () => {
    cancelScan()
    return true
  })

  ipcMain.handle('dialog:pick-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return null
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory']
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  // Скрипты и код из ответов ассистента: сохраняем текст туда, куда выберет пользователь.
  ipcMain.handle('dialog:save-text', async (event, name: string, text: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || typeof text !== 'string' || text.length > 2_000_000) return false
    const safe = String(name).replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || 'script.txt'
    const result = await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('downloads'), safe) })
    if (result.canceled || !result.filePath) return false
    await writeFile(result.filePath, text, 'utf8')
    return true
  })

  ipcMain.handle('sys:list-drives', () => listDrives())

  ipcMain.handle('shell:trash', async (_event, targetPath: string, permanent?: boolean) => {
    try {
      const abs = resolve(targetPath)
      if (isProtectedPath(abs)) {
        return { ok: false, error: 'Защищённый системный путь — удаление заблокировано.' }
      }
      if (permanent) {
        await rm(abs, { recursive: true, force: true })
      } else {
        await shell.trashItem(abs)
      }
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })

  ipcMain.handle('shell:show-in-folder', (_event, targetPath: string) => {
    shell.showItemInFolder(resolve(targetPath))
    return true
  })
}

function registerJunkIpc(): void {
  ipcMain.handle('junk:categories', () => resolveJunkCategories())

  ipcMain.handle('junk:analyze', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { ok: false, error: 'Нет контекста окна.' }
    startJunkDry(win)
    return { ok: true }
  })

  ipcMain.handle('junk:cancel', () => {
    cancelJunkDry()
    return true
  })

  ipcMain.handle('junk:clean', (event, request: JunkCleanRequest) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { ok: false, error: 'Нет контекста окна.' }
    return startJunkClean(win, request)
  })
}

function registerUninstallerIpc(): void {
  ipcMain.handle('apps:list', () => listInstalledApps())

  ipcMain.handle('sys:app-icon', (_event, displayIcon: string) => getAppIconDataUrl(displayIcon))

  ipcMain.handle('apps:uninstall', (event, appToUninstall: InstalledApp) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { ok: false, error: 'Нет контекста окна.' }
    return lockedOrBusy('uninstall-app', () => startUninstall(win, appToUninstall))
  })

  ipcMain.handle('apps:delete-leftovers', (_event, paths: string[], permanent?: boolean) =>
    lockedOrBusy('delete-leftovers', () => deleteLeftovers(paths, permanent))
  )
}

function registerStartupPerfIpc(): void {
  ipcMain.handle('sys:create-restore-point', (_event, desc: string) => createSystemRestorePoint(desc))

  ipcMain.handle('startup:list', () => listStartupEntries())

  ipcMain.handle('startup:set-enabled', (_event, entryId: string, enabled: boolean) =>
    setStartupEntryEnabled(entryId, enabled)
  )

  ipcMain.handle('startup:delete', (_event, entryId: string) =>
    deleteStartupEntry(entryId)
  )

  ipcMain.handle('perf:start', (event, intervalMs?: number) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return null
    return startPerf(win, intervalMs ?? 1000)
  })

  ipcMain.handle('perf:stop', () => {
    stopPerf()
    return true
  })

  // GPU load — a single persistent PowerShell process streams utilization.
  ipcMain.handle('gpu:start', (event, intervalMs?: number) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { ok: false, error: 'Нет контекста окна.' }
    startGpuPoll(win, intervalMs ?? 1500)
    return { ok: true }
  })

  ipcMain.handle('gpu:stop', () => {
    stopGpuPoll()
    return true
  })

  // Память: реальные операции через WinAPI, результат считается по счётчикам Windows.
  ipcMain.handle('perf:purge-standby-list', () => purgeStandbyList())
  ipcMain.handle('perf:trim-memory', () => trimMemory())

  // Оптимизация: твики, продвинутые параметры, исправления.
  const countDone = (n: number): void => {
    if (n > 0) incrementOptimization(n, notifyAdminState)
  }
  ipcMain.handle('tuning:overview', (_e, force?: boolean) => getTuningOverview(Boolean(force)))
  ipcMain.handle('tuning:set-tweaks', async (_e, items: { id: string; enabled: boolean }[]) => {
    const results = await setTweaks(items, { isPro: await pro() })
    countDone(results.filter((r, i) => r.ok && items[i]?.enabled).length)
    return results
  })
  ipcMain.handle('tuning:revert-all', async () =>
    lockedOrBusy('revert-all-tweaks', async () => revertAllTweaks({ isPro: await pro() }))
  )
  ipcMain.handle('tuning:set-quantum', (_e, preset: QuantumPresetId) => {
    if (preset !== 'default' && preset !== 'balanced_16') return proGuard('quantum', () => setQuantumPreset(preset))
    return setQuantumPreset(preset)
  })
  ipcMain.handle(
    'tuning:set-msi',
    (_e, regPath: string, msiEnabled: boolean, priority: MsiDevice['priority']) =>
      proGuard('msi', () => setMsiDeviceState(regPath, msiEnabled, priority))
  )
  ipcMain.handle('tuning:set-input-queue', (_e, size: number) => proGuard('inputQueue', () => setInputQueueSize(size)))
  ipcMain.handle('tuning:set-nagle', (_e, disabled: boolean) => setNagleAlgorithmDisabled(disabled))
  ipcMain.handle('tuning:set-ultimate-power', () => proGuard('ultimatePower', () => setUltimatePowerPlan()))
  ipcMain.handle('tuning:set-bcd-timers', (_e, optimize: boolean) =>
    optimize ? proGuard('bcdTimers', () => setBcdTimers(true)) : setBcdTimers(false)
  )
  ipcMain.handle('tuning:set-game-priority', (_e, exeName: string, high: boolean) =>
    proGuard('gamePriority', () => setGameHighPriority(exeName, high))
  )
  ipcMain.handle('tuning:survey-plan', (_e, answers: SurveyAnswers) => buildSurveyOptimizationPlan(answers))
  ipcMain.handle('tuning:apply-batch', async (_e, items: PendingOptimizationItem[]) => {
    const result = await applyOptimizationBatch(items, { isPro: await pro() })
    countDone(result.results.filter((r) => r.ok).length)
    return result
  })
  ipcMain.handle('fixes:list', () => listFixes())
  ipcMain.handle('fixes:check', async () => checkFixes((await listTweaks()).elevated))
  ipcMain.handle('fixes:run', async (_e, fixId: string) => runFix(fixId, (await listTweaks()).elevated))
  ipcMain.handle('sys:relaunch-admin', () => relaunchElevated())

  // Лицензия, обновления и состояние программы
  ipcMain.handle('admin:get-state', async () => {
    await licensingReady()
    return getAdminState()
  })
  ipcMain.handle('admin:activate-key', (_e, key: string) => activateLicenseKey(key, notifyAdminState))
  ipcMain.handle('settings:set-share-usage', (_e, enabled: boolean) => setShareUsage(Boolean(enabled), notifyAdminState))
  ipcMain.handle('app:uninstall', () => uninstallSelf())
  ipcMain.handle('license:deactivate', () => deactivateLicense(notifyAdminState))
  ipcMain.handle('settings:set-auto-update', (_e, enabled: boolean) => setAutoUpdate(Boolean(enabled), notifyAdminState))

  // Обновления: состояние приходит событием update:state, остальное — по запросу.
  ipcMain.handle('update:get-state', () => getUpdateState())
  ipcMain.handle('update:check', async (): Promise<UpdateCheckResult> => {
    // Проверку могли нажать раньше, чем отработал таймер инициализации: поднимаем модуль на месте.
    await ensureUpdater().catch((error) => logUpdaterError('init', error))
    await heartbeat()
    const state = getUpdateState()
    const hasUpdate = state.status === 'available' || state.status === 'downloading' || state.status === 'ready'
    // Сервер не предложил версию новее: говорим об этом окну, иначе кнопка завершается молча.
    // Ошибку скачивания не перекрываем: о ней окно уже знает из состояния.
    if (!hasUpdate && state.status !== 'error' && isServerOnline()) {
      emitUpdateStatus({ stage: 'not-available', version: app.getVersion() })
    }
    return { hasUpdate, online: isServerOnline(), version: app.getVersion(), state }
  })
  ipcMain.handle('update:download', () => downloadUpdate())
  ipcMain.handle('update:install', () => installUpdate())
  ipcMain.handle('update:cancel', () => cancelUpdate())

  // Ассистент
  ipcMain.handle('ai:chat', async (_e, messages: ChatMessage[], tier: AiTier = 'flash', web: boolean = false, geminiModel?: string) => {
    const specs = await getSystemSpecs().catch(() => null)
    const overview = await getTuningOverview().catch(() => null)
    return askAiAssistant(messages, tier, specs, overview?.score.value ?? 0, web === true, geminiModel)
  })
  ipcMain.handle('ai:usage', () => getAiUsage())

  ipcMain.handle('ai:set-key', (_e, key: string) => setAiApiKey(key, notifyAdminState))
  // Список моделей для своего ключа Gemini: пустой массив, если сохранённый ключ не Gemini.
  ipcMain.handle('ai:gemini-models', () => listGeminiModels())
  ipcMain.handle('ai:proxy-get', () => getProxyInfo())
  ipcMain.handle('ai:proxy-set', (_e, url: string) => ({ error: setProxy(typeof url === 'string' ? url : ''), info: getProxyInfo() }))
  ipcMain.handle('ai:proxy-check', (_e, url?: string) => checkProxy(typeof url === 'string' && url ? url : undefined))

  // Инструменты: все проверки и действия настоящие.
  ipcMain.handle('tools:timer-resolution', () => getTimerResolution())
  ipcMain.handle('tools:timer-holders', () => getTimerHolders())
  ipcMain.handle('tools:ping-test', () => runInternetPingTest())
  ipcMain.handle('tools:bottleneck', () => getBottleneckAnalysis())
  ipcMain.handle('tools:processes', () => getTopProcesses())
  ipcMain.handle('tools:set-priority', (_e, pid: number, priority: ProcessPriority) =>
    setProcessPriority(pid, priority)
  )
  ipcMain.handle('tools:set-dns', (_e, host: string) => setDns(String(host)))
  ipcMain.handle('tools:reset-dns', () => resetDns())
  ipcMain.handle('tools:dns-status', () => getDnsStatus())
  ipcMain.handle('tools:end-process', (_e, pid: number) => endProcess(pid))
  ipcMain.handle('tools:app-catalog', () => APP_CATALOG)
  ipcMain.handle('tools:app-install', (_e, packageId: string) => installCatalogPackage(packageId))
  ipcMain.handle('tools:gameready-check', () => checkGameReadyStatus())
  ipcMain.handle('tools:gameready-install', () => installGameReadyLibraries())
  ipcMain.handle('tools:game-profile', () => proGuard('gameProfile', () => activateGameProfile()))
  ipcMain.handle('tools:steam-lite', (_e, flags?: SteamFlag[]) => launchSteamLite(Array.isArray(flags) ? flags : undefined))
  ipcMain.handle('tools:steam-status', () => getSteamStatus())
  ipcMain.handle('tools:open-panel', (_e, id: WindowsPanelId) => openWindowsPanel(id))
  ipcMain.handle('tools:godmode', () => openGodMode())

  // Характеристики ПК, поиск дубликатов, дампы падений.
  ipcMain.handle('sys:specs', () => getSystemSpecs())

  ipcMain.handle('dup:start', (event, rootPath: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { ok: false, error: 'Нет контекста окна.' }
    return startDuplicateScan(win, rootPath)
  })

  ipcMain.handle('dup:cancel', () => {
    cancelDuplicateScan()
    return true
  })

  ipcMain.handle('dup:delete', (_event, paths: string[]) => lockedOrBusy('dup-delete', () => deleteDuplicateFiles(paths)))

  ipcMain.handle('crashes:info', () => getCrashInfo())

  ipcMain.handle('crashes:delete', () => lockedOrBusy('delete-crash-dumps', () => deleteCrashDumps()))

  ipcMain.handle('shell:open-external', (_event, url: string) => {
    // Адреса приходят и из поиска ассистента, поэтому открываем только обычные веб-ссылки.
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false
    void shell.openExternal(url).catch(() => {})
    return true
  })

  ipcMain.handle('settings:get-autorun', () => getAutorunEnabled())

  ipcMain.handle('settings:set-autorun', (_event, enabled: boolean) =>
    setAutorunEnabled(enabled)
  )

  ipcMain.handle('settings:clear-cache', async () => {
    try {
      const ses = session.defaultSession
      await ses.clearCache()
      await ses.clearCodeCaches({})
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })
}

// Самая первая проверка: блокирует запуск с debug-флагами или как обычный Node-процесс до того,
// как откроется хоть одно окно или подключится PowerShell.
enforceProductionLockdown()

const gotTheLock = app.requestSingleInstanceLock()

if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const wins = BrowserWindow.getAllWindows()
    if (wins.length > 0) {
      const win = wins[0]
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  // GPU flags + stale-cache purge + self-healing escalation (must run before ready).
  prepareBoot()

  app.on('child-process-gone', (_event, details) => {
    if (details.type !== 'GPU') return
    markGpuFailure()
    // Chromium restarts the GPU process by itself; a reload re-creates the
    // compositor surface so the transparent window cannot stay blank.
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.reloadIgnoringCache()
    }
  })

  app.whenReady().then(() => {
    // В диспетчере задач и оболочке Windows программа не должна называться «Electron».
    app.setName('Cult Cleaner')
    app.setAppUserModelId('com.cultcleaner.app')

    Menu.setApplicationMenu(null)
    // Сборка с правами администратора: старый автозапуск через ключ Run не сработает, переносим его в задачу.
    setTimeout(() => void migrateAutorun(), 8_000)
    configureTweakEngine({ backupFile: join(app.getPath('userData'), 'tweak-backup.json') })
    registerWindowControls()
    registerScannerIpc()
    registerJunkIpc()
    registerUninstallerIpc()
    registerStartupPerfIpc()

    // Окно первым: всё остальное идёт параллельно с его загрузкой и не задерживает показ.
    createWindow()
    void initLicensing() // запросы лицензии ждут его через licensingReady()
    warmPsHost() // холодный старт PowerShell проходит, пока рисуется интерфейс

    // Состояние обновлений должно доходить до окна и при ленивой инициализации по кнопке.
    setUpdateEmitter((state) => broadcast('update:state', state))
    // Разовые события проверки: по ним окно показывает «у вас последняя версия».
    setUpdateStatusEmitter((status) => broadcast('update:status', status))

    // Обновления и обмен с сервером нужны не сразу: начинаем после того, как окно на экране.
    setTimeout(async () => {
      try {
        await ensureUpdater()
      } catch (error) {
        // Обновления — не критичная часть, но реальную причину сбоя надо видеть в логе (cc-updater.log),
        // а не угадывать по сообщению в окне.
        logUpdaterError('init', error)
      }
      startSync(notifyAdminState)
    }, 2500)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('before-quit', () => {
    appQuitting = true
    try {
      stopGpuPoll()
      stopPerf()
      disposePsHost()
    } catch {}
  })

  app.on('window-all-closed', terminateApp)
}
