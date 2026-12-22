import { useEffect } from 'react'

/**
 * Переход «в раздел сразу на нужную вкладку»: «Обзор» кладёт сюда id вкладки «Инструментов», а «Инструменты»
 * забирают его при открытии (или сразу, если уже смонтированы). Так карточки быстрых инструментов ведут не в начало.
 */
let pending: string | null = null
const listeners = new Set<() => void>()

export function requestTool(id: string): void {
  pending = id
  listeners.forEach((l) => l())
}

export function useToolIntent(apply: (id: string) => void): void {
  useEffect(() => {
    const run = (): void => {
      if (pending === null) return
      const id = pending
      pending = null
      apply(id)
    }
    run()
    listeners.add(run)
    return () => {
      listeners.delete(run)
    }
  }, [apply])
}
