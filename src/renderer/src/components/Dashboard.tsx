import { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Bot,
  ChevronRight,
  Cpu,
  Gauge,
  HardDrive,
  Infinity as InfinityIcon,
  MemoryStick,
  Monitor,
  Network,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Sparkles,
  Users,
  Wand2,
  Wrench,
  type LucideIcon
} from 'lucide-react'
import type { AdminState, CrashInfo, DriveInfo, PerfData } from '@shared/types'
import { CHANGELOG, type ChangeItem } from '../lib/changelog'
import { formatBytes } from '../lib/format'
import type { NavId } from '../lib/nav'
import { requestTool } from '../lib/nav-intent'
import { buildTips } from '../lib/tips'
import { usePageVisible } from '../lib/usePageVisible'
import { useUpdateCheck } from '../lib/useUpdateCheck'
import { refreshTuning, useTuning } from '../lib/useTuning'
import { useDashboardSpecs } from './DashboardContext'
import { useToast } from './ui'

interface Props {
  active: boolean
  adminState: AdminState
  onNavigate: (id: NavId) => void
  onOpenProModal: () => void
}

function levelOf(value: number): string {
  if (value >= 80) return 'Отличный уровень'
  if (value >= 50) return 'Хороший уровень'
  return 'Требует настройки'
}

/** Тон полосы нагрузки: до `calm` процентов всё спокойно, выше `crit` критично, между ними внимание. */
function toneOf(percent: number, calm: number, crit: number): 'calm' | 'warn' | 'crit' {
  return percent > crit ? 'crit' : percent >= calm ? 'warn' : 'calm'
}

/**
 * Спидометр оптимизации: дуга 240°, деления и стрелка. Значение — оценка настроек системы (доля применённых
 * рекомендаций). Дуга и стрелка двигаются стилем (transform и dasharray), перерисовки DOM нет.
 */
const G_CX = 110
const G_CY = 112
const G_R = 78
const G_START = 150
const G_SWEEP = 240
const polar = (deg: number, r: number): [number, number] => [G_CX + r * Math.cos((deg * Math.PI) / 180), G_CY + r * Math.sin((deg * Math.PI) / 180)]
const GAUGE_TICKS = Array.from({ length: 25 }, (_, i) => {
  const deg = G_START + (G_SWEEP * i) / 24
  const major = i % 6 === 0
  const [x1, y1] = polar(deg, G_R + 9)
  const [x2, y2] = polar(deg, G_R + (major ? 17 : 13))
  return { x1, y1, x2, y2, major }
})
const [G_X0, G_Y0] = polar(G_START, G_R)
const [G_X1, G_Y1] = polar(G_START + G_SWEEP, G_R)

function PerfGauge({ value, mode, replay }: { value: number | null; mode: string; replay: number }) {
  const target = Math.max(0, Math.min(100, value ?? 0))
  const [display, setDisplay] = useState(0)
  const displayRef = useRef(0)
  const targetRef = useRef(target)
  const rafRef = useRef(0)
  const timerRef = useRef(0)
  const sequenceRef = useRef(false)
  const lastReplayRef = useRef(replay)
  targetRef.current = target

  const animateTo = useCallback((to: number, duration: number, done?: () => void) => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    if (timerRef.current) {
      window.clearTimeout(timerRef.current)
      timerRef.current = 0
    }
    const from = displayRef.current
    const started = performance.now()
    const tick = (now: number): void => {
      const p = Math.min(1, (now - started) / duration)
      // Плавный разгон и торможение: стрелка не «дёргается» на старте и мягко
      // останавливается на нуле/целевом значении.
      const eased = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2
      const next = from + (to - from) * eased
      displayRef.current = next
      setDisplay(next)
      if (p < 1) rafRef.current = requestAnimationFrame(tick)
      else {
        rafRef.current = 0
        done?.()
      }
    }
    rafRef.current = requestAnimationFrame(tick)
  }, [])

  useEffect(() => {
    if (replay !== lastReplayRef.current) {
      lastReplayRef.current = replay
      // «Проверить заново»: сначала честно падаем с текущих процентов до нуля,
      // короткая пауза, затем поднимаемся к актуальной оценке.
      sequenceRef.current = true
      animateTo(0, 430, () => {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = 0
          animateTo(targetRef.current, 920, () => {
            sequenceRef.current = false
          })
        }, 100)
      })
      return
    }
    // Первый заход и обычное обновление данных: плавно к новому значению.
    if (!sequenceRef.current) animateTo(target, 850)
  }, [replay, target, animateTo])

  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      if (timerRef.current) window.clearTimeout(timerRef.current)
    },
    []
  )

  const v = display
  return (
    <div className="gauge" role="img" aria-label={value === null ? 'Оценка оптимизации: читаю настройки' : `Оценка оптимизации: ${Math.round(target)} из 100`}>
      <svg viewBox="0 0 220 176" className="h-full w-full" aria-hidden="true">
        <circle cx={G_CX} cy={G_CY} r={G_R - 14} fill="#0f1218" stroke="#1e2533" />
        {GAUGE_TICKS.map((k, i) => (
          <line key={i} x1={k.x1} y1={k.y1} x2={k.x2} y2={k.y2} stroke={k.major ? '#475569' : '#334155'} strokeWidth={k.major ? 2 : 1} strokeLinecap="round" />
        ))}
        <path d={`M ${G_X0} ${G_Y0} A ${G_R} ${G_R} 0 1 1 ${G_X1} ${G_Y1}`} fill="none" stroke="#1e2533" strokeWidth="6" strokeLinecap="round" />
        <path
          d={`M ${G_X0} ${G_Y0} A ${G_R} ${G_R} 0 1 1 ${G_X1} ${G_Y1}`}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="6"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${Math.max(0.5, v)} 100`}
        />
        <g style={{ transformOrigin: `${G_CX}px ${G_CY}px`, transform: `rotate(${2.4 * v - 120}deg)` }}>
          <path d={`M ${G_CX - 3.5} ${G_CY} L ${G_CX} ${G_CY - G_R + 6} L ${G_CX + 3.5} ${G_CY} Z`} fill="#e5e7eb" />
        </g>
        <circle cx={G_CX} cy={G_CY} r="9" fill="#10131a" stroke="var(--accent)" strokeWidth="2.5" />
        <text x={G_CX} y="148" textAnchor="middle" className="gauge-num">
          {value === null ? '…' : `${Math.round(v)}%`}
        </text>
      </svg>
      <span className="gauge-badge">{mode}</span>
    </div>
  )
}

interface ToolCardDef {
  title: string
  text: string
  icon: LucideIcon
  badge: string
  go: () => void
}

function Dashboard({ active, adminState, onNavigate, onOpenProModal }: Props) {
  const api = window.electronAPI
  const { data, loading, refresh } = useTuning()
  const { specs, setSpecs } = useDashboardSpecs()
  const [perf, setPerf] = useState<PerfData | null>(null)
  const [gpuLoad, setGpuLoad] = useState<number | null>(null)
  const [sysCpu, setSysCpu] = useState<number | null>(null)
  const [diskLoad, setDiskLoad] = useState<number | null>(null)
  const [drives, setDrives] = useState<DriveInfo[]>([])
  const [crash, setCrash] = useState<CrashInfo | null>(null)
  const [startupCount, setStartupCount] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [gaugeReplay, setGaugeReplay] = useState(0)
  const [tipIndex, setTipIndex] = useState(0)
  const { show } = useToast()
  const { checking, check } = useUpdateCheck()
  const visible = usePageVisible()
  const haveSpecs = useRef(specs !== null)

  // Один раз собираем то, что почти не меняется. Порядок важен: сначала быстрое и главное (оценка настроек),
  // тяжёлое (характеристики, автозагрузка) уже после неё, чтобы не конкурировать за процессор при запуске.
  useEffect(() => {
    if (!api) return
    let alive = true
    let delayed = 0
    api.listDrives().then((d) => alive && setDrives(d)).catch(() => {})
    api.getCrashInfo().then((c) => alive && setCrash(c)).catch(() => {})
    void refreshTuning().then(() => {
      if (!alive) return
      // Характеристики и автозагрузка — вторичные карточки. Даём первому кадру и
      // оценке настроек спокойно встать, а тяжёлые PowerShell-чтения запускаем позже.
      delayed = window.setTimeout(() => {
        if (!alive) return
        // Считаем только программы (реестр и папки автозагрузки): службы и задачи видны на странице «Автозагрузка».
        api
          .listStartup()
          .then((l) => alive && setStartupCount(l.filter((e) => e.enabled && (e.kind === 'registry' || e.kind === 'file')).length))
          .catch(() => {})
        if (!haveSpecs.current) {
          api
            .getSystemSpecs()
            .then((s) => {
              if (!alive) return
              haveSpecs.current = true
              setSpecs(s)
            })
            .catch(() => {})
        }
      }, 1400)
    })
    return () => {
      alive = false
      window.clearTimeout(delayed)
    }
  }, [api, setSpecs])

  // Живая нагрузка нужна, только пока «Обзор» открыт и окно видно.
  useEffect(() => {
    if (!api || !active || !visible) return
    let alive = true
    api.startPerf(1000).then((first) => alive && first && setPerf(first)).catch(() => {})
    const offPerf = api.onPerfTick((p) => alive && setPerf(p))
    // Один опрос счётчиков Windows даёт сразу видеокарту, процессор (как в Диспетчере задач) и нагрузку диска.
    // Стартуем не в первом кадре: startup-чтения уже занимают PowerShell-хост.
    const gpuTimer = window.setTimeout(() => {
      if (alive) void api.startGpuPoll(2200).catch(() => {})
    }, 1600)
    const offGpu = api.onGpuTick((t) => {
      if (!alive) return
      setGpuLoad(t.load)
      setSysCpu(t.cpu)
      setDiskLoad(t.disk)
    })
    return () => {
      alive = false
      window.clearTimeout(gpuTimer)
      offPerf()
      offGpu()
      api.stopPerf().catch(() => {})
      api.stopGpuPoll().catch(() => {})
    }
  }, [api, active, visible])

  const todo = useMemo(() => (data ? data.tweaks.filter((t) => t.recommended && t.available && !t.enabled) : []), [data])
  const freeTodo = useMemo(() => todo.filter((t) => !t.pro || adminState.isPro), [todo, adminState.isPro])
  const blockedByAdmin = !!data && !data.elevated && freeTodo.some((t) => t.needsAdmin)

  const applyRecommended = useCallback(async () => {
    if (!api || freeTodo.length === 0) return
    setBusy(true)
    try {
      const res = await api.setTweaks(freeTodo.map((t) => ({ id: t.id, enabled: true })))
      const ok = res.filter((r) => r.ok).length
      const needAdmin = res.some((r) => r.needsAdmin)
      const restart = res.some((r) => r.ok && r.needsRestart)
      if (ok === 0 && needAdmin) show('Для этих твиков нужны права администратора. Перезапустите программу от имени администратора.', true)
      else
        show(
          `Применено: ${ok} из ${res.length}.` +
            (needAdmin ? ' Часть твиков требует прав администратора.' : '') +
            (restart ? ' Некоторые изменения вступят в силу после перезагрузки.' : '')
        )
    } catch {
      show('Не удалось применить твики.', true)
    } finally {
      setBusy(false)
      await refreshTuning(true)
    }
  }, [api, freeTodo, show])

  const relaunch = useCallback(async () => {
    const res = await api?.relaunchAsAdmin?.()
    if (res && !res.ok) show(res.error ?? 'Не удалось перезапустить от имени администратора.', true)
  }, [api, show])

  const deleteDumps = useCallback(async () => {
    const r = await api?.deleteCrashDumps()
    if (r) show(r.ok ? `Удалено файлов: ${r.deleted}` : (r.error ?? 'Не удалось удалить'), !r.ok)
    api?.getCrashInfo().then(setCrash).catch(() => {})
  }, [api, show])

  const score = data?.score
  const ramUsed = perf ? perf.totalMem - perf.freeMem : 0
  const ramPercent = perf ? (ramUsed / perf.totalMem) * 100 : null
  // Процессор: счётчик Windows (как в Диспетчере задач); пока его нет, доля времени простоя из perf.
  const cpuLoad = sysCpu ?? (perf ? perf.cpu : null)
  const sysDrive = drives.find((d) => d.id.toUpperCase().startsWith('C')) ?? drives[0]
  const diskPercent = sysDrive ? ((sysDrive.size - sysDrive.free) / sysDrive.size) * 100 : null

  const tips = useMemo(
    () =>
      buildTips({
        elevated: data ? data.elevated : null,
        todoCount: freeTodo.length,
        startupCount,
        // Совет про память не должен прыгать от каждого тика: берём значение, округлённое до десятков.
        ramPercent: ramPercent === null ? null : Math.floor(ramPercent / 10) * 10,
        diskPercent: diskPercent === null ? null : Math.floor(diskPercent / 5) * 5,
        isPro: adminState.isPro
      }),
    [data, freeTodo.length, startupCount, ramPercent, diskPercent, adminState.isPro]
  )
  const tip = tips[tipIndex % tips.length]

  const toolCards: ToolCardDef[] = [
    { title: 'Сеть и DNS', text: 'Пинг-тест и смена DNS', icon: Network, badge: 'DNS OPTIMIZER', go: () => { requestTool('network'); onNavigate('tools') } },
    { title: 'Процессы и ОЗУ', text: 'Освободить память', icon: MemoryStick, badge: ramPercent === null ? 'RAM CLEANER' : `RAM CLEANER · ${Math.round(ramPercent)}%`, go: () => { requestTool('processes'); onNavigate('tools') } },
    { title: 'Твики задержки', text: 'Игровой профиль', icon: Gauge, badge: 'LOW LATENCY · 0.5 ms', go: () => onNavigate('tweaks') },
    { title: 'Режим Бога', text: 'Системные утилиты', icon: Wand2, badge: 'GODMODE · 8 PANELS', go: () => { requestTool('godmode'); onNavigate('tools') } }
  ]

  const gpuName = specs?.gpus.find((g) => g.kind === 'dedicated')?.model ?? specs?.gpus[0]?.model
  const cpuTitle = specs ? `${specs.cpu}, потоков: ${specs.logicalCores}` : 'Процессор'
  const ramSub = perf ? `${formatBytes(ramUsed)} из ${formatBytes(perf.totalMem)}` : ' '
  const diskSub = sysDrive && diskPercent !== null ? `${sysDrive.id.slice(0, 2).toUpperCase()} занято ${Math.round(diskPercent)}%` : ' '
  const ramTitle = perf ? `Занято ${formatBytes(ramUsed)} из ${formatBytes(perf.totalMem)}, свободно ${formatBytes(perf.totalMem - ramUsed)}` : 'Оперативная память'
  const diskTitle = sysDrive ? `Занято ${formatBytes(sysDrive.size - sysDrive.free)} из ${formatBytes(sysDrive.size)}, свободно ${formatBytes(sysDrive.free)}` : 'Системный диск'

  // Новости сервера или встроенный журнал: одна плашка на изменение, с тегом и датой.
  const feed = useMemo<ChangeItem[]>(() => {
    const fromServer = adminState.news.flatMap((n) => n.lines.map((text): ChangeItem => ({ date: n.date, version: '', tag: 'UPDATE', text })))
    return fromServer.length > 0 ? fromServer : CHANGELOG
  }, [adminState.news])
  const until = adminState.license.expiresAt ? new Date(adminState.license.expiresAt * 1000).toLocaleDateString('ru-RU') : null

  // Главная кнопка «героя» зависит от состояния: права, оставшиеся рекомендации, PRO-рекомендации.
  const proOnly = todo.length > freeTodo.length && freeTodo.length === 0
  const heroAction = blockedByAdmin
    ? { label: 'Нужны права администратора', run: () => void relaunch(), disabled: false }
    : proOnly
      ? { label: 'Что даёт PRO', run: onOpenProModal, disabled: false }
      : freeTodo.length > 0
        ? { label: busy ? 'Применяю…' : 'Начать оптимизацию', run: () => void applyRecommended(), disabled: busy }
        : { label: 'Начать оптимизацию', run: () => onNavigate('cleaner'), disabled: !data && loading }

  return (
    <div className="relative z-10 flex min-h-full flex-col px-5 pt-1 pb-6">
      <div className="dash flex-1">
        {/* Ряд 1: три показателя слева, нагрузка железа справа — одинаковая высота. */}
        <section className="dash-stats" aria-label="Сводка">
          <div className="stat stat-accent">
            <div className="stat-head">
              <span className="stat-ico stat-ico-accent">
                <Rocket className="h-4 w-4" />
              </span>
              <span className="stat-label">Оптимизация</span>
            </div>
            <p className="stat-num num">{score ? `${Math.round(score.value)}%` : '…'}</p>
            <div className="stat-foot">
              <div className="progress">
                <i style={{ width: `${Math.max(2, score?.value ?? 0)}%` }} />
              </div>
              <p className="stat-note">{score ? `${levelOf(score.value)} · ${score.applied} из ${score.total}` : 'Читаю настройки…'}</p>
            </div>
          </div>

          <div className="stat">
            <div className="stat-head">
              <span className="stat-ico">
                <Users className="h-4 w-4" />
              </span>
              <span className="stat-label">Сообщество</span>
            </div>
            <p className="stat-num num">{adminState.totalOptimizations > 0 ? adminState.totalOptimizations.toLocaleString('ru-RU') : '—'}</p>
            <div className="stat-foot">
              <p className="stat-note">
                {adminState.serverOnline
                  ? `Оптимизаций · установок: ${adminState.totalUsers.toLocaleString('ru-RU')}`
                  : 'Появится при связи с сервером'}
              </p>
            </div>
          </div>

          <div className="stat">
            <div className="stat-head">
              <span className="stat-ico">
                <Sparkles className="h-4 w-4" />
              </span>
              <span className="stat-label">Лицензия</span>
            </div>
            <p className="stat-num flex items-center gap-1.5 text-accent">
              {adminState.isPro ? (
                <>
                  PRO <InfinityIcon className="h-7 w-7" strokeWidth={2.6} />
                </>
              ) : (
                'Free'
              )}
            </p>
            <div className="stat-foot flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
              <p className="stat-note whitespace-nowrap">{adminState.isPro ? (until ? `До ${until}` : 'Бессрочная') : 'Бесплатная'}</p>
              <button type="button" className="cap-btn cap-sm" onClick={() => onNavigate('settings')}>
                Параметры PRO
              </button>
            </div>
          </div>
        </section>

        <section className="panel dash-tele" aria-label="Нагрузка">
          <div className="tele" title={cpuTitle}>
            <p className="tele-name">
              <Cpu className="h-3.5 w-3.5" /> CPU
            </p>
            <p className="tele-val num">{cpuLoad !== null ? `${Math.round(cpuLoad)}%` : '—'}</p>
            <div className="progress" data-tone={toneOf(cpuLoad ?? 0, 70, 90)}>
              <i style={{ width: `${Math.min(100, Math.max(0, cpuLoad ?? 0))}%` }} />
            </div>
            <p className="tele-sub">{specs ? `${specs.logicalCores} потоков` : ' '}</p>
          </div>
          <div className="tele" title={gpuName ?? 'Видеокарта'}>
            <p className="tele-name">
              <Monitor className="h-3.5 w-3.5" /> GPU
            </p>
            <p className="tele-val num">{gpuLoad !== null ? `${Math.round(gpuLoad)}%` : '—'}</p>
            <div className="progress" data-tone={toneOf(gpuLoad ?? 0, 70, 90)}>
              <i style={{ width: `${Math.min(100, Math.max(0, gpuLoad ?? 0))}%` }} />
            </div>
            <p className="tele-sub">{gpuName ?? ' '}</p>
          </div>
          <div className="tele" title={ramTitle}>
            <p className="tele-name">
              <MemoryStick className="h-3.5 w-3.5" /> RAM
            </p>
            <p className="tele-val num">{ramPercent !== null ? `${Math.round(ramPercent)}%` : '—'}</p>
            <div className="progress" data-tone={toneOf(ramPercent ?? 0, 80, 85)}>
              <i style={{ width: `${Math.min(100, Math.max(0, ramPercent ?? 0))}%` }} />
            </div>
            <p className="tele-sub">{ramSub}</p>
          </div>
          <div className="tele" title={diskTitle}>
            <p className="tele-name">
              <HardDrive className="h-3.5 w-3.5" /> SSD
            </p>
            <p className="tele-val num">{diskLoad !== null ? `${Math.round(diskLoad)}%` : '—'}</p>
            <div className="progress" data-tone={toneOf(diskLoad ?? 0, 70, 90)}>
              <i style={{ width: `${Math.min(100, Math.max(0, diskLoad ?? 0))}%` }} />
            </div>
            <p className="tele-sub">{diskSub}</p>
          </div>
        </section>

        {/* Ряд 2: hero слева, журнал справа — растягиваются вместе на всю свободную высоту. */}
        <section className="hero" aria-label="Оптимизация">
          <div className="hero-top">
            <div className="min-w-0">
              <h2 className="hero-title brand">
                CULT<span>+</span>CLEANER
              </h2>
              <p className="hero-sub">Повышает FPS в играх, очищает систему от мусора и снижает задержки Windows до возможного минимума</p>
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <button type="button" className="hero-cta" onClick={heroAction.run} disabled={heroAction.disabled}>
                  {heroAction.label}
                  <ArrowRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  className="cap-btn"
                  onClick={() => {
                    setGaugeReplay((n) => n + 1)
                    void refresh(true)
                  }}
                  disabled={loading}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                  {loading ? 'Проверяю…' : 'Проверить заново'}
                </button>
              </div>
            </div>
            <PerfGauge value={score ? score.value : null} mode={score ? levelOf(score.value) : 'Читаю настройки'} replay={gaugeReplay} />
          </div>

          <div className="spec-row" aria-label="Ваш компьютер">
            <div className="spec" title={specs?.cpu}>
              <p className="spec-label">
                <Cpu className="h-3.5 w-3.5" /> Процессор
              </p>
              <p className="spec-val break-words">{specs?.cpu ?? '…'}</p>
              <p className="spec-sub break-words">{specs ? `${specs.physicalCores} ядер · ${specs.logicalCores} потоков` : ' '}</p>
            </div>
            <div className="spec" title={gpuName}>
              <p className="spec-label">
                <Monitor className="h-3.5 w-3.5" /> Видеокарта
              </p>
              <p className="spec-val break-words">{gpuName ?? '…'}</p>
              <p className="spec-sub break-words">{specs ? `Найдено: ${specs.gpus.length}` : ' '}</p>
            </div>
            <div className="spec">
              <p className="spec-label">
                <MemoryStick className="h-3.5 w-3.5" /> Память
              </p>
              <p className="spec-val break-words">{specs ? formatBytes(specs.totalMem) : perf ? formatBytes(perf.totalMem) : '…'}</p>
              <p className="spec-sub break-words">{specs && specs.ramSpeed > 0 ? `${specs.ramSticks} шт. · ${specs.ramSpeed} МГц` : ' '}</p>
            </div>
            <div className="spec" title={specs?.os}>
              <p className="spec-label">
                <HardDrive className="h-3.5 w-3.5" /> Система
              </p>
              <p className="spec-val break-words">{specs?.os ?? '…'}</p>
              <p className="spec-sub break-words">{sysDrive ? `Диск C: свободно ${formatBytes(sysDrive.free)}` : ' '}</p>
            </div>
          </div>

          <ul className="hero-rows">
            <li className="hero-row">
              <ShieldCheck className="h-[18px] w-[18px] shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <p className="text-body font-bold text-ink">
                  {!data ? 'Проверяю рекомендации…' : todo.length === 0 ? 'Все рекомендации применены' : `Рекомендации не применены: ${todo.length}`}
                </p>
                <p className="text-cap font-semibold text-muted">
                  {!data
                    ? 'Читаю настройки Windows.'
                    : todo.length === 0
                      ? 'Приватность и базовая производительность настроены.'
                      : todo.length > freeTodo.length
                        ? `Из них ${todo.length - freeTodo.length} доступно в PRO.`
                        : 'Приватность, лишние фоновые задачи и производительность.'}
                </p>
              </div>
              <button type="button" className="cap-btn" onClick={() => onNavigate('tweaks')}>
                Твики
              </button>
            </li>
            <li className="hero-row">
              <Sparkles className="h-[18px] w-[18px] shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <p className="text-body font-bold text-ink">Временные файлы и кэши</p>
                <p className="text-cap font-semibold text-muted">Проверка ничего не удаляет: сначала покажет, что можно освободить.</p>
              </div>
              <button type="button" className="cap-btn" onClick={() => onNavigate('cleaner')}>
                Проверить
              </button>
            </li>
            <li className="hero-row">
              <Rocket className="h-[18px] w-[18px] shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <p className="text-body font-bold text-ink">{startupCount === null ? 'Автозагрузка' : `Вместе с Windows запускается ${startupCount}`}</p>
                <p className="text-cap font-semibold text-muted">Лишние программы замедляют включение компьютера.</p>
              </div>
              <button type="button" className="cap-btn" onClick={() => onNavigate('autostart')}>
                Открыть
              </button>
            </li>
            <li className="hero-row">
              <Wrench className="h-[18px] w-[18px] shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <p className="text-body font-bold text-ink">Исправления Windows</p>
                <p className="text-cap font-semibold text-muted">Проверка служб, печати, сети и компонентов, которые часто ломают чистильщики.</p>
              </div>
              <button type="button" className="cap-btn" onClick={() => onNavigate('fixes')}>
                Проверить
              </button>
            </li>
            {crash && crash.ok && crash.count > 0 && (
              <li className="hero-row">
                <HardDrive className="h-[18px] w-[18px] shrink-0 text-accent" />
                <div className="min-w-0 flex-1">
                  <p className="text-body font-bold text-ink">Дампы падений: {formatBytes(crash.bytes)}</p>
                  <p className="text-cap font-semibold text-muted">Файлов: {crash.count}. Нужны только при разборе сбоев.</p>
                </div>
                <button type="button" className="cap-btn" onClick={() => void deleteDumps()}>
                  Удалить
                </button>
              </li>
            )}
          </ul>
        </section>

        <section className="panel dash-news" aria-label="Журнал обновлений">
          <div className="panel-head">
            <h2 className="panel-title">Журнал обновлений</h2>
            <button type="button" className="cap-btn cap-sm" onClick={() => void check()} disabled={checking}>
              <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
              Проверить
            </button>
          </div>
          {/* Список прокручивается внутри блока и не растягивает ряд: высоту задаёт hero слева. */}
          <div className="relative min-h-0 flex-1">
            <ul className="thin-scroll absolute inset-0 space-y-1.5 overflow-y-auto pr-1">
              {feed.map((n, i) => (
                <li key={i} className="news-item">
                  <div className="flex items-center gap-2">
                    <span className="news-tag" data-tag={n.tag}>
                      {n.tag}
                    </span>
                    <span className="news-date num truncate">
                      {n.date}
                      {n.version ? ` · v${n.version}` : ''}
                    </span>
                  </div>
                  <p className="news-text">{n.text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Ряд 3: быстрые инструменты слева, совет ИИ справа — одна высота. */}
        <section className="panel dash-tools" aria-label="Быстрые инструменты">
          <div className="panel-head">
            <h2 className="panel-title">Быстрые инструменты</h2>
            <button type="button" className="link-btn" onClick={() => onNavigate('tools')}>
              Все инструменты <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="tools-grid">
            {toolCards.map((c) => (
              <button key={c.title} type="button" className="tool-card" onClick={c.go}>
                <c.icon className="tool-deco" strokeWidth={1.1} aria-hidden="true" />
                <span className="flex items-start justify-between gap-2">
                  <span className="tool-glyph" aria-hidden="true">
                    <c.icon className="h-5 w-5" strokeWidth={1.9} />
                  </span>
                  <ArrowUpRight className="tool-arrow h-4 w-4" aria-hidden="true" />
                </span>
                <span className="mt-auto block min-w-0 text-left">
                  <span className="block truncate text-[14px] font-bold text-ink">{c.title}</span>
                  <span className="block text-small font-semibold text-muted">{c.text}</span>
                  <span className="tool-badge mt-2">{c.badge}</span>
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className="panel tips" aria-label="Советы ИИ-ассистента">
          <div className="panel-head">
            <h2 className="panel-title flex min-w-0 items-center gap-2">
              <Bot className="h-4 w-4 shrink-0 text-accent" />
              <span className="truncate">Совет ассистента</span>
            </h2>
            <span className="news-date num">
              {(tipIndex % tips.length) + 1} / {tips.length}
            </span>
          </div>
          <p className="tip-title">{tip.title}</p>
          <p className="tip-text">{tip.text}</p>
          <div className="mt-auto flex items-center gap-2 pt-3">
            <button type="button" className="cap-btn" onClick={() => setTipIndex((i) => (i + 1) % tips.length)}>
              Ещё совет <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button type="button" className="cap-btn cap-accent" onClick={() => onNavigate('assistant')}>
              Спросить ИИ
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}

export default memo(Dashboard)
