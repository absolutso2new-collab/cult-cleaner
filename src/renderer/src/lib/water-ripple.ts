/**
 * Водная волна при клике. Один делегированный обработчик на окно: React не перерисовывается,
 * узел волны живёт ровно до конца анимации и удаляется по animationend (запасной таймер на случай,
 * если анимацию отключили).
 */
const TARGETS = '.btn, .chip, .tool-tab, .nav-item, .cap-btn, .hero-cta, .hero-chip, .tool-card, [data-ripple]'
const FALLBACK_MS = 700

export function initWaterRipple(): () => void {
  const onDown = (e: PointerEvent): void => {
    if (e.button !== 0 || !(e.target instanceof Element)) return
    const host = e.target.closest<HTMLElement>(TARGETS)
    if (!host || host.matches(':disabled, [aria-disabled="true"]')) return
    const rect = host.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const size = Math.max(rect.width, rect.height) * 1.7
    const wave = document.createElement('span')
    wave.className = 'cc-water-wave'
    wave.setAttribute('aria-hidden', 'true')
    wave.style.left = `${e.clientX - rect.left}px`
    wave.style.top = `${e.clientY - rect.top}px`
    wave.style.width = wave.style.height = `${size}px`
    const remove = (): void => wave.remove()
    wave.addEventListener('animationend', remove, { once: true })
    window.setTimeout(remove, FALLBACK_MS)
    host.appendChild(wave)
  }
  window.addEventListener('pointerdown', onDown, { passive: true })
  return () => window.removeEventListener('pointerdown', onDown)
}
