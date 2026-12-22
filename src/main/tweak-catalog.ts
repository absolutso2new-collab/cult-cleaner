import type { TweakCategory, TweakRisk } from '../shared/types'

/**
 * Каталог твиков. Каждый твик описан набором операций над реестром, службами и задачами.
 * Состояние «применён» определяется по этим же операциям, поэтому переключатель в интерфейсе
 * всегда показывает то, что действительно стоит в системе. Ничего здесь не «для вида».
 */

export type Hive = 'HKLM' | 'HKCU'

export type Op =
  | { k: 'reg'; h: Hive; p: string; n: string; t: 'DWord' | 'String'; on: number | string | null; off: number | string | null }
  /** on = все перечисленные службы отключены (Start = 4). */
  | { k: 'svc'; names: string[] }
  /** on = все перечисленные задачи планировщика выключены. */
  | { k: 'task'; paths: string[] }
  /** on = раздел существует (с пустым значением по умолчанию); откат удаляет root целиком. */
  | { k: 'key'; h: Hive; p: string; root: string }
  /** on = гибернация выключена (powercfg /h off). */
  | { k: 'hibernate' }

export interface TweakDef {
  id: string
  title: string
  description: string
  category: TweakCategory
  risk: TweakRisk
  recommended?: boolean
  gaming?: boolean
  pro?: boolean
  /** Вступает в силу после перезагрузки или нового входа в Windows. */
  restart?: boolean
  impact?: string
  minBuild?: number
  maxBuild?: number
  ops: Op[]
}

const reg = (
  h: Hive,
  p: string,
  n: string,
  t: 'DWord' | 'String',
  on: number | string | null,
  off: number | string | null
): Op => ({ k: 'reg', h, p, n, t, on, off })

const dword = (h: Hive, p: string, n: string, on: number | null, off: number | null): Op =>
  reg(h, p, n, 'DWord', on, off)

const str = (h: Hive, p: string, n: string, on: string | null, off: string | null): Op =>
  reg(h, p, n, 'String', on, off)

const svc = (...names: string[]): Op => ({ k: 'svc', names })
const task = (...paths: string[]): Op => ({ k: 'task', paths })

const CDM = 'Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager'
const EXPLORER_ADV = 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced'
const GAME_CONFIG = 'System\\GameConfigStore'

/** Стартовые типы служб по умолчанию: используются для отката, если нет сохранённых значений. */
export const SERVICE_DEFAULTS: Record<string, 'auto' | 'demand' | 'delayed-auto' | 'disabled'> = {
  DiagTrack: 'auto',
  dmwappushservice: 'demand',
  WerSvc: 'demand',
  Spooler: 'auto',
  PrintNotify: 'demand',
  bthserv: 'demand',
  BthAvctpSvc: 'demand',
  BTAGService: 'demand',
  XblAuthManager: 'demand',
  XblGameSave: 'demand',
  XboxNetApiSvc: 'demand',
  XboxGipSvc: 'demand',
  WbioSrvc: 'demand',
  DPS: 'auto',
  WdiServiceHost: 'demand',
  WdiSystemHost: 'demand',
  SysMain: 'auto',
  WSearch: 'delayed-auto',
  RemoteRegistry: 'disabled',
  SCardSvr: 'demand',
  ScDeviceEnum: 'demand',
  CertPropSvc: 'demand',
  WlanSvc: 'auto',
  Wcmsvc: 'auto'
}

export const TWEAKS: TweakDef[] = [
  /* ------------------------------ Приватность ------------------------------ */
  {
    id: 'telemetry',
    title: 'Минимум диагностических данных',
    description:
      'Просит Windows отправлять только обязательную диагностику и отключает службы DiagTrack и dmwappushservice. На Windows Home и Pro уровень не опускается ниже «Обязательные данные».',
    category: 'privacy',
    risk: 'safe',
    recommended: true,
    ops: [
      dword('HKLM', 'SOFTWARE\\Policies\\Microsoft\\Windows\\DataCollection', 'AllowTelemetry', 0, null),
      svc('DiagTrack', 'dmwappushservice')
    ]
  },
  {
    id: 'advertisingId',
    title: 'Рекламный идентификатор',
    description: 'Запрещает приложениям использовать ваш рекламный ID для персональной рекламы.',
    category: 'privacy',
    risk: 'safe',
    recommended: true,
    ops: [dword('HKCU', 'Software\\Microsoft\\Windows\\CurrentVersion\\AdvertisingInfo', 'Enabled', 0, 1)]
  },
  {
    id: 'tailoredExperiences',
    title: 'Персональные советы по данным диагностики',
    description: 'Windows не использует данные диагностики, чтобы подбирать вам советы, рекламу и рекомендации.',
    category: 'privacy',
    risk: 'safe',
    recommended: true,
    ops: [dword('HKCU', 'Software\\Microsoft\\Windows\\CurrentVersion\\Privacy', 'TailoredExperiencesWithDiagnosticDataEnabled', 0, 1)]
  },
  {
    id: 'activityHistory',
    title: 'История действий (Временная шкала)',
    description: 'Windows перестаёт записывать, какие приложения и документы вы открывали, и отправлять это в Microsoft.',
    category: 'privacy',
    risk: 'safe',
    recommended: true,
    ops: [
      dword('HKLM', 'SOFTWARE\\Policies\\Microsoft\\Windows\\System', 'EnableActivityFeed', 0, null),
      dword('HKLM', 'SOFTWARE\\Policies\\Microsoft\\Windows\\System', 'PublishUserActivities', 0, null),
      dword('HKLM', 'SOFTWARE\\Policies\\Microsoft\\Windows\\System', 'UploadUserActivities', 0, null)
    ]
  },
  {
    id: 'bingSearch',
    title: 'Интернет-результаты в поиске меню «Пуск»',
    description: 'Убирает результаты Bing из поиска в «Пуске»: он быстрее открывается и ищет только на вашем компьютере.',
    category: 'privacy',
    risk: 'safe',
    recommended: true,
    ops: [
      dword('HKCU', 'Software\\Microsoft\\Windows\\CurrentVersion\\Search', 'BingSearchEnabled', 0, null),
      dword('HKCU', 'Software\\Policies\\Microsoft\\Windows\\Explorer', 'DisableSearchBoxSuggestions', 1, null)
    ]
  },
  {
    id: 'adsAndSuggestions',
    title: 'Реклама и «рекомендуемые» приложения',
    description:
      'Отключает рекламные предложения в «Пуске», на экране блокировки и в уведомлениях, а также фоновую установку предложенных приложений.',
    category: 'privacy',
    risk: 'safe',
    recommended: true,
    ops: [
      'ContentDeliveryAllowed',
      'OemPreInstalledAppsEnabled',
      'PreInstalledAppsEnabled',
      'PreInstalledAppsEverEnabled',
      'SilentInstalledAppsEnabled',
      'SystemPaneSuggestionsEnabled',
      'SoftLandingEnabled',
      'SubscribedContent-338387Enabled',
      'SubscribedContent-338388Enabled',
      'SubscribedContent-338389Enabled',
      'SubscribedContent-353694Enabled',
      'SubscribedContent-353696Enabled'
    ].map((name) => dword('HKCU', CDM, name, 0, 1))
  },
  {
    id: 'feedbackPrompts',
    title: 'Запросы на отзыв о Windows',
    description: 'Windows перестаёт просить оценить систему и оставить отзыв.',
    category: 'privacy',
    risk: 'safe',
    recommended: true,
    ops: [dword('HKCU', 'Software\\Microsoft\\Siuf\\Rules', 'NumberOfSIUFInPeriod', 0, null)]
  },
  {
    id: 'errorReporting',
    title: 'Отправка отчётов об ошибках в Microsoft',
    description: 'Отключает службу WerSvc и отправку дампов падений программ. Сообщения об ошибках в окне остаются.',
    category: 'privacy',
    risk: 'safe',
    recommended: true,
    ops: [dword('HKLM', 'SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting', 'Disabled', 1, null), svc('WerSvc')]
  },
  {
    id: 'ceip',
    title: 'Программа улучшения качества ПО',
    description: 'Выключает сбор данных о том, как вы пользуетесь Windows и программами, и связанные задачи планировщика.',
    category: 'privacy',
    risk: 'safe',
    recommended: true,
    ops: [
      dword('HKLM', 'SOFTWARE\\Policies\\Microsoft\\SQMClient\\Windows', 'CEIPEnable', 0, null),
      task(
        '\\Microsoft\\Windows\\Customer Experience Improvement Program\\Consolidator',
        '\\Microsoft\\Windows\\Customer Experience Improvement Program\\UsbCeip'
      )
    ]
  },
  {
    id: 'appCompatTelemetry',
    title: 'Сбор данных о совместимости программ',
    description: 'Отключает фоновые задачи Application Experience, которые инвентаризируют установленные программы.',
    category: 'privacy',
    risk: 'moderate',
    impact: 'Проверка совместимости перед крупными обновлениями Windows может занять больше времени.',
    ops: [
      task(
        '\\Microsoft\\Windows\\Application Experience\\Microsoft Compatibility Appraiser',
        '\\Microsoft\\Windows\\Application Experience\\ProgramDataUpdater'
      )
    ]
  },
  {
    id: 'inputPersonalization',
    title: 'Сбор образцов рукописного и печатного ввода',
    description: 'Windows не собирает то, что вы печатаете и пишете пером, для улучшения подсказок.',
    category: 'privacy',
    risk: 'safe',
    ops: [
      dword('HKCU', 'Software\\Microsoft\\InputPersonalization', 'RestrictImplicitInkCollection', 1, 0),
      dword('HKCU', 'Software\\Microsoft\\InputPersonalization', 'RestrictImplicitTextCollection', 1, 0),
      dword('HKCU', 'Software\\Microsoft\\InputPersonalization\\TrainedDataStore', 'HarvestContacts', 0, 1)
    ]
  },
  {
    id: 'cortana',
    title: 'Cortana',
    description: 'Запрещает Cortana работать в фоне и обращаться к поиску. Актуально для Windows 10.',
    category: 'privacy',
    risk: 'safe',
    maxBuild: 21999,
    ops: [dword('HKLM', 'SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Search', 'AllowCortana', 0, null)]
  },

  /* ---------------------------------- Игры ---------------------------------- */
  {
    id: 'gameDvr',
    title: 'Фоновая запись игр (Game DVR)',
    description: 'Выключает скрытую запись игрового процесса, которая постоянно нагружает систему во время игры.',
    category: 'gaming',
    risk: 'safe',
    recommended: true,
    gaming: true,
    ops: [
      dword('HKCU', GAME_CONFIG, 'GameDVR_Enabled', 0, 1),
      dword('HKCU', 'Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', 'AppCaptureEnabled', 0, 1)
    ]
  },
  {
    id: 'gameBar',
    title: 'Подсказки и панель Xbox Game Bar',
    description: 'Убирает всплывающие подсказки Game Bar при запуске игр.',
    category: 'gaming',
    risk: 'safe',
    gaming: true,
    ops: [
      dword('HKCU', 'Software\\Microsoft\\GameBar', 'ShowStartupPanel', 0, 1),
      dword('HKCU', 'Software\\Microsoft\\GameBar', 'UseNexusForGameBarEnabled', 0, 1)
    ]
  },
  {
    id: 'fso',
    title: 'Полноэкранные оптимизации (FSO)',
    description:
      'Отключает для игр режим «окно без рамки» вместо настоящего полноэкранного. У части игр уменьшает задержку ввода, у остальных ничего не меняет.',
    category: 'gaming',
    risk: 'moderate',
    gaming: true,
    ops: [
      dword('HKCU', GAME_CONFIG, 'GameDVR_FSEBehaviorMode', 2, null),
      dword('HKCU', GAME_CONFIG, 'GameDVR_HonorUserFSEBehaviorMode', 1, null),
      dword('HKCU', GAME_CONFIG, 'GameDVR_DXGIHonorFSEWindowsCompatible', 1, null),
      dword('HKCU', GAME_CONFIG, 'GameDVR_EFSEFeatureFlags', 0, null)
    ]
  },
  {
    id: 'mouseAccel',
    title: 'Указатель мыши без ускорения',
    description: 'Выключает «Повышенную точность установки указателя»: курсор двигается строго пропорционально движению мыши.',
    category: 'gaming',
    risk: 'safe',
    gaming: true,
    restart: true,
    ops: [
      str('HKCU', 'Control Panel\\Mouse', 'MouseSpeed', '0', '1'),
      str('HKCU', 'Control Panel\\Mouse', 'MouseThreshold1', '0', '6'),
      str('HKCU', 'Control Panel\\Mouse', 'MouseThreshold2', '0', '10')
    ]
  },
  {
    id: 'stickyKeys',
    title: 'Окно залипания клавиш (Shift ×5)',
    description: 'Не показывает окна залипания, фильтрации и переключения клавиш посреди игры.',
    category: 'gaming',
    risk: 'safe',
    gaming: true,
    ops: [
      str('HKCU', 'Control Panel\\Accessibility\\StickyKeys', 'Flags', '506', '510'),
      str('HKCU', 'Control Panel\\Accessibility\\ToggleKeys', 'Flags', '58', '62'),
      str('HKCU', 'Control Panel\\Accessibility\\Keyboard Response', 'Flags', '122', '126')
    ]
  },
  {
    id: 'hags',
    title: 'Планирование памяти видеокарты самой видеокартой',
    description:
      'Включает аппаратное ускорение планирования GPU. На современных видеокартах снижает нагрузку на процессор; при артефактах или вылетах отключите.',
    category: 'gaming',
    risk: 'moderate',
    gaming: true,
    pro: true,
    restart: true,
    minBuild: 19041,
    ops: [] /* определения приходят с сервера (PRO) */
  },
  {
    id: 'mmcssGames',
    title: 'Приоритет игровых потоков (MMCSS)',
    description: 'Поднимает приоритет игровых потоков в мультимедийном планировщике Windows.',
    category: 'gaming',
    risk: 'safe',
    gaming: true,
    pro: true,
    ops: [] /* определения приходят с сервера (PRO) */
  },
  {
    id: 'systemResponsiveness',
    title: 'Больше процессорного времени играм и мультимедиа',
    description: 'Уменьшает долю процессора, которую Windows резервирует для фоновых задач, пока идёт игра или воспроизведение.',
    category: 'gaming',
    risk: 'safe',
    gaming: true,
    pro: true,
    ops: [] /* определения приходят с сервера (PRO) */
  },
  {
    id: 'networkThrottling',
    title: 'Без сетевого ограничения для мультимедиа',
    description: 'Отключает ограничение скорости обработки сетевых пакетов, которое Windows включает при воспроизведении медиа.',
    category: 'gaming',
    risk: 'safe',
    gaming: true,
    pro: true,
    ops: [] /* определения приходят с сервера (PRO) */
  },
  {
    id: 'powerThrottling',
    title: 'Не ограничивать мощность фоновых процессов',
    description: 'Отключает Power Throttling: Windows не снижает частоту процессора для процессов, которые считает фоновыми.',
    category: 'gaming',
    risk: 'moderate',
    gaming: true,
    pro: true,
    impact: 'На ноутбуках от батареи заряд расходуется быстрее.',
    ops: [] /* определения приходят с сервера (PRO) */
  },
  {
    id: 'timerResolution',
    title: 'Глобальное разрешение системного таймера',
    description:
      'Возвращает поведение таймера, при котором высокое разрешение, запрошенное игрой, действует для всей системы. Уменьшает микрофризы в части игр.',
    category: 'gaming',
    risk: 'moderate',
    gaming: true,
    pro: true,
    restart: true,
    minBuild: 19041,
    impact: 'Немного повышает энергопотребление.',
    ops: [] /* определения приходят с сервера (PRO) */
  },

  /* ----------------------------- Производительность ----------------------------- */
  {
    id: 'startupDelay',
    title: 'Автозапуск программ без задержки',
    description: 'Убирает паузу в несколько секунд, которую Windows делает перед запуском программ из автозагрузки после входа.',
    category: 'performance',
    risk: 'safe',
    recommended: true,
    restart: true,
    ops: [dword('HKCU', 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Serialize', 'StartupDelayInMSec', 0, null)]
  },
  {
    id: 'menuDelay',
    title: 'Быстрое открытие меню',
    description: 'Убирает задержку 400 мс перед появлением подменю при наведении мыши.',
    category: 'performance',
    risk: 'safe',
    recommended: true,
    restart: true,
    ops: [str('HKCU', 'Control Panel\\Desktop', 'MenuShowDelay', '0', '400')]
  },
  {
    id: 'windowAnimations',
    title: 'Анимации окон и панели задач',
    description: 'Отключает анимацию сворачивания окон и анимации на панели задач: интерфейс реагирует мгновенно.',
    category: 'performance',
    risk: 'safe',
    restart: true,
    ops: [
      dword('HKCU', EXPLORER_ADV, 'TaskbarAnimations', 0, 1),
      str('HKCU', 'Control Panel\\Desktop\\WindowMetrics', 'MinAnimate', '0', '1')
    ]
  },
  {
    id: 'ntfsLastAccess',
    title: 'Не обновлять время последнего доступа к файлам',
    description: 'Снимает лишнюю запись на диск при каждом открытии файла. Дата изменения файлов не страдает.',
    category: 'performance',
    risk: 'safe',
    recommended: true,
    restart: true,
    ops: [dword('HKLM', 'SYSTEM\\CurrentControlSet\\Control\\FileSystem', 'NtfsDisableLastAccessUpdate', 1, 2147483650)]
  },
  {
    id: 'deliveryOptimization',
    title: 'Не раздавать обновления Windows другим компьютерам',
    description: 'Отключает одноранговую раздачу обновлений: ваш канал и диск не используются для других ПК.',
    category: 'performance',
    risk: 'safe',
    recommended: true,
    ops: [dword('HKLM', 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\DeliveryOptimization\\Config', 'DODownloadMode', 0, null)]
  },

  /* --------------------------------- Система --------------------------------- */
  {
    id: 'noAutoReboot',
    title: 'Не перезагружаться сам после обновлений',
    description: 'Пока вы вошли в систему, Windows не перезагрузит компьютер сама для установки обновлений.',
    category: 'system',
    risk: 'safe',
    recommended: true,
    ops: [dword('HKLM', 'SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU', 'NoAutoRebootWithLoggedOnUsers', 1, null)]
  },
  {
    id: 'remoteAssistance',
    title: 'Удалённая помощь Windows',
    description: 'Запрещает подключение к вашему компьютеру через «Удалённый помощник».',
    category: 'system',
    risk: 'safe',
    recommended: true,
    ops: [dword('HKLM', 'SYSTEM\\CurrentControlSet\\Control\\Remote Assistance', 'fAllowToGetHelp', 0, 1)]
  },
  {
    id: 'storageSense',
    title: 'Автоматическая очистка временных файлов (Контроль памяти)',
    description: 'Включает встроенную очистку временных файлов и корзины, когда на диске мало места.',
    category: 'system',
    risk: 'safe',
    ops: [dword('HKCU', 'Software\\Microsoft\\Windows\\CurrentVersion\\StorageSense\\Parameters\\StoragePolicy', '01', 1, 0)]
  },
  {
    id: 'longPaths',
    title: 'Пути длиннее 260 символов',
    description: 'Разрешает программам, которые это поддерживают, работать с очень длинными путями к файлам.',
    category: 'system',
    risk: 'safe',
    restart: true,
    ops: [dword('HKLM', 'SYSTEM\\CurrentControlSet\\Control\\FileSystem', 'LongPathsEnabled', 1, 0)]
  },
  {
    id: 'hibernation',
    title: 'Гибернация',
    description: 'Выключает гибернацию и удаляет файл hiberfil.sys, который занимает около 40% объёма оперативной памяти.',
    category: 'system',
    risk: 'moderate',
    impact: 'Пропадают гибернация и быстрый запуск. Для ноутбуков не рекомендуется.',
    ops: [{ k: 'hibernate' }]
  },
  {
    id: 'fastStartup',
    title: 'Быстрый запуск Windows',
    description: 'Выключает гибридное завершение работы: компьютер выключается полностью. Помогает при проблемах с драйверами и обновлениями.',
    category: 'system',
    risk: 'moderate',
    impact: 'Включение компьютера может стать немного дольше.',
    ops: [dword('HKLM', 'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power', 'HiberbootEnabled', 0, 1)]
  },
  {
    id: 'uacDimming',
    title: 'Затемнение экрана при запросе UAC',
    description: 'Окно подтверждения UAC появляется быстрее и без затемнения рабочего стола.',
    category: 'system',
    risk: 'advanced',
    impact: 'Окно UAC перестаёт быть изолировано от других программ и может быть подменено. Снижает безопасность.',
    ops: [dword('HKLM', 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', 'PromptOnSecureDesktop', 0, 1)]
  },

  /* -------------------------------- Интерфейс -------------------------------- */
  {
    id: 'classicContextMenu',
    title: 'Полное контекстное меню Windows 10',
    description: 'Возвращает привычное меню правой кнопки мыши без пункта «Показать дополнительные параметры».',
    category: 'interface',
    risk: 'safe',
    restart: true,
    minBuild: 22000,
    ops: [
      {
        k: 'key',
        h: 'HKCU',
        p: 'Software\\Classes\\CLSID\\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}\\InprocServer32',
        root: 'Software\\Classes\\CLSID\\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}'
      }
    ]
  },
  {
    id: 'transparency',
    title: 'Эффекты прозрачности',
    description: 'Отключает прозрачность и размытие окон: немного снижает нагрузку на видеокарту.',
    category: 'interface',
    risk: 'safe',
    ops: [dword('HKCU', 'Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', 'EnableTransparency', 0, 1)]
  },
  {
    id: 'showExtensions',
    title: 'Показывать расширения файлов',
    description: 'В проводнике видно, что файл «фото.jpg.exe» на самом деле программа.',
    category: 'interface',
    risk: 'safe',
    ops: [dword('HKCU', EXPLORER_ADV, 'HideFileExt', 0, 1)]
  },
  {
    id: 'showHidden',
    title: 'Показывать скрытые файлы и папки',
    description: 'Проводник показывает файлы и папки с атрибутом «Скрытый».',
    category: 'interface',
    risk: 'safe',
    ops: [dword('HKCU', EXPLORER_ADV, 'Hidden', 1, 2)]
  },
  {
    id: 'widgets',
    title: 'Панель «Виджеты»',
    description: 'Отключает виджеты и ленту новостей на панели задач и их фоновые процессы.',
    category: 'interface',
    risk: 'safe',
    minBuild: 22000,
    ops: [dword('HKLM', 'SOFTWARE\\Policies\\Microsoft\\Dsh', 'AllowNewsAndInterests', 0, null)]
  },

  /* ---------------------------------- Службы ---------------------------------- */
  {
    id: 'svc-printer',
    title: 'Печать и сканеры',
    description: 'Отключает диспетчер печати и службу уведомлений принтеров.',
    category: 'services',
    risk: 'safe',
    pro: true,
    impact: 'Печать документов и работа принтеров перестанут работать.',
    ops: [] /* определения приходят с сервера (PRO) */
  },
  {
    id: 'svc-bluetooth',
    title: 'Bluetooth',
    description: 'Отключает службы поддержки Bluetooth.',
    category: 'services',
    risk: 'moderate',
    pro: true,
    impact: 'Bluetooth-мыши, наушники и другие устройства перестанут подключаться.',
    ops: [] /* определения приходят с сервера (PRO) */
  },
  {
    id: 'svc-xbox',
    title: 'Службы Xbox Live',
    description: 'Отключает авторизацию Xbox Live, облачные сохранения и сетевые службы Xbox.',
    category: 'services',
    risk: 'safe',
    pro: true,
    impact: 'Не будут работать вход в Xbox Live, облачные сохранения Xbox и часть игр из Microsoft Store.',
    ops: [] /* определения приходят с сервера (PRO) */
  },
  {
    id: 'svc-biometrics',
    title: 'Биометрия (Windows Hello)',
    description: 'Отключает биометрическую службу Windows.',
    category: 'services',
    risk: 'safe',
    pro: true,
    impact: 'Вход по отпечатку пальца и лицу перестанет работать.',
    ops: [] /* определения приходят с сервера (PRO) */
  },
  {
    id: 'svc-diagnostics',
    title: 'Диагностика и устранение неполадок',
    description: 'Отключает службу политики диагностики и хосты диагностики.',
    category: 'services',
    risk: 'moderate',
    pro: true,
    impact: 'Мастера устранения неполадок Windows перестанут запускаться.',
    ops: [] /* определения приходят с сервера (PRO) */
  },
  {
    id: 'svc-sysmain',
    title: 'SysMain и индексация поиска',
    description: 'Отключает предзагрузку приложений (SysMain) и службу индексации Windows Search.',
    category: 'services',
    risk: 'moderate',
    pro: true,
    impact: 'Поиск по содержимому файлов станет медленнее. На HDD система может работать хуже.',
    ops: [] /* определения приходят с сервера (PRO) */
  },
  {
    id: 'svc-remote',
    title: 'Смарт-карты и удалённый реестр',
    description: 'Отключает службы смарт-карт и удалённого доступа к реестру.',
    category: 'services',
    risk: 'safe',
    pro: true,
    impact: 'Смарт-карты и токены не будут определяться. Удалённый доступ к реестру закрыт.',
    ops: [] /* определения приходят с сервера (PRO) */
  },
  {
    id: 'svc-wlan',
    title: 'Wi-Fi',
    description: 'Отключает службы беспроводной сети. Только для компьютеров, подключённых кабелем.',
    category: 'services',
    risk: 'advanced',
    pro: true,
    impact: 'Wi-Fi полностью перестанет работать. Если компьютер подключён только по Wi-Fi, вы потеряете доступ в интернет.',
    ops: [] /* определения приходят с сервера (PRO) */
  }
]

/** Нужны ли права администратора, чтобы применить твик. */
export function tweakNeedsAdmin(t: TweakDef): boolean {
  return t.ops.some((op) => (op.k === 'reg' || op.k === 'key' ? op.h === 'HKLM' : true))
}

/** Соответствие групп опросника твикам. */
export const SERVICE_GROUP_TWEAK: Record<string, string> = {
  printer: 'svc-printer',
  bluetooth: 'svc-bluetooth',
  xbox: 'svc-xbox',
  biometrics: 'svc-biometrics',
  diagnostics: 'svc-diagnostics',
  sysmain: 'svc-sysmain',
  remote: 'svc-remote',
  wlan: 'svc-wlan'
}
