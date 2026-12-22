import { useCallback, useEffect, useMemo, useRef, useState, memo, type KeyboardEvent } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  Eraser,
  Flame,
  Layers,
  Package,
  RefreshCw,
  Sparkles,
  Zap,
  type LucideIcon
} from 'lucide-react'
import type {
  JunkCategory,
  JunkCategoryId,
  JunkCleanComplete,
  JunkCleanProgress,
  JunkDryProgress,
  JunkGroup,
  JunkGroupSizes
} from '@shared/types'
import { formatBytes, formatNumber, plural } from '../lib/format'
import { isStrictDelete } from '../lib/settings'
import { Banner, Checkbox, Modal, PageHeader, Progress, Spinner, useToast } from './ui'

const ICONS: Record<JunkCategoryId, LucideIcon> = {
  systemTemp: Flame,
  userTemp: Eraser,
  windowsUpdate: RefreshCw,
  prefetch: Zap,
  shaderCache: Layers,
  appCaches: Package
}

/** Цвета сегментов полосы распределения: у каждой категории свой, чтобы читались и сегмент, и подпись. */
const SEGMENT_COLOR: Record<JunkCategoryId, string> = {
  systemTemp: '#7c8cff',
  userTemp: '#46d39a',
  windowsUpdate: '#f2c14e',
  prefetch: '#c38bff',
  shaderCache: '#4fc3f7',
  appCaches: 'var(--accent)'
}

type Phase = 'analyzing' | 'ready' | 'cleaning'

interface CategorySize {
  bytes: number
  files: number
}

/** Плавно «набегающее» число: от прежнего значения к новому за ~0,5 с (без анимации при prefers-reduced-motion). */
function useCountUp(target: number, ms = 480): number {
  const [value, setValue] = useState(target)
  const current = useRef(target)
  useEffect(() => {
    if (current.current === target) return undefined
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      current.current = target
      setValue(target)
      return undefined
    }
    const from = current.current
    const startedAt = performance.now()
    let raf = 0
    const tick = (now: number): void => {
      const k = Math.min(1, (now - startedAt) / ms)
      current.current = from + (target - from) * (1 - Math.pow(1 - k, 3))
      setValue(current.current)
      if (k < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target, ms])
  return value
}

function Cleaner() {
  const api = window.electronAPI
  const { toast, show } = useToast()
  const [categories, setCategories] = useState<JunkCategory[]>([])
  const [checked, setChecked] = useState<ReadonlySet<JunkCategoryId>>(new Set())
  const [off, setOff] = useState<ReadonlySet<string>>(new Set())
  const [open, setOpen] = useState<ReadonlySet<JunkCategoryId>>(new Set())
  const [phase, setPhase] = useState<Phase>('analyzing')
  const [sizes, setSizes] = useState<Partial<Record<JunkCategoryId, CategorySize>>>({})
  const [groupSizes, setGroupSizes] = useState<JunkGroupSizes>({})
  const [cleaning, setCleaning] = useState<Partial<Record<JunkCategoryId, JunkCleanProgress>>>({})
  const [confirming, setConfirming] = useState(false)

  // Категории и первый анализ; все подписки снимаются при закрытии страницы.
  useEffect(() => {
    if (!api) return undefined
    let mounted = true

    api
      .junkCategories()
      .then((list) => {
        if (!mounted) return
        setCategories(list)
        setChecked(new Set(list.map((c) => c.id)))
        api.junkAnalyze().catch(() => {})
      })
      .catch(() => {})

    const offDryProgress = api.onJunkDryProgress((p: JunkDryProgress) => {
      if (!mounted) return
      setSizes((prev) => ({ ...prev, [p.categoryId]: { bytes: p.bytes, files: p.files } }))
      if (p.groups) setGroupSizes((prev) => ({ ...prev, ...p.groups }))
    })
    const offDryComplete = api.onJunkDryComplete(() => {
      if (mounted) setPhase('ready')
    })
    const offDryError = api.onJunkDryError((e) => {
      if (!mounted) return
      show(e.message, true)
      setPhase('ready')
    })
    const offCleanProgress = api.onJunkCleanProgress((p: JunkCleanProgress) => {
      if (mounted) setCleaning((prev) => ({ ...prev, [p.categoryId]: p }))
    })
    const offCleanComplete = api.onJunkCleanComplete((c: JunkCleanComplete) => {
      if (!mounted) return
      setCleaning({})
      setConfirming(false)
      show(
        c.skippedItems > 0
          ? `Очищено ${formatBytes(c.cleanedBytes)}, удалено элементов: ${formatNumber(c.cleanedItems)}. Пропущено ${formatNumber(c.skippedItems)}: они заняты работающими программами.`
          : `Очищено ${formatBytes(c.cleanedBytes)}, удалено элементов: ${formatNumber(c.cleanedItems)}.`
      )
      api.junkAnalyze().catch(() => {}) // обновляем размеры после очистки
      setPhase('analyzing')
    })
    const offCleanError = api.onJunkCleanError((e) => {
      if (!mounted) return
      setCleaning({})
      setConfirming(false)
      show(e.message, true)
      setPhase('ready')
    })

    return () => {
      mounted = false
      offDryProgress()
      offDryComplete()
      offDryError()
      offCleanProgress()
      offCleanComplete()
      offCleanError()
      api.junkCancel().catch(() => {})
    }
  }, [api, show])

  const reAnalyze = useCallback(() => {
    if (!api || phase === 'analyzing') return
    setSizes({})
    setGroupSizes({})
    setPhase('analyzing')
    api.junkAnalyze().catch(() => {
      setPhase('ready')
      show('Не удалось запустить анализ.', true)
    })
  }, [api, phase, show])

  /** Группы, которые показываем: после анализа только те, где что-то нашлось. */
  const visibleGroups = useCallback(
    (c: JunkCategory): JunkGroup[] =>
      (c.groups ?? [])
        .filter((g) => phase === 'analyzing' || (groupSizes[g.id]?.bytes ?? 0) > 0)
        .sort((a, b) => (groupSizes[b.id]?.bytes ?? 0) - (groupSizes[a.id]?.bytes ?? 0)),
    [phase, groupSizes]
  )

  /** Что именно будет очищено: по категориям с отметкой и по отмеченным программам внутри категории. */
  const selection = useMemo(
    () =>
      categories.flatMap((c) => {
        if (c.groups) {
          const active = visibleGroups(c).filter((g) => !off.has(g.id))
          if (active.length === 0) return []
          return [
            {
              category: c,
              paths: active.flatMap((g) => g.paths),
              bytes: active.reduce((sum, g) => sum + (groupSizes[g.id]?.bytes ?? 0), 0)
            }
          ]
        }
        if (!checked.has(c.id)) return []
        return [{ category: c, paths: c.paths, bytes: sizes[c.id]?.bytes ?? 0 }]
      }),
    [categories, checked, off, sizes, groupSizes, visibleGroups]
  )
  const totalBytes = useMemo(() => selection.reduce((sum, s) => sum + s.bytes, 0), [selection])
  const animatedTotal = useCountUp(totalBytes)

  const toggleCategory = useCallback(
    (c: JunkCategory) => {
      if (c.groups) {
        const visible = visibleGroups(c)
        const anyOn = visible.some((g) => !off.has(g.id))
        setOff((prev) => {
          const next = new Set(prev)
          for (const g of c.groups ?? []) {
            if (anyOn) next.add(g.id)
            else next.delete(g.id)
          }
          return next
        })
        return
      }
      setChecked((prev) => {
        const next = new Set(prev)
        if (next.has(c.id)) next.delete(c.id)
        else next.add(c.id)
        return next
      })
    },
    [off, visibleGroups]
  )

  const toggleGroup = useCallback((id: string) => {
    setOff((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const toggleOpen = useCallback((id: JunkCategoryId) => {
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const cleanTotals = useMemo(() => {
    let cleanedBytes = 0
    let cleanedItems = 0
    let skippedItems = 0
    let total = 0
    for (const p of Object.values(cleaning)) {
      if (!p) continue
      cleanedBytes += p.cleanedBytes
      cleanedItems += p.cleanedItems
      skippedItems += p.skippedItems
      total += p.totalBytes
    }
    return { cleanedBytes, cleanedItems, skippedItems, total }
  }, [cleaning])

  const cleanPercent = cleanTotals.total > 0 ? Math.min(100, (cleanTotals.cleanedBytes / cleanTotals.total) * 100) : 0
  const strict = isStrictDelete()

  const askClean = useCallback(() => {
    if (phase !== 'ready') return
    if (selection.length === 0) {
      show('Выберите хотя бы одну категорию.', true)
      return
    }
    setConfirming(true)
  }, [phase, selection.length, show])

  const performClean = useCallback(async () => {
    if (!api) return
    setConfirming(false)
    setCleaning({})
    try {
      const res = await api.junkClean({
        categories: selection.map((s) => ({ id: s.category.id, paths: s.paths, totalBytes: s.bytes })),
        permanent: strict
      })
      if (!res.ok) {
        show(res.error ?? 'Не удалось начать очистку.', true)
        return
      }
      setPhase('cleaning')
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), true)
    }
  }, [api, selection, strict, show])

  const segments = selection.filter((s) => s.bytes > 0)

  return (
    <div className="relative z-10 pb-10">
      <PageHeader
        title="Очистка мусора"
        subtitle="Освободите место, безопасно удаляя временные файлы и кэши."
        actions={
          <button type="button" onClick={reAnalyze} disabled={phase !== 'ready'} className="btn btn-sm">
            <RefreshCw className="h-3.5 w-3.5" />
            Повторный анализ
          </button>
        }
      />

      <div className="space-y-5 px-7">
        <Banner>
          Закройте браузеры (Chrome, Edge) и Discord перед очисткой: иначе Windows заблокирует файлы их кэша.
        </Banner>

        <section className="surface p-5" aria-label="Итог анализа">
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
            <p className="text-body text-muted">
              <span className="display num mr-2 text-[32px] leading-none text-ink" data-testid="junk-total">
                {phase === 'analyzing' && totalBytes === 0 ? '…' : formatBytes(animatedTotal)}
              </span>
              можно освободить
            </p>
            <p className="num text-small text-faint">
              выбрано категорий: {selection.length} из {categories.length}
            </p>
          </div>
          <div className="junk-bar mt-4" role="img" aria-label="Распределение мусора по категориям">
            {segments.map((s) => (
              <i
                key={s.category.id}
                title={`${s.category.label}: ${formatBytes(s.bytes)}`}
                style={{ flexGrow: s.bytes, background: SEGMENT_COLOR[s.category.id] }}
              />
            ))}
          </div>
          {segments.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5">
              {segments.map((s) => (
                <li key={s.category.id} className="flex items-center gap-2 text-cap text-muted">
                  <span className="h-2 w-2 rounded-full" style={{ background: SEGMENT_COLOR[s.category.id] }} />
                  {s.category.label}
                  <span className="num font-semibold text-ink">{formatBytes(s.bytes)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="grid grid-cols-1 items-start gap-4 min-[1000px]:grid-cols-2">
          {categories.map((category) => (
            <CategoryCard
              key={category.id}
              category={category}
              icon={ICONS[category.id]}
              color={SEGMENT_COLOR[category.id]}
              checked={category.groups ? visibleGroups(category).some((g) => !off.has(g.id)) : checked.has(category.id)}
              partial={
                category.groups
                  ? (() => {
                      const vis = visibleGroups(category)
                      const on = vis.filter((g) => !off.has(g.id)).length
                      return on > 0 && on < vis.length
                    })()
                  : false
              }
              size={sizes[category.id]}
              groups={category.groups ? visibleGroups(category) : undefined}
              groupSizes={groupSizes}
              groupOff={off}
              expanded={open.has(category.id)}
              analyzing={phase === 'analyzing'}
              clean={cleaning[category.id]}
              disabled={phase === 'cleaning'}
              onToggle={() => toggleCategory(category)}
              onToggleGroup={toggleGroup}
              onExpand={() => toggleOpen(category.id)}
            />
          ))}
        </div>

        <div className="surface-raised sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="min-w-0">
            {phase === 'cleaning' ? (
              <>
                <p className="text-body text-muted">
                  Очистка: удалено {formatNumber(cleanTotals.cleanedItems)}, пропущено {formatNumber(cleanTotals.skippedItems)}
                </p>
                <div className="mt-2 w-64 max-w-full">
                  <Progress value={cleanPercent} />
                </div>
              </>
            ) : (
              <p className="text-body text-muted">
                К очистке: <span className="num font-semibold text-ink">{formatBytes(totalBytes)}</span> в категориях: {selection.length}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={askClean}
            disabled={phase !== 'ready' || selection.length === 0}
            className="btn btn-primary btn-lg min-w-[220px]"
          >
            {phase === 'cleaning' ? (
              <>
                <Spinner className="h-4 w-4" />
                {cleanPercent.toFixed(0)}%
              </>
            ) : phase === 'analyzing' ? (
              <>
                <Spinner className="h-4 w-4" />
                Анализ…
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                Очистить выбранное
              </>
            )}
          </button>
        </div>
      </div>

      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        title={strict ? 'Удалить безвозвратно?' : 'Переместить в корзину?'}
        icon={<AlertTriangle className="h-5 w-5" />}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setConfirming(false)}>
              Отмена
            </button>
            <button type="button" className={`btn ${strict ? 'btn-danger-solid' : 'btn-primary'}`} onClick={() => void performClean()}>
              {strict ? 'Удалить навсегда' : 'Очистить'}
            </button>
          </>
        }
      >
        <p className="text-body leading-relaxed text-muted">
          Выбрано категорий: <span className="font-semibold text-ink">{selection.length}</span>, всего около{' '}
          <span className="font-semibold text-ink">{formatBytes(totalBytes)}</span>.{' '}
          {strict
            ? 'Файлы будут удалены мимо корзины, вернуть их нельзя.'
            : 'Файлы переместятся в корзину, их можно будет восстановить.'}{' '}
          Те, что сейчас используются программами, пропускаются автоматически.
        </p>
      </Modal>
      {toast}
    </div>
  )
}

interface CategoryCardProps {
  category: JunkCategory
  icon: LucideIcon
  color: string
  checked: boolean
  partial: boolean
  size: CategorySize | undefined
  groups: JunkGroup[] | undefined
  groupSizes: JunkGroupSizes
  groupOff: ReadonlySet<string>
  expanded: boolean
  analyzing: boolean
  clean: JunkCleanProgress | undefined
  disabled: boolean
  onToggle: () => void
  onToggleGroup: (id: string) => void
  onExpand: () => void
}

function CategoryCard({
  category,
  icon: Icon,
  color,
  checked,
  partial,
  size,
  groups,
  groupSizes,
  groupOff,
  expanded,
  analyzing,
  clean,
  disabled,
  onToggle,
  onToggleGroup,
  onExpand
}: CategoryCardProps) {
  const progress = clean && clean.totalBytes > 0 ? Math.min(100, (clean.cleanedBytes / clean.totalBytes) * 100) : 0
  const expandable = groups !== undefined && groups.length > 0
  const shown = useCountUp(clean ? clean.cleanedBytes : (size?.bytes ?? 0))
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (box.current) box.current.indeterminate = partial
  }, [partial])

  // Вся шапка карточки раскрывает список программ; у категорий без списка она ставит и снимает отметку.
  const activate = expandable ? onExpand : onToggle
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      activate()
    }
  }

  return (
    <article className={`cat-card ${disabled ? 'pointer-events-none opacity-70' : ''}`} data-open={expanded || undefined} data-off={checked ? undefined : true}>
      <Icon className="cat-mark h-[104px] w-[104px]" strokeWidth={1.2} aria-hidden="true" />
      <div
        className="cat-head flex cursor-pointer items-start gap-4 p-5"
        role="button"
        tabIndex={0}
        aria-expanded={expandable ? expanded : undefined}
        onClick={activate}
        onKeyDown={onKey}
      >
        <span onClick={(e) => e.stopPropagation()} className="mt-0.5 flex">
          <Checkbox
            ref={box}
            checked={checked}
            onChange={onToggle}
            disabled={disabled}
            aria-label={category.label}
          />
        </span>
        <span className="tile" style={{ color }}>
          <Icon className="h-5 w-5" />
        </span>

        <div className="flex min-h-[64px] min-w-0 flex-1 flex-col">
          <h3 className="text-body font-semibold text-ink">{category.label}</h3>
          <p className="mt-0.5 text-small text-muted">{category.description}</p>
          {expandable && !analyzing && (
            <p className="mt-auto pt-2 text-cap text-faint">
              {groups.length} {plural(groups.length, 'программа', 'программы', 'программ')}: нажмите, чтобы выбрать отдельно
            </p>
          )}
          {category.warning && (
            <p className="mt-auto flex items-start gap-1.5 pt-2 text-cap text-warn">
              <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
              {category.warning}
            </p>
          )}
          {clean && (
            <div className="mt-3">
              <Progress value={progress} />
              <p className="mt-1.5 text-cap text-faint">
                Удалено: {formatNumber(clean.cleanedItems)}, пропущено: {formatNumber(clean.skippedItems)}
              </p>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-start gap-2">
          <div className="min-w-[84px] text-right">
            {clean || size ? (
              <p className="num text-body font-semibold text-ink">{formatBytes(shown)}</p>
            ) : (
              <p className="text-small text-faint">Анализ…</p>
            )}
            {size && <p className="num mt-0.5 text-cap text-faint">файлов: {formatNumber(size.files)}</p>}
          </div>
          {expandable && (
            <ChevronDown className={`mt-0.5 h-4 w-4 text-faint chevron ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
          )}
        </div>
      </div>

      {expandable && expanded && (
        <ul className="cat-groups" aria-label={`${category.label}: по программам`}>
          {groups.map((g) => {
            const gs = groupSizes[g.id]
            return (
              <li key={g.id}>
                <label className="flex cursor-pointer items-center gap-3 px-5 py-2.5 pl-[58px] transition-colors hover:bg-white/[0.03]">
                  <Checkbox checked={!groupOff.has(g.id)} onChange={() => onToggleGroup(g.id)} disabled={disabled} aria-label={g.label} />
                  <span className="min-w-0 flex-1 truncate text-small text-ink">{g.label}</span>
                  <span className="num text-small text-muted">{gs ? formatBytes(gs.bytes) : '…'}</span>
                </label>
              </li>
            )
          })}
        </ul>
      )}
    </article>
  )
}

export default memo(Cleaner)
