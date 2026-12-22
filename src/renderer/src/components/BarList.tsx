import { File, Folder, FolderOpen, Trash2 } from 'lucide-react'
import type { ScanEntry } from '@shared/types'
import { formatBytes, formatNumber } from '../lib/format'

interface Props {
  title: string
  items: ScanEntry[]
  totalCount: number
  visible: number
  onShowMore: () => void
  onDelete: (item: ScanEntry) => void
  onReveal: (item: ScanEntry) => void
}

export default function BarList({ title, items, totalCount, visible, onShowMore, onDelete, onReveal }: Props) {
  const visibleItems = items.slice(0, visible)
  const max = items[0]?.size ?? 0
  const hasMore = items.length > visible

  return (
    <section className="surface min-w-0 p-5">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="text-h2 font-semibold text-ink">{title}</h2>
        <span className="text-small text-faint">просмотрено {formatNumber(totalCount)}</span>
      </div>

      {visibleItems.length === 0 ? (
        <p className="py-8 text-center text-body text-faint">Ничего не найдено.</p>
      ) : (
        <div className="flex flex-col">
          {visibleItems.map((item, index) => (
            <BarRow key={item.path} item={item} index={index} max={max} onDelete={onDelete} onReveal={onReveal} />
          ))}
        </div>
      )}

      {hasMore && (
        <button type="button" onClick={onShowMore} className="btn mt-4 w-full">
          Показать ещё ({items.length - visible})
        </button>
      )}
    </section>
  )
}

interface RowProps {
  item: ScanEntry
  index: number
  max: number
  onDelete: (item: ScanEntry) => void
  onReveal: (item: ScanEntry) => void
}

function BarRow({ item, index, max, onDelete, onReveal }: RowProps) {
  // Шкала логарифмическая: маленькие элементы остаются видны рядом с многогигабайтными.
  const width = max > 0 && item.size > 0 ? Math.max(3, (Math.log(item.size + 1) / Math.log(max + 1)) * 100) : 0
  const Icon = item.isDir ? Folder : File

  return (
    <div className="group flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-white/[0.04]">
      <span className="num w-6 shrink-0 text-right text-small text-faint">{index + 1}</span>
      <Icon className="h-4 w-4 shrink-0 text-faint" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <p className="truncate text-body font-medium text-ink" title={item.path}>
            {item.name}
          </p>
          <span className="num shrink-0 text-small text-muted">{formatBytes(item.size)}</span>
        </div>
        <div className="progress mt-1.5 !h-1">
          <i style={{ width: `${width}%` }} />
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        <button type="button" onClick={() => onReveal(item)} title="Показать в проводнике" aria-label="Показать в проводнике" className="btn btn-ghost btn-sm btn-icon">
          <FolderOpen className="h-4 w-4" />
        </button>
        <button type="button" onClick={() => onDelete(item)} title="Переместить в корзину" aria-label="Переместить в корзину" className="btn btn-ghost btn-sm btn-icon hover:!text-bad">
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}
