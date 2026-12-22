/**
 * Внешний вид по желанию пользователя: масштаб интерфейса и толщина шрифта.
 * Хранится в localStorage окна (это личная настройка, на сервер и в лицензию не идёт).
 */
const SCALE_KEY = 'cc.uiScale'
const WEIGHT_KEY = 'cc.fontWeight'
const SOUND_KEY = 'cc.notifySound'

export const UI_SCALES = [
  { id: '90', label: '90%', factor: 0.9 },
  { id: '100', label: '100%', factor: 1 },
  { id: '110', label: '110%', factor: 1.1 },
  { id: '125', label: '125%', factor: 1.25 },
  { id: '140', label: '140%', factor: 1.4 }
] as const
export type UiScaleId = (typeof UI_SCALES)[number]['id']

export const FONT_WEIGHTS = [
  { id: 'normal', label: 'Обычная' },
  { id: 'bold', label: 'Плотная' },
  { id: 'heavy', label: 'Жирная' }
] as const
export type FontWeightId = (typeof FONT_WEIGHTS)[number]['id']

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // хранилище недоступно: настройка действует до закрытия окна
  }
}

export function getUiScale(): UiScaleId {
  const v = read(SCALE_KEY)
  return UI_SCALES.some((s) => s.id === v) ? (v as UiScaleId) : '100'
}

export function getFontWeight(): FontWeightId {
  const v = read(WEIGHT_KEY)
  return FONT_WEIGHTS.some((w) => w.id === v) ? (v as FontWeightId) : 'normal'
}

/** Звук при появлении уведомления: включён, пока пользователь сам не выключит. */
export const isNotifySoundOn = (): boolean => read(SOUND_KEY) !== '0'
export const setNotifySound = (on: boolean): void => write(SOUND_KEY, on ? '1' : '0')

export function setUiScale(id: UiScaleId): void {
  write(SCALE_KEY, id)
  applyAppearance()
}

export function setFontWeight(id: FontWeightId): void {
  write(WEIGHT_KEY, id)
  applyAppearance()
}

/** Применяет сохранённые масштаб и толщину: зум всего окна (как в браузере) и атрибут для CSS. */
export function applyAppearance(): void {
  const scale = UI_SCALES.find((s) => s.id === getUiScale())
  window.electronAPI?.setUiZoom?.(scale?.factor ?? 1)
  document.documentElement.dataset.weight = getFontWeight()
}
