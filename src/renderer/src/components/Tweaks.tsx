import { useCallback, useMemo, useState, type ReactNode, memo } from 'react'
import { ChevronDown, Crown, Gamepad2, Gauge, Lock, RotateCcw, ShieldCheck, Wand2, type LucideIcon } from 'lucide-react'
import type {
  PendingOptimizationItem,
  SurveyAnswers,
  TweakCategory,
  TweakInfo,
  TweakResult,
  TuningOverview
} from '@shared/types'
import { plural } from '../lib/format'
import { refreshTuning, useTuning } from '../lib/useTuning'
import { Banner, Checkbox, Chips, EmptyState, LoadingBlock, Modal, PageHeader, ProTag, RiskDot, SearchField, Segmented, Spinner, Switch, useToast } from './ui'

interface Props {
  isPro: boolean
  onOpenProModal: (preview?: string) => void
}

/** DryRunSimulationMode: человекочитаемый пересказ того, что посчитал summarizeActions() на бэкенде. */
function describeDryRun(result: TweakResult): string | undefined {
  const d = result.dryRun
  if (!d) return undefined
  const parts: string[] = []
  if (d.services > 0) parts.push(`${d.services} ${plural(d.services, 'служба', 'службы', 'служб')}`)
  if (d.registryKeys > 0) parts.push(`${d.registryKeys} ${plural(d.registryKeys, 'параметр', 'параметра', 'параметров')} реестра`)
  if (d.tasks > 0) parts.push(`${d.tasks} ${plural(d.tasks, 'задача', 'задачи', 'задач')} планировщика`)
  if (parts.length === 0) return undefined
  return `Предпросмотр без изменений: с PRO этот твик затронет ${parts.join(', ')}. Сейчас ничего не применено.`
}

const CATEGORIES: { id: TweakCategory | 'all'; label: string }[] = [
  { id: 'all', label: 'Все' },
  { id: 'privacy', label: 'Приватность' },
  { id: 'gaming', label: 'Игры' },
  { id: 'performance', label: 'Скорость' },
  { id: 'system', label: 'Система' },
  { id: 'interface', label: 'Интерфейс' },
  { id: 'services', label: 'Службы' }
]

const CATEGORY_NAME: Record<TweakCategory, string> = {
  privacy: 'Приватность',
  gaming: 'Игры',
  performance: 'Скорость работы',
  system: 'Система',
  interface: 'Интерфейс',
  services: 'Службы Windows'
}

type ProfileId = 'base' | 'gaming' | 'max'

const PROFILES: { id: ProfileId; title: string; text: string; pro: boolean; deco: LucideIcon; pick: (t: TweakInfo) => boolean }[] = [
  {
    id: 'base',
    deco: ShieldCheck,
    title: 'Рекомендуемый',
    text: 'Приватность и безопасные настройки скорости. Подходит всем.',
    pro: false,
    pick: (t) => t.recommended
  },
  {
    id: 'gaming',
    deco: Gamepad2,
    title: 'Игровой',
    text: 'Рекомендуемый профиль плюс настройки, снижающие задержки в играх.',
    pro: false,
    pick: (t) => t.recommended || t.gaming
  },
  {
    id: 'max',
    deco: Crown,
    title: 'Максимальный',
    text: 'Все твики без пометки «Для опытных» и без отключения служб.',
    pro: true,
    pick: (t) => t.category !== 'services'
  }
]

/** Круговой индикатор «применено X из Y»: дуга из стиля, внутри число применённых. */
function ProfileRing({ applied, total, loading }: { applied: number; total: number; loading: boolean }) {
  const r = 19
  const len = 2 * Math.PI * r
  const share = total > 0 ? applied / total : 0
  return (
    <span className="profile-ring" aria-hidden="true">
      <svg viewBox="0 0 46 46" className="h-full w-full -rotate-90">
        <circle cx="23" cy="23" r={r} fill="none" stroke="rgb(255 255 255 / 0.08)" strokeWidth="3.5" />
        <circle
          cx="23"
          cy="23"
          r={r}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={len}
          strokeDashoffset={len * (1 - Math.max(loading ? 0 : 0.02, share))}
          style={{ transition: 'stroke-dashoffset 600ms cubic-bezier(0.22, 1, 0.36, 1)' }}
        />
      </svg>
      <span className="num absolute inset-0 flex items-center justify-center text-[12px] font-bold text-ink">{loading ? '…' : applied}</span>
    </span>
  )
}

/* ---------------------------------- строка твика ---------------------------------- */

function TweakRow({
  tweak,
  elevated,
  isPro,
  pending,
  error,
  onToggle,
  onLocked
}: {
  tweak: TweakInfo
  elevated: boolean
  isPro: boolean
  pending: boolean
  error?: string
  onToggle: () => void
  onLocked: () => void
}) {
  const locked = tweak.pro && !isPro && !tweak.enabled
  return (
    <li className={`row flex items-start gap-4 px-4 py-3.5 ${tweak.enabled ? 'is-on' : ''}`}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-body font-semibold text-ink">{tweak.title}</p>
          {tweak.pro && <ProTag />}
        </div>
        <p className="mt-1 text-small leading-relaxed text-muted">{tweak.description}</p>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          <RiskDot risk={tweak.risk} />
          {tweak.needsAdmin && !elevated && <span className="text-cap text-faint">Нужны права администратора</span>}
          {tweak.needsRestart && <span className="text-cap text-faint">Вступит в силу после перезагрузки или входа</span>}
          {tweak.enabled && tweak.hasBackup && <span className="text-cap text-faint">Прежнее значение сохранено</span>}
        </div>
        {tweak.impact && tweak.risk !== 'safe' && <p className="mt-2 text-small text-warn">{tweak.impact}</p>}
        {tweak.impact && tweak.risk === 'safe' && tweak.category === 'services' && (
          <p className="mt-2 text-small text-faint">{tweak.impact}</p>
        )}
        {error && <p className="mt-2 text-small text-bad">{error}</p>}
      </div>
      <div className="flex h-8 shrink-0 items-center">
        {locked ? (
          <button type="button" onClick={onLocked} className="btn btn-sm" aria-label="Нужна лицензия PRO">
            <Lock className="h-3.5 w-3.5 text-accent" />
            PRO
          </button>
        ) : (
          <Switch checked={tweak.enabled} onChange={onToggle} disabled={pending} label={tweak.title} />
        )}
      </div>
    </li>
  )
}

/* ------------------------------ диалог подтверждения ------------------------------ */

function ProfileDialog({
  title,
  items,
  skippedPro,
  elevated,
  busy,
  onCancel,
  onConfirm
}: {
  title: string
  items: TweakInfo[]
  skippedPro: number
  elevated: boolean
  busy: boolean
  onCancel: () => void
  onConfirm: (restorePoint: boolean) => void
}) {
  const [restorePoint, setRestorePoint] = useState(elevated)
  const nuanced = items.filter((t) => t.risk !== 'safe')
  return (
    <Modal
      open
      onClose={onCancel}
      width={560}
      title={`Применить профиль «${title}»?`}
      icon={<Gauge className="h-5 w-5" />}
      footer={
        <>
          <button type="button" onClick={onCancel} className="btn" disabled={busy}>
            Отмена
          </button>
          <button type="button" onClick={() => onConfirm(restorePoint)} className="btn btn-primary" disabled={busy || items.length === 0}>
            {busy && <Spinner className="h-4 w-4" />}
            {busy ? 'Применяю…' : 'Применить'}
          </button>
        </>
      }
    >
      <p className="text-body text-muted">
        Будет изменено настроек: <b className="text-ink">{items.length}</b>. Прежние значения сохраняются, всё можно откатить
        кнопкой «Откатить мои изменения».
      </p>
      {skippedPro > 0 && (
        <p className="mt-2 text-small text-muted">Ещё {skippedPro} доступно только в PRO и применено не будет.</p>
      )}
      {nuanced.length > 0 && (
        <div className="mt-4">
          <p className="text-small font-medium text-warn">Стоит знать:</p>
          <ul className="mt-2 space-y-2">
            {nuanced.map((t) => (
              <li key={t.id} className="text-small text-muted">
                <b className="text-ink">{t.title}.</b> {t.impact ?? 'Эффект зависит от оборудования и игр.'}
              </li>
            ))}
          </ul>
        </div>
      )}
      <label className={`mt-5 flex cursor-pointer items-center gap-2.5 text-body ${elevated ? 'text-ink' : 'text-faint'}`}>
        <Checkbox checked={restorePoint} disabled={!elevated} onChange={(e) => setRestorePoint(e.target.checked)} />
        Создать точку восстановления Windows перед применением
      </label>
      {!elevated && <p className="mt-1 pl-7 text-small text-faint">Для точки восстановления нужны права администратора.</p>}
    </Modal>
  )
}

/* ------------------------------------ мастер ------------------------------------ */

const QUESTIONS: { key: keyof SurveyAnswers; text: string }[] = [
  { key: 'usePrinter', text: 'Я печатаю на принтере или пользуюсь сканером' },
  { key: 'useBluetooth', text: 'Я пользуюсь Bluetooth-устройствами' },
  { key: 'useXboxStore', text: 'Я играю в игры из Xbox и Microsoft Store' },
  { key: 'useBiometrics', text: 'Я вхожу по отпечатку пальца или лицу' },
  { key: 'useHibernation', text: 'Я пользуюсь гибернацией (обычно на ноутбуке)' },
  { key: 'useWiFi', text: 'Мой компьютер подключён к интернету по Wi-Fi' },
  { key: 'isEsportsPlayer', text: 'Я играю в соревновательные игры' }
]

function Wizard({
  isPro,
  onClose,
  onDone,
  onOpenProModal
}: {
  isPro: boolean
  onClose: () => void
  onDone: (text: string, bad?: boolean) => void
  onOpenProModal: () => void
}) {
  const api = window.electronAPI
  const [answers, setAnswers] = useState<SurveyAnswers>({
    usePrinter: true,
    useBluetooth: true,
    useXboxStore: true,
    useBiometrics: false,
    useHibernation: false,
    useWiFi: true,
    isEsportsPlayer: false
  })
  const [plan, setPlan] = useState<PendingOptimizationItem[] | null>(null)
  const [busy, setBusy] = useState(false)

  const build = async (): Promise<void> => {
    setBusy(true)
    try {
      setPlan((await api?.buildSurveyPlan(answers)) ?? [])
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!api || !plan) return
    setBusy(true)
    try {
      const res = await api.applyOptimizationBatch(plan)
      const ok = res.results.filter((r) => r.ok).length
      const parts = [`Применено пунктов: ${ok}`]
      if (res.skipped?.length) parts.push(`${res.skipped.length} доступно в PRO`)
      if (res.results.some((r) => r.needsPro)) parts.push('отключение служб доступно в PRO')
      if (res.results.some((r) => r.needsAdmin)) parts.push('нужны права администратора')
      onDone(parts.join('. ') + '.', !res.ok && ok === 0)
      await refreshTuning(true)
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      width={560}
      title="Мастер настройки"
      icon={<Wand2 className="h-5 w-5" />}
      subtitle={!plan ? 'Отметьте, чем вы пользуетесь. Всё, что не отмечено, мы предложим отключить и сначала покажем последствия.' : undefined}
      footer={
        !plan ? (
          <>
            <button type="button" onClick={onClose} className="btn">
              Отмена
            </button>
            <button type="button" onClick={build} disabled={busy} className="btn btn-primary">
              {busy && <Spinner className="h-4 w-4" />}
              Показать план
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => setPlan(null)} className="btn" disabled={busy}>
              Назад
            </button>
            <button type="button" onClick={apply} disabled={busy || plan.length === 0} className="btn btn-primary">
              {busy && <Spinner className="h-4 w-4" />}
              {busy ? 'Применяю…' : 'Применить'}
            </button>
          </>
        )
      }
    >
      {!plan ? (
        <ul className="space-y-0.5">
          {QUESTIONS.map((q) => (
            <li key={q.key}>
              <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-body text-ink hover:bg-white/[0.04]">
                <Checkbox checked={answers[q.key]} onChange={(e) => setAnswers((a) => ({ ...a, [q.key]: e.target.checked }))} />
                {q.text}
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <>
          {!isPro && (
            <Banner
              kind="info"
              action={
                <button type="button" className="btn btn-sm shrink-0" onClick={onOpenProModal}>
                  Что даёт PRO
                </button>
              }
            >
              Отключение служб и часть игровых настроек доступны в PRO. Остальное применится сейчас.
            </Banner>
          )}
          {plan.length === 0 ? (
            <p className="text-body text-muted">По вашим ответам менять нечего.</p>
          ) : (
            <ul className={`space-y-2.5 ${isPro ? '' : 'mt-4'}`}>
              {plan.map((item) => (
                <li key={item.id} className="rounded-xl border border-white/10 p-3.5">
                  <p className={`text-small ${item.safety === 'extreme' ? 'font-semibold text-bad' : 'text-ink'}`}>
                    {item.warningTitle}
                  </p>
                  <p className="mt-1 text-small text-muted">{item.reasonService}</p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Modal>
  )
}

/* -------------------------- продвинутые параметры ядра -------------------------- */

const QUANTUM = [
  { id: 'default' as const, label: 'Стандартный', hex: '0x02' },
  { id: 'balanced_16' as const, label: 'Сбалансированный', hex: '0x16' },
  { id: 'esports_26' as const, label: 'Киберспорт', hex: '0x26' },
  { id: 'smooth_28' as const, label: 'Плавный', hex: '0x28' }
]

/** Строка расширенных параметров: пояснение слева, элемент управления справа (на узком окне переносится вниз). */
function Block({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.07] py-4 first:border-t-0">
      <div className="min-w-0 flex-1 basis-72">
        <p className="text-body font-semibold text-ink">{title}</p>
        <p className="mt-1 text-small leading-relaxed text-muted">{text}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  )
}

function Advanced({
  data,
  isPro,
  onOpenProModal,
  notify
}: {
  data: TuningOverview
  isPro: boolean
  onOpenProModal: () => void
  notify: (text: string, bad?: boolean) => void
}) {
  const api = window.electronAPI
  const [open, setOpen] = useState(false)

  const run = useCallback(
    async (job: () => Promise<{ ok: boolean; error?: string; message?: string } | undefined>, okText: string) => {
      if (!isPro) {
        onOpenProModal()
        return
      }
      try {
        const res = await job()
        if (!res || !res.ok) notify(res?.error ?? res?.message ?? 'Не удалось применить.', true)
        else notify(okText)
      } finally {
        await refreshTuning(true)
      }
    },
    [isPro, notify, onOpenProModal]
  )

  const quantumNow = QUANTUM.find((q) => q.hex.toLowerCase() === data.quantumHex.toLowerCase())

  return (
    <section className="surface">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-6 py-4 text-left"
        aria-expanded={open}
      >
        <span>
          <span className="flex items-center gap-2 text-h2 font-semibold text-ink">
            Ядро и устройства
            <ProTag />
          </span>
          <span className="mt-0.5 block text-small text-muted">
            Планировщик, схема питания, таймеры, сеть, прерывания устройств и приоритеты игр
          </span>
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="px-6 pb-3">
          {!isPro && (
            <div className="mb-2">
              <Banner kind="info" action={<button type="button" className="btn btn-sm shrink-0" onClick={onOpenProModal}>Активировать PRO</button>}>
                Здесь можно смотреть текущие значения. Менять их можно с лицензией PRO.
              </Banner>
            </div>
          )}

          <Block
            title="Кванты планировщика процессора"
            text={`Сейчас ${data.quantumHex}${quantumNow ? `, профиль «${quantumNow.label}»` : ''}. Короткие фиксированные кванты (0x26) отдают приоритет активному окну. Нужен вход в Windows заново.`}
          >
            <Segmented
              value={(quantumNow?.id ?? 'default') as (typeof QUANTUM)[number]['id']}
              options={QUANTUM.map((q) => ({ id: q.id, label: q.label }))}
              onChange={(id) => void run(() => api!.setQuantumPreset(id), 'Кванты планировщика изменены.')}
            />
          </Block>

          <Block
            title="Схема питания"
            text={`Сейчас: «${data.powerPlanName}». «Максимальная производительность» отключает энергосбережение процессора.`}
          >
            <button
              type="button"
              className="btn btn-sm"
              disabled={data.isUltimatePower}
              onClick={() => void run(() => api!.setUltimatePowerPlan(), 'Схема питания переключена.')}
            >
              {data.isUltimatePower ? 'Уже включена' : 'Включить максимальную'}
            </button>
          </Block>

          <Block
            title="Точные таймеры ядра"
            text={
              data.bcdKnown
                ? `Отключает динамический тик и включает платформенный таймер. Сейчас: динамический тик ${data.bcdDynamicTickDisabled ? 'отключён' : 'включён'}. Увеличивает энергопотребление, нужна перезагрузка.`
                : 'Чтобы прочитать и изменить таймеры, нужны права администратора.'
            }
          >
            <Switch
              checked={data.bcdDynamicTickDisabled && data.bcdPlatformTick}
              disabled={!data.bcdKnown}
              label="Точные таймеры ядра"
              onChange={() =>
                void run(() => api!.setBcdTimers(!(data.bcdDynamicTickDisabled && data.bcdPlatformTick)), 'Таймеры изменены. Перезагрузите компьютер.')
              }
            />
          </Block>

          <Block
            title="Алгоритм Нейгла (TCP)"
            text="Отключает задержку при отправке мелких сетевых пакетов. Может уменьшить пинг в онлайн-играх. Нужна перезагрузка сети."
          >
            <Switch
              checked={data.nagleDisabled}
              label="Отключить алгоритм Нейгла"
              onChange={() => void run(() => api!.setNagleDisabled(!data.nagleDisabled), 'Параметры TCP изменены.')}
            />
          </Block>

          <Block
            title="Очередь ввода мыши и клавиатуры"
            text={`Сейчас: мышь ${data.mouseQueueSize}, клавиатура ${data.keyboardQueueSize} (по умолчанию 100). Эффект зависит от устройства. Нужна перезагрузка.`}
          >
            <Segmented
              value={String(data.mouseQueueSize === data.keyboardQueueSize ? data.mouseQueueSize : 0) as '100' | '64' | '32' | '16' | '0'}
              options={[
                { id: '100', label: '100' },
                { id: '64', label: '64' },
                { id: '32', label: '32' },
                { id: '16', label: '16' }
              ]}
              onChange={(v) => void run(() => api!.setInputQueueSize(Number(v)), 'Размер очереди изменён.')}
            />
          </Block>

          {data.msiDevices.length > 0 && (
            <div className="border-t border-white/[0.07] py-4">
              <p className="text-body font-semibold text-ink">Режим MSI для устройств</p>
              <p className="mt-1 text-small leading-relaxed text-muted">
                Message Signaled Interrupts снижают задержки обработки прерываний. Нужны права администратора и перезагрузка. Если
                после изменения устройство ведёт себя странно, верните прежнее значение.
              </p>
              <ul className="mt-3 space-y-2">
                {data.msiDevices.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-4 rounded-lg border border-white/[0.07] px-3.5 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-body text-ink">{d.name}</p>
                      <p className="text-small text-faint">
                        {d.kind === 'gpu' ? 'Видеокарта' : d.kind === 'network' ? 'Сеть' : d.kind === 'audio' ? 'Звук' : 'Контроллер'}
                      </p>
                    </div>
                    <Switch
                      checked={d.msiEnabled}
                      label={`MSI для ${d.name}`}
                      onChange={() => void run(() => api!.setMsiDeviceState(d.regPath, !d.msiEnabled, d.priority), 'Режим MSI изменён. Перезагрузите компьютер.')}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="border-t border-white/[0.07] py-4">
            <p className="text-body font-semibold text-ink">Высокий приоритет игр</p>
            <p className="mt-1 text-small leading-relaxed text-muted">
              Windows будет запускать выбранную игру с повышенным приоритетом процессора и диска. Нужны права администратора.
            </p>
            <ul className="mt-3 grid grid-cols-2 gap-2 max-[900px]:grid-cols-1">
              {data.gamePriorities.map((g) => (
                <li key={g.id} className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.07] px-3.5 py-2.5">
                  <span className="truncate text-body text-ink">{g.title}</span>
                  <Switch
                    checked={g.highPriority}
                    label={`Высокий приоритет: ${g.title}`}
                    onChange={() => void run(() => api!.setGameHighPriority(g.exeName, !g.highPriority), 'Приоритет игры изменён.')}
                  />
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  )
}

/* ------------------------------------- страница ------------------------------------- */

function Tweaks({ isPro, onOpenProModal }: Props) {
  const api = window.electronAPI
  const { data, loading, error, refresh } = useTuning()
  const { toast, show } = useToast()
  const [category, setCategory] = useState<TweakCategory | 'all'>('all')
  const [query, setQuery] = useState('')
  const [onlyOff, setOnlyOff] = useState(false)
  const [pending, setPending] = useState<Set<string>>(new Set())
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [dialog, setDialog] = useState<{ profile: (typeof PROFILES)[number]; items: TweakInfo[]; skippedPro: number } | null>(null)
  const [applying, setApplying] = useState(false)
  const [wizard, setWizard] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)

  // Производные списки считаются один раз на новые данные: иначе `available` был бы новым массивом при каждой перерисовке
  // и мемоизация `visible` и `grouped` ничего не давала.
  const { available, hidden, backups, profileStats } = useMemo(() => {
    const all = data?.tweaks ?? []
    const avail = all.filter((t) => t.available)
    return {
      available: avail,
      hidden: all.length - avail.length,
      backups: all.filter((t) => t.hasBackup && t.enabled).length,
      profileStats: new Map(
        PROFILES.map((p) => {
          const pool = avail.filter((t) => p.pick(t) && t.risk !== 'advanced')
          return [p.id, { total: pool.length, left: pool.filter((t) => !t.enabled) }] as const
        })
      )
    }
  }, [data])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return available.filter((t) => {
      if (category !== 'all' && t.category !== category) return false
      if (onlyOff && t.enabled) return false
      if (!q) return true
      return t.title.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)
    })
  }, [available, category, onlyOff, query])

  const grouped = useMemo(() => {
    const out = new Map<TweakCategory, TweakInfo[]>()
    for (const t of visible) {
      const list = out.get(t.category)
      if (list) list.push(t)
      else out.set(t.category, [t])
    }
    return [...out.entries()]
  }, [visible])

  const report = useCallback(
    (results: TweakResult[]) => {
      const ok = results.filter((r) => r.ok).length
      const failed = results.filter((r) => !r.ok)
      setErrors((prev) => {
        const next = { ...prev }
        for (const r of results) {
          if (r.ok) delete next[r.id]
          else next[r.id] = r.error ?? 'Не удалось применить.'
        }
        return next
      })
      if (failed.length === 0) {
        show(results.some((r) => r.ok && r.needsRestart) ? 'Готово. Изменение вступит в силу после перезагрузки или входа в Windows.' : 'Готово.')
      } else if (failed.every((r) => r.needsPro)) {
        onOpenProModal(failed.map(describeDryRun).find((p) => p))
      } else if (failed.some((r) => r.needsAdmin)) {
        show(`Применено: ${ok}. Для остального нужны права администратора.`, true)
      } else {
        show(`Применено: ${ok}, не удалось: ${failed.length}. Причины указаны у твиков.`, true)
      }
    },
    [onOpenProModal, show]
  )

  const toggle = useCallback(
    async (t: TweakInfo) => {
      if (!api) return
      setPending((p) => new Set(p).add(t.id))
      try {
        report(await api.setTweaks([{ id: t.id, enabled: !t.enabled }]))
      } catch {
        show('Не удалось связаться с системой.', true)
      } finally {
        setPending((p) => {
          const n = new Set(p)
          n.delete(t.id)
          return n
        })
        await refreshTuning(true)
      }
    },
    [api, report, show]
  )

  const openProfile = (profile: (typeof PROFILES)[number]): void => {
    const all = available.filter((t) => profile.pick(t) && t.risk !== 'advanced' && !t.enabled)
    const items = all.filter((t) => !t.pro || isPro)
    if (profile.pro && !isPro) {
      onOpenProModal()
      return
    }
    if (all.length === 0) {
      show(`Профиль «${profile.title}» уже полностью применён.`)
      return
    }
    setDialog({ profile, items, skippedPro: all.length - items.length })
  }

  const confirmProfile = async (restorePoint: boolean): Promise<void> => {
    if (!api || !dialog) return
    setApplying(true)
    try {
      if (restorePoint) {
        const rp = await api.createRestorePoint(`Cult Cleaner: профиль «${dialog.profile.title}»`)
        if (!rp.ok) show(`Точку восстановления создать не удалось: ${rp.error ?? 'защита системы выключена'}. Продолжаю без неё.`, true)
      }
      report(await api.setTweaks(dialog.items.map((t) => ({ id: t.id, enabled: true }))))
      setDialog(null)
    } catch {
      show('Не удалось применить профиль.', true)
    } finally {
      setApplying(false)
      await refreshTuning(true)
    }
  }

  const revertAll = async (): Promise<void> => {
    if (!api) return
    setConfirmReset(false)
    try {
      const results = await api.revertAllTweaks()
      if (results.length === 0) show('Нет изменений, которые сделала программа: откатывать нечего.')
      else report(results)
    } finally {
      await refreshTuning(true)
    }
  }

  return (
    <div className="relative z-10 pb-12">
      <PageHeader art="tweaks"
        title="Твики и профили"
        subtitle="Каждый переключатель читает и меняет реальные настройки Windows. Перед изменением программа запоминает прежнее значение."
        actions={
          <>
            <button type="button" className="btn" onClick={() => setWizard(true)}>
              <Wand2 className="h-4 w-4" />
              Мастер настройки
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => (backups > 0 ? setConfirmReset(true) : show('Нет изменений, которые сделала программа: откатывать нечего.'))}
            >
              <RotateCcw className="h-4 w-4" />
              Откатить мои изменения
            </button>
          </>
        }
      />

      <div className="space-y-5 px-7">
        {data && !data.elevated && (
          <Banner
            kind="warn"
            action={
              <button
                type="button"
                className="btn btn-sm shrink-0"
                onClick={async () => {
                  const r = await api?.relaunchAsAdmin()
                  if (r && !r.ok) show(r.error ?? 'Не удалось перезапустить.', true)
                }}
              >
                Перезапустить от администратора
              </button>
            }
          >
            Без прав администратора доступны только пользовательские настройки. Системные твики и службы будут заблокированы.
          </Banner>
        )}
        {error && <Banner kind="bad">{error}</Banner>}

        <section className="grid grid-cols-3 gap-4 max-[980px]:grid-cols-1">
          {PROFILES.map((p) => {
            const { left, total } = profileStats.get(p.id) ?? { left: [] as TweakInfo[], total: 0 }
            const locked = p.pro && !isPro
            return (
              <div key={p.id} className="profile-card" data-done={data && left.length === 0 ? '' : undefined}>
                <p.deco className="profile-deco h-[72px] w-[72px]" strokeWidth={1.1} aria-hidden="true" />
                <div className="relative flex items-start gap-3.5">
                  <ProfileRing applied={total - left.length} total={total} loading={!data} />
                  <div className="min-w-0 flex-1 pr-[72px]">
                    <div className="flex items-center gap-2">
                      <h2 className="text-h2 font-semibold text-ink">{p.title}</h2>
                      {p.pro && <ProTag />}
                    </div>
                    <p className="mt-1 text-small leading-relaxed text-muted">{p.text}</p>
                  </div>
                </div>
                <p className="relative mt-3 flex-1 text-small text-faint">
                  {data ? `Применено ${total - left.length} из ${total}` : 'Читаю настройки…'}
                </p>
                <button
                  type="button"
                  className={`btn btn-sm relative mt-3 ${locked ? '' : left.length > 0 ? 'btn-primary' : ''}`}
                  disabled={!data || (!locked && left.length === 0)}
                  onClick={() => openProfile(p)}
                >
                  {locked ? (
                    <>
                      <Lock className="h-3.5 w-3.5 text-accent" />
                      Нужен PRO
                    </>
                  ) : left.length === 0 ? (
                    'Всё применено'
                  ) : (
                    'Применить профиль'
                  )}
                </button>
              </div>
            )
          })}
        </section>

        <section>
          <div className="surface mb-4 flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <SearchField value={query} onChange={setQuery} placeholder="Найти твик…" />
              <label className="flex cursor-pointer items-center gap-2.5 text-body text-muted">
                <Checkbox checked={onlyOff} onChange={(e) => setOnlyOff(e.target.checked)} />
                Только неприменённые
              </label>
            </div>
            <Chips value={category} options={CATEGORIES} onChange={setCategory} />
          </div>

          {!data && loading && <LoadingBlock text="Читаю настройки Windows…" />}
          {data && grouped.length === 0 && (
            <div className="surface">
              <EmptyState title="Ничего не найдено" text="Измените фильтр или запрос." />
            </div>
          )}

          <div className="space-y-6">
            {grouped.map(([cat, list]) => (
              <div key={cat}>
                <h3 className="mb-2 px-1 text-body font-semibold text-muted">
                  {CATEGORY_NAME[cat]} <span className="font-normal text-faint">{list.filter((t) => t.enabled).length} из {list.length}</span>
                </h3>
                <ul className="space-y-2">
                  {list.map((t) => (
                    <TweakRow
                      key={t.id}
                      tweak={t}
                      elevated={data?.elevated ?? false}
                      isPro={isPro}
                      pending={pending.has(t.id)}
                      error={errors[t.id]}
                      onToggle={() => void toggle(t)}
                      onLocked={onOpenProModal}
                    />
                  ))}
                </ul>
              </div>
            ))}
          </div>

          {hidden > 0 && (
            <p className="mt-5 text-center text-small text-faint">
              Скрыто твиков, которые не подходят вашей версии Windows: {hidden}
            </p>
          )}
        </section>

        {data && <Advanced data={data} isPro={isPro} onOpenProModal={onOpenProModal} notify={show} />}
        {data && (
          <p className="text-center text-small text-faint">
            Состояние прочитано за {data.readMs} мс · Windows build {data.windowsBuild}
            <button type="button" className="ml-3 underline underline-offset-2 hover:text-muted" onClick={() => void refresh(true)}>
              Обновить
            </button>
          </p>
        )}
      </div>

      {dialog && (
        <ProfileDialog
          title={dialog.profile.title}
          items={dialog.items}
          skippedPro={dialog.skippedPro}
          elevated={data?.elevated ?? false}
          busy={applying}
          onCancel={() => !applying && setDialog(null)}
          onConfirm={(rp) => void confirmProfile(rp)}
        />
      )}
      {wizard && <Wizard isPro={isPro} onClose={() => setWizard(false)} onDone={show} onOpenProModal={onOpenProModal} />}
      <Modal
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        title="Откатить все изменения?"
        icon={<RotateCcw className="h-5 w-5" />}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setConfirmReset(false)}>
              Отмена
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void revertAll()}>
              Откатить
            </button>
          </>
        }
      >
        <p className="text-body leading-relaxed text-muted">
          Все твики, которые применила программа ({backups}), вернутся к значениям, что были до этого.
        </p>
      </Modal>
      {toast}
    </div>
  )
}

export default memo(Tweaks)
