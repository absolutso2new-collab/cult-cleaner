/**
 * Профиль запуска на настоящем Electron: метки времени главного процесса (rig-main.js), когда окно создано и показано,
 * какие процессы и IPC-вызовы идут в первые секунды, и сколько стоит покой (процессор, память).
 * Запуск: node scripts/ui-tests/startup-profile.mjs [--runs=3] [--log]
 */
import { startRig } from './lib/rig.mjs'

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')))
const RUNS = Number(args.runs || 3)

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const stampOf = (log, re) => {
  const m = log.split('\n').find((l) => re.test(l))
  return m ? Number(m.trim().split(/\s+/)[0]) : null
}

const rows = []
for (let i = 0; i < RUNS; i++) {
  const rig = await startRig({ ctrl: false })
  try {
    await rig.sleep(2500)
    // Метки самого интерфейса: когда ушла заставка и когда на «Обзоре» появилась оценка. Меряются на перезагрузке страницы.
    await rig.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__t = {}; new MutationObserver(() => {
        const t = window.__t, now = Math.round(performance.now())
        if (!t.splashOn && document.querySelector('.boot-splash')) t.splashOn = now
        if (t.splashOn && !t.splashGone && !document.querySelector('.boot-splash')) t.splashGone = now
        const g = document.querySelector('.gauge-num')
        if (!t.gauge && g && /^[0-9]+%$/.test(g.textContent || '')) t.gauge = now
      }).observe(document, { subtree: true, childList: true, characterData: true })`
    })
    await rig.send('Page.reload')
    await rig.sleep(4500)
    const log = rig.log()
    if (args.log && i === 0) console.log(log)
    const metrics = await rig.eval(`(() => {
      const nav = performance.getEntriesByType('navigation')[0]
      const paint = Object.fromEntries(performance.getEntriesByType('paint').map((p) => [p.name, Math.round(p.startTime)]))
      const res = performance.getEntriesByType('resource')
      return {
        dcl: Math.round(nav.domContentLoadedEventEnd),
        load: Math.round(nav.loadEventEnd),
        fcp: paint['first-contentful-paint'] ?? null,
        resources: res.length,
        resKb: Math.round(res.reduce((s, r) => s + (r.encodedBodySize || 0), 0) / 1024),
        heapMb: Math.round(performance.memory.usedJSHeapSize / 1048576),
        dom: document.getElementsByTagName('*').length,
        splashOn: window.__t?.splashOn ?? null,
        gauge: window.__t?.gauge ?? null,
        splashGone: window.__t?.splashGone ?? null
      }
    })()`)
    rows.push({
      ready: stampOf(log, /app ready/),
      created: stampOf(log, /окно создано/),
      rts: stampOf(log, /ready-to-show/),
      shown: stampOf(log, /win\.show/),
      finish: stampOf(log, /did-finish-load/),
      overview: stampOf(log, /ipc tuning:overview/),
      ...metrics
    })
  } finally {
    await rig.stop()
  }
}
const keys = Object.keys(rows[0])
console.log('прогонов:', RUNS)
for (const k of keys) console.log(`${k.padEnd(10)} ${rows.map((r) => String(r[k]).padStart(6)).join(' ')}   медиана ${median(rows.map((r) => r[k] ?? 0))}`)
process.exit(0)
