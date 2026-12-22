import { app, shell } from 'electron'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { AppUpdater, CancellationToken } from 'electron-updater'
import type { UpdateCheckStatus, UpdateState } from '../shared/types'
import { getDeviceId } from './device-id'
import { getState } from './local-store'
import { getServerUrl } from './server-url'

let state: UpdateState = { status: 'idle' }
let emit: (state: UpdateState) => void = () => {}
/** Куда уходят разовые события проверки (их слушает окно, чтобы показать «последняя версия»). */
let emitStatus: (status: UpdateCheckStatus) => void = () => {}
let updater: AppUpdater | null = null
/** Текущая попытка ленивой инициализации: одновременные вызовы ждут одну и ту же. */
let initPromise: Promise<void> | null = null
let offerUrl = ''
/** Что сервер подписал про установщик: скачанный файл обязан совпасть с этим хэшем. */
/** Версия, не прошедшая проверку: повторно её не скачиваем, пока сервер не выпустит другую. */
let rejected = ''
let signed: { version: string; sha512: string } | null = null
/** Отмена загрузки: токен текущего скачивания и номер попытки (отмена и новый запуск не мешают друг другу). */
let TokenCtor: (new () => CancellationToken) | null = null
let cancelToken: CancellationToken | null = null
let downloadRun = 0

/** Portable-сборка не умеет ставить обновления сама: для неё отдаём ссылку на установщик. */
const isPortable = (): boolean => Boolean(process.env['PORTABLE_EXECUTABLE_FILE'])

function set(next: UpdateState): void {
  state = next
  emit(state)
}

export const getUpdateState = (): UpdateState => state

/** Куда отправлять состояние: подключается до первой инициализации, чтобы и ленивый путь доходил до окна. */
export function setUpdateEmitter(onChange: (s: UpdateState) => void): void {
  emit = onChange
}

/** Куда отправлять разовые события проверки (окно показывает по ним тост «последняя версия»). */
export function setUpdateStatusEmitter(onStatus: (status: UpdateCheckStatus) => void): void {
  emitStatus = onStatus
}

/** Сообщить окну результат проверки, когда обновления нет: без этого кнопка «Проверить обновление» молчит. */
export function emitUpdateStatus(status: UpdateCheckStatus): void {
  emitStatus(status)
}

/**
 * Ошибку обновления пишем в файл рядом с настройками: в установленной сборке консоли нет, и без этого
 * причину сбоя (например, «не загрузился модуль») невозможно увидеть. Сбой записи не должен ломать запуск.
 */
export function logUpdaterError(stage: string, error: unknown): void {
  const details = error instanceof Error ? (error.stack ?? error.message) : String(error)
  console.error(`[Updater] ${stage}:`, error)
  appendFile(join(app.getPath('userData'), 'cc-updater.log'), `${new Date().toISOString()} [${stage}] ${details}\n`, 'utf8').catch(
    () => {}
  )
}

/** Успешная инициализация тоже видна в cc-updater.log — иначе «модуль не загрузился» не отличить от «проверок не было». */
function logUpdaterInfo(message: string): void {
  appendFile(join(app.getPath('userData'), 'cc-updater.log'), `${new Date().toISOString()} [info] ${message}\n`, 'utf8').catch(
    () => {}
  )
}

/**
 * electron-updater подключается только в установленной версии и только после запуска окна:
 * сама загрузка библиотеки занимает десятки миллисекунд, а в режиме разработки она вообще не нужна.
 */
export async function initUpdater(): Promise<void> {
  const base = getServerUrl()
  if (updater || !base || !app.isPackaged) return

  // electron-updater is CommonJS. A dynamic import() cannot run inside the
  // bytenode/VM-compiled main bundle: V8 has no importModuleDynamically
  // callback there, which produced ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING at
  // every [init] and left the updater module unloaded. createRequire resolves
  // the same package from the app root and keeps the lazy load.
  const requireFromApp = createRequire(join(app.getAppPath(), 'package.json'))
  const loaded = requireFromApp('electron-updater') as unknown as {
    autoUpdater?: AppUpdater
    CancellationToken?: new () => CancellationToken
    default?: { autoUpdater?: AppUpdater; CancellationToken?: new () => CancellationToken }
  }
  const autoUpdater = loaded.autoUpdater ?? loaded.default?.autoUpdater
  if (!autoUpdater) throw new Error('Модуль обновлений загрузился без autoUpdater.')
  TokenCtor = loaded.CancellationToken ?? loaded.default?.CancellationToken ?? null
  autoUpdater.autoDownload = false
  // Установка при выходе включается только после проверки хэша скачанного файла (verifyDownloaded).
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.disableDifferentialDownload = true
  autoUpdater.logger = null
  autoUpdater.setFeedURL({ provider: 'generic', url: `${base}/updates` })
  // Канал фиксируем: иначе у версии вида 1.0.0-beta.1 запрос уйдёт на /updates/beta.yml, которого на сервере нет.
  autoUpdater.channel = 'latest'
  // Установка канала сама включает allowDowngrade, поэтому запрет отката ставим после неё.
  autoUpdater.allowDowngrade = false
  // Сервер по этому заголовку решает, входит ли устройство в процент раскатки.
  autoUpdater.requestHeaders = { 'x-cc-hwid': await getDeviceId() }

  // После отмены запоздавшие события игнорируем: состояние уже «доступно».
  autoUpdater.on('download-progress', (p) => {
    if (state.status !== 'downloading') return
    set({ ...state, percent: Math.round(p.percent) })
  })
  autoUpdater.on('update-downloaded', (info) => {
    void verifyDownloaded(info.version, info.downloadedFile)
  })
  autoUpdater.on('error', (error) => {
    if (state.status !== 'downloading') return
    set({ ...state, status: 'error', error: error?.message ?? 'Не удалось скачать обновление.' })
  })
  // Фид ответил, что версии новее нет: без этого события кнопка «Обновить» завершалась молча.
  autoUpdater.on('update-not-available', () => {
    emitUpdateStatus({ stage: 'not-available', version: app.getVersion() })
  })
  updater = autoUpdater
  logUpdaterInfo(`autoUpdater loaded; feed ${base}/updates`)
}

/**
 * Инициализация по требованию: таймер в main мог ещё не отработать, а пользователь уже нажал «Обновить»
 * или сервер уже успел предложить версию. Все одновременные вызовы ждут одну общую попытку, ошибка
 * уходит вызывающему — он решает, что показать и что записать в лог.
 */
export function ensureUpdater(): Promise<void> {
  if (updater) return Promise.resolve()
  initPromise ??= initUpdater().finally(() => {
    initPromise = null
  })
  return initPromise
}

const toBase64 = (hash: string): string => (/^[0-9a-f]{128}$/i.test(hash) ? Buffer.from(hash, 'hex').toString('base64') : hash)

function sha512Of(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha512')
    createReadStream(file)
      .on('data', (chunk) => h.update(chunk))
      .on('end', () => resolve(h.digest('base64')))
      .on('error', reject)
  })
}

/**
 * Скачанный установщик сверяется с хэшем из подписанного ответа сервера. Не совпал, версия не та или хэша
 * нет вовсе: файл удаляется, установка при выходе отключается, пользователю показывается ошибка.
 */
async function verifyDownloaded(version: string, file: string): Promise<void> {
  let ok = false
  try {
    ok = signed !== null && signed.version === version && toBase64(signed.sha512) === (await sha512Of(file))
  } catch {
    ok = false
  }
  if (ok) {
    if (updater) updater.autoInstallOnAppQuit = true
    set({ ...state, status: 'ready', percent: 100 })
    return
  }
  if (updater) updater.autoInstallOnAppQuit = false
  rejected = version
  await rm(file, { force: true }).catch(() => {})
  set({ ...state, status: 'error', error: 'Скачанное обновление не прошло проверку подлинности и не будет установлено.' })
}

/** Сервер сообщил о новой версии (в ответе на heartbeat, уже проверенном по подписи). */
export function offerUpdate(info: { version: string; notes: string; mandatory: boolean; url?: string; sha512?: string }): void {
  if (state.status === 'downloading' || state.status === 'ready' || info.version === rejected) return
  signed = info.sha512 ? { version: info.version, sha512: info.sha512 } : null
  offerUrl = info.url ?? ''
  if (state.status === 'available' && state.version === info.version && state.mandatory === info.mandatory) return
  set({ status: 'available', version: info.version, notes: info.notes, mandatory: info.mandatory, portable: isPortable() })
  if (app.isPackaged && !isPortable() && (info.mandatory || getState().autoUpdate)) void downloadUpdate()
}

/** Сервер больше не предлагает обновление (снято с публикации или мы уже на нужной версии). */
export function clearOffer(): void {
  if (state.status === 'available' || state.status === 'error') set({ status: 'idle' })
}

export async function downloadUpdate(): Promise<UpdateState> {
  if (isPortable()) {
    if (/^https:\/\//.test(offerUrl)) void shell.openExternal(offerUrl)
    return state
  }
  if (!app.isPackaged) {
    set({ ...state, status: 'error', error: 'Обновление работает только в установленной версии программы.' })
    return state
  }
  // Модуль мог не успеть загрузиться (окно поднялось раньше таймера): инициализируем на месте,
  // а не показываем ложное «сервер не настроен».
  if (!updater) {
    try {
      await ensureUpdater()
    } catch (error) {
      logUpdaterError('init', error)
    }
  }
  if (!updater) {
    set({ ...state, status: 'error', error: 'Модуль обновлений не загрузился.' })
    return state
  }
  if (state.status === 'downloading' || state.status === 'ready') return state
  const mine = ++downloadRun
  try {
    set({ ...state, status: 'downloading', percent: 0, error: undefined })
    const result = await updater.checkForUpdates()
    if (mine !== downloadRun) return state
    if (!result?.isUpdateAvailable) {
      emitUpdateStatus({ stage: 'not-available', version: app.getVersion() })
      set({ status: 'idle' })
      return state
    }
    cancelToken = TokenCtor ? new TokenCtor() : null
    await updater.downloadUpdate(cancelToken ?? undefined)
  } catch (error) {
    // Отмена пользователем не ошибка: состояние уже вернул cancelUpdate.
    if (mine !== downloadRun) return state
    logUpdaterError('download', error)
    set({ ...state, status: 'error', error: error instanceof Error ? error.message : 'Не удалось скачать обновление.' })
  }
  return state
}

/** Остановить загрузку: обновление остаётся доступным, его можно скачать позже. Обязательное отменить нельзя. */
export function cancelUpdate(): UpdateState {
  if (state.status !== 'downloading' || state.mandatory) return state
  downloadRun++
  try {
    cancelToken?.cancel()
  } catch (error) {
    logUpdaterError('cancel', error)
  }
  cancelToken = null
  if (updater) updater.autoInstallOnAppQuit = false
  set({ status: 'available', version: state.version, notes: state.notes, mandatory: state.mandatory, portable: state.portable })
  return state
}

export function installUpdate(): boolean {
  if (state.status !== 'ready' || !updater) return false
  updater.quitAndInstall(false, true)
  return true
}
