import { useState } from 'react'
import { Globe } from 'lucide-react'
import { buildProxyUrl, EMPTY_PROXY, parseProxyLine, previewProxy, type ProxyForm, type ProxyProtocol } from '../lib/proxy'
import { Modal } from './ui'

const PROTOCOLS: { id: ProxyProtocol; label: string }[] = [
  { id: 'http', label: 'HTTP' },
  { id: 'https', label: 'HTTPS (с TLS)' },
  { id: 'socks5', label: 'SOCKS5' }
]

/** Настройка своего прокси для запросов к нейросетям: быстрая вставка строкой или поля по отдельности. */
export function ProxyModal({
  open,
  onClose,
  current,
  onSaved
}: {
  open: boolean
  onClose: () => void
  /** Что подключено сейчас (без логина и пароля). */
  current: { enabled: boolean; label: string }
  /** Прокси сохранён или отключён: свежие данные для окна ключа. */
  onSaved: (info: { enabled: boolean; label: string }) => void
}) {
  const api = window.electronAPI
  const [line, setLine] = useState('')
  const [form, setForm] = useState<ProxyForm>(EMPTY_PROXY)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const set = (patch: Partial<ProxyForm>): void => {
    setForm((f) => ({ ...f, ...patch }))
    setMsg(null)
  }
  const url = buildProxyUrl(form)

  const fill = (): void => {
    const parsed = parseProxyLine(line, form.protocol)
    if (!parsed) return setMsg({ ok: false, text: 'Не разобрал строку. Пример: 185.220.101.5:8080:логин:пароль' })
    setForm(parsed)
    setLine('')
    setMsg(null)
  }

  const check = async (): Promise<void> => {
    if (!api || !url) return setMsg({ ok: false, text: 'Заполните сервер и порт.' })
    setBusy(true)
    setMsg(null)
    const res = await api.checkAiProxy(url)
    setMsg({ ok: res.ok, text: res.message })
    setBusy(false)
  }

  const save = async (): Promise<void> => {
    if (!api || !url) return setMsg({ ok: false, text: 'Заполните сервер и порт.' })
    const res = await api.setAiProxy(url)
    onSaved(res.info)
    if (res.error) return setMsg({ ok: false, text: res.error })
    setForm(EMPTY_PROXY)
    setLine('')
    setMsg(null)
    onClose()
  }

  const drop = async (): Promise<void> => {
    const res = await api?.setAiProxy('')
    if (res) onSaved(res.info)
    setMsg(null)
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={520}
      title="Настройка своего прокси-сервера"
      icon={<Globe className="h-5 w-5" />}
      subtitle="Подходят любые покупные или личные HTTP / SOCKS5 прокси (с логином или без). Через него идут все запросы по вашему ключу: Gemini, Groq, OpenRouter."
      footer={
        <>
          <button type="button" className="btn mr-auto" disabled={busy || !url} onClick={() => void check()}>
            {busy ? 'Проверяю…' : 'Проверить прокси'}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Отмена
          </button>
          <button type="button" className="btn btn-primary" disabled={!url} onClick={() => void save()}>
            Сохранить
          </button>
        </>
      }
    >
      {current.enabled && (
        <div className="mb-4 flex items-center justify-between gap-3 text-small">
          <span className="min-w-0 truncate text-ink">Сейчас подключён: {current.label}</span>
          <button type="button" className="text-accent underline underline-offset-2" onClick={() => void drop()}>
            Отключить
          </button>
        </div>
      )}

      <div className="text-small font-medium text-ink">Быстрая вставка строкой</div>
      <p className="mt-1 text-cap text-faint">Вставьте данные из магазина, например 185.220.101.5:8080:логин:пароль</p>
      <div className="mt-2 flex gap-2">
        <input value={line} onChange={(e) => setLine(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && fill()} className="field mono min-w-0 flex-1" autoComplete="off" spellCheck={false} />
        <button type="button" className="btn" onClick={fill}>
          Заполнить
        </button>
      </div>

      <div className="mt-5 text-small font-medium text-ink">Параметры подключения</div>
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1">
        <span className="text-small text-muted">Протокол:</span>
        {PROTOCOLS.map((p) => (
          <label key={p.id} className="flex cursor-pointer items-center gap-1.5 text-small text-ink">
            <input type="radio" name="proxy-protocol" checked={form.protocol === p.id} onChange={() => set({ protocol: p.id })} />
            {p.label}
          </label>
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <input value={form.host} onChange={(e) => set({ host: e.target.value.trim() })} placeholder="Сервер" className="field mono min-w-0 flex-1" autoComplete="off" spellCheck={false} />
        <input value={form.port} onChange={(e) => set({ port: e.target.value.replace(/\D/g, '').slice(0, 5) })} placeholder="Порт" className="field mono w-24" autoComplete="off" />
      </div>
      <div className="mt-2 flex gap-2">
        <input value={form.user} onChange={(e) => set({ user: e.target.value })} placeholder="Логин" className="field mono min-w-0 flex-1" autoComplete="off" spellCheck={false} />
        <input type="password" value={form.pass} onChange={(e) => set({ pass: e.target.value })} placeholder="Пароль" className="field mono min-w-0 flex-1" autoComplete="new-password" />
      </div>
      <p className="mt-1 text-cap text-faint">Логин и пароль нужны, только если прокси требует авторизацию.</p>

      <div className="surface mono mt-4 truncate px-3 py-2 text-small text-muted">Итог: {previewProxy(form) || '…'}</div>
      {msg && <p className={`mt-3 text-small ${msg.ok ? 'text-ok' : 'text-bad'}`}>{msg.text}</p>}
    </Modal>
  )
}
