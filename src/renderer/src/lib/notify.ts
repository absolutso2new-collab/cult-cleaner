import { useSyncExternalStore } from 'react'
import { humanizeError } from '@shared/errors'
import soundUrl from '../assets/sounds/notify.mp3'
import { isNotifySoundOn } from './appearance'

/**
 * Общие всплывающие сообщения: плавно появляются сверху окна, как уведомления в macOS, и сами уходят.
 * Состояние хранится вне React, поэтому `notify` можно вызывать откуда угодно, а показывает их один ToastHost.
 */

export type NoticeKind = 'ok' | 'bad' | 'info' | 'loading'

export interface Notice {
  id: number
  text: string
  kind: NoticeKind
  /** Идёт анимация ухода: элемент ещё на экране, но уже уезжает вверх. */
  leaving: boolean
  /** Кнопка в самом сообщении (например, «Запустить от администратора»). */
  action?: { label: string; run: () => void }
}

const MAX_VISIBLE = 3
const LEAVE_MS = 260
/** Загрузка короче этого времени вообще не показывается: плашка не должна мигать на быстрых переходах. */
const LOADING_DELAY_MS = 160

let items: Notice[] = []
let seq = 0
const listeners = new Set<() => void>()
const timers = new Map<number, number>()

function commit(next: Notice[]): void {
  items = next
  listeners.forEach((l) => l())
}

function drop(id: number): void {
  window.clearTimeout(timers.get(id))
  timers.delete(id)
  commit(items.filter((n) => n.id !== id))
}

function leave(id: number): void {
  window.clearTimeout(timers.get(id))
  if (!items.some((n) => n.id === id && !n.leaving)) return
  commit(items.map((n) => (n.id === id ? { ...n, leaving: true } : n)))
  timers.set(id, window.setTimeout(() => drop(id), LEAVE_MS))
}

/** Сколько держать сообщение: короткие уходят через 1,2 с, длинные и ошибки дольше, чтобы успеть прочитать. */
function lifetime(text: string, kind: NoticeKind, withAction = false): number {
  if (withAction) return 8000
  if (kind === 'bad') return Math.min(6000, 3200 + text.length * 25)
  return Math.min(6500, 1200 + Math.max(0, text.length - 36) * 45)
}

/** Звук уведомления. Не чаще раза в 0,7 с, чтобы серия сообщений не превращалась в трещотку. */
const SOUND_GAP_MS = 700
let sound: HTMLAudioElement | null = null
let lastSoundAt = 0

export function playNoticeSound(force = false): void {
  if (!force && !isNotifySoundOn()) return
  const now = Date.now()
  if (!force && now - lastSoundAt < SOUND_GAP_MS) return
  lastSoundAt = now
  try {
    if (!sound) {
      sound = new Audio(soundUrl)
      sound.volume = 0.55
    }
    sound.currentTime = 0
    void sound.play().catch(() => {})
  } catch {
    // звук недоступен: уведомление всё равно показывается
  }
}

export function notify(rawText: string, kind: NoticeKind = 'ok', action?: Notice['action']): void {
  if (!rawText) return
  let text = rawText
  // Последний рубеж: сырой вывод PowerShell или стек не показываем никогда. Нехватка прав добавляет кнопку перезапуска.
  if (kind === 'bad') {
    const h = humanizeError(rawText)
    text = h.text
    if (text !== rawText) console.warn('[notify] скрыт технический текст:', rawText.slice(0, 400))
    if (h.needsAdmin && !action) action = { label: 'Запустить от админа', run: () => void window.electronAPI?.relaunchAsAdmin?.() }
  }
  const same = items.find((n) => n.text === text && n.kind === kind && !n.leaving)
  if (same) {
    // Повтор того же сообщения не плодит дубли, а продлевает показ.
    window.clearTimeout(timers.get(same.id))
    timers.set(same.id, window.setTimeout(() => leave(same.id), lifetime(text, kind, !!same.action)))
    return
  }
  const id = ++seq
  const visible = items.filter((n) => !n.leaving && n.kind !== 'loading')
  const overflow = visible.length - (MAX_VISIBLE - 1)
  if (overflow > 0) visible.slice(0, overflow).forEach((n) => leave(n.id))
  commit([...items, { id, text, kind, leaving: false, action }])
  timers.set(id, window.setTimeout(() => leave(id), lifetime(text, kind, !!action)))
  playNoticeSound()
}

/** Закрыть сообщение сразу (после нажатия на его кнопку). */
export function dismissNotice(id: number): void {
  leave(id)
}

/** Плавно убрать все сообщения (клик в любое место окна); плашка загрузки остаётся, пока идёт загрузка. */
export function dismissAllNotices(): void {
  items.filter((n) => n.kind !== 'loading' && !n.leaving).forEach((n) => leave(n.id))
}

/** Плашка «Загрузка…» сверху на время подгрузки. Возвращает функцию, которая её убирает. */
let loadingUsers = 0
let loadingId = 0
let loadingTimer = 0

export function startLoading(text = 'Загрузка…'): () => void {
  loadingUsers++
  if (loadingUsers === 1) {
    loadingTimer = window.setTimeout(() => {
      loadingId = ++seq
      commit([...items, { id: loadingId, text, kind: 'loading', leaving: false }])
    }, LOADING_DELAY_MS)
  }
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    loadingUsers--
    if (loadingUsers > 0) return
    window.clearTimeout(loadingTimer)
    if (loadingId) leave(loadingId)
    loadingId = 0
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useNotices(): Notice[] {
  return useSyncExternalStore(subscribe, () => items)
}
