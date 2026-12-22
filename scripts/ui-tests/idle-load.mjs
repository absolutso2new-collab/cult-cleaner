/**
 * Нагрузка в покое на настоящем Electron: сколько процессора съедают процессы программы, пока открыт каждый раздел,
 * и сколько раз в секунду браузер пересчитывает стили и раскладку (постоянные анимации и опросы видны сразу).
 * Запуск: node scripts/ui-tests/idle-load.mjs [--secs=6] [--pages=Обзор,Твики]
 */
import { startRig } from './lib/rig.mjs'

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')))
const SECS = Number(args.secs || 6)
const only = args.pages ? args.pages.split(',') : null

const rig = await startRig({ ctrl: true })
let cmdId = 0
const { readFileSync, writeFileSync } = await import('node:fs')
async function main(js) {
  const id = ++cmdId
  writeFileSync(rig.logFile + '.cmd', JSON.stringify({ id, js }))
  for (let i = 0; i < 100; i++) {
    await rig.sleep(100)
    try {
      const out = JSON.parse(readFileSync(rig.logFile + '.out', 'utf8'))
      if (out.id === id) return out.error ? Promise.reject(new Error(out.error)) : out.result
    } catch {
      /* ответ ещё не записан */
    }
  }
  throw new Error('главный процесс не ответил')
}

const metricsOf = async () => Object.fromEntries((await rig.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
const procs = () =>
  main(`return app.getAppMetrics().map((p) => ({ type: p.type, pid: p.pid, cpu: p.cpu.percentCPUUsage, wake: p.cpu.idleWakeupsPerSecond, mem: Math.round(p.memory.workingSetSize / 1024) }))`)

try {
  await rig.send('Performance.enable')
  await rig.sleep(5000)
  const pages = ['Обзор', 'Очистка мусора', 'Приложения', 'Автозагрузка', 'Анализ диска', 'Дубликаты', 'Твики и профили', 'Инструменты', 'Исправления', 'Ассистент', 'Параметры', 'Обзор']
  console.log('раздел'.padEnd(18), 'CPU: главный/GPU/окно (%)'.padEnd(28), 'пробуждений/с', ' стилей/с  раскладок/с  кадров/с  память МБ')
  for (const page of pages) {
    if (only && !only.includes(page)) continue
    await rig.eval(`(() => { const b = [...document.querySelectorAll('aside button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(page.split(' ')[0])})); b?.click() })()`)
    await rig.sleep(2500)
    await procs() // обнуляем окно измерения
    const m0 = await metricsOf()
    await rig.sleep(SECS * 1000)
    const m1 = await metricsOf()
    const p = await procs()
    const by = (t) => p.filter((x) => x.type === t)
    const sum = (xs, k) => xs.reduce((s, x) => s + x[k], 0)
    const browser = sum(by('Browser'), 'cpu')
    const gpu = sum(by('GPU'), 'cpu')
    const tab = sum(by('Tab'), 'cpu')
    const wake = sum(p, 'wake')
    const mem = Math.round(sum(p, 'mem'))
    const rate = (k) => ((m1[k] - m0[k]) / SECS).toFixed(1)
    console.log(
      page.padEnd(18),
      `${browser.toFixed(1)} / ${gpu.toFixed(1)} / ${tab.toFixed(1)}`.padEnd(28),
      String(Math.round(wake)).padEnd(13),
      rate('RecalcStyleCount').padStart(8),
      rate('LayoutCount').padStart(11),
      rate('Frames').padStart(9),
      String(mem).padStart(9)
    )
  }
} finally {
  await rig.stop()
}
process.exit(0)
