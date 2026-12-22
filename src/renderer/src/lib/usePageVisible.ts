import { useSyncExternalStore } from 'react'

const subscribe = (onChange: () => void): (() => void) => {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

/**
 * Видно ли окно пользователю. Пока оно свёрнуто или закрыто другим окном, живые счётчики
 * (нагрузка процессора, видеокарты) не нужны: их опрос ставится на паузу.
 */
export function usePageVisible(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => document.visibilityState === 'visible',
    () => true
  )
}
