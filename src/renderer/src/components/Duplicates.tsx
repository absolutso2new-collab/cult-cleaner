import { useCallback, useEffect, useMemo, useState, memo } from 'react'
import { Copy, FolderSearch, Square, Trash2 } from 'lucide-react'
import type { DuplicateGroup, DuplicateProgress } from '@shared/types'
import { formatBytes, formatNumber, plural } from '../lib/format'
import { Checkbox, EmptyState, PageHeader, Spinner, useToast } from './ui'

type Phase = 'idle' | 'scanning' | 'done' | 'error'

const GROUPS_PAGE = 30

function Duplicates() {
  const api = window.electronAPI
  const { toast, show } = useToast()
  const [phase, setPhase] = useState<Phase>('idle')
  const [root, setRoot] = useState('')
  const [progress, setProgress] = useState<DuplicateProgress | null>(null)
  const [groups, setGroups] = useState<DuplicateGroup[]>([])
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [deleting, setDeleting] = useState(false)
  const [shown, setShown] = useState(GROUPS_PAGE)

  useEffect(() => {
    if (!api) return undefined
    let mounted = true

    const offProgress = api.onDuplicateProgress((p) => {
      if (mounted) setProgress(p)
    })
    const offDone = api.onDuplicateDone((d) => {
      if (!mounted) return
      setGroups(d.groups)
      setShown(GROUPS_PAGE)
      setPhase('done')
      setProgress(null)
      show(d.groups.length > 0 ? `Найдено групп дубликатов: ${d.groups.length}` : 'Дубликатов не найдено')
    })
    const offError = api.onDuplicateError((e) => {
      if (!mounted) return
      setPhase('error')
      setProgress(null)
      show(e.message, true)
    })

    return () => {
      mounted = false
      offProgress()
      offDone()
      offError()
      api.cancelDuplicateScan().catch(() => {})
    }
  }, [api, show])

  const pickFolder = useCallback(async () => {
    if (!api || phase === 'scanning') return
    try {
      const path = await api.pickFolder()
      if (!path) return
      setRoot(path)
      setGroups([])
      setSelected(new Set())
      setProgress(null)
      setPhase('scanning')
      const result = await api.startDuplicateScan(path)
      if (!result.ok) {
        setPhase('error')
        show(result.error ?? 'Не удалось начать сканирование.', true)
      }
    } catch (error) {
      setPhase('error')
      show(error instanceof Error ? error.message : String(error), true)
    }
  }, [api, phase, show])

  const cancel = useCallback(() => {
    api?.cancelDuplicateScan()
    setPhase('idle')
    setProgress(null)
  }, [api])

  const toggleFile = useCallback((path: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])

  const selectGroupDuplicates = useCallback((group: DuplicateGroup) => {
    setSelected((prev) => {
      const next = new Set(prev)
      for (const file of group.files.slice(1)) next.add(file.path)
      return next
    })
  }, [])

  /** В каждой группе оставляем один файл (самый свежий или самый старый), остальные отмечаем. */
  const selectKeeping = useCallback(
    (keep: 'newest' | 'oldest') => {
      const next = new Set<string>()
      for (const group of groups) {
        if (group.files.length < 2) continue
        const sorted = [...group.files].sort((a, b) =>
          keep === 'newest' ? (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0) : (a.mtimeMs ?? 0) - (b.mtimeMs ?? 0)
        )
        for (let i = 1; i < sorted.length; i++) next.add(sorted[i].path)
      }
      setSelected(next)
      show(keep === 'newest' ? 'Отмечены все копии, кроме самых свежих.' : 'Отмечены все копии, кроме самых старых.')
    },
    [groups, show]
  )

  const deleteSelected = useCallback(async () => {
    if (!api || deleting || selected.size === 0) return
    setDeleting(true)
    try {
      const result = await api.deleteDuplicateFiles([...selected])
      if (result.deleted.length > 0) {
        const deleted = new Set(result.deleted)
        setGroups((prev) =>
          prev
            .map((group) => ({ ...group, files: group.files.filter((file) => !deleted.has(file.path)) }))
            .filter((group) => group.files.length > 1)
        )
        setSelected(new Set())
        show(`Перемещено в корзину: ${result.deleted.length}`)
      }
      if (result.failed.length > 0) show(`Не удалось удалить: ${result.failed.length}`, true)
    } catch (error) {
      show(error instanceof Error ? error.message : String(error), true)
    } finally {
      setDeleting(false)
    }
  }, [api, deleting, selected, show])

  const totalFiles = useMemo(() => groups.reduce((acc, group) => acc + group.files.length, 0), [groups])
  const reclaim = useMemo(() => {
    let bytes = 0
    for (const group of groups) for (const f of group.files) if (selected.has(f.path)) bytes += group.size
    return bytes
  }, [groups, selected])

  return (
    <div className="relative z-10 pb-10">
      <PageHeader art="dupes"
        title="Дубликаты"
        subtitle="Найдите одинаковые файлы и удалите лишние копии, чтобы освободить место."
        actions={
          phase === 'done' && groups.length > 0 ? (
            <span className="pill">
              {formatNumber(totalFiles)} {plural(totalFiles, 'файл', 'файла', 'файлов')} в {formatNumber(groups.length)}{' '}
              {plural(groups.length, 'группе', 'группах', 'группах')}
            </span>
          ) : undefined
        }
      />

      <div className="space-y-5 px-7">
        <section className="surface p-5">
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => void pickFolder()} disabled={phase === 'scanning'} className="btn btn-primary">
              <FolderSearch className="h-4 w-4" />
              Выбрать папку
            </button>
            {phase === 'scanning' && (
              <button type="button" onClick={cancel} className="btn">
                <Square className="h-3.5 w-3.5" />
                Остановить
              </button>
            )}
            {root ? (
              <p className="min-w-0 flex-1 text-small break-all text-faint">
                Папка: <span className="font-medium text-muted">{root}</span>
              </p>
            ) : (
              <p className="min-w-0 flex-1 text-small text-faint">Выберите папку, в которой нужно найти одинаковые файлы. Подпапки проверяются тоже.</p>
            )}
          </div>

          {phase === 'scanning' && (
            <div className="mt-4 flex items-center gap-3">
              <Spinner className="h-4 w-4 text-accent" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-small text-muted" title={progress?.currentPath}>
                  {progress?.currentPath ?? 'Начинаю сканирование…'}
                </p>
                <p className="mt-0.5 text-cap text-faint">
                  Проверено файлов: {formatNumber(progress?.scanned ?? 0)}. Затем сравниваю содержимое файлов одинакового размера.
                </p>
              </div>
            </div>
          )}
        </section>

        {phase !== 'done' && phase !== 'scanning' && (
          <div className="surface">
            <EmptyState
              art="dupes"
              title="Выберите папку для поиска"
              text="Программа сравнит содержимое файлов и покажет одинаковые. Удаление идёт в корзину и только по вашему выбору."
            />
          </div>
        )}

        {phase === 'done' && groups.length === 0 && (
          <div className="surface">
            <EmptyState art="dupes" title="Дубликатов нет" text="В этой папке нет одинаковых файлов." />
          </div>
        )}

        {phase === 'done' && groups.length > 0 && (
          <>
            <div className="surface flex flex-wrap items-center justify-between gap-3 p-3 pl-4">
              <span className="text-small text-muted">Отметить во всех группах:</span>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => selectKeeping('newest')} className="btn btn-sm">
                  Оставить свежие
                </button>
                <button type="button" onClick={() => selectKeeping('oldest')} className="btn btn-sm">
                  Оставить старые
                </button>
                {selected.size > 0 && (
                  <button type="button" onClick={() => setSelected(new Set())} className="btn btn-ghost btn-sm">
                    Снять отметки ({selected.size})
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-4">
              {groups.slice(0, shown).map((group) => (
                <div key={group.id} className="surface p-5">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Copy className="h-4 w-4 shrink-0 text-faint" />
                      <h3 className="text-body font-semibold text-ink">
                        {formatBytes(group.size)} × {group.files.length}{' '}
                        {plural(group.files.length, 'файл', 'файла', 'файлов')}
                      </h3>
                      <span className="text-cap text-faint">MD5 {group.hash.slice(0, 12)}…</span>
                    </div>
                    <button type="button" onClick={() => selectGroupDuplicates(group)} className="btn btn-sm">
                      Отметить копии
                    </button>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {group.files.map((file) => (
                      <label
                        key={file.path}
                        className="flex cursor-pointer items-center gap-3 rounded-lg bg-white/[0.04] px-3 py-2 transition-colors hover:bg-white/[0.08]"
                      >
                        <Checkbox checked={selected.has(file.path)} onChange={() => toggleFile(file.path)} />
                        <span className="min-w-0 flex-1 truncate text-small text-muted" title={file.path}>
                          {file.path}
                        </span>
                        {file.mtimeMs ? (
                          <span className="num shrink-0 text-cap text-faint">{new Date(file.mtimeMs).toLocaleDateString('ru-RU')}</span>
                        ) : null}
                      </label>
                    ))}
                  </div>
                </div>
              ))}
              {groups.length > shown && (
                <button type="button" className="btn w-full" onClick={() => setShown((n) => n + GROUPS_PAGE)}>
                  Показать ещё ({groups.length - shown})
                </button>
              )}
            </div>

            <div className="surface-raised sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-4 p-4 pl-5">
              <p className="text-body text-muted">
                Отмечено файлов: <span className="font-semibold text-ink">{selected.size}</span>
                {reclaim > 0 && (
                  <>
                    , освободится <span className="font-semibold text-ink">{formatBytes(reclaim)}</span>
                  </>
                )}
              </p>
              <button type="button" disabled={deleting || selected.size === 0} onClick={() => void deleteSelected()} className="btn btn-primary">
                {deleting ? <Spinner className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
                Отправить отмеченные в корзину
              </button>
            </div>
          </>
        )}
      </div>
      {toast}
    </div>
  )
}

export default memo(Duplicates)
