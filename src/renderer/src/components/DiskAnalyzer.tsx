import { useCallback, useEffect, useState, memo } from 'react'
import { AlertTriangle, FolderSearch, HardDrive, Play, Square } from 'lucide-react'
import type { DriveInfo, ScanComplete, ScanEntry, ScanProgress } from '@shared/types'
import { formatBytes, formatDuration, formatNumber } from '../lib/format'
import { isStrictDelete } from '../lib/settings'
import BarList from './BarList'
import ConfirmDialog from './ConfirmDialog'
import { EmptyState, PageHeader, Spinner, useToast } from './ui'

const INITIAL_VISIBLE = 100
const VISIBLE_STEP = 200

type Phase = 'idle' | 'scanning' | 'done' | 'error'

function DiskAnalyzer() {
  const api = window.electronAPI
  const { toast, show } = useToast()

  const [drives, setDrives] = useState<DriveInfo[]>([])
  const [selectedPath, setSelectedPath] = useState('')
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState<ScanProgress | null>(null)
  const [result, setResult] = useState<ScanComplete | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [visibleFiles, setVisibleFiles] = useState(INITIAL_VISIBLE)
  const [visibleDirs, setVisibleDirs] = useState(INITIAL_VISIBLE)
  const [pendingDelete, setPendingDelete] = useState<ScanEntry | null>(null)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    if (!api) return undefined
    let mounted = true

    api
      .listDrives()
      .then((list) => {
        if (!mounted) return
        setDrives(list)
        setSelectedPath((current) => current || list[0]?.id || '')
      })
      .catch(() => {})

    const offProgress = api.onScanProgress((p) => {
      if (mounted) setProgress(p)
    })
    const offComplete = api.onScanComplete((c) => {
      if (!mounted) return
      setResult(c)
      setProgress(null)
      setVisibleFiles(INITIAL_VISIBLE)
      setVisibleDirs(INITIAL_VISIBLE)
      setPhase('done')
    })
    const offError = api.onScanError((e) => {
      if (!mounted) return
      setError(e.message)
      setProgress(null)
      setPhase('error')
    })

    return () => {
      mounted = false
      offProgress()
      offComplete()
      offError()
      api.scanCancel().catch(() => {})
    }
  }, [api])

  const startScan = useCallback(async () => {
    if (!api || !selectedPath || phase === 'scanning') return
    setResult(null)
    setError(null)
    setProgress(null)
    setVisibleFiles(INITIAL_VISIBLE)
    setVisibleDirs(INITIAL_VISIBLE)
    setPhase('scanning')
    try {
      const res = await api.scanStart(selectedPath)
      if (!res.ok) {
        setError(res.error ?? 'Не удалось запустить сканирование.')
        setPhase('error')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setPhase('error')
    }
  }, [api, selectedPath, phase])

  const cancelScan = useCallback(() => {
    api?.scanCancel()
    setPhase('idle')
    setProgress(null)
  }, [api])

  const pickFolder = useCallback(async () => {
    if (!api) return
    try {
      const path = await api.pickFolder()
      if (path) setSelectedPath(path)
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), true)
    }
  }, [api, show])

  const confirmDelete = useCallback(async () => {
    if (!api || !pendingDelete) return
    setDeleting(true)
    try {
      const res = await api.trashPath(pendingDelete.path, isStrictDelete())
      if (res.ok) {
        setResult((prev) =>
          prev
            ? {
                ...prev,
                topFiles: prev.topFiles.filter((f) => f.path !== pendingDelete.path),
                topDirs: prev.topDirs.filter((d) => d.path !== pendingDelete.path)
              }
            : prev
        )
        show(`Перемещено в корзину: ${pendingDelete.name}`)
      } else {
        show(res.error ?? 'Не удалось переместить в корзину.', true)
      }
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), true)
    }
    setDeleting(false)
    setPendingDelete(null)
  }, [api, pendingDelete, show])

  const reveal = useCallback((entry: ScanEntry) => void api?.showInFolder(entry.path), [api])
  const scanning = phase === 'scanning'
  const knownDrive = drives.some((d) => d.id === selectedPath)

  return (
    <div className="relative z-10 pb-10">
      <PageHeader art="disk"
        title="Анализ диска"
        subtitle="Просканируйте диск или папку и узнайте, что занимает место."
        actions={phase === 'done' && result ? <span className="pill">Готово за {formatDuration(result.elapsedMs)}</span> : undefined}
      />

      <div className="space-y-5 px-7">
        <section className="surface p-5">
          <label htmlFor="drive-select" className="text-cap font-semibold text-faint">
            Что сканировать
          </label>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <select
              id="drive-select"
              value={selectedPath}
              onChange={(e) => setSelectedPath(e.target.value)}
              disabled={scanning}
              className="field min-w-[220px] flex-1"
            >
              {!knownDrive && selectedPath && <option value={selectedPath}>{selectedPath}</option>}
              {drives.length === 0 && !selectedPath && <option value="">Читаю список дисков…</option>}
              {drives.map((drive) => (
                <option key={drive.id} value={drive.id}>
                  {drive.label || drive.id}, {formatBytes(drive.size)}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => void pickFolder()} disabled={scanning} className="btn">
              <FolderSearch className="h-4 w-4" />
              Выбрать папку
            </button>
            {scanning ? (
              <button type="button" onClick={cancelScan} className="btn">
                <Square className="h-3.5 w-3.5" />
                Остановить
              </button>
            ) : (
              <button type="button" onClick={() => void startScan()} disabled={!selectedPath} className="btn btn-primary">
                <Play className="h-4 w-4" />
                Сканировать
              </button>
            )}
          </div>
          {selectedPath && (
            <p className="mt-3 truncate text-small text-faint" title={selectedPath}>
              Путь: <span className="font-medium text-muted">{selectedPath}</span>
            </p>
          )}
        </section>

        {phase === 'idle' && !result && (
          <div className="surface">
            <EmptyState
              art="disk"
              title="Выберите диск и нажмите «Сканировать»"
              text="Программа найдёт самые крупные папки и файлы. Ничего не удаляется без вашего подтверждения."
            />
          </div>
        )}
        {scanning && progress && <ScanProgressCard progress={progress} />}
        {scanning && !progress && (
          <div className="surface flex items-center justify-center gap-3 py-10 text-body text-muted">
            <Spinner className="h-5 w-5" />
            Начинаю сканирование…
          </div>
        )}
        {phase === 'error' && error && <ErrorCard message={error} />}
        {phase === 'done' && result && (
          <>
            <section className="surface p-4">
              <div className="grid grid-cols-2 gap-3 min-[1100px]:grid-cols-4">
                <MiniStat label="Файлов" value={formatNumber(result.filesScanned)} />
                <MiniStat label="Папок" value={formatNumber(result.dirsScanned)} />
                <MiniStat label="Общий размер" value={formatBytes(result.bytesScanned)} />
                <MiniStat label="Недоступно" value={formatNumber(result.errors)} />
              </div>
            </section>
            <div className="grid grid-cols-1 gap-4 min-[1100px]:grid-cols-2">
              <BarList
                title="Крупнейшие папки"
                items={result.topDirs}
                totalCount={result.dirsScanned}
                visible={visibleDirs}
                onShowMore={() => setVisibleDirs((v) => v + VISIBLE_STEP)}
                onDelete={setPendingDelete}
                onReveal={reveal}
              />
              <BarList
                title="Крупнейшие файлы"
                items={result.topFiles}
                totalCount={result.filesScanned}
                visible={visibleFiles}
                onShowMore={() => setVisibleFiles((v) => v + VISIBLE_STEP)}
                onDelete={setPendingDelete}
                onReveal={reveal}
              />
            </div>
          </>
        )}
      </div>

      <ConfirmDialog entry={pendingDelete} busy={deleting} onCancel={() => setPendingDelete(null)} onConfirm={() => void confirmDelete()} />
      {toast}
    </div>
  )
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-white/[0.04] px-4 py-3">
      <p className="text-cap text-faint">{label}</p>
      <p className="num mt-0.5 text-h2 font-semibold text-ink">{value}</p>
    </div>
  )
}

function ScanProgressCard({ progress }: { progress: ScanProgress }) {
  return (
    <section className="surface p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <HardDrive className="h-4 w-4 text-accent" />
          <h2 className="text-h2 font-semibold text-ink">Идёт сканирование</h2>
        </div>
        <span className="num text-small text-faint">{formatDuration(progress.elapsedMs)}</span>
      </div>

      <div className="shimmer h-1.5 w-full rounded-full" />

      <div className="mt-4 grid grid-cols-2 gap-3 min-[1100px]:grid-cols-4">
        <MiniStat label="Файлов" value={formatNumber(progress.filesScanned)} />
        <MiniStat label="Папок" value={formatNumber(progress.dirsScanned)} />
        <MiniStat label="Данных" value={formatBytes(progress.bytesScanned)} />
        <MiniStat label="Недоступно" value={formatNumber(progress.errors)} />
      </div>

      <p className="mt-3 truncate text-small text-faint" title={progress.currentPath}>
        {progress.currentPath}
      </p>

      {progress.topFiles.length > 0 && (
        <div className="mt-4">
          <p className="mb-2 text-cap font-semibold text-faint">Самые крупные на данный момент</p>
          <div className="flex flex-col gap-1.5">
            {progress.topFiles.slice(0, 5).map((file) => (
              <div key={file.path} className="flex items-center justify-between gap-3 rounded-lg bg-white/[0.04] px-3 py-1.5">
                <span className="truncate text-small text-muted" title={file.path}>
                  {file.name}
                </span>
                <span className="num shrink-0 text-small text-faint">{formatBytes(file.size)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

function ErrorCard({ message }: { message: string }) {
  return (
    <section className="surface flex items-start gap-4 p-5">
      <span className="tile">
        <AlertTriangle className="h-5 w-5" />
      </span>
      <div className="min-w-0">
        <h2 className="text-h2 font-semibold text-ink">Сканирование не удалось</h2>
        <p className="mt-1 text-body break-all text-muted">{message}</p>
      </div>
    </section>
  )
}

export default memo(DiskAnalyzer)
