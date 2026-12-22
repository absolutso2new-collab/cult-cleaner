/**
 * Скриншоты правок интерфейса: быстрые инструменты «Обзора», карточки DNS с подсветкой по пингу, плашки PRO,
 * уведомление под шапкой. Запуск: node scripts/ui-tests/polish-shots.mjs --out=<папка> [--size=1280x800]
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startRig } from './lib/rig.mjs'

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')))
const OUT = resolve(args.out || 'shots')
const [W, H] = (args.size || '1280x800').split('x').map(Number)
mkdirSync(OUT, { recursive: true })

const rig = await startRig({ ctrl: true })
const VIS = `([...document.querySelectorAll('main > div')].find((d) => getComputedStyle(d).display !== 'none'))`
const clip = async (name, x, y, width, height, scale = 2) => {
  const r = await rig.send('Page.captureScreenshot', { format: 'png', clip: { x, y, width, height, scale } })
  writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'))
}
try {
  await rig.sleep(4500)
  await rig.viewport(W, H)
  const nav = (label) =>
    rig.eval(`(() => { const b = [...document.querySelectorAll('aside button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (!b) return false; b.click(); return true })()`)

  await nav('Обзор')
  await rig.sleep(3500)
  await rig.shot(join(OUT, '1-overview.png'))
  await rig.eval(`document.querySelector('.dash-tools').scrollIntoView({ block: 'end' })`)
  await rig.sleep(400)
  await rig.shot(join(OUT, '1a-overview-bottom.png'))
  const tools = await rig.eval(`(() => { const r = document.querySelector('.dash-tools').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })()`)
  await clip('1b-tools.png', tools.x, tools.y, tools.w, tools.h)

  // Кнопка «Параметры PRO» ведёт в настройки.
  await rig.eval(`(() => { [...document.querySelectorAll('.cap-btn')].find((b) => b.textContent.includes('Параметры PRO')).click() })()`)
  await rig.sleep(900)
  const onSettings = await rig.eval(`document.body.innerText.includes('Звук уведомлений')`)
  console.log('Параметры PRO → настройки:', onSettings)

  // Уведомление: кнопка очистки кэша всегда показывает сообщение.
  await rig.eval(`(() => { [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Очистить кэш') || b.textContent.trim() === 'Очистить').click() })()`)
  await rig.sleep(700)
  await rig.shot(join(OUT, '2-notice.png'))
  const notice = await rig.eval(`(() => { const r = document.querySelector('.notice')?.getBoundingClientRect(); return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom) } : null })()`)
  console.log('Уведомление (должно быть ниже 64 px):', JSON.stringify(notice))

  await nav('Инструменты')
  await rig.sleep(2500)
  await rig.eval(`(() => { [...document.querySelectorAll('.tool-tab')].find((b) => /Сеть|DNS/.test(b.textContent))?.click() })()`)
  await rig.sleep(1200)
  // Подсветка по пингу: задаём три тона и «нет замера» вручную, чтобы проверить цвета независимо от сети.
  await rig.eval(`(() => { const t = ['ok', 'warn', 'bad', 'idle']; document.querySelectorAll('.ping-card').forEach((c, i) => { c.dataset.tone = t[i % 4]; c.removeAttribute('data-waiting') }) })()`)
  await rig.sleep(1400)
  await rig.shot(join(OUT, '3-network.png'))
  const cards = await rig.eval(`(() => [...document.querySelectorAll('.ping-card')].map((c) => { const r = c.getBoundingClientRect(); const cs = getComputedStyle(c); return { h: Math.round(r.height), w: Math.round(r.width), rgb: [cs.getPropertyValue('--pg-r'), cs.getPropertyValue('--pg-g'), cs.getPropertyValue('--pg-b')].join(',') } }))()`)
  console.log('Карточки DNS:', JSON.stringify(cards))
  // Плавность: меняем тон и читаем цвет в середине перехода.
  await rig.eval(`document.querySelector('.ping-card').dataset.tone = 'bad'`)
  await rig.sleep(300)
  const mid = await rig.eval(`(() => { const cs = getComputedStyle(document.querySelector('.ping-card')); return [cs.getPropertyValue('--pg-r'), cs.getPropertyValue('--pg-g'), cs.getPropertyValue('--pg-b')].join(',') })()`)
  console.log('Переход зелёный → красный через 300 мс:', mid)

  // Плашки PRO.
  await nav('Твики и профили')
  await rig.sleep(3000)
  await rig.shot(join(OUT, '4-tweaks.png'))
  const pro = await rig.eval(`(() => { const e = document.querySelector('.tag-pro'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })()`)
  console.log('Плашка PRO:', JSON.stringify(pro))
  if (pro) await clip('4b-pro-zoom.png', Math.max(0, pro.x - 60), Math.max(0, pro.y - 14), pro.w + 120, pro.h + 28, 6)
} finally {
  await rig.stop()
}
