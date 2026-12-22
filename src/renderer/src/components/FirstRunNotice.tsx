import { useEffect, useState } from 'react'
import { ShieldAlert, X } from 'lucide-react'

const ACK_KEY = 'cc.firstRunAck'
/** Сколько секунд окно нельзя закрыть: за это время текст успевают прочитать. */
const WAIT_SECONDS = 5

/** Предупреждение показывается один раз: пока его не закрыли, оно вернётся при следующем запуске. */
export function needsFirstRunNotice(): boolean {
  try {
    return window.localStorage.getItem(ACK_KEY) !== '1'
  } catch {
    return false
  }
}

function acknowledge(): void {
  try {
    window.localStorage.setItem(ACK_KEY, '1')
  } catch {
    // хранилище недоступно: предупреждение вернётся при следующем запуске
  }
}

export default function FirstRunNotice({ onClose }: { onClose: () => void }) {
  const [left, setLeft] = useState(WAIT_SECONDS)
  const ready = left <= 0

  useEffect(() => {
    if (ready) return
    const t = window.setTimeout(() => setLeft((s) => s - 1), 1000)
    return () => window.clearTimeout(t)
  }, [left, ready])

  const close = (): void => {
    if (!ready) return
    acknowledge()
    onClose()
  }

  // Esc и клик по фону окно не закрывают: только крестик, и только после таймера.
  return (
    <div className="modal-overlay first-run">
      <div className="modal first-run-card" role="alertdialog" aria-modal="true" aria-labelledby="first-run-title" style={{ maxWidth: 520 }}>
        <button
          type="button"
          className="first-run-x"
          onClick={close}
          disabled={!ready}
          aria-label={ready ? 'Закрыть' : `Закрыть можно через ${left} с`}
          title={ready ? 'Закрыть' : `Закрыть можно через ${left} с`}
          data-ready={ready ? '' : undefined}
        >
          {ready ? <X className="h-4 w-4" /> : <span className="num">{left}</span>}
        </button>

        <span className="first-run-ico" aria-hidden="true">
          <ShieldAlert className="h-7 w-7" strokeWidth={1.8} />
        </span>
        <h2 id="first-run-title" className="first-run-title">
          Прежде чем начать
        </h2>
        <p className="first-run-text">
          Cult Cleaner меняет системные настройки Windows. Включайте твики и исправления только тогда, когда понимаете, что они делают.
        </p>
        <p className="first-run-text">
          Перед серьёзными изменениями создавайте точку восстановления: при применении профилей оставляйте включённой галочку «Создать точку
          восстановления Windows».
        </p>
        <p className="first-run-text first-run-warn">
          Все действия вы выполняете на свой страх и риск. За последствия ваших действий никто не несёт ответственности.
        </p>

        <div className="first-run-timer" aria-hidden="true">
          <i style={{ animationDuration: `${WAIT_SECONDS}s` }} />
        </div>
        <p className="first-run-hint">{ready ? 'Теперь окно можно закрыть крестиком.' : `Закрыть окно можно через ${left} с`}</p>
      </div>
    </div>
  )
}
