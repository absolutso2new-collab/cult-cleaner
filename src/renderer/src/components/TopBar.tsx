import { useEffect, useState } from 'react'
import { ArrowUpRight, Copy, Download, Info, Minus, RefreshCw, RotateCw, Send, Square, X } from 'lucide-react'
import type { AdminState, UpdateState } from '@shared/types'
import { notify } from '../lib/notify'
import { useTuning } from '../lib/useTuning'
import { useUpdateCheck } from '../lib/useUpdateCheck'
import { Modal } from './ui'
import { Sigil } from './Sidebar'

const TELEGRAM_URL = 'https://github.com/absolutso2new-collab/cult-cleaner'

function greeting(): string {
  const h = new Date().getHours()
  if (h < 5) return 'Доброй ночи'
  if (h < 12) return 'Доброе утро'
  if (h < 18) return 'Добрый день'
  return 'Добрый вечер'
}

interface Props {
  adminState: AdminState
  updateState: UpdateState
}

/** Шапка рабочей области на всех экранах: приветствие, версия, быстрые кнопки и кнопки окна. */
export default function TopBar({ adminState, updateState }: Props) {
  const api = window.electronAPI
  const [maximized, setMaximized] = useState(false)
  const [about, setAbout] = useState(false)
  const { checking, check } = useUpdateCheck()
  const { data } = useTuning()
  const elevated = data?.elevated ?? null

  useEffect(() => {
    if (!api) return
    let mounted = true
    api.isMaximized().then((val) => {
      if (mounted) setMaximized(val)
    })
    const unsub = api.onMaximizedChange(setMaximized)
    return () => {
      mounted = false
      unsub()
    }
  }, [api])

  const relaunch = async (): Promise<void> => {
    const res = await api?.relaunchAsAdmin?.()
    if (res && !res.ok) notify(res.error ?? 'Не удалось перезапустить от имени администратора.', 'bad')
  }

  const openTelegram = (): void => void api?.openExternal(TELEGRAM_URL)

  const status = updateState.status
  const versionText =
    status === 'available'
      ? 'Доступно обновление'
      : status === 'downloading'
        ? `Загрузка обновления: ${updateState.percent ?? 0}%`
        : status === 'ready'
          ? 'Обновление готово'
          : status === 'error'
            ? 'Не удалось проверить'
            : adminState.serverOnline
              ? 'актуальна'
              : 'не проверена'
  const shownVersion = status === 'available' || status === 'ready' ? (updateState.version ?? adminState.version) : adminState.version

  return (
    <>
    <header className="topbar app-drag">
      <div className="min-w-0">
        <h1 className="topbar-title truncate">
          {greeting()}, <span className="text-accent">{adminState.username}</span>!
        </h1>
        <div className="app-no-drag mt-0.5 flex items-center gap-2 text-small text-muted">
          <span className="truncate">Версия: {versionText}</span>
          {shownVersion && <span className="ver-badge num">{shownVersion}</span>}
          {status === 'available' && (
            <button type="button" className="icon-pill" onClick={() => void api?.downloadUpdate?.()} aria-label="Скачать обновление" title={updateState.portable ? 'Скачать установщик' : 'Обновить'}>
              <Download className="h-3.5 w-3.5" />
            </button>
          )}
          {status === 'downloading' && !updateState.mandatory && (
            <button type="button" className="icon-pill" onClick={() => void api?.cancelUpdate?.()} aria-label="Отменить загрузку" title={`Загрузка ${updateState.percent ?? 0}%: нажмите, чтобы отменить`}>
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          {status === 'ready' && (
            <button type="button" className="icon-pill" onClick={() => void api?.installUpdate?.()} aria-label="Перезапустить и установить" title="Перезапустить и установить">
              <RotateCw className="h-3.5 w-3.5" />
            </button>
          )}
          {status !== 'available' && status !== 'ready' && status !== 'downloading' && (
            <button type="button" className="icon-pill" onClick={() => void check()} disabled={checking} aria-label="Проверить обновление" title="Проверить обновление">
              <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>
      </div>

      <div className="app-no-drag ml-auto flex shrink-0 items-center gap-2">
        <button type="button" className="cap-btn cap-icon" onClick={openTelegram} aria-label="Telegram автора" title="Telegram автора">
          <Send className="h-3.5 w-3.5" />
        </button>
        <button type="button" className="cap-btn" onClick={() => setAbout(true)}>
          <Info className="h-3.5 w-3.5" />
          О программе
        </button>
        {elevated === false ? (
          <button type="button" className="cap-btn" onClick={() => void relaunch()} title="Перезапустить от имени администратора">
            <span className="status-dot" data-tone="warn" />
            Без прав администратора
          </button>
        ) : (
          <span className="cap-btn cursor-default">
            <span className="status-dot" data-tone={elevated ? 'ok' : 'idle'} />
            {elevated === null ? 'Права: проверяю' : 'Администратор'}
          </span>
        )}
        {api && (
          <div className="ml-1 flex items-center gap-0.5">
            <button type="button" onClick={api.minimize} className="window-btn" aria-label="Свернуть">
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={api.toggleMaximize} className="window-btn" aria-label={maximized ? 'Восстановить' : 'Развернуть'}>
              {maximized ? <Copy className="h-3 w-3" /> : <Square className="h-3 w-3" />}
            </button>
            <button type="button" onClick={api.close} className="window-btn window-btn-close" aria-label="Закрыть">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>

      {/* Окно вне шапки: иначе область перетаскивания окна перехватывала бы клики под затемнением. */}
      <Modal
        open={about}
        onClose={() => setAbout(false)}
        title="Cult Cleaner"
        subtitle="Чистка и тюнинг Windows"
        icon={<Sigil size={26} />}
        width={420}
        footer={
          <>
            <button type="button" className="btn" onClick={openTelegram}>
              Связаться с автором
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setAbout(false)}>
              Закрыть
            </button>
          </>
        }
      >
        <dl className="space-y-2.5 text-body">
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-muted">Версия</dt>
            <dd className="num text-ink">{adminState.version || '—'}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-muted">Лицензия</dt>
            <dd className="text-ink">
              {adminState.isPro
                ? adminState.license.expiresAt
                  ? `PRO до ${new Date(adminState.license.expiresAt * 1000).toLocaleDateString('ru-RU')}`
                  : 'PRO, бессрочная'
                : 'Бесплатная'}
            </dd>
          </div>
          {adminState.machineId && (
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-muted">Устройство</dt>
              <dd className="num text-ink">{adminState.machineId}</dd>
            </div>
          )}
        </dl>
        <p className="mt-4 text-small text-muted">
          Все изменения системы можно откатить. Если что-то работает не так, напишите автору в Telegram: приложите версию из этого окна.
        </p>
      </Modal>
    </>
  )
}
