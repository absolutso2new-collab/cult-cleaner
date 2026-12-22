import { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react'
import { AlertTriangle, CalendarClock, Cog, RefreshCw, Rocket, Trash2, type LucideIcon } from 'lucide-react'
import type { StartupEntry } from '@shared/types'
import { plural } from '../lib/format'
import { Chips, EmptyState, LoadingBlock, Modal, PageHeader, SearchField, Spinner, Switch, useToast } from './ui'

const GROUP_ORDER = ['Реестр', 'Папка автозагрузки', 'Службы Windows', 'Планировщик задач']

const KIND_ICON: Record<StartupEntry['kind'], LucideIcon> = {
  registry: Rocket,
  file: Rocket,
  service: Cog,
  task: CalendarClock
}

function Autostart() {
  const api = window.electronAPI
  const { toast, show } = useToast()
  const [entries, setEntries] = useState<StartupEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [pendingDelete, setPendingDelete] = useState<StartupEntry | null>(null)
  const [deleting, setDeleting] = useState(false)
  const mounted = useRef(true)

  const load = useCallback(async () => {
    if (!api) return
    setLoading(true)
    try {
      const list = await api.listStartup()
      if (mounted.current) setEntries(list)
    } catch {
      // оставляем прежний список
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [api])

  useEffect(() => {
    mounted.current = true
    void load()
    return () => {
      mounted.current = false
    }
  }, [load])

  const toggle = useCallback(
    async (entry: StartupEntry) => {
      if (!api || busy) return
      setBusy(entry.id)
      const next = !entry.enabled
      const flip = (enabled: boolean): void => setEntries((prev) => prev.map((e) => (e.id === entry.id ? { ...e, enabled } : e)))
      // Тумблер переключается сразу; если Windows не дала изменить запись, он плавно возвращается назад.
      flip(next)
      try {
        const res = await api.setStartupEnabled(entry.id, next)
        if (res.ok) {
          show(next ? `Включено: ${entry.name}` : `Отключено: ${entry.name}`)
        } else {
          flip(entry.enabled)
          show(res.error ?? 'Не удалось изменить запись', true)
        }
      } catch (error) {
        flip(entry.enabled)
        show(error instanceof Error ? error.message : String(error), true)
      }
      setBusy(null)
    },
    [api, busy, show]
  )

  const confirmDelete = useCallback(async () => {
    if (!api || !pendingDelete || deleting) return
    setDeleting(true)
    const target = pendingDelete
    try {
      const res = await api.deleteStartup(target.id)
      if (res.ok) {
        setEntries((prev) => prev.filter((e) => e.id !== target.id))
        show(`Удалено из автозапуска: ${target.name}`)
      } else {
        show(res.error ?? 'Не удалось удалить запись.', true)
      }
    } catch (error) {
      show(error instanceof Error ? error.message : String(error), true)
    }
    setDeleting(false)
    setPendingDelete(null)
  }, [api, pendingDelete, deleting, show])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return entries.filter((e) => {
      if (categoryFilter !== 'all' && e.category !== categoryFilter) return false
      if (!q) return true
      return e.name.toLowerCase().includes(q) || e.command.toLowerCase().includes(q) || e.location.toLowerCase().includes(q)
    })
  }, [entries, search, categoryFilter])

  const enabledCount = useMemo(() => entries.filter((e) => e.enabled).length, [entries])

  const chips = useMemo(() => {
    const counts = new Map<string, number>()
    for (const e of entries) counts.set(e.category, (counts.get(e.category) ?? 0) + 1)
    return [
      { id: 'all', label: 'Все', count: entries.length },
      ...GROUP_ORDER.filter((c) => counts.has(c)).map((c) => ({ id: c, label: c, count: counts.get(c) }))
    ]
  }, [entries])

  const grouped = useMemo(() => {
    const map = new Map<string, StartupEntry[]>()
    for (const entry of filtered) {
      const list = map.get(entry.category)
      if (list) list.push(entry)
      else map.set(entry.category, [entry])
    }
    return GROUP_ORDER.filter((c) => map.has(c)).map((category) => ({ category, entries: map.get(category) as StartupEntry[] }))
  }, [filtered])

  return (
    <div className="relative z-10 pb-10">
      <PageHeader art="startup"
        title="Автозагрузка"
        subtitle="Что запускается вместе с Windows: реестр, папки, службы и планировщик задач."
        actions={
          <>
            <span className="pill">
              {entries.length} {plural(entries.length, 'запись', 'записи', 'записей')}, активно {enabledCount}
            </span>
            <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-sm" title="Обновить список">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Обновить
            </button>
          </>
        }
      />

      <div className="space-y-5 px-7">
        <div className="surface flex flex-col gap-3 p-4">
          <SearchField value={search} onChange={setSearch} placeholder="Поиск по имени или пути…" />
          <Chips value={categoryFilter} options={chips} onChange={setCategoryFilter} />
        </div>

        {loading && entries.length === 0 ? (
          <LoadingBlock text="Читаю автозагрузку…" />
        ) : filtered.length === 0 ? (
          <div className="surface">
            <EmptyState title="Ничего не найдено" text="Измените запрос или выберите другую группу." />
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {grouped.map((group) => (
              <section key={group.category}>
                <p className="mb-2 px-1 text-cap font-semibold text-faint">
                  {group.category}, {group.entries.length}
                </p>
                <div className="flex flex-col gap-2">
                  {group.entries.map((entry) => {
                    const Icon = KIND_ICON[entry.kind]
                    return (
                      <div key={entry.id} className={`row flex h-[64px] items-center gap-4 px-4 ${entry.enabled ? '' : 'opacity-60'}`}>
                        <span className="tile">
                          <Icon className="h-5 w-5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="ellipsis text-body font-semibold text-ink" title={entry.name}>
                            {entry.name}
                          </p>
                          <p className="ellipsis mono text-cap text-muted" title={entry.command}>
                            {entry.command}
                          </p>
                        </div>
                        <span className="loc-badge max-[1000px]:hidden" title={entry.location}>
                          <span>{entry.location}</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => setPendingDelete(entry)}
                          className="btn btn-ghost btn-sm btn-icon hover:!text-bad"
                          title="Удалить из автозагрузки"
                          aria-label={`Удалить «${entry.name}» из автозагрузки`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                        <Switch
                          checked={entry.enabled}
                          disabled={busy !== null}
                          onChange={() => void toggle(entry)}
                          label={`${entry.enabled ? 'Отключить' : 'Включить'} «${entry.name}»`}
                        />
                      </div>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        )}

        <p className="px-1 text-small text-faint">
          Отключение можно отменить. Удаление стирает запись из автозапуска Windows безвозвратно.
        </p>
      </div>

      <Modal
        open={pendingDelete !== null}
        onClose={() => (deleting ? undefined : setPendingDelete(null))}
        title="Удалить из автозагрузки?"
        subtitle={pendingDelete ? `«${pendingDelete.name}», ${pendingDelete.location}` : undefined}
        icon={<AlertTriangle className="h-5 w-5" />}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setPendingDelete(null)} disabled={deleting}>
              Отмена
            </button>
            <button type="button" className="btn btn-danger-solid" onClick={() => void confirmDelete()} disabled={deleting}>
              {deleting && <Spinner className="h-4 w-4" />}
              Удалить
            </button>
          </>
        }
      >
        <p className="text-body leading-relaxed text-muted">
          Запись будет полностью удалена, и программа больше не запустится вместе с Windows. Если нужно лишь временно её
          остановить, используйте переключатель.
        </p>
      </Modal>
      {toast}
    </div>
  )
}

export default memo(Autostart)
