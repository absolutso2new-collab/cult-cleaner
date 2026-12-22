import { useEffect, useRef, useState } from 'react'
import {
  Bot,
  Eraser,
  Files,
  Gauge,
  HardDrive,
  Home,
  Package,
  Rocket,
  Settings as SettingsIcon,
  Wrench,
  Zap,
  type LucideIcon
} from 'lucide-react'
import type { AdminState } from '@shared/types'
import { NAV_TITLES, type NavId } from '../lib/nav'
import { useTuning } from '../lib/useTuning'
import logo from '../assets/logo.webp'

export type { NavId } from '../lib/nav'

interface NavItem {
  id: NavId
  icon: LucideIcon
}

/** Группы разделяются тонкими штрихами, без заголовков: в свёрнутом доке они всё равно не поместились бы. */
const GROUPS: NavItem[][] = [
  [{ id: 'dashboard', icon: Home }],
  [
    { id: 'cleaner', icon: Eraser },
    { id: 'apps', icon: Package },
    { id: 'autostart', icon: Rocket },
    { id: 'disk', icon: HardDrive },
    { id: 'duplicates', icon: Files }
  ],
  [
    { id: 'tweaks', icon: Gauge },
    { id: 'tools', icon: Zap },
    { id: 'fixes', icon: Wrench }
  ],
  [{ id: 'assistant', icon: Bot }]
]

/** Пауза перед раскрытием: случайный пролёт курсора над панелью её не открывает. */
const OPEN_DELAY_MS = 60

const RING_R = 18
const RING_LEN = 2 * Math.PI * RING_R

interface Props {
  active: NavId
  onSelect: (id: NavId) => void
  adminState: AdminState
}

/** Знак программы: та же иконка, что у приложения; цвет следует теме так же, как у иконок разделов. */
export function Sigil({ size = 36 }: { size?: number }) {
  return <img src={logo} alt="" width={size} height={size} draggable={false} style={{ width: size, height: size, flexShrink: 0, filter: 'hue-rotate(var(--art-hue, 0deg))' }} />
}

/** Кольцо оценки настройки системы: дуга рисуется стилем, поэтому смена значения плавная и без перерисовки DOM. */
function MiniRing({ value }: { value: number | null }) {
  const offset = RING_LEN * (1 - Math.max(0.02, (value ?? 0) / 100))
  return (
    <span className="relative block h-11 w-11 shrink-0" aria-hidden="true">
      <svg viewBox="0 0 44 44" className="h-full w-full -rotate-90">
        <circle cx="22" cy="22" r={RING_R} fill="none" stroke="rgb(255 255 255 / 0.08)" strokeWidth="3.5" />
        <circle
          cx="22"
          cy="22"
          r={RING_R}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={RING_LEN}
          strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 600ms cubic-bezier(0.22, 1, 0.36, 1)' }}
        />
      </svg>
      <span className="num absolute inset-0 flex items-center justify-center text-[11px] font-bold text-ink">{value === null ? '…' : `${value}%`}</span>
    </span>
  )
}

export default function Sidebar({ active, onSelect, adminState }: Props) {
  const { data } = useTuning()
  const score = data?.score ? Math.round(data.score.value) : null
  const [open, setOpen] = useState(false)
  const timer = useRef(0)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const enter = (): void => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen(true), OPEN_DELAY_MS)
  }
  const leave = (): void => {
    window.clearTimeout(timer.current)
    setOpen(false)
  }

  const navButton = (id: NavId, Icon: LucideIcon) => {
    const on = active === id
    return (
      <button
        key={id}
        type="button"
        onClick={() => {
          onSelect(id)
          // Выбор раздела закрывает док: размытый фон не должен закрывать новый экран.
          leave()
        }}
        aria-current={on ? 'page' : undefined}
        aria-label={NAV_TITLES[id]}
        className="nav-item"
      >
        <span className="nav-ico">
          <Icon className="h-[19px] w-[19px]" strokeWidth={on ? 2.2 : 1.9} />
        </span>
        <span className="dock-fade nav-label">{NAV_TITLES[id]}</span>
      </button>
    )
  }

  return (
    // Место в потоке всегда 68 px: раскрытая панель ложится поверх содержимого, и оно не сдвигается.
    <aside className="dock-slot select-none" aria-label="Разделы">
      <div className={`dock-scrim ${open ? 'is-open' : ''}`} onClick={leave} aria-hidden="true" />
      <div className="dock" data-open={open || undefined} onMouseEnter={enter} onMouseLeave={leave}>
        <div className="dock-brand">
          <Sigil />
          <p className="dock-fade brand text-h2 text-ink">Cult Cleaner</p>
        </div>

        <nav className="dock-nav no-scrollbar">
          {GROUPS.map((group, gi) => (
            <div key={gi} className="dock-group">
              {gi > 0 && <span className="dock-sep" aria-hidden="true" />}
              {group.map((i) => navButton(i.id, i.icon))}
            </div>
          ))}
        </nav>

        <div className="dock-foot">
          {navButton('settings', SettingsIcon)}
          <button
            type="button"
            className="dock-status"
            onClick={() => {
              onSelect('tweaks')
              leave()
            }}
            aria-label="Оптимизация системы"
          >
            <MiniRing value={score} />
            <span className="dock-fade dock-status-text">
              <b>{adminState.isPro ? 'PRO' : 'Free'}</b> · Оптимизация {score === null ? '…' : `${score}%`}
            </span>
          </button>
        </div>
      </div>
    </aside>
  )
}
