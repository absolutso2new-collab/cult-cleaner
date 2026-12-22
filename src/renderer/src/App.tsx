import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AdminState, UpdateState } from '@shared/types'
import TopBar from './components/TopBar'
import Sidebar, { Sigil } from './components/Sidebar'
import Dashboard from './components/Dashboard'
import ProModal from './components/ProModal'
import FirstRunNotice, { needsFirstRunNotice } from './components/FirstRunNotice'
import { GlassDefs, TabLoader, ToastHost } from './components/ui'
import UpdateNotice from './components/UpdateNotice'
import { notify } from './lib/notify'
import { refreshTuning, whenTuningSettled } from './lib/useTuning'
import type { NavId } from './lib/nav'

// Страницы, кроме «Обзора», грузятся отдельными кусками: окно появляется быстрее.
// Через пару секунд после старта куски подгружаются в фоне, поэтому первое открытие раздела не ждёт диска.
const loaders = [
  () => import('./components/Cleaner'),
  () => import('./components/Apps'),
  () => import('./components/Autostart'),
  () => import('./components/DiskAnalyzer'),
  () => import('./components/Duplicates'),
  () => import('./components/Tweaks'),
  () => import('./components/Tools'),
  () => import('./components/Fixes'),
  () => import('./components/Assistant'),
  () => import('./components/Settings')
] as const
const [Cleaner, Apps, Autostart, DiskAnalyzer, Duplicates, Tweaks, Tools, Fixes, Assistant, Settings] = [
  lazy(loaders[0]),
  lazy(loaders[1]),
  lazy(loaders[2]),
  lazy(loaders[3]),
  lazy(loaders[4]),
  lazy(loaders[5]),
  lazy(loaders[6]),
  lazy(loaders[7]),
  lazy(loaders[8]),
  lazy(loaders[9])
]

const TAB_IDS: NavId[] = [
  'dashboard',
  'cleaner',
  'apps',
  'autostart',
  'disk',
  'duplicates',
  'tweaks',
  'tools',
  'fixes',
  'assistant',
  'settings'
]

const EMPTY_STATE: AdminState = {
  username: 'Пользователь',
  isPro: false,
  license: { status: 'free', plan: 'free', expiresAt: null, needsOnline: false, graceEndsAt: null },
  machineId: '',
  totalUsers: 0,
  totalOptimizations: 0,
  aiKeyMask: '',
  aiKeyNote: null,
  aiProvider: 'pollinations',
  version: '',
  autoUpdate: true,
  shareUsage: true,
  serverOnline: false,
  news: []
}

export default function App() {
  const api = window.electronAPI
  const [active, setActive] = useState<NavId>('dashboard')
  // Открытые вкладки остаются в памяти: результаты сканирований не пропадают при переключении.
  const [visited, setVisited] = useState<Set<NavId>>(() => new Set(['dashboard']))
  const [adminState, setAdminState] = useState<AdminState>(EMPTY_STATE)
  const [showProModal, setShowProModal] = useState(false)
  const [firstRun, setFirstRun] = useState(needsFirstRunNotice)
  const [proPreview, setProPreview] = useState<string | undefined>(undefined)
  const [updateState, setUpdateState] = useState<UpdateState>({ status: 'idle' })
  // «Позже» прячет окно только для текущего шага (доступно, загрузка, готово): на следующем шаге оно вернётся.
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)
  // Стартовый экран: показываем логотип, пока первый кадр приложения собирается.
  const [splash, setSplash] = useState<'visible' | 'leaving' | 'hidden'>('visible')
  const [closing, setClosing] = useState(false)
  const closingRef = useRef(false)

  const openPro = useCallback((preview?: string) => {
    setProPreview(preview)
    setShowProModal(true)
  }, [])

  const select = useCallback((id: NavId) => {
    setActive(id)
    setVisited((prev) => (prev.has(id) ? prev : new Set(prev).add(id)))
  }, [])

  useEffect(() => {
    api?.bootComplete?.()
    api?.getAdminState?.().then(setAdminState).catch(() => {})
    const offAdmin = api?.onAdminStateChanged?.(setAdminState)
    api?.getUpdateState?.().then(setUpdateState).catch(() => {})
    const offUpdate = api?.onUpdateState?.(setUpdateState)
    // Проверка не нашла версию новее: показываем тост, иначе кнопка «Проверить обновление» молчит.
    const offUpdateStatus = api?.onUpdateStatus?.((status) => {
      if (status.stage === 'not-available') notify(`У вас установлена последняя версия (v${status.version})`, 'ok')
    })
    // Состояние системы нужно «Обзору» сразу: запрашиваем его первым, остальное «Обзор» подтянет следом.
    void refreshTuning()
    return () => {
      offAdmin?.()
      offUpdate?.()
      offUpdateStatus?.()
    }
  }, [api])

  // Стартовая заставка: короткая пауза на логотип, и она уходит, как только «Обзор» получил первые данные.
  // Минимум нужен, чтобы анимация не мелькала, предел страхует от долгого ответа системы. Сеть и лицензия её не ждут.
  useEffect(() => {
    const MIN_MS = 600
    const MAX_MS = 1800
    const FADE_MS = 350
    const started = performance.now()
    let alive = true
    let left = false
    const timers: number[] = []
    const leave = (): void => {
      if (!alive || left) return
      left = true
      setSplash('leaving')
      timers.push(window.setTimeout(() => alive && setSplash('hidden'), FADE_MS))
    }
    void whenTuningSettled().then(() => {
      timers.push(window.setTimeout(leave, Math.max(0, MIN_MS - (performance.now() - started))))
    })
    timers.push(window.setTimeout(leave, MAX_MS))
    return () => {
      alive = false
      timers.forEach((t) => window.clearTimeout(t))
    }
  }, [])

  // Закрытие: main присылает app:close-request, мы доигрываем короткую
  // анимацию и только потом разрешаем окну скрыться.
  const requestClose = useCallback(() => {
    if (closingRef.current) return
    closingRef.current = true
    setClosing(true)
    window.setTimeout(() => {
      if (api?.closeNow) api.closeNow()
      else api?.close?.()
    }, 520)
  }, [api])

  useEffect(() => {
    const off = api?.onCloseRequest?.(requestClose)
    return () => off?.()
  }, [api, requestClose])

  useEffect(() => {
    if (adminState.aiKeyNote === 'lost') notify('Ключ нейросети не удалось прочитать: введите его заново', 'bad')
    else if (adminState.aiKeyNote === 'memory') notify('Ключ нейросети не сохранён на диск и пропадёт при закрытии', 'bad')
  }, [adminState.aiKeyNote])

  // PRO без связи с сервером работает ограниченное время: за сутки до конца предупреждаем один раз за запуск.
  const graceWarned = useRef(false)
  useEffect(() => {
    const end = adminState.license.graceEndsAt
    if (graceWarned.current || adminState.license.status !== 'pro' || !end) return
    const leftH = Math.ceil((end * 1000 - Date.now()) / 3_600_000)
    if (leftH > 24) return
    graceWarned.current = true
    notify(`PRO работает без интернета ещё ${Math.max(1, leftH)} ч. Подключитесь к сети, чтобы продлить`, 'info')
  }, [adminState.license])

  // Фоновая подгрузка страниц по одной, когда процессор свободен: ни старт, ни анимации не страдают.
  useEffect(() => {
    let cancelled = false
    let timer = 0
    let i = 0
    const next = (): void => {
      if (cancelled || i >= loaders.length) return
      const run = (): void => {
        void loaders[i++]().catch(() => {})
        timer = window.setTimeout(next, 250)
      }
      if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 1500 })
      else run()
    }
    timer = window.setTimeout(next, 6000)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [])

  const renderTab = useMemo(
    () =>
      (id: NavId): ReactNode => {
        switch (id) {
          case 'dashboard':
            return <Dashboard active={active === 'dashboard'} onNavigate={select} adminState={adminState} onOpenProModal={openPro} />
          case 'cleaner':
            return <Cleaner />
          case 'apps':
            return <Apps />
          case 'autostart':
            return <Autostart />
          case 'disk':
            return <DiskAnalyzer />
          case 'duplicates':
            return <Duplicates />
          case 'tweaks':
            return <Tweaks isPro={adminState.isPro} onOpenProModal={openPro} />
          case 'tools':
            return <Tools active={active === 'tools'} isPro={adminState.isPro} onOpenProModal={openPro} />
          case 'fixes':
            return <Fixes />
          case 'assistant':
            return <Assistant adminState={adminState} onOpenProModal={openPro} />
          case 'settings':
            return <Settings adminState={adminState} onOpenProModal={openPro} />
        }
      },
    [active, adminState, openPro, select]
  )

  return (
    <div className={`app ${splash === 'visible' ? 'app-booting' : 'app-ready'} ${closing ? 'is-closing' : ''}`}>
      <div className="shell">
        <div className="relative z-10 flex min-h-0 flex-1">
          <Sidebar active={active} onSelect={select} adminState={adminState} />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <TopBar adminState={adminState} updateState={updateState} />
            <main className="content-area relative min-h-0 min-w-0 flex-1 overflow-hidden">
              {TAB_IDS.map(
                (id) =>
                  visited.has(id) && (
                    <div
                      key={id}
                      className={`h-full w-full overflow-y-auto [scrollbar-gutter:stable] ${active === id ? 'tab-in block' : 'hidden'}`}
                    >
                      {/* На широких экранах содержимое не растягивается бесконечно: колонка до 1640 px по центру. */}
                      <div className="mx-auto h-full w-full max-w-[1640px]">
                        <Suspense fallback={<TabLoader />}>
                          <div className="content-in h-full">{renderTab(id)}</div>
                        </Suspense>
                      </div>
                    </div>
                  )
              )}
            </main>
          </div>
        </div>
      </div>

      <ToastHost />
      <GlassDefs />

      <UpdateNotice
        state={updateState}
        dismissed={dismissedKey !== null && dismissedKey === `${updateState.version}:${updateState.status}`}
        onDownload={() => void api?.downloadUpdate?.()}
        onInstall={() => void api?.installUpdate?.()}
        onCancel={() => void api?.cancelUpdate?.()}
        onDismiss={() => setDismissedKey(`${updateState.version}:${updateState.status}`)}
      />

      {firstRun && splash === 'hidden' && <FirstRunNotice onClose={() => setFirstRun(false)} />}

      <ProModal
        isOpen={showProModal}
        onClose={() => setShowProModal(false)}
        adminState={adminState}
        preview={proPreview}
        onSuccess={() => void api?.getAdminState?.().then(setAdminState)}
      />

      {splash !== 'hidden' && (
        <div className={`boot-splash ${splash === 'leaving' ? 'is-leaving' : ''}`} aria-hidden="true">
          <div className="boot-splash__aura" />
          <div className="boot-splash__mark">
            <Sigil size={78} />
          </div>
          <div className="boot-splash__brand">
            CULT<span>+</span>CLEANER
          </div>
          <div className="boot-splash__tag">ОПТИМИЗАЦИЯ WINDOWS</div>
          <div className="boot-splash__bar">
            <i />
          </div>
          <div className="boot-splash__hint">Загружаю систему…</div>
        </div>
      )}

      {closing && (
        <div className="app-exit" role="status" aria-live="polite">
          <div className="app-exit__aura" />
          <Sigil size={42} />
          <span>Завершаю сеанс…</span>
          <i />
        </div>
      )}
    </div>
  )
}
