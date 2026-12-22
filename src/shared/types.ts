export interface ScanEntry {
  name: string
  path: string
  size: number
  isDir: boolean
}

export interface ScanProgress {
  type: 'progress'
  filesScanned: number
  dirsScanned: number
  bytesScanned: number
  errors: number
  elapsedMs: number
  currentPath: string
  topFiles: ScanEntry[]
}

export interface ScanComplete {
  type: 'complete'
  root: string
  filesScanned: number
  dirsScanned: number
  bytesScanned: number
  errors: number
  elapsedMs: number
  topFiles: ScanEntry[]
  topDirs: ScanEntry[]
}

export interface ScanError {
  type: 'error'
  message: string
}

export type ScanMessage = ScanProgress | ScanComplete | ScanError

export interface DriveInfo {
  id: string
  label: string
  size: number
  free: number
}

export interface StartResult {
  ok: boolean
  error?: string
}

export interface TrashResult {
  ok: boolean
  error?: string
}

export type JunkCategoryId =
  | 'systemTemp'
  | 'userTemp'
  | 'windowsUpdate'
  | 'prefetch'
  | 'shaderCache'
  | 'appCaches'

/** Часть категории, которую можно отметить отдельно (например, кэш одной программы). */
export interface JunkGroup {
  id: string
  label: string
  paths: string[]
}

export interface JunkCategory {
  id: JunkCategoryId
  label: string
  description: string
  warning?: string
  paths: string[]
  /** Если задано, paths равен объединению путей всех групп. */
  groups?: JunkGroup[]
  deleteMethod: 'trash' | 'rm'
}

export type JunkGroupSizes = Record<string, { bytes: number; files: number }>

export interface JunkDryProgress {
  type: 'progress'
  categoryId: JunkCategoryId
  bytes: number
  files: number
  elapsedMs: number
  currentPath: string
  /** Размеры по группам внутри категории (накопленные). */
  groups?: JunkGroupSizes
}

export interface JunkDryCategoryResult {
  id: JunkCategoryId
  bytes: number
  files: number
  elapsedMs: number
  groups?: JunkGroupSizes
}

export interface JunkDryComplete {
  type: 'complete'
  categories: JunkDryCategoryResult[]
  elapsedMs: number
}

export interface JunkError {
  type: 'error'
  message: string
}

export type JunkDryMessage = JunkDryProgress | JunkDryComplete | JunkError

export interface JunkCleanCategoryRequest {
  id: JunkCategoryId
  paths: string[]
  totalBytes: number
}

export interface JunkCleanRequest {
  categories: JunkCleanCategoryRequest[]
  permanent?: boolean
}

export interface JunkCleanProgress {
  type: 'progress'
  categoryId: JunkCategoryId
  cleanedBytes: number
  cleanedItems: number
  skippedItems: number
  totalBytes: number
  elapsedMs: number
}

export interface JunkCleanComplete {
  type: 'complete'
  cleanedBytes: number
  cleanedItems: number
  skippedItems: number
  elapsedMs: number
}

export interface CleanResult {
  ok: boolean
  error?: string
}

export interface InstalledApp {
  key: string
  name: string
  version?: string
  publisher?: string
  installDate?: string
  sizeKb?: number
  uninstallString?: string
  displayIcon?: string
  isMsi: boolean
  installLocation?: string
}

export interface LeftoverFolder {
  path: string
  name: string
  size: number
  source: string
}

export interface LeftoverResult {
  appKey: string
  leftovers: LeftoverFolder[]
  error?: string
}

export interface DeleteLeftoversResult {
  ok: boolean
  deleted: string[]
  failed: string[]
}

export interface StartupEntry {
  id: string
  name: string
  command: string
  location: string
  kind: 'registry' | 'file' | 'service' | 'task'
  category: string
  enabled: boolean
  regKey?: string
  regName?: string
  filePath?: string
  serviceName?: string
  taskName?: string
  taskPath?: string
}

export interface StartupToggleResult {
  ok: boolean
  error?: string
  /** Не хватило прав: окно предложит перезапуск от имени администратора. */
  needsAdmin?: boolean
  /** Названия пунктов, которые не применены, потому что требуют PRO. */
  skipped?: string[]
}

export interface PerfData {
  cpu: number
  perCore: number[]
  coreSpeed: number
  totalMem: number
  freeMem: number
  uptime: number
}

/* ------------------------------------------------------------------ */
/* v2.0 — Hardware specs, tweaks, duplicates, crash radar             */
/* ------------------------------------------------------------------ */

export interface SpecsGpu {
  model: string
  kind: 'dedicated' | 'igpu' | 'unknown'
}

export interface SpecsInfo {
  cpu: string
  physicalCores: number
  logicalCores: number
  gpus: SpecsGpu[]
  totalMem: number
  ramSticks: number
  ramSpeed: number
  storage: string[]
  os: string
}

/** Живые показатели «Обзора» одним замером: видеокарта, процессор (как в Диспетчере задач) и нагрузка системного диска. null — счётчика нет. */
export interface GpuTick {
  load: number | null
  cpu: number | null
  disk: number | null
}

export type TweakCategory = 'privacy' | 'gaming' | 'performance' | 'system' | 'interface' | 'services'

/** safe — не меняет поведение системы; moderate — есть побочные эффекты; advanced — снижает безопасность или отключает возможности. */
export type TweakRisk = 'safe' | 'moderate' | 'advanced'

export type TweakId = string

/** Твик вместе с тем, что реально стоит в системе сейчас. */
export interface TweakInfo {
  id: TweakId
  title: string
  description: string
  category: TweakCategory
  risk: TweakRisk
  /** Входит в профиль «Рекомендуемый». */
  recommended: boolean
  /** Входит в профиль «Игровой». */
  gaming: boolean
  pro: boolean
  needsAdmin: boolean
  /** Вступает в силу после перезагрузки или нового входа в Windows. */
  needsRestart: boolean
  /** Что перестанет работать (для служб и рискованных твиков). */
  impact?: string
  /** Применён сейчас (определено по реестру, службам и задачам). */
  enabled: boolean
  /** false — на этой версии Windows твик не применим. */
  available: boolean
  /** Есть сохранённые прежние значения для точного отката. */
  hasBackup: boolean
}

export interface TweakResult {
  id: TweakId
  ok: boolean
  error?: string
  /** Для применения нужны права администратора. */
  needsAdmin?: boolean
  /** Нужна PRO-лицензия. */
  needsPro?: boolean
  needsRestart?: boolean
  /**
   * DryRunSimulationMode: честный безопасный предпросмотр для needsPro — что именно изменится,
   * если активировать PRO, посчитано по реальному плану действий, но ничего не применено.
   */
  dryRun?: { services: number; registryKeys: number; tasks: number }
}

export interface TweakScore {
  /** 0..100: доля применённых рекомендаций. */
  value: number
  applied: number
  total: number
}

export interface DuplicateFile {
  path: string
  name: string
  mtimeMs?: number
}

export interface DuplicateGroup {
  id: string
  size: number
  hash: string
  files: DuplicateFile[]
}

export interface DuplicateProgress {
  type: 'progress'
  scanned: number
  currentPath: string
  elapsedMs: number
}

export interface DuplicateDone {
  type: 'done'
  groups: DuplicateGroup[]
  elapsedMs: number
}

export interface DuplicateError {
  type: 'error'
  message: string
}

export type DuplicateMessage = DuplicateProgress | DuplicateDone | DuplicateError

export interface DeleteDuplicatesResult {
  ok: boolean
  deleted: string[]
  failed: string[]
}

export interface CrashInfo {
  ok: boolean
  count: number
  bytes: number
  error?: string
}

export interface DeleteCrashResult {
  ok: boolean
  deleted: number
  failed: number
  error?: string
}

export interface RestorePointResult {
  ok: boolean
  error?: string
}

export interface PurgeStandbyResult {
  ok: boolean
  freedMb?: number
  error?: string
}

/* ------------------------------------------------------------------ */
/* Оптимизация: параметры ядра, устройства, пакетное применение       */
/* ------------------------------------------------------------------ */

export type SafetyLevel = 'safe' | 'moderate' | 'extreme'

export type QuantumPresetId = 'default' | 'esports_26' | 'smooth_28' | 'balanced_16'

export interface MsiDevice {
  id: string
  name: string
  kind: 'gpu' | 'network' | 'audio' | 'controller'
  regPath: string
  msiEnabled: boolean
  priority: 'undefined' | 'low' | 'normal' | 'high'
}

export interface GamePriorityPreset {
  id: string
  title: string
  exeName: string
  highPriority: boolean
}

export interface FixInfo {
  id: string
  title: string
  category: string
  description: string
  needsAdmin: boolean
}

/**
 * Результат проверки исправления без изменений в системе:
 * ok — всё в норме, broken — нужно исправить, na — этого компонента нет в системе,
 * action — разовое действие без диагностики (сброс кэша и т. п.), unknown — проверить не удалось (нет прав).
 */
export type FixStatus = 'ok' | 'broken' | 'na' | 'action' | 'unknown'

export interface FixCheck {
  status: FixStatus
  /** Что именно не так или почему не проверено. */
  detail?: string
}

export type FixChecks = Record<string, FixCheck>

export interface FixResult {
  ok: boolean
  /** Что именно было сделано (или почему не удалось). */
  message: string
}

export interface SurveyAnswers {
  usePrinter: boolean
  useBluetooth: boolean
  useXboxStore: boolean
  useBiometrics: boolean
  useHibernation: boolean
  useWiFi: boolean
  isEsportsPlayer: boolean
}

export interface PendingOptimizationItem {
  id: string
  warningTitle: string
  reasonService: string
  actionType: 'service_group' | 'tweak' | 'quantum' | 'power' | 'bcd' | 'nagle'
  payload: string
  safety: SafetyLevel
}

/** Итог пакетного применения: что получилось, что пропущено из-за PRO и какие были ошибки. */
export interface BatchResult {
  ok: boolean
  error?: string
  results: TweakResult[]
  /** Названия пунктов, не применённых из-за отсутствия PRO. */
  skipped?: string[]
}

/** Всё, что показывают разделы «Обзор» и «Оптимизация», за один быстрый запрос. */
export interface TuningOverview {
  /** Запущено ли приложение от имени администратора. */
  elevated: boolean
  windowsBuild: number
  score: TweakScore
  /** Доля применённых твиков категории «Приватность». */
  privacyScore: number
  quantumHex: string
  powerPlanName: string
  isUltimatePower: boolean
  /** false, если bcdedit недоступен (нет прав администратора). */
  bcdKnown: boolean
  bcdPlatformTick: boolean
  bcdDynamicTickDisabled: boolean
  mouseQueueSize: number
  keyboardQueueSize: number
  nagleDisabled: boolean
  msiDevices: MsiDevice[]
  gamePriorities: GamePriorityPreset[]
  tweaks: TweakInfo[]
  /** Сколько миллисекунд заняло чтение состояния (для диагностики). */
  readMs: number
}

/* ------------------------------------------------------------------ */
/* Лицензия, обновления и состояние программы                          */
/* ------------------------------------------------------------------ */

export interface AdminNewsItem {
  date: string
  lines: string[]
}

export interface LicenseInfo {
  /** free — лицензии нет; expired/revoked — была, но закончилась или отозвана сервером. */
  status: 'free' | 'pro' | 'expired' | 'revoked'
  plan: string
  /** Окончание лицензии, секунды Unix. null — бессрочная или лицензии нет. */
  expiresAt: number | null
  /** Лицензия есть, но давно не сверялась с сервером: нужен интернет. */
  needsOnline: boolean
  /** До какого момента (секунды Unix) PRO работает без связи с сервером; null, если лицензии нет. */
  graceEndsAt: number | null
  /** Сервер временно не подтвердил лицензию; приложение повторит проверку автоматически. */
  retryPending?: boolean
}

export type UpdateStatus = 'idle' | 'available' | 'downloading' | 'ready' | 'error'

export interface UpdateState {
  status: UpdateStatus
  version?: string
  notes?: string
  /** Обязательное обновление: окно нельзя закрыть. */
  mandatory?: boolean
  /** Прогресс загрузки, 0..100. */
  percent?: number
  error?: string
  /** Portable-сборка: обновление скачивается вручную по ссылке. */
  portable?: boolean
}

/** Разовое событие проверки обновления (в отличие от UpdateState — это состояние, а не факт проверки). */
export interface UpdateCheckStatus {
  stage: 'not-available' | 'available' | 'downloading' | 'ready' | 'error'
  /** Установленная версия программы: её и показываем в «У вас последняя версия». */
  version: string
}

/** Ответ IPC «Проверить обновление»: без него кнопка молчит, когда обновлений нет. */
export interface UpdateCheckResult {
  hasUpdate: boolean
  /** Версия установленной программы. */
  version: string
  /** Сервер обновлений ответил: без этого «последняя версия» может быть ложной. */
  online: boolean
  state: UpdateState
}

export interface AdminState {
  username: string
  isPro: boolean
  license: LicenseInfo
  /** Короткий идентификатор этого компьютера для показа пользователю. */
  machineId: string
  /** Всего установок по данным сервера. */
  totalUsers: number
  /** Всего оптимизаций у всех пользователей. */
  totalOptimizations: number
  /** Маска сохранённого ключа нейросети (например «gsk_••••a1b2»); пусто, если ключа нет. Сам ключ в окно не передаётся. */
  aiKeyMask: string
  /** lost: ключ не удалось расшифровать, ввести заново; memory: на диск записать не вышло, ключ живёт до закрытия. */
  aiKeyNote: 'lost' | 'memory' | null
  aiProvider: string
  version: string
  autoUpdate: boolean
  shareUsage: boolean
  /** Удалось ли связаться с сервером при последней проверке. */
  serverOnline: boolean
  news: AdminNewsItem[]
}

export interface ActivateKeyResult {
  ok: boolean
  message: string
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** Уровни ассистента. Какие именно модели за ними стоят, знает только сервер. */
export type AiTier = 'lite' | 'flash' | 'pro'

export interface AiUsageTier {
  id: AiTier
  label: string
  /** Дневной лимит запросов для этого устройства; 0 — уровень закрыт (нужен PRO). */
  limit: number
  used: number
  locked: boolean
}

export interface AiUsage {
  pro: boolean
  tiers: AiUsageTier[]
}

/** Страница, на которую опирался ответ ассистента при поиске в интернете. */
export interface AiSource {
  title: string
  url: string
  host: string
}

export interface AiChatResponse {
  ok: boolean
  reply: string
  error?: string
  /** Чем ответили: «Flash», «Pro», «резервный сервис» или «свой ключ». */
  modelLabel?: string
  /** Источники, если ассистент искал в интернете. */
  sources?: AiSource[]
  usage?: AiUsage
}

/* ------------------------------------------------------------------ */
/* Performance Real Tools Types                                       */
/* ------------------------------------------------------------------ */

export interface PingHostResult {
  host: string
  label: string
  /** Медиана по пакетам, мс (одна цифра после запятой). */
  pingMs: number
  jitterMs: number
  lossPercent: number
  status: 'good' | 'medium' | 'bad' | 'error'
  /** Чем измерено: ICMP или время TLS-рукопожатия (когда ICMP отвечает сам туннель). */
  method: 'icmp' | 'tls'
  icmpMs: number | null
  tlsMs: number | null
}

export interface PingReport {
  hosts: PingHostResult[]
  /** Интернет идёт через виртуальный адаптер (TUN/VPN) или включён системный прокси. */
  viaTunnelOrProxy: boolean
  /** Имя адаптера по умолчанию, если он виртуальный. */
  tunnel: string
  /** Адрес системного прокси из реестра или «PAC». */
  proxy: string
  /** Чем получены итоговые цифры. */
  method: 'icmp' | 'tls'
  /** ICMP отвечал быстрее 1 мс: пакеты перехватывает локальный драйвер. */
  icmpIntercepted: boolean
}

export interface TimerResolutionInfo {
  currentMs: number
  /** Самое точное разрешение системы (минимальный шаг), мс. */
  minMs: number
  /** Самое грубое разрешение (максимальный шаг), мс. */
  maxMs: number
}

export interface TimerHolder {
  /** Имя процесса, например chrome.exe. */
  name: string
  /** Запрошенный период, мс. */
  requestedMs: number
}

/** Кто удерживает высокую частоту таймера (по отчёту powercfg /energy, нужны права администратора). */
export interface TimerHoldersResult {
  ok: boolean
  holders: TimerHolder[]
  /** Человеческое объяснение, если определить не удалось. */
  error?: string
}

export interface BottleneckInfo {
  cpuModel: string
  gpuModel: string
  ramGb: number
  bottleneckPercent: number
  bottleneckComponent: 'cpu' | 'gpu' | 'balanced'
  /** Индексы 0–100 на общей шкале: одинаковые числа означают сбалансированную пару. */
  cpuScore: number
  gpuScore: number
  /** Для какого разрешения хватает видеокарты. */
  target: 'hd' | 'fhd' | 'qhd' | 'uhd'
  recommendations: string[]
}

export interface ProcessItem {
  pid: number
  name: string
  cpu: number
  memoryMb: number
  priority: string
  /** Путь к exe (пусто для защищённых процессов). */
  path: string
}

export interface WingetPackage {
  id: string
  name: string
  category: string
  description: string
  installed?: boolean
}

export interface SteamStatus {
  installed: boolean
  path: string
  running: boolean
  /** Память всех процессов Steam, МБ. */
  ramMb: number
}

export type SteamFlag = 'no-browser' | 'silent' | 'no-friends'

export type WindowsPanelId = 'devmgmt' | 'network' | 'power' | 'system' | 'services' | 'tasks' | 'apps' | 'disks'

export interface ToolActionResult {
  ok: boolean
  message: string
  details?: Record<string, unknown>
}

