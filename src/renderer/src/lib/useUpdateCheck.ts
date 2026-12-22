import { useCallback, useState } from 'react'
import { notify } from './notify'

/** Ручная проверка обновлений: состояние «проверяю» и понятные сообщения для каждого исхода. */
export function useUpdateCheck(): { checking: boolean; check: () => Promise<void> } {
  const [checking, setChecking] = useState(false)

  const check = useCallback(async (): Promise<void> => {
    const api = window.electronAPI
    if (!api?.checkForUpdates) return
    setChecking(true)
    try {
      const result = await api.checkForUpdates()
      if (!result) {
        notify('Не удалось проверить обновления', 'bad')
        return
      }
      if (result.state.status === 'error') {
        notify(result.state.error ?? 'Не удалось проверить обновления', 'bad')
        return
      }
      // Обновление найдено: дальше работает штатный диалог/статус загрузки из события update:state.
      if (result.hasUpdate) return
      if (!result.online) {
        notify('Нет связи с сервером обновлений. Проверьте интернет и повторите', 'bad')
        return
      }
      notify(`У вас установлена последняя версия (v${result.version})`, 'ok')
    } catch {
      notify('Не удалось проверить обновления', 'bad')
    } finally {
      setChecking(false)
    }
  }, [])

  return { checking, check }
}
