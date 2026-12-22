/**
 * Скриншоты обновлённого интерфейса через тестовый стенд: «Обзор» со свёрнутым и наведённым сайдбаром,
 * «Твики и профили», «Очистка мусора». Запуск: node scripts/ui-tests/redesign-shots.mjs --out=<папка> [--size=1920x1080]
 */
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startRig } from './lib/rig.mjs'

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')))
const OUT = resolve(args.out || 'shots')
const [W, H] = (args.size || '1920x1080').split('x').map(Number)
mkdirSync(OUT, { recursive: true })

const rig = await startRig({ ctrl: true })
const VIS = `([...document.querySelectorAll('main > div')].find((d) => getComputedStyle(d).display !== 'none'))`
try {
  await rig.sleep(4500)
  await rig.viewport(W, H)
  const nav = (label) =>
    rig.eval(`(() => { const b = [...document.querySelectorAll('aside button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (!b) return false; b.click(); return true })()`)
  const mouse = (x, y) => rig.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })

  await mouse(900, 500)
  await nav('Обзор')
  await rig.sleep(3500)
  await rig.shot(join(OUT, '1-overview-collapsed.png'))
  const fit = await rig.eval(`(() => { const b = ${VIS}; return { scroll: b.scrollHeight, client: b.clientHeight } })()`)
  console.log('Обзор: высота содержимого', fit.scroll, 'окно', fit.client, fit.scroll <= fit.client + 1 ? '(без прокрутки)' : '(есть прокрутка)')

  await mouse(34, 300)
  await rig.sleep(700)
  await rig.shot(join(OUT, '2-overview-sidebar-hover.png'))
  const dock = await rig.eval(`(() => { const d = document.querySelector('.dock'); const m = document.querySelector('main'); return { dockW: Math.round(d.getBoundingClientRect().width), slotW: Math.round(document.querySelector('.dock-slot').getBoundingClientRect().width), mainLeft: Math.round(m.getBoundingClientRect().left) } })()`)
  console.log('Док при наведении:', JSON.stringify(dock))
  await mouse(900, 500)
  await rig.sleep(500)
  const card = await rig.eval(`(() => { const r = document.querySelectorAll('.tool-card')[1].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
  await mouse(card.x, card.y)
  await rig.sleep(700)
  await rig.shot(join(OUT, '2b-overview-card-hover.png'))
  await mouse(900, 500)
  await rig.sleep(400)
  const dockOff = await rig.eval(`Math.round(document.querySelector('.dock').getBoundingClientRect().width)`)
  console.log('Док после ухода курсора:', dockOff)

  await nav('Твики и профили')
  await rig.sleep(3000)
  await rig.shot(join(OUT, '3-tweaks.png'))
  await rig.eval(`(() => { const sw = [...${VIS}.querySelectorAll('[role=switch]')]; return sw.length })()`)

  await nav('Очистка мусора')
  await rig.sleep(1500)
  await rig.eval(`(() => { const b = [...${VIS}.querySelectorAll('button')].find((x) => /Анализ|Проверить|Найти/.test(x.textContent)); if (b) b.click() })()`)
  await rig.sleep(9000)
  await rig.shot(join(OUT, '4-cleaner.png'))
} finally {
  await rig.stop()
}
