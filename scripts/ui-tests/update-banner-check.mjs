/**
 * Окно обновления: кнопки «Отменить загрузку», «Скрыть», «Позже», повторный показ готовой установки.
 * Состояние подставляется из главного процесса через канал управления стенда. Запуск: node scripts/ui-tests/update-banner-check.mjs --out=<папка>
 */
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startRig } from './lib/rig.mjs'

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')))
const OUT = resolve(args.out || 'shots')
mkdirSync(OUT, { recursive: true })
const rig = await startRig({ ctrl: true })
let seq = 0
const push = async (state) => {
  const id = ++seq
  writeFileSync(rig.logFile + '.cmd', JSON.stringify({ id, js: `BrowserWindow.getAllWindows()[0].webContents.send('update:state', ${JSON.stringify(state)}); return true` }))
  await rig.sleep(700)
}
const texts = () => rig.eval(`[...document.querySelectorAll('[aria-label="Обновление программы"] button')].map((b) => b.textContent.trim())`)
let bad = 0
const check = (name, ok, d = '') => { console.log(ok ? 'OK  ' : 'FAIL', name, d); if (!ok) bad++ }
try {
  await rig.sleep(4500)
  await rig.viewport(1100, 760)
  const notes = 'Звук уведомлений\nПодсветка DNS'
  await push({ status: 'available', version: '9.9.9', notes })
  let b = await texts()
  check('доступно: «Позже» и «Обновить»', b.includes('Позже') && b.includes('Обновить'), b.join('|'))
  await push({ status: 'downloading', version: '9.9.9', notes, percent: 4 })
  b = await texts()
  check('загрузка: «Отменить загрузку» и «Скрыть»', b.includes('Отменить загрузку') && b.includes('Скрыть'), b.join('|'))
  await rig.shot(join(OUT, 'update-downloading.png'))
  await rig.eval(`[...document.querySelectorAll('[aria-label="Обновление программы"] button')].find((x) => x.textContent.includes('Скрыть')).click()`)
  await rig.sleep(400)
  check('«Скрыть» прячет окно', (await rig.eval(`!document.querySelector('[aria-label="Обновление программы"]')`)) === true)
  check('в шапке есть кнопка отмены загрузки', (await rig.eval(`!!document.querySelector('button[aria-label="Отменить загрузку"]')`)) === true)
  await push({ status: 'ready', version: '9.9.9', notes, percent: 100 })
  b = await texts()
  check('готово: окно вернулось с «Перезапустить и установить»', b.some((t) => t.includes('Перезапустить')), b.join('|'))
  await rig.eval(`[...document.querySelectorAll('[aria-label="Обновление программы"] button')].find((x) => x.textContent.trim() === 'Позже').click()`)
  await rig.sleep(400)
  check('«Позже» на готовой установке прячет окно', (await rig.eval(`!document.querySelector('[aria-label="Обновление программы"]')`)) === true)
  await push({ status: 'downloading', version: '9.9.9', notes, percent: 30, mandatory: true })
  b = await texts()
  check('обязательное: без отмены и без скрытия', !b.includes('Отменить загрузку') && !b.includes('Скрыть'), b.join('|'))
} finally {
  await rig.stop()
}
process.exit(bad ? 1 : 0)
