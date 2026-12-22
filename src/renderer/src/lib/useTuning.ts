import { useSyncExternalStore } from 'react'
import type { TuningOverview } from '@shared/types'

/**
 * Общее состояние оптимизации для «Обзора» и «Твиков»: обе страницы читают один и тот же снимок,
 * поэтому после применения твика обновляются разом и без лишних запросов к системе.
 */
interface TuningState {
  data: TuningOverview | null
  loading: boolean
  error: string | null
}

let state: TuningState = { data: null, loading: false, error: null }
const listeners = new Set<() => void>()
let inflight: Promise<void> | null = null

function set(next: Partial<TuningState>): void {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}

export function refreshTuning(force = false): Promise<void> {
  const api = window.electronAPI
  if (!api?.getTuningOverview) return Promise.resolve()
  if (inflight) return inflight
  set({ loading: true })
  inflight = api
    .getTuningOverview(force)
    .then((data) => set({ data, loading: false, error: null }))
    .catch((e: unknown) =>
      set({ loading: false, error: e instanceof Error ? e.message : 'Не удалось прочитать состояние системы' })
    )
    .finally(() => {
      inflight = null
    })
  return inflight
}

/** Резолвится, когда первый снимок оценки получен (или не удалось его получить): по нему заставка понимает, что «Обзор» готов. */
export function whenTuningSettled(): Promise<void> {
  if (state.data || state.error) return Promise.resolve()
  return new Promise((resolve) => {
    const check = (): void => {
      if (!state.data && !state.error) return
      listeners.delete(check)
      resolve()
    }
    listeners.add(check)
  })
}

export function useTuning(): TuningState & { refresh: (force?: boolean) => Promise<void> } {
  const snap = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => state
  )
  return { ...snap, refresh: refreshTuning }
}
