import { contextBridge, ipcRenderer, webFrame } from 'electron'
import type {
  CleanResult,
  CrashInfo,
  DeleteCrashResult,
  DeleteDuplicatesResult,
  DeleteLeftoversResult,
  DriveInfo,
  DuplicateDone,
  DuplicateError,
  DuplicateProgress,
  GpuTick,
  InstalledApp,
  JunkCategory,
  JunkCleanComplete,
  JunkCleanProgress,
  JunkCleanRequest,
  JunkDryComplete,
  JunkDryProgress,
  JunkError,
  LeftoverResult,
  PerfData,
  PurgeStandbyResult,
  RestorePointResult,
  ScanComplete,
  ScanError,
  ScanProgress,
  SpecsInfo,
  StartResult,
  StartupEntry,
  StartupToggleResult,
  TrashResult
} from '@shared/types'

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => {
    callback(payload)
  }
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const electronAPI = {
  minimize: (): void => ipcRenderer.send('window:minimize'),
  toggleMaximize: (): void => ipcRenderer.send('window:toggle-maximize'),
  close: (): void => ipcRenderer.send('window:close'),
  closeNow: (): void => ipcRenderer.send('window:close-now'),
  onCloseRequest: (callback: () => void): (() => void) => subscribe<void>('app:close-request', callback),
  bootComplete: (): void => ipcRenderer.send('app:boot-complete'),
  isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:is-maximized'),
  onMaximizedChange: (callback: (maximized: boolean) => void): (() => void) =>
    subscribe('window:maximized', callback),

  scanStart: (root: string): Promise<StartResult> => ipcRenderer.invoke('scan:start', root),
  scanCancel: (): Promise<boolean> => ipcRenderer.invoke('scan:cancel'),
  onScanProgress: (callback: (progress: ScanProgress) => void): (() => void) =>
    subscribe('scan:progress', callback),
  onScanComplete: (callback: (complete: ScanComplete) => void): (() => void) =>
    subscribe('scan:complete', callback),
  onScanError: (callback: (error: ScanError) => void): (() => void) =>
    subscribe('scan:error', callback),

  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:pick-folder'),
  saveTextFile: (name: string, text: string): Promise<boolean> => ipcRenderer.invoke('dialog:save-text', name, text),
  listDrives: (): Promise<DriveInfo[]> => ipcRenderer.invoke('sys:list-drives'),
  trashPath: (path: string, permanent?: boolean): Promise<TrashResult> =>
    ipcRenderer.invoke('shell:trash', path, permanent),
  showInFolder: (path: string): Promise<boolean> => ipcRenderer.invoke('shell:show-in-folder', path),

  junkCategories: (): Promise<JunkCategory[]> => ipcRenderer.invoke('junk:categories'),
  junkAnalyze: (): Promise<CleanResult> => ipcRenderer.invoke('junk:analyze'),
  junkCancel: (): Promise<boolean> => ipcRenderer.invoke('junk:cancel'),
  junkClean: (request: JunkCleanRequest): Promise<CleanResult> =>
    ipcRenderer.invoke('junk:clean', request),
  onJunkDryProgress: (callback: (progress: JunkDryProgress) => void): (() => void) =>
    subscribe('junk:dry-progress', callback),
  onJunkDryComplete: (callback: (complete: JunkDryComplete) => void): (() => void) =>
    subscribe('junk:dry-complete', callback),
  onJunkDryError: (callback: (error: JunkError) => void): (() => void) =>
    subscribe('junk:dry-error', callback),
  onJunkCleanProgress: (callback: (progress: JunkCleanProgress) => void): (() => void) =>
    subscribe('junk:clean-progress', callback),
  onJunkCleanComplete: (callback: (complete: JunkCleanComplete) => void): (() => void) =>
    subscribe('junk:clean-complete', callback),
  onJunkCleanError: (callback: (error: JunkError) => void): (() => void) =>
    subscribe('junk:clean-error', callback),

  listApps: (): Promise<InstalledApp[]> => ipcRenderer.invoke('apps:list'),
  getAppIcon: (displayIcon: string): Promise<string | null> =>
    ipcRenderer.invoke('sys:app-icon', displayIcon),
  uninstallApp: (app: InstalledApp): Promise<StartResult> =>
    ipcRenderer.invoke('apps:uninstall', app),
  onLeftoverResult: (callback: (result: LeftoverResult) => void): (() => void) =>
    subscribe('apps:leftover-result', callback),

  listStartup: (): Promise<StartupEntry[]> => ipcRenderer.invoke('startup:list'),
  setStartupEnabled: (id: string, enabled: boolean): Promise<StartupToggleResult> =>
    ipcRenderer.invoke('startup:set-enabled', id, enabled),
  deleteStartup: (id: string): Promise<StartupToggleResult> =>
    ipcRenderer.invoke('startup:delete', id),
  startPerf: (intervalMs?: number): Promise<PerfData | null> =>
    ipcRenderer.invoke('perf:start', intervalMs),
  stopPerf: (): Promise<boolean> => ipcRenderer.invoke('perf:stop'),
  onPerfTick: (callback: (data: PerfData) => void): (() => void) =>
    subscribe('perf:tick', callback),
  trimMemory: (): Promise<PurgeStandbyResult> => ipcRenderer.invoke('perf:trim-memory'),
  startGpuPoll: (intervalMs?: number): Promise<StartResult> =>
    ipcRenderer.invoke('gpu:start', intervalMs),
  stopGpuPoll: (): Promise<boolean> => ipcRenderer.invoke('gpu:stop'),
  onGpuTick: (callback: (tick: GpuTick) => void): (() => void) =>
    subscribe('gpu:tick', callback),
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('shell:open-external', url),
  /** Масштаб всего окна (как зум в браузере): 0.9–1.4. */
  setUiZoom: (factor: number): void => {
    if (Number.isFinite(factor)) webFrame.setZoomFactor(Math.min(1.5, Math.max(0.8, factor)))
  },

  // v2.0 — hardware specs, tweaks, duplicates, crash radar.
  getSystemSpecs: (): Promise<SpecsInfo> => ipcRenderer.invoke('sys:specs'),
  startDuplicateScan: (root: string): Promise<StartResult> =>
    ipcRenderer.invoke('dup:start', root),
  cancelDuplicateScan: (): Promise<boolean> => ipcRenderer.invoke('dup:cancel'),
  onDuplicateProgress: (callback: (progress: DuplicateProgress) => void): (() => void) =>
    subscribe('dup:progress', callback),
  onDuplicateDone: (callback: (done: DuplicateDone) => void): (() => void) =>
    subscribe('dup:done', callback),
  onDuplicateError: (callback: (error: DuplicateError) => void): (() => void) =>
    subscribe('dup:error', callback),
  deleteDuplicateFiles: (paths: string[]): Promise<DeleteDuplicatesResult> =>
    ipcRenderer.invoke('dup:delete', paths),
  getCrashInfo: (): Promise<CrashInfo> => ipcRenderer.invoke('crashes:info'),
  deleteCrashDumps: (): Promise<DeleteCrashResult> => ipcRenderer.invoke('crashes:delete'),
  getAutorun: (): Promise<boolean> => ipcRenderer.invoke('settings:get-autorun'),
  setAutorun: (enabled: boolean): Promise<StartupToggleResult> =>
    ipcRenderer.invoke('settings:set-autorun', enabled),
  clearAppCache: (): Promise<CleanResult> => ipcRenderer.invoke('settings:clear-cache'),
  deleteLeftovers: (paths: string[], permanent?: boolean): Promise<DeleteLeftoversResult> =>
    ipcRenderer.invoke('apps:delete-leftovers', paths, permanent),

  createRestorePoint: (description: string): Promise<RestorePointResult> =>
    ipcRenderer.invoke('sys:create-restore-point', description),
  purgeStandbyList: (): Promise<PurgeStandbyResult> => ipcRenderer.invoke('perf:purge-standby-list'),

  // Оптимизация: твики и продвинутые параметры
  getTuningOverview: (force?: boolean): Promise<import('@shared/types').TuningOverview> =>
    ipcRenderer.invoke('tuning:overview', force),
  setTweaks: (
    items: { id: string; enabled: boolean }[]
  ): Promise<import('@shared/types').TweakResult[]> => ipcRenderer.invoke('tuning:set-tweaks', items),
  revertAllTweaks: (): Promise<import('@shared/types').TweakResult[]> =>
    ipcRenderer.invoke('tuning:revert-all'),
  setQuantumPreset: (preset: import('@shared/types').QuantumPresetId): Promise<StartupToggleResult> =>
    ipcRenderer.invoke('tuning:set-quantum', preset),
  setMsiDeviceState: (
    regPath: string,
    msiEnabled: boolean,
    priority: import('@shared/types').MsiDevice['priority']
  ): Promise<StartupToggleResult> => ipcRenderer.invoke('tuning:set-msi', regPath, msiEnabled, priority),
  setInputQueueSize: (size: number): Promise<StartupToggleResult> =>
    ipcRenderer.invoke('tuning:set-input-queue', size),
  setNagleDisabled: (disabled: boolean): Promise<StartupToggleResult> =>
    ipcRenderer.invoke('tuning:set-nagle', disabled),
  setUltimatePowerPlan: (): Promise<StartupToggleResult> => ipcRenderer.invoke('tuning:set-ultimate-power'),
  setBcdTimers: (optimize: boolean): Promise<StartupToggleResult> =>
    ipcRenderer.invoke('tuning:set-bcd-timers', optimize),
  setGameHighPriority: (exeName: string, high: boolean): Promise<StartupToggleResult> =>
    ipcRenderer.invoke('tuning:set-game-priority', exeName, high),
  buildSurveyPlan: (
    answers: import('@shared/types').SurveyAnswers
  ): Promise<import('@shared/types').PendingOptimizationItem[]> =>
    ipcRenderer.invoke('tuning:survey-plan', answers),
  applyOptimizationBatch: (
    items: import('@shared/types').PendingOptimizationItem[]
  ): Promise<import('@shared/types').BatchResult> => ipcRenderer.invoke('tuning:apply-batch', items),
  listFixes: (): Promise<import('@shared/types').FixInfo[]> => ipcRenderer.invoke('fixes:list'),
  checkFixes: (): Promise<import('@shared/types').FixChecks> => ipcRenderer.invoke('fixes:check'),
  runFix: (fixId: string): Promise<import('@shared/types').FixResult> =>
    ipcRenderer.invoke('fixes:run', fixId),
  relaunchAsAdmin: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('sys:relaunch-admin'),
  // Лицензия и состояние программы
  getAdminState: (): Promise<import('@shared/types').AdminState> =>
    ipcRenderer.invoke('admin:get-state'),
  activateLicenseKey: (
    key: string
  ): Promise<import('@shared/types').ActivateKeyResult> =>
    ipcRenderer.invoke('admin:activate-key', key),
  onAdminStateChanged: (
    callback: (state: import('@shared/types').AdminState) => void
  ): (() => void) => subscribe('admin:state-changed', callback),
  deactivateLicense: (): Promise<import('@shared/types').ActivateKeyResult> =>
    ipcRenderer.invoke('license:deactivate'),
  setShareUsage: (enabled: boolean): Promise<import('@shared/types').AdminState> =>
    ipcRenderer.invoke('settings:set-share-usage', enabled),
  uninstallSelf: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('app:uninstall'),
  setAutoUpdate: (enabled: boolean): Promise<import('@shared/types').AdminState> =>
    ipcRenderer.invoke('settings:set-auto-update', enabled),

  // Обновления программы
  getUpdateState: (): Promise<import('@shared/types').UpdateState> =>
    ipcRenderer.invoke('update:get-state'),
  checkForUpdates: (): Promise<import('@shared/types').UpdateCheckResult> =>
    ipcRenderer.invoke('update:check'),
  downloadUpdate: (): Promise<import('@shared/types').UpdateState> =>
    ipcRenderer.invoke('update:download'),
  installUpdate: (): Promise<boolean> => ipcRenderer.invoke('update:install'),
  cancelUpdate: (): Promise<import('@shared/types').UpdateState> => ipcRenderer.invoke('update:cancel'),
  onUpdateState: (
    callback: (state: import('@shared/types').UpdateState) => void
  ): (() => void) => subscribe('update:state', callback),
  onUpdateStatus: (
    callback: (status: import('@shared/types').UpdateCheckStatus) => void
  ): (() => void) => subscribe('update:status', callback),

  chatWithAi: (
    messages: import('@shared/types').ChatMessage[],
    tier?: import('@shared/types').AiTier,
    web?: boolean,
    geminiModel?: string
  ): Promise<import('@shared/types').AiChatResponse> =>
    ipcRenderer.invoke('ai:chat', messages, tier, web, geminiModel),
  getAiUsage: (): Promise<import('@shared/types').AiUsage | null> => ipcRenderer.invoke('ai:usage'),
  setAiApiKey: (
    key: string
  ): Promise<import('@shared/types').AdminState> =>
    ipcRenderer.invoke('ai:set-key', key),
  getGeminiModels: (): Promise<{ models: string[]; live: boolean; error?: string }> => ipcRenderer.invoke('ai:gemini-models'),
  getAiProxy: (): Promise<{ enabled: boolean; label: string }> => ipcRenderer.invoke('ai:proxy-get'),
  setAiProxy: (url: string): Promise<{ error: string | null; info: { enabled: boolean; label: string } }> => ipcRenderer.invoke('ai:proxy-set', url),
  checkAiProxy: (url?: string): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('ai:proxy-check', url),

  // Инструменты
  getTimerResolution: (): Promise<import('@shared/types').TimerResolutionInfo> =>
    ipcRenderer.invoke('tools:timer-resolution'),
  getTimerHolders: (): Promise<import('@shared/types').TimerHoldersResult> =>
    ipcRenderer.invoke('tools:timer-holders'),
  runInternetPingTest: (): Promise<import('@shared/types').PingReport> =>
    ipcRenderer.invoke('tools:ping-test'),
  getBottleneckAnalysis: (): Promise<import('@shared/types').BottleneckInfo> =>
    ipcRenderer.invoke('tools:bottleneck'),
  getTopProcesses: (): Promise<import('@shared/types').ProcessItem[]> =>
    ipcRenderer.invoke('tools:processes'),
  setProcessPriority: (
    pid: number,
    priority: 'High' | 'AboveNormal' | 'Normal' | 'BelowNormal' | 'Idle'
  ): Promise<import('@shared/types').ToolActionResult> =>
    ipcRenderer.invoke('tools:set-priority', pid, priority),
  setDns: (host: string): Promise<import('@shared/types').ToolActionResult> => ipcRenderer.invoke('tools:set-dns', host),
  resetDns: (): Promise<import('@shared/types').ToolActionResult> => ipcRenderer.invoke('tools:reset-dns'),
  getDnsStatus: (): Promise<{ hasBackup: boolean }> => ipcRenderer.invoke('tools:dns-status'),
  endProcess: (pid: number): Promise<import('@shared/types').ToolActionResult> =>
    ipcRenderer.invoke('tools:end-process', pid),
  getAppCatalog: (): Promise<import('@shared/types').WingetPackage[]> =>
    ipcRenderer.invoke('tools:app-catalog'),
  installCatalogApp: (packageId: string): Promise<import('@shared/types').ToolActionResult> =>
    ipcRenderer.invoke('tools:app-install', packageId),
  checkGameReadyStatus: (): Promise<{ vcInstalled: boolean; directXOk: boolean }> =>
    ipcRenderer.invoke('tools:gameready-check'),
  installGameReadyLibraries: (): Promise<import('@shared/types').ToolActionResult> =>
    ipcRenderer.invoke('tools:gameready-install'),
  activateGameProfile: (): Promise<import('@shared/types').ToolActionResult> =>
    ipcRenderer.invoke('tools:game-profile'),
  launchSteamLite: (flags?: import('@shared/types').SteamFlag[]): Promise<import('@shared/types').ToolActionResult> =>
    ipcRenderer.invoke('tools:steam-lite', flags),
  getSteamStatus: (): Promise<import('@shared/types').SteamStatus> => ipcRenderer.invoke('tools:steam-status'),
  openWindowsPanel: (id: import('@shared/types').WindowsPanelId): Promise<import('@shared/types').ToolActionResult> =>
    ipcRenderer.invoke('tools:open-panel', id),
  openGodMode: (): Promise<import('@shared/types').ToolActionResult> =>
    ipcRenderer.invoke('tools:godmode')
}
contextBridge.exposeInMainWorld('electronAPI', electronAPI)

export type ElectronAPI = typeof electronAPI
