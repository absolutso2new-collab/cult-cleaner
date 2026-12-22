import { useEffect, useRef, useState } from 'react'
import { Check, KeyRound, X } from 'lucide-react'
import type { AdminState } from '@shared/types'
import { Art, Spinner } from './ui'
import { notify } from '../lib/notify'

interface Props {
  isOpen: boolean
  onClose: () => void
  adminState: AdminState
  onSuccess?: () => void
  /** DryRunSimulationMode: честный безопасный предпросмотр того, что сделал бы конкретный твик. */
  preview?: string
}

const PERKS = [
  'Игровые твики: планирование GPU, приоритет игровых потоков, глобальный таймер, сетевые ограничения',
  'Отключение служб Windows с показом последствий',
  'Ядро и устройства: кванты планировщика, схема питания, режим MSI, приоритеты игр',
  'Профиль «Максимальный» и игровой профиль в один клик',
  'Режим «Глубокая экспертиза» у ассистента'
]

export default function ProModal({ isOpen, onClose, adminState, onSuccess, preview }: Props) {
  const api = window.electronAPI
  const [key, setKey] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])
  useEffect(() => {
    if (!isOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen, onClose])

  if (!isOpen) return null

  const activate = async (): Promise<void> => {
    const trimmed = key.trim()
    if (!trimmed) {
      setError('Введите лицензионный ключ.')
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await api?.activateLicenseKey(trimmed)
      if (res?.ok) {
        notify(res.message, 'ok')
        onSuccess?.()
        timer.current = window.setTimeout(() => {
          onClose()
          setKey('')
        }, 900)
      } else setError(res?.message ?? 'Не удалось связаться со службой лицензий.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка при активации ключа.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="modal-overlay select-none" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal relative overflow-hidden p-7" role="dialog" aria-modal="true" aria-label="Активация PRO">
        <div
          className="pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full"
          style={{ background: 'radial-gradient(circle, rgb(var(--accent-rgb) / 0.24), transparent 68%)' }}
        />
        <button type="button" onClick={onClose} className="btn btn-ghost btn-sm btn-icon absolute top-4 right-4" aria-label="Закрыть">
          <X className="h-4 w-4" />
        </button>

        <div className="relative flex items-center gap-3">
          <Art id="crown" size={64} className="shrink-0" />
          <div className="min-w-0">
            <h2 className="display text-h2 font-bold text-ink">Cult Cleaner PRO</h2>
            <p className="truncate text-small text-muted">Пользователь Windows: {adminState.username}</p>
          </div>
        </div>

        {preview && (
          <p className="surface relative mt-5 p-3 text-small leading-relaxed text-muted" data-testid="pro-preview">
            {preview}
          </p>
        )}

        <ul className="relative mt-5 space-y-2.5">
          {PERKS.map((p) => (
            <li key={p} className="flex gap-2.5 text-small leading-relaxed text-ink">
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
              {p}
            </li>
          ))}
        </ul>

        <div className="relative mt-6">
          <label htmlFor="license-key" className="text-small font-medium text-ink">
            Лицензионный ключ
          </label>
          <div className="relative mt-1.5">
            <KeyRound className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-faint" />
            <input
              id="license-key"
              type="text"
              value={key}
              autoFocus
              spellCheck={false}
              onChange={(e) => {
                setKey(e.target.value.toUpperCase())
                setError(null)
              }}
              onKeyDown={(e) => e.key === 'Enter' && void activate()}
              placeholder="CC-XXXXX-XXXXX-XXXXX"
              className="field mono pl-10 tracking-wide"
            />
          </div>
          {error && <p className="mt-2 text-small text-bad">{error}</p>}
          <p className="mt-2 text-small text-faint">Ключ привязывается к этому компьютеру. Отвязать его можно в «Параметрах».</p>
        </div>

        <div className="relative mt-6 flex justify-end gap-2.5">
          <button type="button" onClick={onClose} className="btn">
            Позже
          </button>
          <button type="button" onClick={() => void activate()} disabled={loading} className="btn btn-primary">
            {loading && <Spinner className="h-4 w-4" />}
            {loading ? 'Проверяю ключ…' : 'Активировать'}
          </button>
        </div>
      </div>
    </div>
  )
}
