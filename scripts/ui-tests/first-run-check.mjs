/**
 * Предупреждение первого запуска: появляется после заставки, закрыть можно только крестиком и только через 5 секунд,
 * после закрытия больше не возвращается. Запуск: node scripts/ui-tests/first-run-check.mjs --out=<папка>
 */
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startRig } from './lib/rig.mjs'

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')))
const OUT = resolve(args.out || 'shots')
mkdirSync(OUT, { recursive: true })
const rig = await startRig({ ctrl: false, firstRun: true })
let bad = 0
const check = (name, ok, d = '') => { console.log(ok ? 'OK  ' : 'FAIL', name, d); if (!ok) bad++ }
const state = () => rig.eval(`(() => { const x = document.querySelector('.first-run-x'); return { open: !!document.querySelector('.first-run-card'), disabled: x ? x.disabled : null, label: x ? x.getAttribute('aria-label') : null } })()`)
try {
  await rig.sleep(1800)
  await rig.viewport(1100, 760)
  await rig.sleep(300)
  let s = await state()
  check('после заставки показано предупреждение', s.open, JSON.stringify(s))
  check('крестик заблокирован, пока идёт таймер', s.disabled === true, s.label)
  await rig.shot(join(OUT, 'first-run-1.png'))
  await rig.eval(`document.querySelector('.first-run-x').click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
  await rig.sleep(300)
  check('до конца таймера окно не закрывается', (await state()).open)
  await rig.eval(`document.querySelector('.modal-overlay.first-run').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`)
  check('клик по фону окно не закрывает', (await state()).open)
  await rig.sleep(5200)
  s = await state()
  check('через 5 секунд крестик доступен', s.disabled === false, JSON.stringify(s))
  await rig.shot(join(OUT, 'first-run-2.png'))
  await rig.eval(`document.querySelector('.first-run-x').click()`)
  await rig.sleep(400)
  check('крестик закрывает окно', !(await state()).open)
  await rig.send('Page.reload')
  await rig.sleep(3500)
  check('после перезапуска предупреждение не возвращается', !(await state()).open)
} finally {
  await rig.stop()
}
process.exit(bad ? 1 : 0)
