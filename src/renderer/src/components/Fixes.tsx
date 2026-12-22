import { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react'
import { RefreshCw, Wrench } from 'lucide-react'
import type { FixCheck, FixChecks, FixInfo, FixStatus } from '@shared/types'
import { plural } from '../lib/format'
import { useTuning } from '../lib/useTuning'
import { Banner, Chips, EmptyState, PageHeader, SearchField, Spinner } from './ui'

const CATEGORY_LABEL: Record<string, string> = {
  possible: 'Частые проблемы',
  security: 'Безопасность',
  virt: 'Виртуализация',
  display: 'Дисплей',
  other: 'Другое',
  sound: 'Звук',
  games: 'Игры',
  updates: 'Обновления',
  programs: 'Программы',
  network: 'Сеть',
  system: 'Система',
  devices: 'Устройства',
  storage: 'Диски'
}

const PROBLEMS = 'problems'

interface Outcome {
  ok: boolean
  message: string
}

const BADGE: Record<FixStatus, { text: string; tone?: 'ok' | 'warn' }> = {
  ok: { text: '✓ В норме', tone: 'ok' },
  broken: { text: 'Требует внимания', tone: 'warn' },
  na: { text: 'Нет в системе' },
  action: { text: 'По запросу' },
  unknown: { text: 'Не проверено' }
}

function Fixes() {
  const api = window.electronAPI
  const { data } = useTuning()
  const [fixes, setFixes] = useState<FixInfo[]>([])
  const [checks, setChecks] = useState<FixChecks | null>(null)
  const [checking, setChecking] = useState(false)
  const [category, setCategory] = useState('all')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null)
  const [bulkNote, setBulkNote] = useState<Outcome | null>(null)
  const [results, setResults] = useState<Record<string, Outcome>>({})
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    api?.listFixes().then(setFixes).catch(() => {})
  }, [api])

  // Один сводный запрос на все исправления; после каждого исправления перечитываем систему заново.
  const recheck = useCallback(async (): Promise<FixChecks | null> => {
    if (!api) return null
    setChecking(true)
    try {
      const next = await api.checkFixes()
      if (alive.current) setChecks(next)
      return next
    } catch {
      return null
    } finally {
      if (alive.current) setChecking(false)
    }
  }, [api])

  useEffect(() => {
    void recheck()
  }, [recheck])

  const statusOf = useCallback((id: string): FixCheck | undefined => checks?.[id], [checks])
  const brokenIds = useMemo(() => fixes.filter((f) => checks?.[f.id]?.status === 'broken').map((f) => f.id), [fixes, checks])

  const categories = useMemo(() => {
    const counts = new Map<string, number>()
    for (const f of fixes) counts.set(f.category, (counts.get(f.category) ?? 0) + 1)
    return [
      { id: 'all', label: 'Все', count: fixes.length },
      { id: PROBLEMS, label: 'Только проблемы', count: checks ? brokenIds.length : undefined },
      ...[...counts.entries()].map(([id, count]) => ({ id, label: CATEGORY_LABEL[id] ?? id, count }))
    ]
  }, [fixes, checks, brokenIds.length])

  const list = useMemo(() => {
    const q = query.trim().toLowerCase()
    const shown = fixes.filter(
      (f) =>
        (category === 'all' || (category === PROBLEMS ? checks?.[f.id]?.status === 'broken' : f.category === category)) &&
        (!q || f.title.toLowerCase().includes(q) || f.description.toLowerCase().includes(q))
    )
    // Проблемы наверху; внутри групп прежний порядок.
    return [...shown].sort((a, b) => Number(checks?.[b.id]?.status === 'broken') - Number(checks?.[a.id]?.status === 'broken'))
  }, [fixes, checks, category, query])

  const run = async (fix: FixInfo): Promise<Outcome> => {
    if (!api) return { ok: false, message: 'Нет связи с программой.' }
    setBusy(fix.id)
    let out: Outcome
    try {
      out = await api.runFix(fix.id)
    } catch {
      out = { ok: false, message: 'Не удалось выполнить исправление.' }
    }
    if (alive.current) setResults((r) => ({ ...r, [fix.id]: out }))
    return out
  }

  const runOne = async (fix: FixInfo): Promise<void> => {
    await run(fix)
    await recheck()
    if (alive.current) setBusy(null)
  }

  const fixAll = async (): Promise<void> => {
    const elevated = data?.elevated ?? false
    let queue = fixes.filter((f) => brokenIds.includes(f.id) && (elevated || !f.needsAdmin))
    if (queue.length === 0) {
      setBulkNote({ ok: false, message: 'Остальные исправления требуют прав администратора. Перезапустите программу от администратора.' })
      return
    }
    setBulkNote(null)
    const total = queue.length
    let okCount = 0
    let done = 0
    while (queue.length > 0 && alive.current) {
      const fix = queue[0]
      setBulk({ done, total })
      const out = await run(fix)
      if (out.ok) okCount++
      done++
      // Службы общие у разных исправлений: после каждого шага читаем систему и берём то, что ещё сломано.
      const fresh = await recheck()
      queue = queue.slice(1).filter((f) => fresh?.[f.id]?.status === 'broken')
    }
    if (!alive.current) return
    setBusy(null)
    setBulk(null)
    setBulkNote({ ok: okCount === total, message: `Выполнено исправлений: ${okCount} из ${total}.` })
  }

  const canFixAll = brokenIds.length > 0 && busy === null && !checking

  return (
    <div className="relative z-10 pb-10">
      <PageHeader
        title="Исправления"
        subtitle="Программа проверяет службы и настройки Windows и показывает, что действительно сломано. Исправлять нужно только отмеченное."
        actions={
          <>
            <button type="button" className="btn btn-sm" disabled={checking || busy !== null} onClick={() => void recheck()}>
              {checking ? <Spinner className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Проверить заново
            </button>
            <button type="button" className="btn btn-primary btn-sm" disabled={!canFixAll} onClick={() => void fixAll()}>
              {bulk ? <Spinner className="h-3.5 w-3.5" /> : <Wrench className="h-3.5 w-3.5" />}
              {bulk ? `Исправляю ${bulk.done + 1} из ${bulk.total}` : 'Исправить все найденные проблемы'}
            </button>
          </>
        }
      />
      <div className="space-y-4 px-7">
        {data && !data.elevated && (
          <Banner
            kind="warn"
            action={
              <button type="button" className="btn btn-sm shrink-0" onClick={() => void api?.relaunchAsAdmin()}>
                Перезапустить от администратора
              </button>
            }
          >
            Большинство исправлений меняют службы Windows и требуют прав администратора. Часть проверок без них недоступна.
          </Banner>
        )}

        {checks && (
          <Banner kind={brokenIds.length > 0 ? 'warn' : 'ok'}>
            {brokenIds.length > 0
              ? `Найдено ${brokenIds.length} ${plural(brokenIds.length, 'проблема', 'проблемы', 'проблем')}. Они наверху списка.`
              : 'Проблем не найдено: всё, что можно проверить без изменений, в порядке.'}
          </Banner>
        )}
        {bulkNote && <Banner kind={bulkNote.ok ? 'ok' : 'bad'} onClose={() => setBulkNote(null)}>{bulkNote.message}</Banner>}

        <div className="surface flex flex-col gap-3 p-4">
          <SearchField value={query} onChange={setQuery} placeholder="Найти исправление…" />
          <Chips value={category} options={categories} onChange={setCategory} />
        </div>

        <ul className="space-y-2">
          {list.map((fix) => {
            const res = results[fix.id]
            const st = statusOf(fix.id)
            const status: FixStatus | null = st?.status ?? null
            const broken = status === 'broken'
            const passive = status === 'ok' || status === 'na'
            const badge = status ? BADGE[status] : null
            return (
              <li key={fix.id} className={`row px-4 py-3.5 ${broken ? 'is-on' : ''}`} data-status={status ?? 'pending'}>
                <div className="flex items-start gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <p className="text-body font-semibold text-ink">{fix.title}</p>
                      {badge ? (
                        <span className="badge" data-tone={badge.tone} data-mark={status === 'ok' ? 'check' : undefined}>
                          {badge.text}
                        </span>
                      ) : (
                        <span className="badge">Проверяю…</span>
                      )}
                    </div>
                    <p className="mt-1 text-small leading-relaxed text-muted">{fix.description}</p>
                    {st?.detail && (broken || status === 'unknown') && (
                      <p className={`mt-1 text-small ${broken ? 'text-warn' : 'text-faint'}`}>{st.detail}</p>
                    )}
                    {res && <p className={`mt-2 text-small ${res.ok ? 'text-ok' : 'text-bad'}`}>{res.message}</p>}
                  </div>
                  <button
                    type="button"
                    className={`btn btn-sm w-[116px] ${broken ? 'btn-primary' : passive ? 'btn-ghost' : ''}`}
                    disabled={busy !== null || passive}
                    onClick={() => void runOne(fix)}
                  >
                    {busy === fix.id ? (
                      <>
                        <Spinner className="h-3.5 w-3.5" />
                        Исправляю
                      </>
                    ) : status === 'ok' ? (
                      'В порядке'
                    ) : status === 'na' ? (
                      'Не нужно'
                    ) : (
                      'Исправить'
                    )}
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
        {list.length === 0 && fixes.length > 0 && (
          <div className="surface">
            <EmptyState
              title={category === PROBLEMS ? 'Проблем не найдено' : 'Ничего не найдено'}
              text={category === PROBLEMS ? 'Всё, что программа может проверить, в порядке.' : 'Измените запрос или выберите другую категорию.'}
            />
          </div>
        )}
      </div>
    </div>
  )
}

export default memo(Fixes)
