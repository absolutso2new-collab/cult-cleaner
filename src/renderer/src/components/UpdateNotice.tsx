import { useEffect, useState } from 'react'
import { AlertTriangle, Download, RefreshCw, X } from 'lucide-react'
import type { UpdateState } from '@shared/types'
import { humanizeError } from '@shared/errors'
import { Progress, Spinner } from './ui'

interface Props {
  state: UpdateState
  /** Пользователь отложил это обновление; для обязательных не действует. */
  dismissed: boolean
  onDownload: () => void
  onInstall: () => void
  onDismiss: () => void
  onCancel: () => void
}

export default function UpdateNotice({ state, dismissed, onDownload, onInstall, onDismiss, onCancel }: Props) {
  // После нажатия «Перезапустить и установить» окно сразу показывает, что установка пошла: пока запускается установщик, пауза не выглядит зависанием.
  const [installing, setInstalling] = useState(false)
  useEffect(() => {
    if (!installing) return
    const t = window.setTimeout(() => setInstalling(false), 20_000)
    return () => window.clearTimeout(t)
  }, [installing])
  if (state.status === 'idle') return null
  const mandatory = Boolean(state.mandatory)
  if (dismissed && !mandatory) return null

  const notes = (state.notes ?? '')
    .split(/\r?\n/)
    // В заметках строки уже начинаются с «-» или «–»: убираем их, маркер рисуем сами.
    .map((l) => l.trim().replace(/^[-–—•*·]+\s*/, ''))
    .filter(Boolean)
    .slice(0, 8)

  const title =
    state.status === 'error'
      ? 'Не удалось обновить'
      : installing
        ? 'Запускаю установку…'
        : state.status === 'ready'
          ? 'Обновление готово'
          : `Вышла версия ${state.version ?? ''}`
  const sub =
    state.status === 'error'
      ? humanizeError(state.error ?? 'Попробуйте ещё раз позже.').text
      : installing
        ? 'Программа сейчас закроется, окно установщика появится через несколько секунд.'
        : state.status === 'ready'
          ? 'Перезапустите программу, чтобы установить.'
          : state.status === 'downloading'
            ? mandatory
              ? 'Обязательное обновление загружается.'
              : 'Обновление загружается. Можно скрыть окно или отменить загрузку.'
            : mandatory
              ? 'Обязательное обновление.'
              : 'Обновить сейчас?'

  const card = (
    <div className="surface-raised update-banner w-[380px] max-w-full p-4 shadow-2xl" role="dialog" aria-label="Обновление программы">
      <div className="flex items-start gap-3">
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
            state.status === 'error' ? 'bg-bad/15 text-bad' : 'bg-accent/15 text-accent'
          }`}
        >
          {state.status === 'error' ? <AlertTriangle className="h-4 w-4" /> : <Download className="h-4 w-4" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-body font-semibold text-ink">{title}</p>
          <p className="text-small text-muted">{sub}</p>
        </div>
      </div>

      {notes.length > 0 && state.status !== 'error' && (
        <ul className="no-scrollbar mt-3 max-h-36 space-y-1.5 overflow-y-auto rounded-xl border border-white/[0.07] bg-void p-3 text-small text-ink">
          {notes.map((line, i) => (
            <li key={i} className="flex items-start gap-2.5">
              <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
              <span>{line}</span>
            </li>
          ))}
        </ul>
      )}

      {state.status === 'downloading' && (
        <div className="mt-3">
          <Progress value={state.percent ?? 0} />
          <p className="mt-1.5 text-small text-muted">Загрузка: {state.percent ?? 0}%</p>
        </div>
      )}

      <div className="mt-3.5 flex justify-end gap-2">
        {state.status === 'downloading' && !mandatory && (
          <button type="button" onClick={onCancel} className="btn btn-sm">
            <X className="h-3.5 w-3.5" />
            Отменить загрузку
          </button>
        )}
        {!mandatory && !installing && (
          <button type="button" onClick={onDismiss} className="btn btn-sm">
            {state.status === 'downloading' ? 'Скрыть' : 'Позже'}
          </button>
        )}
        {(state.status === 'available' || state.status === 'error') && (
          <button type="button" onClick={onDownload} className="btn btn-primary btn-sm">
            {state.status === 'error' ? <RefreshCw className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
            {state.status === 'error' ? 'Повторить' : state.portable ? 'Скачать установщик' : 'Обновить'}
          </button>
        )}
        {state.status === 'ready' && (
          <button
            type="button"
            disabled={installing}
            onClick={() => {
              setInstalling(true)
              onInstall()
            }}
            className="btn btn-primary btn-sm"
          >
            {installing ? <Spinner className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {installing ? 'Запускаю…' : 'Перезапустить и установить'}
          </button>
        )}
      </div>
    </div>
  )

  if (mandatory) {
    return <div className="modal-overlay !z-[70] select-none">{card}</div>
  }
  return <div className="fixed top-12 left-1/2 z-[60] -translate-x-1/2 select-none">{card}</div>
}
