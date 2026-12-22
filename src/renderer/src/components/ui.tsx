import { useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode, type Ref } from 'react'
import { AlertTriangle, CheckCircle2, Info, Loader2, Search, X } from 'lucide-react'
import type { TweakRisk } from '@shared/types'
import { ART, type ArtId } from '../lib/art'
import { dismissAllNotices, dismissNotice, notify, startLoading, useNotices } from '../lib/notify'

/* Общие элементы интерфейса: страницы собираются из них, поэтому выглядят одинаково. */

/** Картинка-иконка раздела со мягким свечением под ней. */
export function Art({ id, size = 72, className = '' }: { id: ArtId; size?: number; className?: string }) {
  return (
    <span className={`art-wrap ${className}`} style={{ width: size, height: size }} aria-hidden="true">
      <img src={ART[id]} alt="" width={size} height={size} draggable={false} decoding="async" className="art" />
    </span>
  )
}

/** Заглушка на время подгрузки раздела: каркас страницы с мерцанием; надпись «Загрузка…» выезжает сверху, как уведомление. */
export function TabLoader() {
  useEffect(() => startLoading(), [])
  return (
    <div className="px-7 pt-2" role="status" aria-label="Загрузка раздела">
      <div className="shimmer h-8 w-56 rounded-lg" />
      <div className="shimmer mt-3 h-4 w-80 max-w-full rounded-md" />
      <div className="mt-8 space-y-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="shimmer h-[68px] rounded-xl" style={{ opacity: 1 - i * 0.18 }} />
        ))}
      </div>
    </div>
  )
}

export function PageHeader({
  title,
  subtitle,
  actions
}: {
  title: string
  subtitle?: ReactNode
  actions?: ReactNode
  /** Иллюстрации в шапках убраны (чистый заголовок на общем фоне); поле оставлено, чтобы страницы не менять. */
  art?: ArtId
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-4 px-7 pt-5 pb-6">
      <div className="min-w-[260px] flex-1">
        <h1 className="page-title text-ink">{title}</h1>
        {subtitle && <p className="max-w-[68ch] text-body text-muted">{subtitle}</p>}
      </div>
      {/* Кнопки действий на одной верхней линии с заголовком. */}
      <div className="ml-auto flex min-h-11 shrink-0 items-center gap-3">
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  )
}

export function ProTag({ className = '' }: { className?: string }) {
  return <span className={`tag-pro ${className}`}>PRO</span>
}

/**
 * Фильтр стекла для backdrop-filter (плашки PRO): каждый цветовой канал фона сдвигается на своё расстояние,
 * по краям получается цветная кайма, как у линзы. Ставится в App один раз.
 */
export function GlassDefs() {
  return (
    <svg width="0" height="0" className="pointer-events-none absolute" aria-hidden="true" focusable="false">
      <filter id="cc-glass" x="-5%" y="-20%" width="110%" height="140%" colorInterpolationFilters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency="0.035 0.09" numOctaves="2" seed="7" result="warp" />
        <feDisplacementMap in="SourceGraphic" in2="warp" scale="5" xChannelSelector="R" yChannelSelector="G" result="bent" />
        <feColorMatrix in="bent" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r" />
        <feColorMatrix in="bent" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="g" />
        <feColorMatrix in="bent" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="b" />
        <feOffset in="r" dx="-1.5" dy="0" result="r2" />
        <feOffset in="b" dx="1.5" dy="0" result="b2" />
        <feBlend in="r2" in2="g" mode="screen" result="rg" />
        <feBlend in="rg" in2="b2" mode="screen" />
      </filter>
    </svg>
  )
}

const RISK_LABEL: Record<TweakRisk, string> = {
  safe: 'Безопасно',
  moderate: 'Есть нюансы',
  advanced: 'Для опытных'
}
const RISK_COLOR: Record<TweakRisk, string> = {
  safe: 'text-ok',
  moderate: 'text-warn',
  advanced: 'text-bad'
}

export function RiskDot({ risk }: { risk: TweakRisk }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-cap font-medium ${RISK_COLOR[risk]}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {RISK_LABEL[risk]}
    </span>
  )
}

export function Switch({
  checked,
  onChange,
  disabled = false,
  label
}: {
  checked: boolean
  onChange: () => void
  disabled?: boolean
  label?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      disabled={disabled}
      className={`relative h-[22px] w-10 shrink-0 rounded-full border transition-colors duration-150 ${
        checked ? 'border-accent bg-accent' : 'border-white/15 bg-white/[0.07]'
      } ${disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'}`}
    >
      <span
        className={`absolute top-[2px] left-[2px] h-4 w-4 rounded-full transition-transform duration-150 ${
          checked ? 'translate-x-[18px] bg-accent-ink' : 'bg-ink/70'
        }`}
      />
    </button>
  )
}

/** Флажок в общем стиле (вместо белого квадрата браузера). */
export function Checkbox(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'className'> & { ref?: Ref<HTMLInputElement> }) {
  return <input type="checkbox" className="check" {...props} />
}

/** Переключатель из нескольких вариантов в одну строку: для коротких наборов (до 6 пунктов). */
export function Segmented<T extends string>({
  value,
  options,
  onChange
}: {
  value: T
  options: { id: T; label: string }[]
  onChange: (id: T) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null)

  // Ползунок ставится под выбранную кнопку; ResizeObserver следит за сменой ширины (шрифты, масштаб).
  useEffect(() => {
    const el = box.current
    if (!el) return
    const place = (): void => {
      const on = el.querySelector<HTMLElement>('[aria-pressed="true"]')
      const next = on ? { x: on.offsetLeft, w: on.offsetWidth } : null
      // Тот же размер — то же состояние, иначе options-литерал в родителе зациклил бы перерисовку.
      setPill((p) => (p && next && p.x === next.x && p.w === next.w ? p : next))
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(el)
    return () => ro.disconnect()
  }, [value, options])

  return (
    <div ref={box} className="relative inline-flex rounded-[10px] border border-white/10 bg-void p-0.5" role="group">
      {pill && <span className="seg-pill" style={{ width: pill.w, transform: `translateX(${pill.x}px)` }} aria-hidden="true" />}
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={`relative h-7 rounded-[8px] px-3 text-small font-medium whitespace-nowrap transition-colors ${
            value === o.id ? 'text-ink' : 'text-muted hover:text-ink'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Фильтры-чипы: переносятся на новую строку, а не уезжают за край окна. */
export function Chips<T extends string>({
  value,
  options,
  onChange
}: {
  value: T
  options: { id: T; label: string; count?: number }[]
  onChange: (id: T) => void
}) {
  return (
    <div className="chips" role="group">
      {options.map((o) => (
        <button key={o.id} type="button" className="chip" aria-pressed={value === o.id} onClick={() => onChange(o.id)}>
          {o.label}
          {o.count !== undefined && <span className="ml-1.5 font-medium text-faint">{o.count}</span>}
        </button>
      ))}
    </div>
  )
}

export function SearchField({
  value,
  onChange,
  placeholder,
  className = ''
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  className?: string
}) {
  return (
    <div className={`relative min-w-[200px] flex-1 ${className}`}>
      <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-faint" />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="field field-search"
        spellCheck={false}
      />
    </div>
  )
}

export function Spinner({ className = 'h-4 w-4' }: { className?: string }) {
  return <Loader2 className={`${className} shrink-0 animate-spin`} aria-hidden="true" />
}

export function Progress({ value }: { value: number }) {
  return (
    <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)}>
      <i style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  )
}

/** Строка «идёт загрузка» по центру блока. */
export function LoadingBlock({ text }: { text: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-16 text-body text-muted">
      <Spinner className="h-5 w-5" />
      {text}
    </div>
  )
}

type BannerKind = 'info' | 'warn' | 'ok' | 'bad'
const BANNER: Record<BannerKind, { icon: typeof Info; cls: string; dot: string }> = {
  info: { icon: Info, cls: 'border-white/[0.07] bg-white/[0.04]', dot: 'bg-white/10 text-ink' },
  warn: { icon: AlertTriangle, cls: 'border-warn/30 bg-warn/[0.07]', dot: 'bg-warn/20 text-warn' },
  ok: { icon: CheckCircle2, cls: 'border-ok/30 bg-ok/[0.07]', dot: 'bg-ok/20 text-ok' },
  bad: { icon: AlertTriangle, cls: 'border-bad/35 bg-bad/[0.07]', dot: 'bg-bad/20 text-bad' }
}

/** Плашка-сообщение: значок в цветном кружке, текст и кнопка стоят на одной оси по вертикальному центру. */
export function Banner({
  kind = 'info',
  children,
  action,
  onClose
}: {
  kind?: BannerKind
  children: ReactNode
  action?: ReactNode
  onClose?: () => void
}) {
  const { icon: Icon, cls, dot } = BANNER[kind]
  return (
    <div className={`flex min-h-[52px] items-center gap-3 rounded-xl border px-4 py-2 text-body ${cls}`}>
      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${dot}`}>
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1 text-small leading-snug text-ink">{children}</div>
      {action}
      {onClose && (
        <button type="button" onClick={onClose} className="shrink-0 text-faint hover:text-ink" aria-label="Закрыть">
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

/**
 * Диалог поверх страницы. Закрывается по Esc и по клику на затемнённый фон.
 * Фон просто затемняется (без размытия: оно заметно нагружает видеокарту).
 */
export function Modal({
  open,
  onClose,
  title,
  subtitle,
  icon,
  children,
  footer,
  width = 460
}: {
  open: boolean
  onClose: () => void
  title: string
  subtitle?: ReactNode
  icon?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  width?: number
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null
  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} style={{ maxWidth: width }}>
        <header className="flex items-start gap-3 px-6 pt-6">
          {icon && <span className="tile">{icon}</span>}
          <div className="min-w-0 flex-1 pt-0.5">
            <h2 className="text-h2 font-semibold break-words text-ink">{title}</h2>
            {subtitle && <p className="mt-1 text-small break-words text-muted">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} className="btn btn-ghost btn-sm btn-icon" aria-label="Закрыть">
            <X className="h-4 w-4" />
          </button>
        </header>
        {children && <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-4">{children}</div>}
        <footer className="flex flex-wrap justify-end gap-2 px-6 pt-5 pb-6">{footer}</footer>
      </div>
    </div>
  )
}

const noticeShow = (text: string, bad = false): void => notify(text, bad ? 'bad' : 'ok')

/**
 * Сообщение сверху окна. Страницы по-прежнему вызывают `show(text, bad?)`, а рисует их один ToastHost в App,
 * поэтому `toast` пустой: он оставлен, чтобы разметка страниц не менялась.
 */
export function useToast(): { toast: ReactNode; show: (text: string, bad?: boolean) => void } {
  return { toast: null, show: noticeShow }
}

const NOTICE_ICON = {
  ok: <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />,
  bad: <AlertTriangle className="h-4 w-4 shrink-0 text-bad" />,
  info: <Info className="h-4 w-4 shrink-0 text-accent" />,
  loading: <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" />
} as const

/** Единое место, где показываются все сообщения и плашка загрузки. Стоит в App один раз. */
export function ToastHost() {
  const notices = useNotices()
  const hasClosable = notices.some((n) => n.kind !== 'loading')
  // Клик в любое место окна плавно убирает сообщения; кнопка действия внутри сообщения при этом срабатывает как обычно.
  useEffect(() => {
    if (!hasClosable) return
    const onDown = (): void => dismissAllNotices()
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [hasClosable])
  return (
    <div className="notice-host" role="status" aria-live="polite">
      {notices.map((n) => (
        <div key={n.id} className={`notice ${n.leaving ? 'is-leaving' : ''} ${n.kind === 'loading' ? 'is-loading' : ''}`} onClick={n.kind === 'loading' ? undefined : () => dismissNotice(n.id)}>
          {NOTICE_ICON[n.kind]}
          <span className={`notice-text ${n.kind === 'bad' ? 'text-bad' : ''}`} title={n.text}>
            {n.text}
          </span>
          {n.action && (
            <button
              type="button"
              className="notice-action"
              onClick={() => {
                n.action?.run()
                dismissNotice(n.id)
              }}
            >
              {n.action.label}
            </button>
          )}
          {n.kind !== 'loading' && (
            <button
              type="button"
              className="notice-x"
              aria-label="Закрыть"
              onClick={(e) => {
                e.stopPropagation()
                dismissNotice(n.id)
              }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

export function EmptyState({ title, text, action, art }: { title: string; text?: string; action?: ReactNode; art?: ArtId }) {
  return (
    <div className="mx-auto max-w-[46ch] px-6 py-14 text-center">
      {art && <Art id={art} size={132} className="art-float mx-auto mb-5" />}
      <p className="text-h2 font-semibold text-ink">{title}</p>
      {text && <p className="mt-2 text-body leading-relaxed text-muted">{text}</p>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  )
}

/** Размер в мегабайтах по-русски: 512 МБ, 1,5 ГБ. */
export const formatMb = (mb: number): string =>
  mb >= 1024 ? `${(mb / 1024).toFixed(1).replace('.', ',')} ГБ` : `${Math.round(mb)} МБ`
