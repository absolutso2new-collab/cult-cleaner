import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, memo } from 'react'
import { useToolIntent } from '../lib/nav-intent'
import {
  Activity,
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Cog,
  Cpu,
  Download,
  Flame,
  FolderOpen,
  Gamepad2,
  Globe,
  HardDrive,
  Layers,
  MemoryStick,
  Monitor,
  Package,
  Play,
  RefreshCw,
  Search,
  Terminal,
  Wifi,
  X,
  Zap,
  type LucideIcon
} from 'lucide-react'
import type {
  BottleneckInfo,
  PingReport,
  ProcessItem,
  SteamFlag,
  SteamStatus,
  TimerHoldersResult,
  TimerResolutionInfo,
  ToolActionResult,
  WindowsPanelId,
  WingetPackage
} from '@shared/types'
import { PING_TARGETS } from '@shared/ping-targets'
import { notify } from '../lib/notify'
import { usePageVisible } from '../lib/usePageVisible'
import { PageHeader, ProTag, Spinner, Switch, formatMb, useToast } from './ui'

interface Props {
  /** «Инструменты» сейчас открыты: фоновые опросы работают только тогда. */
  active: boolean
  isPro: boolean
  onOpenProModal: () => void
}

type ToolId = 'timer' | 'network' | 'balance' | 'processes' | 'apps' | 'ready' | 'profile' | 'steam' | 'godmode'

const TOOLS: { id: ToolId; title: string; tab: string; text: string; icon: LucideIcon; pro?: boolean }[] = [
  { id: 'network', tab: 'Сеть', title: 'Сеть и пинг', text: 'Задержка, джиттер и потери до публичных серверов', icon: Wifi },
  { id: 'processes', tab: 'Процессы', title: 'Процессы и память', text: 'Приоритеты процессов, сжатие памяти, кэш Standby', icon: Activity },
  { id: 'timer', tab: 'Таймер', title: 'Таймер Windows', text: 'Текущее разрешение системного таймера', icon: Clock },
  { id: 'balance', tab: 'Баланс', title: 'Баланс CPU и GPU', text: 'Оценка по модели железа, не замер', icon: Cpu },
  { id: 'ready', tab: 'Готовность', title: 'Игровая готовность', text: 'Visual C++ и DirectX для старых игр', icon: Layers },
  { id: 'apps', tab: 'Каталог', title: 'Каталог программ', text: 'Установка популярных программ одним нажатием', icon: Download },
  { id: 'profile', tab: 'Профиль', title: 'Игровой профиль', text: 'Максимальная схема питания и точные таймеры', icon: Flame, pro: true },
  { id: 'steam', tab: 'Steam', title: 'Steam без браузера', text: 'Запуск Steam в облегчённом режиме', icon: Gamepad2 },
  { id: 'godmode', tab: 'Режим Бога', title: 'Режим Бога', text: 'Все настройки Windows в одной папке', icon: Terminal }
]

const PRIORITY_LABEL: Record<string, string> = {
  High: 'Высокий',
  AboveNormal: 'Выше обычного',
  Normal: 'Обычный',
  BelowNormal: 'Ниже обычного',
  Idle: 'Низкий'
}

const PANELS: { id: WindowsPanelId; title: string; text: string; icon: LucideIcon }[] = [
  { id: 'devmgmt', title: 'Диспетчер устройств', text: 'Драйверы и оборудование', icon: Cpu },
  { id: 'network', title: 'Сетевые подключения', text: 'Адаптеры и их свойства', icon: Wifi },
  { id: 'power', title: 'Электропитание', text: 'Схемы питания', icon: Zap },
  { id: 'system', title: 'Свойства системы', text: 'Имя ПК, быстродействие', icon: Monitor },
  { id: 'services', title: 'Службы', text: 'Запуск и остановка служб', icon: Cog },
  { id: 'tasks', title: 'Планировщик заданий', text: 'Автоматические задачи', icon: CalendarClock },
  { id: 'apps', title: 'Программы и компоненты', text: 'Удаление и компоненты Windows', icon: Package },
  { id: 'disks', title: 'Управление дисками', text: 'Разделы и тома', icon: HardDrive }
]

const STEAM_OPTIONS: { id: SteamFlag; title: string; text: string }[] = [
  { id: 'no-browser', title: 'Без встроенного браузера', text: 'Магазин и сообщество внутри клиента недоступны, Steam занимает меньше памяти' },
  { id: 'silent', title: 'Запуск свёрнутым в трей', text: 'Окно Steam не открывается при старте' },
  { id: 'no-friends', title: 'Без окна друзей', text: 'Не загружает список друзей и чаты' }
]

const TARGET_LABEL: Record<BottleneckInfo['target'], string> = { hd: 'HD', fhd: 'Full HD', qhd: '2K (QHD)', uhd: '4K' }

/** Миллисекунды для людей: быстрее 1 мс — «<1», до 10 — с десятой, дальше целые. */
const fmtMs = (v: number): string => (v < 1 ? '<1' : v < 10 ? v.toFixed(1).replace('.', ',') : String(Math.round(v)))

/** Оценка задержки: те же границы, что в справке игр (до 35 мс комфортно, дальше 75 мс — лаги). */
const gradeOf = (ms: number): { label: string; tone: 'ok' | 'warn' | 'bad' } =>
  ms < 35 ? { label: 'Отлично', tone: 'ok' } : ms <= 75 ? { label: 'Норма', tone: 'warn' } : { label: 'Высокий', tone: 'bad' }

/** Положение маркера таймера на шкале от «точнее» к «грубее» (логарифмическая: 0,5 и 15,6 мс иначе слипаются). */
const timerPos = (t: TimerResolutionInfo): number => {
  const lo = Math.log(Math.max(0.001, t.minMs))
  const hi = Math.log(Math.max(t.maxMs, t.minMs + 0.001))
  return Math.min(100, Math.max(0, ((Math.log(Math.max(0.001, t.currentMs)) - lo) / (hi - lo)) * 100))
}

const clock = (d: Date): string => d.toLocaleTimeString('ru-RU', { hour12: false })

function Metric({ label, value, hint, flash }: { label: string; value: ReactNode; hint?: string; flash?: number }) {
  return (
    <div className="surface-raised px-5 py-4">
      <p className="text-small text-muted">{label}</p>
      <p key={flash} className={`display num mt-1.5 text-metric font-bold text-ink ${flash ? 'value-flash' : ''}`}>
        {value}
      </p>
      {hint && <p className="mt-1 text-small text-faint">{hint}</p>}
    </div>
  )
}

/** Карточка с заголовком: единый вид блоков в разделах. */
function Card({ title, aside, children, className = '' }: { title?: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`surface-raised flex flex-col p-5 ${className}`}>
      {(title || aside) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          {title && <h3 className="text-body font-semibold text-ink">{title}</h3>}
          {aside}
        </div>
      )}
      {children}
    </div>
  )
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function Tools({ active, isPro, onOpenProModal }: Props) {
  const api = window.electronAPI
  const visible = usePageVisible()
  const [tool, setTool] = useState<ToolId>('network')
  // «Обзор» открывает сразу нужную вкладку (сеть, процессы, режим Бога).
  useToolIntent(
    useCallback((id: string) => {
      if (TOOLS.some((t) => t.id === id)) setTool(id as ToolId)
    }, [])
  )
  const [busy, setBusy] = useState<string | null>(null)
  const { toast, show } = useToast()

  const [timer, setTimer] = useState<TimerResolutionInfo | null>(null)
  const [timerAt, setTimerAt] = useState<Date | null>(null)
  const [timerFlash, setTimerFlash] = useState(0)
  const [ping, setPing] = useState<PingReport | null>(null)
  const [holders, setHolders] = useState<TimerHoldersResult | null>(null)
  const [dnsBackup, setDnsBackup] = useState(false)
  const [killing, setKilling] = useState<number | null>(null)
  const [balance, setBalance] = useState<BottleneckInfo | null>(null)
  const [procs, setProcs] = useState<ProcessItem[]>([])
  const [catalog, setCatalog] = useState<WingetPackage[]>([])
  const [ready, setReady] = useState<{ vcInstalled: boolean; directXOk: boolean } | null>(null)
  const [steam, setSteam] = useState<SteamStatus | null>(null)
  const [steamFlags, setSteamFlags] = useState<SteamFlag[]>(['no-browser'])
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const report = useCallback(
    (res: ToolActionResult | { ok: boolean; error?: string }) => {
      const text = 'message' in res ? res.message : (res.error ?? (res.ok ? 'Готово.' : 'Не удалось выполнить.'))
      show(text, !res.ok)
    },
    [show]
  )

  const loadPing = useCallback(async () => {
    setBusy('ping')
    try {
      setPing((await api?.runInternetPingTest()) ?? null)
    } finally {
      setBusy(null)
    }
  }, [api])

  const loadProcs = useCallback(async () => {
    setBusy('procs')
    try {
      setProcs((await api?.getTopProcesses()) ?? [])
    } finally {
      setBusy(null)
    }
  }, [api])

  /** Замер таймера с явным откликом: кнопка крутится не меньше 0,4 с, цифры вспыхивают, время обновления запоминается. */
  const measureTimer = useCallback(async () => {
    if (!api) return
    setBusy('timer')
    try {
      const [res] = await Promise.all([api.getTimerResolution(), sleep(400)])
      if (!alive.current) return
      const changed = timer !== null && Math.abs(timer.currentMs - res.currentMs) > 0.0005
      setTimer(res)
      setTimerAt(new Date())
      setTimerFlash((n) => n + 1)
      // Значение берётся у Windows и меняется только когда какая-то программа просит другую точность: говорим, что замер прошёл.
      show(`Таймер Windows: ${res.currentMs.toFixed(3)} мс${timer === null ? '' : changed ? ' — значение изменилось' : ' — без изменений'}`)
    } catch {
      show('Не удалось измерить таймер', true)
    } finally {
      setBusy(null)
    }
  }, [api, show, timer])

  useEffect(() => {
    if (!api) return
    // Пинг по сети отправляет пакеты, поэтому запускается только кнопкой; остальные разделы просто читают данные.
    if (tool === 'timer')
      api
        .getTimerResolution()
        .then((r) => {
          setTimer(r)
          setTimerAt(new Date())
        })
        .catch(() => setTimer(null))
    if (tool === 'network') api.getDnsStatus().then((d) => setDnsBackup(d.hasBackup)).catch(() => {})
    if (tool === 'balance') api.getBottleneckAnalysis().then(setBalance).catch(() => {})
    if (tool === 'processes') void loadProcs()
    if (tool === 'apps') api.getAppCatalog().then(setCatalog).catch(() => {})
    if (tool === 'ready') api.checkGameReadyStatus().then(setReady).catch(() => {})
  }, [api, tool, loadProcs])

  // Состояние Steam обновляется, пока открыт его раздел и окно видно: страница остаётся в памяти и после ухода на другой раздел.
  useEffect(() => {
    if (!api || tool !== 'steam' || !active || !visible) return
    let stop = false
    // Новый запрос не уходит, пока предыдущий не вернулся: общий PowerShell отвечает по очереди, и опросы копились бы за долгой задачей.
    let pending = false
    const poll = (): void => {
      if (pending) return
      pending = true
      api
        .getSteamStatus()
        .then((s) => !stop && setSteam(s))
        .catch(() => {})
        .finally(() => {
          pending = false
        })
    }
    poll()
    const id = window.setInterval(poll, 4000)
    return () => {
      stop = true
      window.clearInterval(id)
    }
  }, [api, tool, active, visible])

  const applyDns = useCallback(
    async (host: string, label: string, viaTunnel: boolean) => {
      if (!api) return
      setBusy('dns')
      try {
        const r = await api.setDns(host)
        if (!alive.current) return
        // notify сам превращает «нужны права администратора» в сообщение с кнопкой перезапуска.
        notify(r.ok ? `${r.message}${viaTunnel ? '. Через VPN/TUN запросы могут идти мимо этого DNS' : ''}` : r.message, r.ok ? 'ok' : 'bad')
        if (r.ok) setDnsBackup(true)
      } catch {
        notify(`Не удалось сменить DNS на ${label}`, 'bad')
      } finally {
        setBusy(null)
      }
    },
    [api]
  )

  const restoreDns = useCallback(async () => {
    if (!api) return
    setBusy('dns')
    try {
      const r = await api.resetDns()
      notify(r.message, r.ok ? 'ok' : 'bad')
      if (r.ok) setDnsBackup(false)
    } catch {
      notify('Не удалось вернуть прежний DNS', 'bad')
    } finally {
      setBusy(null)
    }
  }, [api])

  const findHolders = useCallback(async () => {
    if (!api) return
    setBusy('holders')
    try {
      const r = await api.getTimerHolders()
      if (!alive.current) return
      setHolders(r)
      if (!r.ok) show(r.error ?? 'Не удалось определить.', true)
    } catch {
      show('Не удалось определить, кто удерживает таймер', true)
    } finally {
      setBusy(null)
    }
  }, [api, show])

  const current = TOOLS.find((t) => t.id === tool) as (typeof TOOLS)[number]

  const run = async (key: string, job: () => Promise<ToolActionResult | { ok: boolean; error?: string }>): Promise<void> => {
    setBusy(key)
    try {
      report(await job())
    } catch (e) {
      report({ ok: false, message: e instanceof Error ? e.message : 'Не удалось выполнить.' })
    } finally {
      setBusy(null)
    }
  }

  const pingByHost = useMemo(() => new Map((ping?.hosts ?? []).map((p) => [p.host, p])), [ping])
  const pingBest = useMemo(() => [...(ping?.hosts ?? [])].filter((p) => p.status !== 'error').sort((a, b) => a.pingMs - b.pingMs)[0], [ping])

  /** Одна строка итога под сетью: результат, потери и честное предупреждение про туннель. */
  const pingNote = useMemo(() => {
    if (!ping) return 'Нажмите «Проверить»: по пять ICMP-пакетов и по четыре TLS-рукопожатия на каждый сервер.'
    if (!pingBest) return 'Ни один сервер не ответил. Проверьте подключение к интернету.'
    const via = ping.tunnel || ping.proxy
    const base = `Быстрее всех ${pingBest.label}: ${fmtMs(pingBest.pingMs)} мс. ${ping.hosts.some((p) => p.lossPercent > 0) ? 'Есть потери пакетов.' : 'Потерь нет.'}`
    if (ping.method === 'tls') {
      return `${base} Трафик идёт через локальный VPN/TUN${via ? ` (${via})` : ''}: ICMP отвечает сам драйвер, поэтому показан TLS-замер — реальная задержка вашего маршрута.`
    }
    return ping.viaTunnelOrProxy ? `${base} Трафик идёт через VPN/прокси${via ? ` (${via})` : ''}: задержка включает туннель.` : base
  }, [ping, pingBest])

  const timerNote = useMemo(() => {
    if (holders?.ok) {
      return holders.holders.length
        ? `Точный таймер удерживают: ${holders.holders.map((h) => (h.requestedMs ? `${h.name} (${h.requestedMs.toFixed(1).replace('.', ',')} мс)` : h.name)).join(', ')}.`
        : 'Сейчас ни одна программа не просит точный таймер.'
    }
    if (!timer) return 'Читаю значения…'
    return timer.currentMs <= 1
      ? 'Какая-то программа просит точный таймер. Нажмите «Кто удерживает», чтобы увидеть имена (нужны права администратора).'
      : 'Никто не просит точный таймер, Windows экономит энергию. Постоянный режим включается в «Твики».'
  }, [holders, timer])

  /** Завершение процесса в два нажатия: первое просит подтверждение, второе (в течение 3 секунд) закрывает. */
  const askKill = (p: ProcessItem): void => {
    if (killing === p.pid) {
      setKilling(null)
      void run('kill', async () => {
        const r = await api!.endProcess(p.pid)
        void loadProcs()
        return r
      })
      return
    }
    setKilling(p.pid)
    window.setTimeout(() => setKilling((k) => (k === p.pid ? null : k)), 3000)
  }

  /** Кнопки действия раздела: стоят справа в шапке блока, на одной линии с заголовком. */
  const actions: ReactNode = (() => {
    switch (tool) {
      case 'network':
        return (
          <button type="button" className="btn btn-primary btn-sm" disabled={busy === 'ping'} onClick={loadPing}>
            {busy === 'ping' ? <Spinner className="h-3.5 w-3.5" /> : <Globe className="h-3.5 w-3.5" />}
            {busy === 'ping' ? 'Проверяю…' : ping ? 'Проверить снова' : 'Проверить'}
          </button>
        )
      case 'processes':
        return (
          <button type="button" className="btn btn-sm" disabled={busy === 'procs'} onClick={loadProcs}>
            <RefreshCw className={`h-3.5 w-3.5 ${busy === 'procs' ? 'animate-spin' : ''}`} />
            Обновить список
          </button>
        )
      case 'timer':
        return (
          <>
            {timerAt && (
              <span className="pill" title="Время последнего замера">
                {timerFlash > 0 ? `Обновлено только что (в ${clock(timerAt)})` : `Измерено в ${clock(timerAt)}`}
              </span>
            )}
            <button type="button" className="btn btn-sm" disabled={busy === 'timer'} onClick={measureTimer}>
              <RefreshCw className={`h-3.5 w-3.5 ${busy === 'timer' ? 'animate-spin' : ''}`} />
              {busy === 'timer' ? 'Измеряем…' : 'Измерить снова'}
            </button>
          </>
        )
      case 'godmode':
        return (
          <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void run('god', () => api!.openGodMode())}>
            {busy === 'god' ? <Spinner className="h-3.5 w-3.5" /> : <Terminal className="h-3.5 w-3.5" />}
            Открыть папку «Режим Бога»
          </button>
        )
      default:
        return null
    }
  })()

  return (
    <div className="relative z-10 pb-6">
      <PageHeader title="Инструменты" subtitle="Проверки и действия, которые выполняются прямо сейчас и показывают реальный результат." />

      <div className="space-y-4 px-7">
        <nav className="seg" aria-label="Инструменты">
          {TOOLS.map((t) => {
            const TIcon = t.icon
            return (
              <button key={t.id} type="button" className="tool-tab" aria-current={tool === t.id ? 'true' : undefined} onClick={() => setTool(t.id)} title={t.text}>
                <TIcon className="h-4 w-4" />
                {t.tab}
                {t.pro && <ProTag />}
              </button>
            )
          })}
        </nav>

        <section className="space-y-4">
          <div className="surface flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-5 py-4">
            <div className="flex min-w-0 items-center gap-3">
              <span className="tile tile-accent">
                <current.icon className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <h2 className="display text-h2 font-bold text-ink">{current.title}</h2>
                <p className="mt-0.5 text-small text-muted">{current.text}</p>
              </div>
            </div>
            {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
          </div>

          {tool === 'network' && (
            <>
              <div className="grid grid-cols-4 gap-4 max-[1180px]:grid-cols-2">
                {PING_TARGETS.map((t) => {
                  const r = pingByHost.get(t.host)
                  const failed = r?.status === 'error'
                  const waiting = busy === 'ping'
                  const grade = r && !failed ? gradeOf(r.pingMs) : null
                  return (
                    // Цвет подсветки справа плавно меняется по пингу: зелёный, жёлтый, красный; без замера — нейтральный.
                    <div key={t.host} className="ping-card" data-tone={failed ? 'bad' : (grade?.tone ?? 'idle')} data-waiting={waiting ? '' : undefined}>
                      <div className="ping-head">
                        <p className="ping-name">{t.label}</p>
                        {grade ? (
                          <span className="badge" data-tone={grade.tone}>
                            {grade.label}
                          </span>
                        ) : (
                          <span className="badge">{failed ? 'Нет ответа' : '—'}</span>
                        )}
                      </div>
                      <p className="ping-host mono">{t.host}</p>
                      <p className="ping-note" title={t.note}>
                        {t.note}
                      </p>
                      <p className="ping-ms num">
                        {waiting ? '…' : r && !failed ? fmtMs(r.pingMs) : '—'}
                        <span>мс</span>
                      </p>
                      <div className="ping-stats">
                        <div>
                          <p className="ping-k">Джиттер</p>
                          <p className="ping-v num">{r && !failed ? `${fmtMs(r.jitterMs)} мс` : '—'}</p>
                        </div>
                        <div>
                          <p className="ping-k">Потери</p>
                          <p className={`ping-v num ${r && !failed ? (r.lossPercent === 0 ? 'text-ok' : 'text-bad') : ''}`}>
                            {r && !failed ? `${r.lossPercent}%` : '—'}
                          </p>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
              <div className="surface-raised flex min-h-11 items-center gap-3 px-4 py-2.5 text-small text-muted">
                {ping?.viaTunnelOrProxy ? <AlertTriangle className="h-4 w-4 shrink-0 text-warn" /> : <Wifi className="h-4 w-4 shrink-0 text-faint" />}
                <p className="min-w-0 flex-1">{pingNote}</p>
                {pingBest && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm shrink-0"
                    disabled={busy !== null}
                    title="Меняет DNS активного подключения и сбрасывает кэш. Нужны права администратора."
                    onClick={() => void applyDns(pingBest.host, pingBest.label, ping?.viaTunnelOrProxy ?? false)}
                  >
                    {busy === 'dns' ? <Spinner className="h-3.5 w-3.5" /> : <Globe className="h-3.5 w-3.5" />}
                    Применить лучший DNS ({pingBest.label} · {fmtMs(pingBest.pingMs)} мс)
                  </button>
                )}
                {dnsBackup && (
                  <button type="button" className="btn btn-sm shrink-0" disabled={busy !== null} onClick={() => void restoreDns()}>
                    Вернуть как было
                  </button>
                )}
              </div>
            </>
          )}

          {tool === 'timer' && (
            <>
              <div className="grid grid-cols-3 gap-4 max-[980px]:grid-cols-1">
                <Metric
                  label="Сейчас"
                  flash={timerFlash}
                  value={timer ? `${timer.currentMs.toFixed(3)} мс` : '…'}
                  hint={timer ? (timer.currentMs <= 1 ? 'Высокая точность' : 'Стандартная точность') : undefined}
                />
                <Metric label="Самое точное" flash={timerFlash} value={timer ? `${timer.minMs.toFixed(3)} мс` : '…'} hint="Предел вашей системы" />
                <Metric label="Самое грубое" flash={timerFlash} value={timer ? `${timer.maxMs.toFixed(3)} мс` : '…'} hint="Режим экономии энергии" />
              </div>
              <Card
                title="Где сейчас таймер"
                aside={
                  <button type="button" className="btn btn-sm" disabled={busy === 'holders'} onClick={findHolders}>
                    {busy === 'holders' ? <Spinner className="h-3.5 w-3.5" /> : <Search className="h-3.5 w-3.5" />}
                    {busy === 'holders' ? 'Ищу, около минуты…' : 'Кто удерживает'}
                  </button>
                }
              >
                {timer && timer.maxMs > timer.minMs ? (
                  <>
                    <div className="track">
                      <span className="track-pin" style={{ left: `${timerPos(timer)}%` }} aria-label="Положение таймера" />
                    </div>
                    <div className="track-scale">
                      <span>Точнее · {timer.minMs.toFixed(3)} мс</span>
                      <span>Грубее · {timer.maxMs.toFixed(3)} мс</span>
                    </div>
                  </>
                ) : (
                  <p className="text-small text-muted">Читаю значения…</p>
                )}
              </Card>
              <div className="surface-raised flex min-h-11 items-center gap-3 px-4 py-2.5 text-small text-muted">
                <Clock className="h-4 w-4 shrink-0 text-faint" />
                <p className="min-w-0">{timerNote}</p>
              </div>
            </>
          )}

          {tool === 'balance' && (
            <>
              {balance ? (
                <BalanceView info={balance} />
              ) : (
                <div className="surface-raised flex items-center justify-center gap-3 py-16 text-body text-muted">
                  <Spinner className="h-5 w-5" />
                  Определяю оборудование…
                </div>
              )}
            </>
          )}

          {tool === 'processes' && (
            <div className="grid grid-cols-[300px_minmax(0,1fr)] items-start gap-4 max-[780px]:grid-cols-1">
              <div className="space-y-4">
                <Card title="Сжать память процессов">
                  <p className="text-small leading-relaxed text-muted">Возвращает Windows лишнюю память, которую держат фоновые программы.</p>
                  <button
                    type="button"
                    className="btn mt-3 self-start"
                    disabled={busy !== null}
                    onClick={() =>
                      void run('trim', async () => {
                        const r = await api!.trimMemory()
                        void loadProcs()
                        return r.ok
                          ? { ok: true, message: `Сжато рабочих наборов процессов: ${formatMb(r.freedMb ?? 0)}. Память вернётся программам по мере необходимости.` }
                          : { ok: false, message: r.error ?? 'Не удалось сжать память.' }
                      })
                    }
                  >
                    {busy === 'trim' ? <Spinner className="h-4 w-4" /> : <MemoryStick className="h-4 w-4" />}
                    Сжать память
                  </button>
                </Card>
                <Card title="Сбросить кэш Standby">
                  <p className="text-small leading-relaxed text-muted">Полезно перед тяжёлой игрой. Нужны права администратора.</p>
                  <button
                    type="button"
                    className="btn mt-3 self-start"
                    disabled={busy !== null}
                    onClick={() =>
                      void run('standby', async () => {
                        const r = await api!.purgeStandbyList()
                        return r.ok
                          ? { ok: true, message: `Кэш Standby сброшен: освобождено ${formatMb(r.freedMb ?? 0)}.` }
                          : { ok: false, message: r.error ?? 'Не удалось сбросить кэш.' }
                      })
                    }
                  >
                    {busy === 'standby' ? <Spinner className="h-4 w-4" /> : <Zap className="h-4 w-4" />}
                    Сбросить кэш
                  </button>
                </Card>
              </div>
              <Card title="Самые тяжёлые процессы" aside={<span className="text-cap text-faint">{procs.length ? `Приоритет действует до закрытия процесса · ${procs.length}` : ''}</span>}>
                <ul className="space-y-1.5">
                  {procs.map((p) => (
                    <li key={p.pid} className="row flex items-center justify-between gap-3 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="ellipsis text-body font-medium text-ink" title={p.path || p.name}>
                          {p.name}
                        </p>
                        <p className="mono text-cap text-faint">PID {p.pid}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2.5">
                        <span className="num w-14 text-right text-small text-muted" title="Загрузка процессора">
                          {p.cpu >= 0.1 ? `${p.cpu.toFixed(p.cpu < 10 ? 1 : 0)}%` : '0%'}
                        </span>
                        <span className="num w-[68px] text-right text-small text-ink" title="Оперативная память">
                          {formatMb(p.memoryMb)}
                        </span>
                        <select
                          className="field !h-8 !w-[150px] !py-0 text-small"
                          value={Object.keys(PRIORITY_LABEL).includes(p.priority) ? p.priority : ''}
                          aria-label={`Приоритет процесса ${p.name}`}
                          onChange={(e) =>
                            void run('prio', async () => {
                              const r = await api!.setProcessPriority(p.pid, e.target.value as 'High')
                              void loadProcs()
                              return r
                            })
                          }
                        >
                          {!Object.keys(PRIORITY_LABEL).includes(p.priority) && <option value="">Недоступно</option>}
                          {Object.entries(PRIORITY_LABEL).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn btn-sm !h-8 !w-8 !px-0"
                          title="Показать файл в папке"
                          aria-label={`Показать ${p.name} в папке`}
                          disabled={!p.path}
                          onClick={() => void api?.showInFolder(p.path)}
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm !h-8 ${killing === p.pid ? '!border-bad/50 !text-bad' : '!w-8 !px-0'}`}
                          title="Завершить процесс"
                          aria-label={`Завершить ${p.name}`}
                          disabled={busy !== null}
                          onClick={() => askKill(p)}
                        >
                          <X className="h-3.5 w-3.5" />
                          {killing === p.pid && 'Закрыть?'}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
                {procs.length === 0 && <p className="px-3 py-8 text-center text-small text-muted">{busy === 'procs' ? 'Читаю процессы…' : 'Список пуст.'}</p>}
              </Card>
            </div>
          )}

          {tool === 'apps' && (
            <>
              <p className="px-1 text-small text-muted">Установка идёт через winget. Если программа уже стоит, ничего не изменится.</p>
              <div className="grid grid-cols-2 gap-3 max-[780px]:grid-cols-1">
                {catalog.map((pkg) => (
                  <div key={pkg.id} className="row flex h-[72px] items-center justify-between gap-4 px-4">
                    <div className="min-w-0">
                      <p className="ellipsis text-body font-medium text-ink">
                        {pkg.name} <span className="ml-1 text-small font-normal text-faint">{pkg.category}</span>
                      </p>
                      <p className="ellipsis text-small text-muted" title={pkg.description}>
                        {pkg.description}
                      </p>
                    </div>
                    <button type="button" className="btn btn-sm shrink-0" disabled={busy !== null} onClick={() => void run(`app:${pkg.id}`, () => api!.installCatalogApp(pkg.id))}>
                      {busy === `app:${pkg.id}` ? (
                        <>
                          <Spinner className="h-3.5 w-3.5" />
                          Устанавливаю…
                        </>
                      ) : (
                        'Установить'
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}

          {tool === 'ready' && (
            <>
              <div className="grid grid-cols-2 gap-4 max-[780px]:grid-cols-1">
                {[
                  { title: 'Microsoft Visual C++ 2015–2022 (x64)', text: 'Нужен большинству современных игр и программ', ok: ready?.vcInstalled },
                  { title: 'DirectX End-User Runtime (июнь 2010)', text: 'Нужен старым играм, которые ищут d3dx9 и похожие файлы', ok: ready?.directXOk }
                ].map((item) => (
                  <Card key={item.title}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-body font-semibold text-ink">{item.title}</p>
                        <p className="mt-1 text-small text-muted">{item.text}</p>
                      </div>
                      <span className={`pill ${item.ok === undefined ? '' : item.ok ? '!text-ok' : '!text-warn'}`}>
                        {item.ok === undefined ? 'Проверяю…' : item.ok ? 'Установлено' : 'Не найдено'}
                      </span>
                    </div>
                  </Card>
                ))}
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy !== null || (!!ready && ready.vcInstalled && ready.directXOk)}
                onClick={() =>
                  void run('ready', async () => {
                    const r = await api!.installGameReadyLibraries()
                    api!.checkGameReadyStatus().then(setReady).catch(() => {})
                    return r
                  })
                }
              >
                {busy === 'ready' ? <Spinner className="h-4 w-4" /> : null}
                {ready && ready.vcInstalled && ready.directXOk ? 'Всё установлено' : 'Установить недостающее'}
              </button>
            </>
          )}

          {tool === 'profile' && (
            <div className="grid grid-cols-2 gap-4 max-[780px]:grid-cols-1">
              <Card title="Что включится">
                <ul className="space-y-3 text-small text-muted">
                  <li className="flex gap-3">
                    <Zap className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                    <span>
                      <b className="block text-body font-medium text-ink">Схема питания «Максимальная производительность»</b>
                      Процессор не снижает частоту в простое.
                    </span>
                  </li>
                  <li className="flex gap-3">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                    <span>
                      <b className="block text-body font-medium text-ink">Точные таймеры ядра</b>
                      Работают после перезагрузки компьютера.
                    </span>
                  </li>
                </ul>
                <button
                  type="button"
                  className="btn btn-primary mt-5 self-start"
                  disabled={busy !== null}
                  onClick={() => (isPro ? void run('profile', () => api!.activateGameProfile()) : onOpenProModal())}
                >
                  {busy === 'profile' ? <Spinner className="h-4 w-4" /> : <Flame className="h-4 w-4" />}
                  {isPro ? 'Включить игровой профиль' : 'Нужна лицензия PRO'}
                </button>
              </Card>
              <Card title="На что обратить внимание">
                <div className="flex gap-3 text-small leading-relaxed text-muted">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
                  <p>
                    Профиль увеличивает энергопотребление и нагрев, поэтому для ноутбуков на батарее он не подходит. Вернуть обычную схему можно в параметрах электропитания Windows.
                  </p>
                </div>
              </Card>
            </div>
          )}

          {tool === 'steam' && (
            <div className="grid grid-cols-2 gap-4 max-[780px]:grid-cols-1">
              <Card
                title="Состояние Steam"
                aside={
                  <span className={`pill ${steam?.running ? '!text-ok' : ''}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${steam?.running ? 'bg-ok' : 'bg-white/30'}`} />
                    {!steam ? 'Проверяю…' : steam.running ? 'Запущен' : 'Не запущен'}
                  </span>
                }
              >
                <dl className="space-y-3 text-body">
                  <div className="flex items-baseline justify-between gap-4">
                    <dt className="text-muted">Установлен</dt>
                    <dd className="text-ink">{!steam ? '…' : steam.installed ? 'Да' : 'Не найден'}</dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4">
                    <dt className="text-muted">Память процессов Steam</dt>
                    <dd className="num text-ink">{steam?.running ? formatMb(steam.ramMb) : '—'}</dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4">
                    <dt className="shrink-0 text-muted">Путь к steam.exe</dt>
                    <dd className="mono ellipsis text-small text-ink" title={steam?.path}>
                      {steam?.path || '—'}
                    </dd>
                  </div>
                </dl>
                <p className="mt-auto border-t border-white/[0.07] pt-4 text-small text-muted">
                  Показатели обновляются каждые несколько секунд. Параметры запуска действуют только при старте Steam: если он уже запущен, закройте его и запустите отсюда.
                </p>
              </Card>
              <Card title="Параметры запуска">
                <ul className="divide-y divide-white/[0.07]">
                  {STEAM_OPTIONS.map((o) => (
                    <li key={o.id} className="flex items-center justify-between gap-4 py-3 first:pt-0">
                      <div className="min-w-0">
                        <p className="text-body font-medium text-ink">{o.title}</p>
                        <p className="text-small text-muted">{o.text}</p>
                      </div>
                      <Switch
                        checked={steamFlags.includes(o.id)}
                        label={o.title}
                        onChange={() => setSteamFlags((f) => (f.includes(o.id) ? f.filter((x) => x !== o.id) : [...f, o.id]))}
                      />
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="btn btn-primary mt-3 self-start"
                  disabled={busy !== null || steam?.installed === false}
                  onClick={() => void run('steam', () => api!.launchSteamLite(steamFlags))}
                >
                  {busy === 'steam' ? <Spinner className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  Запустить Steam
                </button>
                {steam?.running && <p className="mt-3 text-cap text-faint">Steam уже запущен: параметры применятся после его перезапуска.</p>}
              </Card>
            </div>
          )}

          {tool === 'godmode' && (
            <>
              <div className="grid grid-cols-4 gap-3 max-[1250px]:grid-cols-2">
                {PANELS.map((p) => {
                  const PIcon = p.icon
                  return (
                    <button key={p.id} type="button" className="row flex h-[72px] items-center gap-3 px-4 text-left" onClick={() => void run(`panel:${p.id}`, () => api!.openWindowsPanel(p.id))}>
                      <span className="tile tile-accent">
                        <PIcon className="h-5 w-5" />
                      </span>
                      <span className="min-w-0">
                        <span className="ellipsis block text-body font-medium text-ink">{p.title}</span>
                        <span className="ellipsis block text-small text-muted">{p.text}</span>
                      </span>
                    </button>
                  )
                })}
              </div>
              <p className="px-1 text-small text-muted">
                Папка «GodMode» создаётся на рабочем столе: в ней собраны сотни настроек Windows, которые обычно разбросаны по панели управления и параметрам.
              </p>
            </>
          )}
        </section>
      </div>
      {toast}
    </div>
  )
}

/** Баланс процессора и видеокарты: вердикт, шкала с ползунком и характеристики. */
function BalanceView({ info }: { info: BottleneckInfo }) {
  const lean = Math.max(-40, Math.min(40, info.cpuScore - info.gpuScore))
  const pos = 50 + (lean / 40) * 45
  const target = TARGET_LABEL[info.target]
  const gpuFarBehind = info.gpuScore + 30 < info.cpuScore
  const verdict =
    info.bottleneckComponent === 'balanced'
      ? { text: `Отличный баланс для ${target}`, ok: true }
      : info.bottleneckComponent === 'gpu'
        ? { text: gpuFarBehind ? 'Видеокарта заметно слабее процессора' : 'Упор в видеокарту — норма для игр', ok: !gpuFarBehind }
        : { text: 'Упор в процессор: видеокарта недогружена', ok: false }
  const VIcon = verdict.ok ? CheckCircle2 : AlertTriangle
  const toneCls = verdict.ok ? 'border-ok/35 bg-ok/[0.08] text-ok' : 'border-warn/40 bg-warn/[0.08] text-warn'

  return (
    <div className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] gap-4 max-[1180px]:grid-cols-1">
      <div className="surface-raised flex flex-col p-6">
        <span className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-body font-semibold ${toneCls}`}>
          <VIcon className="h-4 w-4" />
          {verdict.text}
        </span>
        {info.bottleneckPercent > 0 && (
          <p className="mt-3 text-small text-muted">
            Разница между компонентами около {info.bottleneckPercent}%: {info.bottleneckComponent === 'gpu' ? 'видеокарта загружается полностью раньше процессора.' : 'процессор не успевает подавать кадры видеокарте.'}
          </p>
        )}

        <div className="mt-6 grid grid-cols-2 gap-6">
          {[
            { icon: Cpu, label: 'Процессор', model: info.cpuModel, score: info.cpuScore },
            { icon: Monitor, label: 'Видеокарта', model: info.gpuModel, score: info.gpuScore }
          ].map((c) => (
            <div key={c.label} className="min-w-0">
              <div className="flex items-center gap-2 text-small text-muted">
                <c.icon className="h-4 w-4" />
                {c.label}
              </div>
              <p className="ellipsis mt-1.5 text-body font-semibold text-ink" title={c.model}>
                {c.model}
              </p>
              <div className="mt-2.5 flex items-center gap-3">
                <div className="progress flex-1">
                  <i style={{ width: `${c.score}%` }} />
                </div>
                <span className="num w-8 text-right text-small font-medium text-ink">{c.score}</span>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-auto pt-7">
          <div className="track">
            <span className="track-pin is-accent" style={{ left: `${pos}%` }} aria-label="Положение баланса" />
          </div>
          <div className="track-scale">
            <span>Упор в процессор</span>
            <span>Баланс</span>
            <span>Упор в видеокарту</span>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-4">
          <div className="surface-raised p-5">
            <p className="text-small text-muted">Оперативная память</p>
            <p className="display num mt-1.5 text-metric font-bold text-ink">{info.ramGb} ГБ</p>
            <p className="mt-1 text-small text-faint">{info.ramGb >= 16 ? 'Достаточно для игр' : 'Маловато для игр'}</p>
          </div>
          <div className="surface-raised p-5">
            <p className="text-small text-muted">Хватит для</p>
            <p className="display mt-1.5 text-metric font-bold text-ink">{target}</p>
            <p className="mt-1 text-small text-faint">по классу видеокарты</p>
          </div>
        </div>
        <Card title="Рекомендации" className="flex-1">
          <ul className="space-y-2 text-small leading-relaxed text-muted">
            {info.recommendations.map((r, i) => (
              <li key={i} className="flex gap-2.5">
                <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                <span>{r}</span>
              </li>
            ))}
          </ul>
          <p className="mt-auto pt-4 text-cap text-faint">Это оценка по модели, а не замер в игре: реальный баланс зависит от игры и настроек графики.</p>
        </Card>
      </div>
    </div>
  )
}

export default memo(Tools)
