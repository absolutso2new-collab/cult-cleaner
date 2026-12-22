import { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react'
import { Calendar, PackageOpen, PackageX, RefreshCw, SlidersHorizontal } from 'lucide-react'
import type { InstalledApp, LeftoverResult } from '@shared/types'
import { formatBytes, plural } from '../lib/format'
import { isStrictDelete } from '../lib/settings'
import LeftoverModal from './LeftoverModal'
import { EmptyState, LoadingBlock, Modal, PageHeader, SearchField, Spinner, useToast } from './ui'

type SortKey = 'alpha' | 'size' | 'date'

const PAGE_SIZE = 50

function formatInstallDate(value?: string): string {
  if (!value || value.length !== 8) return ''
  return `${value.slice(6, 8)}.${value.slice(4, 6)}.${value.slice(0, 4)}`
}

function AppIcon({ displayIcon }: { displayIcon?: string }) {
  const [src, setSrc] = useState<string | null>(null)

  useEffect(() => {
    let mounted = true
    setSrc(null)
    const api = window.electronAPI
    if (!api || !displayIcon) return
    api
      .getAppIcon(displayIcon)
      .then((url) => {
        if (mounted) setSrc(url)
      })
      .catch(() => {})
    return () => {
      mounted = false
    }
  }, [displayIcon])

  return (
    <span className="tile overflow-hidden">
      {src ? <img src={src} alt="" className="h-6 w-6 object-contain" /> : <PackageOpen className="h-5 w-5" />}
    </span>
  )
}

function Apps() {
  const api = window.electronAPI
  const { toast, show } = useToast()
  const [apps, setApps] = useState<InstalledApp[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<SortKey>('alpha')
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [confirmApp, setConfirmApp] = useState<InstalledApp | null>(null)
  const [uninstalling, setUninstalling] = useState<ReadonlySet<string>>(new Set())
  const [leftover, setLeftover] = useState<LeftoverResult | null>(null)
  const [deleting, setDeleting] = useState(false)
  const mounted = useRef(true)

  const loadApps = useCallback(async () => {
    if (!api) return
    setLoading(true)
    try {
      const list = await api.listApps()
      if (mounted.current) setApps(list)
    } catch {
      // оставляем прежний список
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [api])

  useEffect(() => {
    mounted.current = true
    void loadApps()
    const off = api?.onLeftoverResult((result) => {
      if (!mounted.current) return
      setUninstalling((prev) => {
        const next = new Set(prev)
        next.delete(result.appKey)
        return next
      })
      if (result.error) show(result.error, true)
      else setLeftover(result)
      void loadApps() // список обновляем после каждого удаления
    })
    return () => {
      mounted.current = false
      off?.()
    }
  }, [api, loadApps, show])

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    const list = query
      ? apps.filter((app) => app.name.toLowerCase().includes(query) || (app.publisher ?? '').toLowerCase().includes(query))
      : [...apps]
    if (sort === 'alpha') list.sort((a, b) => a.name.localeCompare(b.name, 'ru'))
    else if (sort === 'size') list.sort((a, b) => (b.sizeKb ?? 0) - (a.sizeKb ?? 0))
    else list.sort((a, b) => (b.installDate ?? '').localeCompare(a.installDate ?? ''))
    return list
  }, [apps, search, sort])

  const visible = filtered.slice(0, visibleCount)
  const totalSize = useMemo(() => filtered.reduce((acc, app) => acc + (app.sizeKb ?? 0) * 1024, 0), [filtered])

  const requestUninstall = useCallback(
    (app: InstalledApp) => {
      if (!app.uninstallString && !app.isMsi) {
        show('Для этого приложения нет деинсталлятора.', true)
        return
      }
      setConfirmApp(app)
    },
    [show]
  )

  const confirmUninstall = useCallback(async () => {
    if (!api || !confirmApp) return
    const target = confirmApp
    setConfirmApp(null)
    try {
      const res = await api.uninstallApp(target)
      if (!res.ok) {
        show(res.error ?? 'Не удалось запустить деинсталлятор.', true)
        return
      }
      setUninstalling((prev) => new Set(prev).add(target.key))
      show(`Запущен деинсталлятор: ${target.name}`)
    } catch (error) {
      show(error instanceof Error ? error.message : String(error), true)
    }
  }, [api, confirmApp, show])

  const confirmDeleteLeftovers = useCallback(
    async (paths: string[]) => {
      if (!api || paths.length === 0) return
      setDeleting(true)
      try {
        const res = await api.deleteLeftovers(paths, isStrictDelete())
        setLeftover(null)
        if (res.deleted.length > 0) show(`Перемещено в корзину: ${res.deleted.length}`)
        if (res.failed.length > 0) show(`Не удалось удалить: ${res.failed.length}`, true)
        void loadApps()
      } catch (error) {
        setLeftover(null)
        show(error instanceof Error ? error.message : String(error), true)
      } finally {
        setDeleting(false)
      }
    },
    [api, loadApps, show]
  )

  return (
    <div className="relative z-10 pb-10">
      <PageHeader art="apps"
        title="Приложения"
        subtitle="Удаляйте установленные приложения и очищайте их остатки."
        actions={
          <>
            <span className="pill">
              {apps.length} {plural(apps.length, 'приложение', 'приложения', 'приложений')}
            </span>
            <button type="button" onClick={() => void loadApps()} disabled={loading} className="btn btn-sm" title="Обновить список">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Обновить
            </button>
          </>
        }
      />

      <div className="space-y-5 px-7">
        <div className="surface flex flex-wrap items-center gap-3 p-4">
          <SearchField
            value={search}
            onChange={(v) => {
              setSearch(v)
              setVisibleCount(PAGE_SIZE)
            }}
            placeholder="Поиск приложений и издателей…"
          />
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-faint" />
            <select
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as SortKey)
                setVisibleCount(PAGE_SIZE)
              }}
              className="field w-[180px]"
              aria-label="Сортировка"
            >
              <option value="alpha">По алфавиту</option>
              <option value="size">Сначала крупные</option>
              <option value="date">Сначала новые</option>
            </select>
          </div>
        </div>

        {loading && apps.length === 0 ? (
          <LoadingBlock text="Читаю список приложений…" />
        ) : visible.length === 0 ? (
          <div className="surface">
            <EmptyState title="Ничего не найдено" text="Измените запрос или сбросьте поиск." />
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {visible.map((app) => {
              const busy = uninstalling.has(app.key)
              const date = formatInstallDate(app.installDate)
              return (
                <div key={app.key} className="row flex items-center gap-3.5 px-3.5 py-2.5">
                  <AppIcon displayIcon={app.displayIcon} />
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-body font-semibold break-words text-ink" title={app.name}>
                      {app.name}
                    </p>
                    <p className="truncate text-small text-muted">
                      {[app.publisher, app.version].filter(Boolean).join(' · ') || 'Издатель неизвестен'}
                    </p>
                  </div>
                  <div className="w-[110px] shrink-0 text-right">
                    <p className="num text-body text-ink">{app.sizeKb !== undefined ? formatBytes(app.sizeKb * 1024) : '—'}</p>
                    {date && (
                      <p className="mt-0.5 flex items-center justify-end gap-1 text-cap text-faint">
                        <Calendar className="h-3 w-3" />
                        {date}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => requestUninstall(app)}
                    disabled={busy || uninstalling.size > 0}
                    className="btn btn-sm w-[116px]"
                  >
                    {busy ? (
                      <>
                        <Spinner className="h-3.5 w-3.5" />
                        Ожидание
                      </>
                    ) : (
                      <>
                        <PackageX className="h-3.5 w-3.5" />
                        Удалить
                      </>
                    )}
                  </button>
                </div>
              )
            })}
            {filtered.length > visibleCount && (
              <button type="button" onClick={() => setVisibleCount((v) => v + PAGE_SIZE)} className="btn mt-1 w-full">
                Показать ещё ({filtered.length - visibleCount})
              </button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1 text-small text-faint">
          <p>
            Показано {filtered.length} из {apps.length}, {totalSize > 0 ? formatBytes(totalSize) : 'размер неизвестен'}
          </p>
          <p>У каждой программы свой деинсталлятор, он откроется в отдельном окне.</p>
        </div>
      </div>

      <Modal
        open={confirmApp !== null}
        onClose={() => setConfirmApp(null)}
        title={`Удалить «${confirmApp?.name ?? ''}»?`}
        subtitle={[confirmApp?.publisher, confirmApp?.version].filter(Boolean).join(' · ')}
        icon={<PackageX className="h-5 w-5" />}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setConfirmApp(null)}>
              Отмена
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void confirmUninstall()}>
              Запустить деинсталлятор
            </button>
          </>
        }
      >
        <p className="text-body leading-relaxed text-muted">
          Откроется собственный деинсталлятор программы. Когда он закончит, мы проверим, не остались ли после неё папки, и
          удалим их только с вашего согласия.
        </p>
      </Modal>

      <LeftoverModal
        result={leftover}
        busy={deleting}
        onCancel={() => setLeftover(null)}
        onConfirm={confirmDeleteLeftovers}
      />
      {toast}
    </div>
  )
}

export default memo(Apps)
