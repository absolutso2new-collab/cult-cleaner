/**
 * Проверка утечек на настоящем Electron: несколько кругов по всем разделам, пачки сообщений, окна и вкладки «Инструментов».
 * После каждого круга сборка мусора и замер: узлы DOM, слушатели, JS-куча окна, память процессов, число дочерних процессов,
 * активные ресурсы главного процесса. Рост от круга к кругу = утечка.
 * Запуск: node scripts/ui-tests/leak-check.mjs [--rounds=6]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { startRig } from './lib/rig.mjs'

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')))
const ROUNDS = Number(args.rounds || 6)

const rig = await startRig({ ctrl: true })
let cmdId = 0
async function main(js) {
  const id = ++cmdId
  writeFileSync(rig.logFile + '.cmd', JSON.stringify({ id, js }))
  for (let i = 0; i < 150; i++) {
    await rig.sleep(100)
    try {
      const out = JSON.parse(readFileSync(rig.logFile + '.out', 'utf8'))
      if (out.id === id) {
        if (out.error) throw new Error(out.error)
        return out.result
      }
    } catch (e) {
      if (e instanceof SyntaxError) continue
      if (String(e.message).startsWith('ENOENT')) continue
      throw e
    }
  }
  throw new Error('главный процесс не ответил')
}

const click = (selector, text) =>
  rig.eval(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.textContent.trim().startsWith(${JSON.stringify(text)})); if (b) b.click(); return !!b })()`)

async function snapshot(label) {
  await rig.send('HeapProfiler.collectGarbage')
  await rig.sleep(300)
  await rig.send('HeapProfiler.collectGarbage')
  const dom = await rig.send('Memory.getDOMCounters')
  const heap = await rig.eval('Math.round(performance.memory.usedJSHeapSize / 1024)')
  const m = await main(`const ps = app.getAppMetrics(); return { mem: ps.map((p) => ({ t: p.type, kb: p.memory.workingSetSize })), res: process.getActiveResourcesInfo().reduce((a, k) => (a[k] = (a[k] || 0) + 1, a), {}), heapMain: Math.round(process.memoryUsage().heapUsed / 1024), ext: Math.round(process.memoryUsage().external / 1024) }`)
  const kids = await main(`const cp = require('node:child_process'); const out = cp.execFileSync('powershell.exe', ['-NoProfile', '-Command', "(Get-CimInstance Win32_Process -Filter \\"ParentProcessId=" + process.pid + "\\" | Where-Object { $_.Name -notmatch 'conhost' } | Group-Object Name | ForEach-Object { $_.Name + '=' + $_.Count }) -join ','"], { encoding: 'utf8', windowsHide: true }); return out.trim()`).catch(() => '?')
  const total = Math.round(m.mem.reduce((s, p) => s + p.kb, 0) / 1024)
  return { label, nodes: dom.nodes, listeners: dom.jsEventListeners, heapKb: heap, mainHeapKb: m.heapMain, extKb: m.ext, totalMb: total, kids, res: JSON.stringify(m.res) }
}

const pages = ['Очистка', 'Приложения', 'Автозагрузка', 'Анализ', 'Дубликаты', 'Твики', 'Инструменты', 'Исправления', 'Ассистент', 'Параметры', 'Обзор']
const tools = ['Сеть', 'Процессы', 'Таймер', 'Баланс', 'Готовность', 'Каталог', 'Профиль', 'Steam', 'Режим Бога']

try {
  await rig.send('HeapProfiler.enable')
  await rig.sleep(7500)
  const rows = [await snapshot('старт')]
  for (let r = 1; r <= ROUNDS; r++) {
    for (const p of pages) {
      await click('aside button', p)
      await rig.sleep(350)
      if (p === 'Инструменты') {
        for (const t of tools) {
          await click('.tool-tab', t)
          await rig.sleep(250)
        }
      }
    }
    // Пачка сообщений: появление, повтор, закрытие крестиком и кликом.
    for (let i = 0; i < 12; i++) await rig.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Измерить снова')); b?.click() })()`)
    await click('aside button', 'Инструменты')
    await click('.tool-tab', 'Таймер')
    await rig.sleep(900)
    await rig.eval(`[...document.querySelectorAll('button')].find((x) => x.textContent.includes('Измерить снова'))?.click()`)
    await rig.sleep(1000)
    await rig.eval(`document.querySelector('.notice-x')?.click()`)
    await rig.sleep(400)
    // Окно «О программе».
    await rig.eval(`[...document.querySelectorAll('header button')].find((x) => x.textContent.includes('О программе'))?.click()`)
    await rig.sleep(300)
    await rig.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await rig.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await click('aside button', 'Обзор')
    await rig.sleep(1200)
    rows.push(await snapshot(`круг ${r}`))
  }
  console.log('метка'.padEnd(9), 'узлы DOM'.padStart(9), 'слушатели'.padStart(10), 'куча окна КБ'.padStart(13), 'куча main КБ'.padStart(13), 'всего МБ'.padStart(9), '  дочерние процессы / ресурсы')
  for (const r of rows) console.log(r.label.padEnd(9), String(r.nodes).padStart(9), String(r.listeners).padStart(10), String(r.heapKb).padStart(13), String(r.mainHeapKb).padStart(13), String(r.totalMb).padStart(9), ' ', r.kids, r.res)
  const first = rows[1] ?? rows[0]
  const last = rows[rows.length - 1]
  const grew = (a, b, pct) => b > a * (1 + pct)
  console.log('---')
  console.log('DOM:', grew(first.nodes, last.nodes, 0.05) ? 'РОСТ' : 'ровно', ' слушатели:', grew(first.listeners, last.listeners, 0.05) ? 'РОСТ' : 'ровно', ' куча окна:', grew(first.heapKb, last.heapKb, 0.25) ? 'РОСТ' : 'ровно', ' куча main:', grew(first.mainHeapKb, last.mainHeapKb, 0.25) ? 'РОСТ' : 'ровно')
} finally {
  await rig.stop()
}
process.exit(0)
