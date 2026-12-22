import { useEffect, useState, type ReactNode, memo } from 'react'
import { Crown, ExternalLink, KeyRound, RefreshCw, Trash2 } from 'lucide-react'
import type { AdminState } from '@shared/types'
import { ORB_COLOR_ORDER, ORB_PRESETS } from '../lib/orb-colors'
import { FONT_WEIGHTS, UI_SCALES, getFontWeight, getUiScale, isNotifySoundOn, setFontWeight, setNotifySound, setUiScale, type FontWeightId, type UiScaleId } from '../lib/appearance'
import { playNoticeSound } from '../lib/notify'
import { isStrictDelete, setStrictDelete } from '../lib/settings'
import { useOrbColor } from './OrbColorContext'
import { Banner, Modal, PageHeader, Segmented, Spinner, Switch, useToast } from './ui'

interface Props {
  adminState: AdminState
  onOpenProModal: () => void
}

function Section({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  return (
    <section className="surface p-5">
      <h2 className="text-h2 font-semibold text-ink">{title}</h2>
      {text && <p className="mt-1 max-w-[70ch] text-small leading-relaxed text-muted">{text}</p>}
      <div className="mt-4 divide-y divide-white/[0.07]">{children}</div>
    </section>
  )
}

function Line({ title, text, children }: { title: string; text?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-3 transition-transform duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] first:pt-0 last:pb-0 hover:translate-x-0.5">
      <div className="min-w-0 flex-1 basis-80">
        <p className="text-body font-medium text-ink">{title}</p>
        {text && <p className="mt-0.5 text-small leading-relaxed text-muted">{text}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2.5">{children}</div>
    </div>
  )
}

function Settings({ adminState, onOpenProModal }: Props) {
  const api = window.electronAPI
  const { preset, setColor } = useOrbColor()
  const { toast, show } = useToast()
  const [autorun, setAutorun] = useState(false)
  const [strict, setStrict] = useState(isStrictDelete())
  const [sound, setSound] = useState(isNotifySoundOn())
  const [scale, setScale] = useState<UiScaleId>(getUiScale())
  const [weight, setWeight] = useState<FontWeightId>(getFontWeight())
  const [checking, setChecking] = useState(false)
  const [updateText, setUpdateText] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<'unbind' | 'uninstall' | null>(null)
  const [working, setWorking] = useState(false)

  useEffect(() => {
    api?.getAutorun().then(setAutorun).catch(() => {})
  }, [api])

  const runConfirmed = async (): Promise<void> => {
    const what = confirm
    if (!what || !api) return
    setWorking(true)
    try {
      if (what === 'unbind') {
        const r = await api.deactivateLicense()
        show(r.message ?? 'Готово.', !r.ok)
      } else {
        const r = await api.uninstallSelf()
        if (!r.ok) show(r.error ?? 'Не удалось запустить удаление.', true)
      }
    } finally {
      setWorking(false)
      setConfirm(null)
    }
  }

  const lic = adminState.license
  const until = lic.expiresAt ? new Date(lic.expiresAt * 1000).toLocaleDateString('ru-RU') : null
  const licenseText = adminState.isPro
    ? until
      ? `Действует до ${until}`
      : 'Бессрочная лицензия'
    : lic.status === 'expired'
      ? 'Срок лицензии закончился. Активируйте новый ключ.'
      : lic.status === 'revoked'
        ? 'Лицензия отозвана. Обратитесь к продавцу.'
        : lic.needsOnline
          ? 'Подключитесь к интернету, чтобы подтвердить лицензию.'
          : lic.retryPending
            ? 'Сервер временно не подтвердил лицензию. Проверим ещё раз автоматически.'
            : 'Лицензия не активирована'

  const checkUpdates = async (): Promise<void> => {
    setChecking(true)
    setUpdateText(null)
    try {
      const result = await api?.checkForUpdates()
      setUpdateText(
        !result
          ? 'Не удалось проверить обновления.'
          : result.state.status === 'error'
            ? (result.state.error ?? 'Не удалось проверить обновления.')
            : result.hasUpdate
              ? `Найдена версия ${result.state.version}.`
              : !result.online
                ? 'Нет связи с сервером обновлений.'
                : `У вас последняя версия (v${result.version}).`
      )
    } catch {
      setUpdateText('Не удалось проверить обновления.')
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="relative z-10 pb-12">
      <PageHeader art="settings" title="Параметры" subtitle="Лицензия, обновления, внешний вид и поведение программы." />
      <div className="space-y-5 px-7">
        <Section title="Лицензия">
          <Line
            title={adminState.isPro ? 'PRO активна' : 'Бесплатная версия'}
            text={
              <>
                {licenseText}. Устройство: <span className="mono text-muted">{adminState.machineId || '—'}</span>
              </>
            }
          >
            {adminState.isPro ? (
              <button type="button" className="btn btn-sm" onClick={() => setConfirm('unbind')}>
                Отвязать устройство
              </button>
            ) : (
              <button type="button" className="btn btn-primary btn-sm" onClick={onOpenProModal}>
                <Crown className="h-3.5 w-3.5" />
                Активировать PRO
              </button>
            )}
          </Line>
          {adminState.isPro && (
            <p className="pt-3.5 text-small text-faint">
              Отвязка освободит ключ для другого компьютера. На этом компьютере PRO отключится.
            </p>
          )}
        </Section>

        <Section title="Обновления">
          <Line
            title="Обновления программы"
            text={updateText ?? (adminState.serverOnline ? 'Связь с сервером обновлений есть.' : 'Нет связи с сервером обновлений.')}
          >
            <button type="button" className="btn btn-sm" disabled={checking} onClick={checkUpdates}>
              <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
              Проверить обновления
            </button>
          </Line>
          <Line title="Скачивать обновления автоматически" text="Устанавливается обновление только по вашему подтверждению.">
            <Switch checked={adminState.autoUpdate} label="Скачивать обновления автоматически" onChange={() => void api?.setAutoUpdate(!adminState.autoUpdate)} />
          </Line>
        </Section>

        <Section title="Внешний вид" text="Цвет акцента окрашивает кнопки, переключатели и активные элементы.">
          <Line title="Цвет акцента" text={preset.label}>
            <div className="flex flex-wrap justify-end gap-2.5">
              {ORB_COLOR_ORDER.map((id) => {
                const p = ORB_PRESETS[id]
                const on = preset.id === id
                return (
                  <button
                    key={id}
                    type="button"
                    title={p.label}
                    aria-label={p.label}
                    aria-pressed={on}
                    onClick={() => setColor(id)}
                    className={`h-8 w-8 rounded-full border-2 transition-transform hover:scale-110 ${on ? 'border-ink' : 'border-transparent'}`}
                    style={{ background: p.hex }}
                  />
                )
              })}
            </div>
          </Line>
          <Line title="Масштаб интерфейса" text="Увеличивает текст и плашки целиком, как зум в браузере.">
            <Segmented<UiScaleId>
              value={scale}
              options={UI_SCALES.map((s) => ({ id: s.id, label: s.label }))}
              onChange={(id) => {
                setUiScale(id)
                setScale(id)
              }}
            />
          </Line>
          <Line title="Толщина шрифта" text="Чем плотнее шрифт, тем чётче читается мелкий текст.">
            <Segmented<FontWeightId>
              value={weight}
              options={FONT_WEIGHTS.map((w) => ({ id: w.id, label: w.label }))}
              onChange={(id) => {
                setFontWeight(id)
                setWeight(id)
              }}
            />
          </Line>
        </Section>

        <Section title="Поведение">
          <Line title="Запускать вместе с Windows" text="Программа будет открываться при входе в систему.">
            <Switch
              checked={autorun}
              label="Запускать вместе с Windows"
              onChange={async () => {
                const next = !autorun
                const r = await api?.setAutorun(next)
                if (r?.ok) setAutorun(next)
                else show(r?.error ?? 'Не удалось изменить автозапуск.', true)
              }}
            />
          </Line>
          <Line title="Звук уведомлений" text="Короткий сигнал, когда в верхней части окна появляется сообщение.">
            <Switch
              checked={sound}
              label="Звук уведомлений"
              onChange={() => {
                setNotifySound(!sound)
                setSound(!sound)
                if (!sound) playNoticeSound(true)
              }}
            />
          </Line>
          <Line title="Удалять файлы без корзины" text="Очистка и удаление программ будут стирать файлы сразу и безвозвратно. По умолчанию они уходят в корзину.">
            <Switch
              checked={strict}
              label="Удалять файлы без корзины"
              onChange={() => {
                setStrictDelete(!strict)
                setStrict(!strict)
              }}
            />
          </Line>
          <Line title="Очистить кэш программы" text="Удаляет временные данные самого интерфейса. Настройки и лицензия не затрагиваются.">
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () => {
                const r = await api?.clearAppCache()
                show(r?.ok ? 'Кэш программы очищен.' : (r?.error ?? 'Не удалось очистить кэш.'), !r?.ok)
              }}
            >
              Очистить
            </button>
          </Line>
        </Section>

        <Section
          title="Данные и приватность"
          text="Чтобы работали лицензии и обновления, программа обращается к серверу Cult Cleaner."
        >
          <div className="pb-3.5">
            <p className="text-body font-medium text-ink">Что отправляется на сервер</p>
            <p className="mt-0.5 max-w-[78ch] text-small leading-relaxed text-muted">
              Обезличенный хэш устройства (по нему нельзя узнать ваши данные), версия программы, версия Windows, страна по IP и,
              если вы разрешите, число выполненных оптимизаций. Имена файлов, пути, список программ и содержимое диска не
              отправляются.
            </p>
          </div>
          <Line title="Делиться числом оптимизаций" text="Это число показывается в общей статистике. Без него установка всё равно учитывается.">
            <Switch checked={adminState.shareUsage} label="Делиться числом оптимизаций" onChange={() => void api?.setShareUsage(!adminState.shareUsage)} />
          </Line>
        </Section>

        <Section title="О программе">
          <Line title="Cult Cleaner" text="Чистка и тюнинг Windows.">
            <button type="button" className="btn btn-sm" onClick={() => api?.openExternal('https://github.com/absolutso2new-collab/cult-cleaner')}>
              Связаться с автором
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          </Line>
          <Line title="Удалить программу" text="Запустит деинсталлятор Cult Cleaner. Ваши настройки Windows, изменённые твиками, останутся: откатите их заранее в разделе «Твики».">
            <button type="button" className="btn btn-sm btn-danger" onClick={() => setConfirm('uninstall')}>
              Удалить программу
            </button>
          </Line>
        </Section>

        {!adminState.serverOnline && <Banner kind="info">Сервер лицензий недоступен. Основные функции работают без интернета.</Banner>}

        <p className="pt-3 pb-1 text-center text-cap text-faint/60 select-none">Cult Cleaner {adminState.version || '—'}</p>
      </div>

      <Modal
        open={confirm !== null}
        onClose={() => (working ? undefined : setConfirm(null))}
        title={confirm === 'unbind' ? 'Отвязать это устройство?' : 'Удалить Cult Cleaner?'}
        icon={confirm === 'unbind' ? <KeyRound className="h-5 w-5" /> : <Trash2 className="h-5 w-5" />}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setConfirm(null)} disabled={working}>
              Отмена
            </button>
            <button type="button" className="btn btn-danger-solid" onClick={() => void runConfirmed()} disabled={working}>
              {working && <Spinner className="h-4 w-4" />}
              {confirm === 'unbind' ? 'Отвязать' : 'Удалить программу'}
            </button>
          </>
        }
      >
        <p className="text-body leading-relaxed text-muted">
          {confirm === 'unbind'
            ? 'Ключ освободится для другого компьютера, а на этом PRO отключится. Активировать его снова можно в любой момент.'
            : 'Запустится деинсталлятор программы. Настройки Windows, которые изменили твики, останутся: откатите их заранее в разделе «Твики и профили».'}
        </p>
      </Modal>
      {toast}
    </div>
  )
}

export default memo(Settings)
