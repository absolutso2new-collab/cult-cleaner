import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode, memo } from 'react'
import { AlertTriangle, Check, ChevronUp, Clock, Copy, Download, Gamepad2, Globe, HardDrive, KeyRound, RotateCcw, Send, ShieldCheck, Zap } from 'lucide-react'
import type { AdminState, AiSource, AiTier, AiUsage, ChatMessage } from '@shared/types'
import { notify } from '../lib/notify'
import { ProxyModal } from './ProxyModal'
import { Modal, PageHeader, ProTag } from './ui'

interface Props {
  adminState: AdminState
  onOpenProModal: () => void
}

interface Msg {
  id: string
  role: 'user' | 'assistant'
  content: string
  time: string
  model?: string
  sources?: AiSource[]
}

const TIERS: { id: AiTier; label: string; hint: string }[] = [
  { id: 'lite', label: 'Flash Lite', hint: 'Быстрые и короткие ответы' },
  { id: 'flash', label: 'Flash', hint: 'Баланс скорости и качества' },
  { id: 'pro', label: 'Pro', hint: 'Глубокий разбор сложных задач' }
]
const TIER_KEY = 'cc.aiTier'

function savedTier(): AiTier {
  try {
    const v = localStorage.getItem(TIER_KEY)
    if (v === 'lite' || v === 'flash' || v === 'pro') return v
  } catch {
    /* хранилище недоступно */
  }
  return 'flash'
}

const GEMINI_MODEL_KEY = 'cc.aiGeminiModel'

/** Модель Gemini, выбранная пользователем в прошлый раз. Пустая строка — выбора ещё не было. */
function savedGeminiModel(): string {
  try {
    return localStorage.getItem(GEMINI_MODEL_KEY) ?? ''
  } catch {
    return ''
  }
}

const SOURCE_KEY = 'cc.aiSource'
const GEMINI_USE_KEY = 'cc.aiGeminiUse'

/** Что выбрано в меню: уровень Cult Cleaner или модель Gemini по своему ключу. */
function savedSource(): 'tier' | 'gemini' {
  try {
    return localStorage.getItem(SOURCE_KEY) === 'tier' ? 'tier' : 'gemini'
  } catch {
    return 'gemini'
  }
}

const todayKey = (): string => new Date().toISOString().slice(0, 10)

/** Сколько запросов отправлено по каждой модели Gemini сегодня (считаем сами: Google лимиты по API не отдаёт). */
function savedGeminiUse(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(GEMINI_USE_KEY) ?? 'null') as { d?: string; c?: Record<string, number> } | null
    if (raw && raw.d === todayKey() && raw.c) return raw.c
  } catch {
    /* хранилище недоступно */
  }
  return {}
}

const WEB_KEY = 'cc.aiWeb'

/** Поиск в сети включён по умолчанию; выбор запоминается. */
function savedWeb(): boolean {
  try {
    return localStorage.getItem(WEB_KEY) !== '0'
  } catch {
    return true
  }
}

const STARTERS = [
  {
    icon: Zap,
    title: 'Что тормозит мой компьютер',
    hint: 'Разбор железа и узких мест',
    prompt: 'Проанализируй моё железо и скажи, что ограничивает производительность и что можно улучшить.'
  },
  {
    icon: Gamepad2,
    title: 'Снизить задержку в играх',
    hint: 'Input lag, фризы, пинг',
    prompt: 'Как уменьшить задержку ввода и фризы в соревновательных играх на моём железе?'
  },
  {
    icon: ShieldCheck,
    title: 'Какие службы можно отключить',
    hint: 'Телеметрия и лишние компоненты',
    prompt: 'Какие службы Windows и компоненты телеметрии можно безопасно отключить на моём компьютере?'
  },
  {
    icon: HardDrive,
    title: 'Память и файл подкачки',
    hint: 'Подбор настроек под ваше ОЗУ',
    prompt: 'Как правильно настроить файл подкачки и память при моём объёме ОЗУ?'
  }
]

const OWN_KEY: Record<string, string> = {
  groq: 'свой ключ Groq',
  gemini: 'свой ключ Google Gemini',
  openrouter: 'свой ключ OpenRouter'
}

/** Минимальная разметка ответа: **жирный**, `код`, списки и заголовки. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) return <b key={i} className="font-semibold text-ink">{part.slice(2, -2)}</b>
    if (part.startsWith('`') && part.endsWith('`')) return <code key={i} className="mono rounded bg-white/10 px-1 py-0.5 text-small">{part.slice(1, -1)}</code>
    return <Fragment key={i}>{part}</Fragment>
  })
}

/** Лимиты сбрасываются в 00:00 UTC (03:00 по Москве). */
function resetIn(): string {
  const n = new Date()
  const next = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1)
  const m = Math.max(1, Math.round((next - n.getTime()) / 60000))
  const h = Math.floor(m / 60)
  return h ? `${h} ч ${m % 60} мин` : `${m} мин`
}

const usedPct = (t: { limit: number; used: number }): number => (t.limit ? Math.min(100, Math.round((t.used / t.limit) * 100)) : 0)
const toneOf = (pct: number): string => (pct >= 100 ? 'text-bad' : pct >= 80 ? 'text-warn' : 'text-accent')

/** Кольцо использования рядом с выбором модели: дуга растёт по мере расхода лимита. */
function UsageRing({ pct, tone }: { pct: number; tone: string }) {
  const r = 8
  const c = 2 * Math.PI * r
  return (
    <svg viewBox="0 0 22 22" className={`h-[22px] w-[22px] -rotate-90 ${tone}`} aria-hidden="true">
      <circle cx="11" cy="11" r={r} fill="none" stroke="rgb(255 255 255 / 0.16)" strokeWidth="2.5" />
      <circle
        cx="11"
        cy="11"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - Math.max(pct, 4) / 100)}
        style={{ transition: 'stroke-dashoffset 0.4s ease' }}
      />
    </svg>
  )
}

const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

/**
 * Страховка от ответов, которые нейросеть всё же написала таблицей или с лишней разметкой: чат их не рисует,
 * и получаются столбики из «|» и «-----». Таблица превращается в список, служебные линии убираются.
 */
function tidy(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, ' ')
    .split('\n')
    .map((line) => {
      if (/^\s*([-*_])\1{2,}\s*$/.test(line) || TABLE_SEPARATOR.test(line)) return null
      if (/^\s*\|.*\|\s*$/.test(line)) {
        const cells = line.trim().slice(1, -1).split('|').map((c) => c.trim()).filter(Boolean)
        return cells.length ? `- ${cells.join(' — ')}` : null
      }
      return line.replace(/^\s{0,3}#{1,6}\s+/, '')
    })
    .filter((l): l is string => l !== null)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
}

type Part = { code: false; text: string } | { code: true; lang: string; text: string }

/** Делит ответ на текст и блоки кода (```язык ... ```); незакрытый блок в конце тоже считается кодом. */
function splitParts(text: string): Part[] {
  const parts: Part[] = []
  const re = /```([^\n`]*)\n([\s\S]*?)(?:\n?```|$)/g
  let last = 0
  for (const m of text.matchAll(re)) {
    if (m.index > last) parts.push({ code: false, text: text.slice(last, m.index) })
    parts.push({ code: true, lang: m[1].trim().toLowerCase(), text: m[2].replace(/\s+$/, '') })
    last = m.index + m[0].length
  }
  if (last < text.length) parts.push({ code: false, text: text.slice(last) })
  return parts.filter((p) => p.code || p.text.trim())
}

const LANG_EXT: Record<string, string> = {
  powershell: 'ps1', ps1: 'ps1', pwsh: 'ps1', bat: 'bat', batch: 'bat', cmd: 'bat', bash: 'sh', sh: 'sh', shell: 'sh',
  python: 'py', py: 'py', javascript: 'js', js: 'js', typescript: 'ts', ts: 'ts', json: 'json', html: 'html', css: 'css',
  xml: 'xml', yaml: 'yml', yml: 'yml', sql: 'sql', c: 'c', cpp: 'cpp', csharp: 'cs', cs: 'cs', reg: 'reg', ini: 'ini', vbs: 'vbs'
}

/** Блок кода как в Gemini: язык сверху, справа «Копировать» и «Скачать». */
function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const api = window.electronAPI
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const ext = LANG_EXT[lang] ?? 'txt'
  const label = lang ? (lang === 'ps1' || lang === 'pwsh' ? 'powershell' : lang) : 'текст'
  return (
    <div className="codeblock">
      <div className="codeblock-head">
        <span className="mono truncate">{label}</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="codeblock-btn"
            aria-label="Скачать"
            title="Сохранить в файл"
            onClick={() => {
              void api?.saveTextFile(`script.${ext}`, code).then((ok) => ok && notify('Файл сохранён', 'ok'))
            }}
          >
            <Download className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="codeblock-btn"
            aria-label="Копировать код"
            title="Копировать код"
            onClick={() => {
              void navigator.clipboard.writeText(code)
              notify('Код скопирован', 'ok')
              setCopied(true)
              window.clearTimeout(timer.current)
              timer.current = window.setTimeout(() => setCopied(false), 1500)
            }}
          >
            {copied ? <Check className="h-3.5 w-3.5 text-ok" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
      <pre className="codeblock-body mono">{code}</pre>
    </div>
  )
}

function Answer({ text }: { text: string }) {
  return (
    <div className="space-y-2.5">
      {splitParts(text).map((p, i) => (p.code ? <CodeBlock key={i} lang={p.lang} code={p.text} /> : <Prose key={i} text={p.text} />))}
    </div>
  )
}

function Prose({ text }: { text: string }) {
  const blocks = tidy(text).split(/\n{2,}/)
  return (
    <div className="space-y-2.5 text-body leading-relaxed text-ink">
      {blocks.map((block, i) => {
        const lines = block.split('\n')
        if (lines.every((l) => /^\s*([-*]|\d+[.)])\s+/.test(l))) {
          const ordered = /^\s*\d/.test(lines[0])
          const items = lines.map((l, j) => <li key={j}>{inline(l.replace(/^\s*([-*]|\d+[.)])\s+/, ''))}</li>)
          return ordered ? (
            <ol key={i} className="list-decimal space-y-1 pl-5">{items}</ol>
          ) : (
            <ul key={i} className="list-disc space-y-1 pl-5">{items}</ul>
          )
        }
        if (/^#{1,3}\s/.test(block)) return <p key={i} className="font-semibold text-ink">{inline(block.replace(/^#{1,3}\s+/, ''))}</p>
        return <p key={i} className="whitespace-pre-wrap">{inline(block)}</p>
      })}
    </div>
  )
}

function Assistant({ adminState, onOpenProModal }: Props) {
  const api = window.electronAPI
  const [tier, setTier] = useState<AiTier>(savedTier)
  const [web, setWeb] = useState(savedWeb)
  const [usage, setUsage] = useState<AiUsage | null>(null)
  const [geminiModels, setGeminiModels] = useState<string[]>([])
  const [geminiModel, setGeminiModel] = useState<string>(savedGeminiModel)
  const [geminiLive, setGeminiLive] = useState(true)
  const [geminiNote, setGeminiNote] = useState('')
  const [modelsTick, setModelsTick] = useState(0)
  const [proxy, setProxy] = useState<{ enabled: boolean; label: string }>({ enabled: false, label: '' })
  const [proxyOpen, setProxyOpen] = useState(false)
  const [source, setSource] = useState<'tier' | 'gemini'>(savedSource)
  const [geminiUse, setGeminiUse] = useState<Record<string, number>>(savedGeminiUse)
  const [messages, setMessages] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [keyOpen, setKeyOpen] = useState(false)
  const [keyInput, setKeyInput] = useState('')
  const [menu, setMenu] = useState<'model' | 'usage' | null>(null)
  const dock = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, loading])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  useEffect(() => {
    let alive = true
    void api?.getAiUsage().then((u) => alive && u && setUsage(u))
    return () => {
      alive = false
    }
  }, [api, adminState.isPro])

  const hasKey = Boolean(adminState.aiKeyMask)
  const isGemini = hasKey && adminState.aiProvider === 'gemini'
  // Gemini-ключ не отключает уровни Cult Cleaner: пользователь выбирает любое из двух в одном меню.
  const useGemini = isGemini && source === 'gemini' && Boolean(geminiModel)
  const ownKey = hasKey && (!isGemini || useGemini) ? OWN_KEY[adminState.aiProvider] : undefined

  // Список моделей запрашиваем сразу после сохранения ключа (и при открытии программы, если ключ уже
  // есть): adminState приходит реактивно — заново спрашивать не нужно ждать перезапуска.
  useEffect(() => {
    if (!isGemini) {
      setGeminiModels([])
      return
    }
    let alive = true
    void api?.getGeminiModels().then((res) => {
      if (!alive) return
      setGeminiModels(res.models)
      setGeminiLive(res.live)
      setGeminiNote(res.error ?? '')
    })
    return () => {
      alive = false
    }
  }, [api, isGemini, adminState.aiKeyMask, modelsTick])

  useEffect(() => {
    void api?.getAiProxy().then(setProxy)
  }, [api])

  // Список загрузился: если сохранённого выбора нет или его больше нет в списке, выбираем первую модель.
  useEffect(() => {
    if (geminiModels.length === 0) return
    if (geminiModels.includes(geminiModel)) return
    setGeminiModel(geminiModels[0])
    try {
      localStorage.setItem(GEMINI_MODEL_KEY, geminiModels[0])
    } catch {
      /* не критично */
    }
  }, [geminiModels, geminiModel])

  const pickGeminiModel = (id: string): void => {
    setMenu(null)
    setGeminiModel(id)
    setSource('gemini')
    try {
      localStorage.setItem(GEMINI_MODEL_KEY, id)
      localStorage.setItem(SOURCE_KEY, 'gemini')
    } catch {
      /* не критично */
    }
  }

  const current = usage?.tiers.find((t) => t.id === tier)
  const left = current && !current.locked ? Math.max(0, current.limit - current.used) : null
  const meter = left !== null && current ? left / current.limit : null
  const geminiToday = geminiUse[geminiModel] ?? 0
  const limitText = useGemini
    ? `${geminiModel}: сегодня ваших запросов ${geminiToday}. Лимит задаёт Google`
    : ownKey
      ? 'Свой ключ: лимиты программы не действуют'
      : current
        ? current.locked
          ? 'Pro доступен с лицензией PRO'
          : `Осталось сегодня: ${left} из ${current.limit}`
        : ''
  const limitTone = useGemini || meter === null ? 'text-faint' : meter === 0 ? 'text-bad' : meter <= 0.2 ? 'text-warn' : 'text-muted'
  const ringPct = current && !current.locked && !ownKey ? usedPct(current) : 0
  const pickTier = (id: AiTier): void => {
    setMenu(null)
    if (id === 'pro' && !adminState.isPro) return onOpenProModal()
    setTier(id)
    setSource('tier')
    try {
      localStorage.setItem(TIER_KEY, id)
      localStorage.setItem(SOURCE_KEY, 'tier')
    } catch {
      /* не критично */
    }
  }

  const toggleWeb = (): void => {
    const next = !web
    setWeb(next)
    notify(next ? 'Поиск в интернете включён' : 'Поиск в интернете выключен', 'info')
    try {
      localStorage.setItem(WEB_KEY, next ? '1' : '0')
    } catch {
      /* не критично */
    }
  }

  const pickRef = useRef(pickTier)
  pickRef.current = pickTier
  const pickGeminiRef = useRef(pickGeminiModel)
  pickGeminiRef.current = pickGeminiModel
  const geminiRef = useRef<{ isGemini: boolean; models: string[] }>({ isGemini, models: geminiModels })
  geminiRef.current = { isGemini, models: geminiModels }

  // Меню закрывается по клику снаружи и Esc; в меню модели работают цифры 1-9, как в меню Claude.
  useEffect(() => {
    if (!menu) return
    const down = (e: PointerEvent): void => {
      if (dock.current && !dock.current.contains(e.target as Node)) setMenu(null)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenu(null)
      else if (menu === 'model' && /^[1-3]$/.test(e.key)) {
        e.preventDefault()
        pickRef.current(TIERS[Number(e.key) - 1].id)
      } else if (menu === 'model' && geminiRef.current.isGemini && /^[4-9]$/.test(e.key)) {
        const picked = geminiRef.current.models[Number(e.key) - 4]
        if (picked) {
          e.preventDefault()
          pickGeminiRef.current(picked)
        }
      }
    }
    document.addEventListener('pointerdown', down)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', down)
      document.removeEventListener('keydown', key)
    }
  }, [menu])

  const send = useCallback(
    async (preset?: string) => {
      const text = (preset ?? input).trim()
      if (!text || loading || !api) return
      setError(null)
      const user: Msg = { id: `u${Date.now()}`, role: 'user', content: text, time: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) }
      const next = [...messages, user]
      setMessages(next)
      setInput('')
      setLoading(true)
      try {
        const payload: ChatMessage[] = next.map((m) => ({ role: m.role, content: m.content }))
        // Gemini-ключ есть, но выбран уровень Cult Cleaner: 'server' велит не трогать свой ключ.
        const res = await api.chatWithAi(payload, tier, web && !ownKey, useGemini ? geminiModel : isGemini ? 'server' : undefined)
        if (res.usage) setUsage(res.usage)
        if (res.ok && res.reply && useGemini) {
          setGeminiUse((prev) => {
            const next = { ...prev, [geminiModel]: (prev[geminiModel] ?? 0) + 1 }
            try {
              localStorage.setItem(GEMINI_USE_KEY, JSON.stringify({ d: todayKey(), c: next }))
            } catch {
              /* не критично */
            }
            return next
          })
        }
        if (res.ok && res.reply) {
          setMessages((p) => [...p, { id: `a${Date.now()}`, role: 'assistant', content: res.reply, model: res.modelLabel, sources: res.sources, time: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) }])
        } else setError(res.error ?? 'Не удалось получить ответ.')
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Не удалось связаться с ИИ.')
      } finally {
        setLoading(false)
      }
    },
    [api, input, loading, messages, tier, web, ownKey, isGemini, useGemini, geminiModel]
  )

  const closeKey = (): void => {
    setKeyOpen(false)
    setKeyInput('')
  }

  const saveKey = async (): Promise<void> => {
    // Поле ключа пустое, а ключ уже есть: ничего не меняем, удаляется он отдельной кнопкой.
    if (keyInput.trim()) {
      const state = await api?.setAiApiKey(keyInput.trim())
      if (state && state.aiProvider === 'pollinations') {
        notify('Ключ сохранён, но не распознан: ни Groq, ни Gemini, ни OpenRouter его не приняли. Проверьте ключ, интернет и прокси', 'bad')
      } else notify('Ключ сохранён', 'ok')
    }
    setModelsTick((n) => n + 1)
    closeKey()
  }

  const removeKey = async (): Promise<void> => {
    await api?.setAiApiKey('')
    notify('Ключ удалён', 'ok')
    closeKey()
  }

  return (
    <div className="relative z-10 flex h-full w-full flex-col pb-5">
      <PageHeader art="assistant"
        title="Ассистент"
        subtitle={ownKey ? `Нейросеть: ${ownKey}, без дневных лимитов` : 'Нейросеть Cult Cleaner: бесплатно, с дневными лимитами'}
        actions={
          <>
            <button type="button" className="btn btn-sm" onClick={() => setKeyOpen(true)}>
              <KeyRound className="h-3.5 w-3.5" />
              Ключ нейросети
            </button>
            {messages.length > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setMessages([])
                  setError(null)
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Новый диалог
              </button>
            )}
          </>
        }
      />

      <div className="mx-auto flex min-h-0 w-full max-w-[860px] flex-1 flex-col overflow-y-auto px-7">
        {messages.length === 0 ? (
          <div className="hero-glow my-auto p-6 msg-in">
            <div className="flex items-start gap-4">
              <div className="min-w-0">
                <h2 className="display text-metric font-bold text-ink">О чём спросить?</h2>
                <p className="mt-1.5 max-w-[60ch] text-body leading-relaxed text-muted">
                  Ассистент знает ваш процессор, видеокарту, объём памяти, версию Windows и текущую оценку настройки. Советы нужно
                  проверять: нейросеть может ошибаться.
                </p>
              </div>
            </div>
            <div className="mt-6 grid auto-rows-fr grid-cols-2 gap-3 max-[900px]:grid-cols-1">
              {STARTERS.map((s, i) => {
                const Icon = s.icon
                return (
                  <button
                    key={s.title}
                    type="button"
                    onClick={() => void send(s.prompt)}
                    className="starter"
                    style={{ animationDelay: `${60 + i * 50}ms` }}
                  >
                    <span className="tile tile-accent h-9 w-9 shrink-0 rounded-[10px]">
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-body font-medium text-ink">{s.title}</span>
                      <span className="mt-0.5 block text-small text-muted">{s.hint}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : (
          <div className="space-y-4 py-2">
            {messages.map((m) =>
              m.role === 'user' ? (
                <div key={m.id} className="flex justify-end">
                  <div className="msg-in max-w-[80%] rounded-2xl rounded-tr-md bg-accent px-4 py-2.5 text-body leading-relaxed text-accent-ink">
                    <p className="whitespace-pre-wrap">{m.content}</p>
                  </div>
                </div>
              ) : (
                <div key={m.id} className="surface msg-in max-w-[92%] rounded-2xl rounded-tl-md p-4">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-small text-faint">Ассистент{m.model ? `, ${m.model}` : ''}, {m.time}</span>
                    <button
                      type="button"
                      className="flex items-center gap-1 rounded-md px-2 py-1 text-small text-muted hover:bg-white/10 hover:text-ink"
                      onClick={() => {
                        void navigator.clipboard.writeText(m.content)
                        setCopied(m.id)
                        window.clearTimeout(timer.current)
                        timer.current = window.setTimeout(() => setCopied(null), 1800)
                      }}
                    >
                      {copied === m.id ? <Check className="h-3.5 w-3.5 text-ok" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied === m.id ? 'Скопировано' : 'Копировать'}
                    </button>
                  </div>
                  <Answer text={m.content} />
                  {m.sources && m.sources.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      <span className="text-cap text-faint">Источники:</span>
                      {m.sources.map((s) => (
                        <button key={s.url} type="button" className="source-chip" title={s.title} onClick={() => api?.openExternal(s.url)}>
                          <Globe className="h-3 w-3 shrink-0" />
                          <span className="truncate">{s.host}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            )}
            {loading && (
              <div className="msg-in flex items-center gap-2.5 text-small text-muted" role="status">
                <span className="flex items-center gap-1" aria-hidden="true">
                  {[0, 1, 2].map((i) => (
                    <span key={i} className="typing-dot" style={{ animationDelay: `${i * 0.16}s` }} />
                  ))}
                </span>
                {web && !ownKey ? 'Ассистент думает и ищет в сети' : 'Ассистент думает'}
              </div>
            )}
            {error && (
              <div className="flex items-start gap-2.5 rounded-xl border border-bad/40 bg-bad/[0.08] px-4 py-3 text-small text-ink">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-bad" />
                {error}
              </div>
            )}
            <div ref={end} />
          </div>
        )}
      </div>

      <div className="mx-auto w-full max-w-[860px] px-7 pt-3">
        <div className="surface space-y-2 p-3">
          <form
            className="composer flex items-center gap-2 rounded-xl border border-white/15 bg-void p-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              void send()
            }}
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={loading}
              placeholder="Спросите о настройке компьютера, играх или проблемах Windows"
              className="h-9 flex-1 bg-transparent px-3 text-body text-ink outline-none placeholder:text-faint disabled:opacity-50"
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={!input.trim() || loading} aria-label="Отправить">
              <Send className="h-3.5 w-3.5" />
              Отправить
            </button>
          </form>

          <div className="flex items-center justify-between gap-3 px-1">
            <span className={`min-w-0 truncate text-small ${limitTone}`}>{limitText}</span>
            <div ref={dock} className="relative flex shrink-0 items-center gap-1">
              {!ownKey && (
                <button
                  type="button"
                  className={`menu-chip ${web ? 'is-on' : ''}`}
                  aria-pressed={web}
                  title={web ? 'Поиск в интернете включён: ассистент сам ищет свежие данные' : 'Поиск в интернете выключен'}
                  onClick={toggleWeb}
                >
                  <Globe className="h-3.5 w-3.5" />
                  Поиск
                </button>
              )}
              <button
                type="button"
                className={`menu-chip ${menu === 'model' ? 'is-open' : ''}`}
                aria-haspopup="menu"
                aria-expanded={menu === 'model'}
                onClick={() => setMenu(menu === 'model' ? null : 'model')}
              >
                {useGemini ? geminiModel : TIERS.find((t) => t.id === tier)?.label}
                <ChevronUp className={`h-3.5 w-3.5 transition-transform ${menu === 'model' ? '' : 'rotate-180'}`} />
              </button>
              <button
                type="button"
                className={`menu-chip menu-ring ${menu === 'usage' ? 'is-open' : ''}`}
                aria-label="Использование"
                aria-haspopup="dialog"
                aria-expanded={menu === 'usage'}
                onClick={() => setMenu(menu === 'usage' ? null : 'usage')}
              >
                <UsageRing pct={ringPct} tone={meter === null || ownKey ? 'text-faint' : toneOf(ringPct)} />
              </button>

              {menu === 'model' && (
                <div className="pop right-0 w-[320px] max-h-[360px] overflow-y-auto" role="menu">
                  {isGemini && <div className="px-3 pb-1 pt-2 text-cap text-faint">Cult Cleaner AI</div>}
                  {TIERS.map((t, i) => {
                    const locked = t.id === 'pro' && !adminState.isPro
                    const active = !useGemini && tier === t.id
                    return (
                      <button key={t.id} type="button" role="menuitemradio" aria-checked={active} className="pop-item" onClick={() => pickTier(t.id)}>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2 text-body font-medium text-ink">
                            {t.label}
                            {locked && <ProTag />}
                          </span>
                          <span className="block text-small text-muted">{t.hint}</span>
                        </span>
                        {active ? <Check className="h-4 w-4 shrink-0 text-accent" /> : <span className="pop-key">{i + 1}</span>}
                      </button>
                    )
                  })}
                  {isGemini && (
                    <>
                      <div className="mt-1 border-t border-white/[0.07] px-3 pb-1 pt-2 text-cap text-faint">Gemini: ваш ключ</div>
                      {!geminiLive && geminiModels.length > 0 && (
                        <div className="px-3 pb-1 text-small text-warn">
                          {geminiNote === 'region'
                            ? 'Google не отвечает из вашего региона: показан примерный список. Подключите прокси в «Ключ нейросети».'
                            : `Показан примерный список (${geminiNote || 'Google не ответил'}).`}
                        </div>
                      )}
                      {geminiModels.length === 0 ? (
                        <div className="px-3 py-2.5 text-small text-muted">Загружаю список моделей вашего ключа…</div>
                      ) : (
                        geminiModels.map((id, i) => {
                          const active = useGemini && geminiModel === id
                          return (
                            <button key={id} type="button" role="menuitemradio" aria-checked={active} className="pop-item" onClick={() => pickGeminiModel(id)}>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-body font-medium text-ink">{id}</span>
                                <span className="block text-small text-muted">Сегодня запросов: {geminiUse[id] ?? 0}</span>
                              </span>
                              {active ? <Check className="h-4 w-4 shrink-0 text-accent" /> : i < 6 ? <span className="pop-key">{i + 4}</span> : null}
                            </button>
                          )
                        })
                      )}
                    </>
                  )}
                </div>
              )}

              {menu === 'usage' && (
                <div className="pop right-0 w-[340px] p-0" role="dialog" aria-label="Использование">
                  <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] px-4 py-3">
                    <span className="text-body font-semibold text-ink">Использование</span>
                    {!ownKey && usage && (
                      <span className="reset-badge" title="Когда лимиты обнулятся">
                        <Clock className="h-3 w-3" />
                        сброс через {resetIn()}
                      </span>
                    )}
                  </div>
                  <div className="p-4">
                    {useGemini ? (
                      <div>
                        <p className="text-small text-muted">Запросы идут по вашему ключу Gemini, лимиты программы не действуют. Квоты (запросов в минуту и в день) задаёт Google для вашего ключа и тарифа, по API они не отдаются, поэтому ниже счётчик отправленных отсюда запросов.</p>
                        {Object.entries(geminiUse).map(([id, n]) => (
                          <div key={id} className="mt-3 flex items-baseline justify-between gap-3 text-small">
                            <span className="min-w-0 truncate font-medium text-ink">{id}</span>
                            <span className="num text-muted">{n} сегодня</span>
                          </div>
                        ))}
                      </div>
                    ) : ownKey ? (
                      <p className="text-small text-muted">Свой ключ: лимиты программы не действуют.</p>
                    ) : !usage ? (
                      <p className="text-small text-muted">Нет связи с сервером, лимиты не загрузились.</p>
                    ) : (
                      <div>
                        {usage.tiers.map((t) => {
                          const pct = usedPct(t)
                          return (
                            <div key={t.id} className="usage-row">
                              <div className="flex items-baseline justify-between gap-3 text-small">
                                <span className="font-medium text-ink">{t.label}</span>
                                <span className="num text-muted">{t.locked ? 'Нужна лицензия PRO' : `${pct} %`}</span>
                              </div>
                              <div className={`meter meter-wide mt-2 ${toneOf(pct)}`}>
                                <i style={{ transform: `scaleX(${t.locked ? 0 : Math.max(pct, 1) / 100})` }} />
                              </div>
                              <div className="mt-2 text-cap text-faint">
                                {t.locked ? 'Откроется с PRO' : `Осталось ${Math.max(0, t.limit - t.used)} из ${t.limit}`}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <Modal
        open={keyOpen && !proxyOpen}
        onClose={closeKey}
        width={520}
        title="Ключ нейросети"
        icon={<KeyRound className="h-5 w-5" />}
        subtitle="Ассистент работает и без ключа: бесплатно, с дневными лимитами. Если у вас есть свой ключ Groq, Google Gemini или OpenRouter, ответы идут напрямую через него и лимиты программы не действуют. Ключ хранится только на этом компьютере в зашифрованном виде."
        footer={
          <>
            {hasKey && (
              <button type="button" className="btn mr-auto" onClick={() => void removeKey()}>
                Удалить ключ
              </button>
            )}
            <button type="button" className="btn" onClick={closeKey}>
              Отмена
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void saveKey()}>
              Сохранить
            </button>
          </>
        }
      >
        <input
          type="password"
          value={keyInput}
          onChange={(e) => setKeyInput(e.target.value)}
          placeholder={hasKey ? `Сохранён: ${adminState.aiKeyMask}. Вставьте новый, чтобы заменить` : 'gsk_…, AIza… или sk-or-…'}
          className="field mono"
          autoFocus
        />
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-small">
          <button type="button" className="text-accent underline underline-offset-2" onClick={() => api?.openExternal('https://console.groq.com/keys')}>
            Получить ключ Groq
          </button>
          <button type="button" className="text-accent underline underline-offset-2" onClick={() => api?.openExternal('https://aistudio.google.com/apikey')}>
            Получить ключ Gemini
          </button>
        </div>
        <div className="mt-5 flex items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
          <div className="min-w-0">
            <div className="text-body font-medium text-ink">Прокси (необязательно)</div>
            <p className="mt-0.5 truncate text-small text-muted">
              {proxy.enabled ? `Подключён: ${proxy.label}` : 'Нужен там, где провайдер недоступен, например Gemini из России'}
            </p>
          </div>
          <button type="button" className="btn btn-sm shrink-0" onClick={() => setProxyOpen(true)}>
            {proxy.enabled ? 'Изменить' : 'Настроить'}
          </button>
        </div>
      </Modal>

      <ProxyModal
        open={proxyOpen}
        onClose={() => setProxyOpen(false)}
        current={proxy}
        onSaved={(info) => {
          setProxy(info)
          setModelsTick((n) => n + 1)
        }}
      />
    </div>
  )
}

export default memo(Assistant)
