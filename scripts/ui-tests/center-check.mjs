/** Измеряет, насколько высота шрифта (линия заглавных) смещена от центра плашки: в пикселях, плюс вниз. */
import { startRig } from './lib/rig.mjs'

const rig = await startRig({ ctrl: true })
const EXPR = String.raw`(() => {
  const cv = document.createElement('canvas').getContext('2d')
  const sels = ['.cap-btn', '.btn', '.btn-sm', '.news-tag', '.ver-badge', '.gauge-badge', '.tool-badge', '.hero-cta', '.chip', '.tag-pro', '.badge', '.tool-tab', '.link-btn', '.pill', '.hero-row button']
  const out = {}
  for (const sel of sels) {
    const offs = []
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect()
      if (r.width < 4 || r.height < 4 || getComputedStyle(el).display === 'none') continue
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let node = null
      while ((node = walker.nextNode())) if (node.textContent.trim()) break
      if (!node) continue
      const p = node.parentElement
      const cs = getComputedStyle(p)
      cv.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily
      const m = cv.measureText('Н')
      const rr = document.createRange(); rr.selectNodeContents(node)
      const tr = rr.getClientRects()[0]
      if (!tr) continue
      const lineH = tr.height
      // верх строки + выравнивание: базовая линия = верх строки + ascent (в пределах content area строки)
      const baseline = tr.top + (lineH - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent
      const capCenter = baseline - m.actualBoundingBoxAscent / 2
      offs.push(capCenter - (r.top + r.height / 2))
    }
    if (offs.length) out[sel] = { n: offs.length, mean: +(offs.reduce((a, b) => a + b, 0) / offs.length).toFixed(2), min: +Math.min(...offs).toFixed(2), max: +Math.max(...offs).toFixed(2) }
  }
  return out
})()`
try {
  await rig.sleep(4500)
  await rig.viewport(1920, 1080)
  await rig.sleep(3500)
  console.log('Обзор', JSON.stringify(await rig.eval(EXPR), null, 1))
  for (const label of ['Твики и профили', 'Инструменты']) {
    await rig.eval(`(() => { const b = [...document.querySelectorAll('aside button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); b.click() })()`)
    await rig.sleep(2500)
    console.log(label, JSON.stringify(await rig.eval(EXPR)))
  }
} finally {
  await rig.stop()
}
