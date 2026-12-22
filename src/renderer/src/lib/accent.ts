import type { OrbPreset } from './orb-colors'

/** Относительная яркость цвета (0..1) по sRGB. */
function luminance([r, g, b]: [number, number, number]): number {
  const lin = (v: number): number => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** Выставляет акцентный цвет приложения: все кнопки, кольца и подсветки берут его из CSS-переменных. */
export function applyAccent(preset: OrbPreset): void {
  const root = document.documentElement
  root.style.setProperty('--accent', preset.hex)
  root.style.setProperty('--accent-rgb', preset.rgb.join(' '))
  // Тёмный текст на светлом акценте и белый на тёмном: так читаются любые пресеты.
  root.style.setProperty('--accent-ink', luminance(preset.rgb) > 0.32 ? '#14100a' : '#ffffff')
  // Иконки-картинки нарисованы в оранжевом (оттенок ≈ 29°): поворачиваем оттенок под выбранный акцент.
  root.style.setProperty('--art-hue', `${Math.round(hueOf(preset.rgb) - 29)}deg`)
}

function hueOf([r, g, b]: [number, number, number]): number {
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  if (d === 0) return 29
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return (h * 60 + 360) % 360
}
