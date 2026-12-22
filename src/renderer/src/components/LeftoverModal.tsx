import { useEffect, useState } from 'react'
import { FolderOpen, Trash2, TriangleAlert } from 'lucide-react'
import type { LeftoverResult } from '@shared/types'
import { formatBytes } from '../lib/format'
import { Checkbox, Modal, Spinner } from './ui'

interface Props {
  result: LeftoverResult | null
  busy: boolean
  onCancel: () => void
  onConfirm: (paths: string[]) => void
}

export default function LeftoverModal({ result, busy, onCancel, onConfirm }: Props) {
  const [selected, setSelected] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (result) setSelected(new Set(result.leftovers.map((folder) => folder.path)))
  }, [result])

  const toggle = (path: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const leftovers = result?.leftovers ?? []
  const total = leftovers.reduce((acc, f) => acc + f.size, 0)

  return (
    <Modal
      open={result !== null}
      onClose={onCancel}
      width={520}
      title="Найдены остатки программы"
      subtitle="Эти папки остались после удаления. Без вашего согласия ничего не удаляется."
      icon={<TriangleAlert className="h-5 w-5" />}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>
            Оставить
          </button>
          {leftovers.length > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onConfirm([...selected])}
              disabled={busy || selected.size === 0}
            >
              {busy ? <Spinner className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
              В корзину
            </button>
          )}
        </>
      }
    >
      {result?.error ? (
        <p className="rounded-xl bg-white/[0.06] px-4 py-3 text-body text-muted">{result.error}</p>
      ) : leftovers.length === 0 ? (
        <p className="rounded-xl bg-white/[0.06] px-4 py-3 text-body text-muted">
          Остатков не найдено: программа удалена полностью.
        </p>
      ) : (
        <>
          <div className="flex max-h-64 flex-col gap-1.5 overflow-y-auto pr-1">
            {leftovers.map((folder) => (
              <label
                key={folder.path}
                className="flex cursor-pointer items-center gap-3 rounded-xl bg-white/[0.04] px-3 py-2.5 transition-colors hover:bg-white/[0.08]"
              >
                <Checkbox checked={selected.has(folder.path)} onChange={() => toggle(folder.path)} />
                <FolderOpen className="h-4 w-4 shrink-0 text-faint" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-medium text-ink" title={folder.path}>
                    {folder.name}
                  </p>
                  <p className="truncate text-cap text-faint">{folder.path}</p>
                </div>
                <span className="num shrink-0 text-small text-muted">{formatBytes(folder.size)}</span>
              </label>
            ))}
          </div>
          <p className="mt-3 text-small text-faint">
            Всего <span className="font-semibold text-muted">{formatBytes(total)}</span>, выбрано {selected.size} из{' '}
            {leftovers.length}
          </p>
        </>
      )}
    </Modal>
  )
}
