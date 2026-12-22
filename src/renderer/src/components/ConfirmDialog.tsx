import { AlertTriangle, File, Folder, Trash2 } from 'lucide-react'
import type { ScanEntry } from '@shared/types'
import { formatBytes } from '../lib/format'
import { isStrictDelete } from '../lib/settings'
import { Modal, Spinner } from './ui'

interface Props {
  entry: ScanEntry | null
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}

export default function ConfirmDialog({ entry, busy, onCancel, onConfirm }: Props) {
  const strict = isStrictDelete()
  const Icon = entry?.isDir ? Folder : File

  return (
    <Modal
      open={entry !== null}
      onClose={busy ? () => undefined : onCancel}
      title={strict ? 'Удалить безвозвратно?' : 'Переместить в корзину?'}
      subtitle={entry?.path}
      icon={<AlertTriangle className="h-5 w-5" />}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            Отмена
          </button>
          <button type="button" className={`btn ${strict ? 'btn-danger-solid' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>
            {busy ? <Spinner className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
            {busy ? 'Удаляю…' : strict ? 'Удалить навсегда' : 'В корзину'}
          </button>
        </>
      }
    >
      {entry && (
        <>
          <div className="flex items-center gap-3 rounded-xl bg-white/[0.04] px-4 py-3">
            <Icon className="h-4 w-4 shrink-0 text-faint" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-body font-medium text-ink">{entry.name}</p>
              <p className="text-small text-faint">
                {entry.isDir ? 'Папка' : 'Файл'}, {formatBytes(entry.size)}
              </p>
            </div>
          </div>
          <p className="mt-3 text-small leading-relaxed text-muted">
            {strict
              ? 'Внимание: объект будет удалён мимо корзины, вернуть его нельзя.'
              : 'Объект переместится в корзину, его можно будет восстановить.'}{' '}
            Защищённые системные пути отсюда удалить нельзя.
          </p>
        </>
      )}
    </Modal>
  )
}
