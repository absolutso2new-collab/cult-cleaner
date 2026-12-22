/**
 * Проверка уведомлений (крестик, закрытие по клику, перенос длинного текста) и раскладки страниц без пустых мест.
 * Запуск: node scripts/ui-tests/notice-layout-check.mjs --out=<папка> [--size=1180x740]
 */
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startRig } from './lib/rig.mjs'

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')))
const OUT = resolve(args.out || 'shots')
const [W, H] = (args.size || '1180x740').split('x').map(Number)
mkdirSync(OUT, { recursive: true })

let failed = 0
const check = (name, ok, extra = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`)
}

const rig = await startRig({ ctrl: true })
try {
  await rig.sleep(4500)
  await rig.viewport(W, H)
  const nav = (label) =>
    rig.eval(`(() => { const b = [...document.querySelectorAll('aside button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (!b) return false; b.click(); return true })()`)

  // Уведомление приходит от кнопки «Измерить снова» в «Таймере».
  const measure = `(() => { [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Измерить снова'))?.click() })()`
  await nav('Инструменты')
  await rig.sleep(2000)
  await rig.eval(`[...document.querySelectorAll('.tool-tab')].find((b) => b.textContent.includes('Таймер'))?.click()`)
  await rig.sleep(1200)
  await rig.eval(measure)
  await rig.sleep(1400)
  const n = await rig.eval(`(() => { const e = document.querySelector('.notice'); if (!e) return null; const r = e.getBoundingClientRect(); return { top: Math.round(r.top), text: e.querySelector('.notice-text').textContent, x: !!e.querySelector('.notice-x') } })()`)
  console.log('уведомление:', JSON.stringify(n))
  check('уведомление есть', !!n)
  if (n) {
    check('уведомление не ниже 56 px', n.top <= 56, `top=${n.top}`)
    check('есть крестик', n.x)
  }
  // Длинный текст переносится: подставляем длинное сообщение в тот же элемент.
  await rig.eval(`(() => { const t = document.querySelector('.notice .notice-text'); if (t) t.textContent = ${JSON.stringify('Сжато рабочих наборов процессов: 2,9 ГБ. Память вернётся программам по мере необходимости, поэтому прирост будет временным и неполным.')} })()`)
  await rig.sleep(200)
  const wrap = await rig.eval(`(() => { const e = document.querySelector('.notice'); const t = e?.querySelector('.notice-text'); return t ? { h: Math.round(e.getBoundingClientRect().height), clipped: t.scrollWidth > t.clientWidth + 1, ws: getComputedStyle(t).whiteSpace, ov: getComputedStyle(t).overflow } : null })()`)
  console.log('длинный текст:', JSON.stringify(wrap))
  check('длинный текст виден целиком', !!wrap && wrap.h > 44 && !wrap.clipped && wrap.ws === 'normal', JSON.stringify(wrap))
  await rig.shot(join(OUT, 'n1-notice.png'))

  // Клик по любому месту убирает уведомление плавно.
  await rig.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 600, y: 500, button: 'left', clickCount: 1 })
  await rig.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 600, y: 500, button: 'left', clickCount: 1 })
  await rig.sleep(80)
  check('клик начинает плавное скрытие', await rig.eval(`!!document.querySelector('.notice.is-leaving')`))
  await rig.sleep(500)
  check('после клика уведомление исчезло', await rig.eval(`!document.querySelector('.notice')`))

  // Крестик.
  await rig.eval(measure)
  await rig.sleep(1300)
  await rig.eval(`document.querySelector('.notice-x')?.click()`)
  await rig.sleep(500)
  check('крестик закрывает уведомление', await rig.eval(`!document.querySelector('.notice')`))

  // Настройки: «Внешний вид» в строках «слева название, справа элемент».
  await nav('Параметры')
  await rig.sleep(1500)
  await rig.eval(`[...document.querySelectorAll('h2,h3')].find((h) => h.textContent.includes('Внешний вид'))?.scrollIntoView({ block: 'start' })`)
  await rig.sleep(400)
  await rig.shot(join(OUT, 'n2-settings.png'))
  const seg = await rig.eval(`(() => { const lab = [...document.querySelectorAll('p')].find((p) => p.textContent.trim() === 'Масштаб интерфейса'); const seg = lab?.closest('div.flex')?.querySelector('[role=tablist],[role=radiogroup],div.seg,div'); const a = lab?.getBoundingClientRect(); const row = lab?.parentElement?.parentElement; const c = row?.lastElementChild?.getBoundingClientRect(); return a && c ? { labelRight: Math.round(a.right), controlLeft: Math.round(c.left), win: innerWidth } : null })()`)
  console.log('настройки:', JSON.stringify(seg))
  check('элемент масштаба справа от подписи', !!seg && seg.controlLeft > seg.win * 0.5, JSON.stringify(seg))

  // Инструменты → Профиль: две колонки на окне по умолчанию.
  await nav('Инструменты')
  await rig.sleep(1500)
  await rig.eval(`[...document.querySelectorAll('.tool-tab')].find((b) => b.textContent.includes('Профиль'))?.click()`)
  await rig.sleep(900)
  await rig.shot(join(OUT, 'n3-profile.png'))
  const cols = await rig.eval(`(() => { const g = [...document.querySelectorAll('.grid')].find((x) => x.textContent.includes('Что включится')); return g ? getComputedStyle(g).gridTemplateColumns.split(' ').length : 0 })()`)
  check('профиль в две колонки', cols === 2, `колонок: ${cols}`)

  await nav('Дубликаты')
  await rig.sleep(1200)
  await rig.shot(join(OUT, 'n4-duplicates.png'))

  await nav('Обзор')
  await rig.sleep(1500)
  await rig.shot(join(OUT, 'n5-overview.png'))
} finally {
  await rig.stop()
}
console.log(failed ? `Провалено проверок: ${failed}` : 'Все проверки прошли')
process.exit(failed ? 1 : 0)
