/** Увеличенные фрагменты «Обзора» для проверки вертикального центрирования текста в плашках. */
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import { startRig } from './lib/rig.mjs'

const OUT = resolve(process.argv[2] || 'crops')
mkdirSync(OUT, { recursive: true })
const rig = await startRig({ ctrl: true })
try {
  await rig.sleep(4500)
  await rig.viewport(1920, 1080)
  await rig.sleep(3500)
  const crops = {
    topbar: { x: 1250, y: 0, width: 670, height: 66 },
    hero: { x: 190, y: 210, width: 1000, height: 260 },
    news: { x: 1190, y: 260, width: 600, height: 200 },
    tools: { x: 190, y: 890, width: 1000, height: 160 },
    stats: { x: 190, y: 66, width: 1600, height: 136 }
  }
  for (const [name, c] of Object.entries(crops)) {
    const r = await rig.send('Page.captureScreenshot', { format: 'png', clip: { ...c, scale: 2 } })
    writeFileSync(join(OUT, `${name}.png`), Buffer.from(r.data, 'base64'))
  }
} finally {
  await rig.stop()
}
