import { readFileSync, mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { startRig } from './rig.mjs'

const BASE = 'http://127.0.0.1:8787'
const vars = {}
for (const l of readFileSync('C:/proga/server/.dev.vars', 'utf8').split(/\r?\n/)) { const i = l.indexOf('='); if (i > 0) vars[l.slice(0, i)] = l.slice(i + 1) }
const ok = (n, c, x = '') => console.log((c ? 'OK  ' : 'FAIL') + ' ' + n + (c ? '' : '  ' + x))

// ключ для теста через админку локального сервера
const login = await fetch(BASE + '/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: vars.ADMIN_PASSWORD }) })
const cookie = (login.headers.get('set-cookie') || '').split(';')[0]
const created = await (await fetch(BASE + '/api/admin/licenses', { method: 'POST', headers: { 'content-type': 'application/json', cookie, 'x-requested-with': 'cc-admin' }, body: JSON.stringify({ count: 1, durationDays: 30, maxDevices: 1, note: 'rig-pro' }) })).json()
const KEY = created.keys[0]

const dir = mkdtempSync(join(tmpdir(), 'cc-pro-'))
const E = { CC_RIG_BLOCK: '0', CC_SERVER_URL: BASE }
const ask = (rig, js) => rig.eval(js)
const tryEnable = (rig, id) => rig.eval(`window.electronAPI.setTweaks([{ id: '${id}', enabled: true }]).then(r => r[0])`)

// 1. Free: PRO-твик отклонён как PRO, определений нет
let rig = await startRig({ dir, env: E })
try {
  await rig.sleep(7000)
  const ov = await rig.eval(`window.electronAPI.getTuningOverview(true).then(o => ({ elevated: o.elevated, pro: o.tweaks.filter(t => t.pro).map(t => [t.id, t.available, t.enabled]) }))`)
  ok('Free: 14 PRO-твиков видны в списке как доступные и не применённые', ov.pro.length === 14 && ov.pro.every(([, a, e]) => a === true && e === false || a === false), JSON.stringify(ov.pro))
  ok('стенд не под администратором (иначе тест применил бы настройки)', ov.elevated === false)
  const r = await tryEnable(rig, 'hags')
  ok('Free: включение PRO-твика -> needsPro', r.ok === false && r.needsPro === true, JSON.stringify(r))
  ok('Free: файла определений нет', !existsSync(join(dir, 'cc-pro-pack.bin')))
  // 2. Активация
  const act = await rig.eval(`window.electronAPI.activateLicenseKey('${KEY}')`)
  ok('активация ключа на локальном сервере', act.ok === true, JSON.stringify(act))
  await rig.sleep(4000)
  ok('определения сохранены сразу после активации', existsSync(join(dir, 'cc-pro-pack.bin')))
  ok('файл определений зашифрован (нет открытых путей реестра)', !readFileSync(join(dir, 'cc-pro-pack.bin')).toString('latin1').includes('GraphicsDrivers'))
  const sql = "SELECT COUNT(*) AS n, SUM(hwid2_hash IS NOT NULL) AS with2 FROM activations a JOIN licenses l ON l.id = a.license_id WHERE l.note = 'rig-pro'"
  const dbq = execFileSync('cmd.exe', ['/c', 'npx', 'wrangler', 'd1', 'execute', 'cult-cleaner', '--local', '--json', '--command', sql], { cwd: 'C:/proga/server', encoding: 'utf8' })
  const row = JSON.parse(dbq)[0].results[0]
  ok('на сервере сохранён второй идентификатор устройства (UUID BIOS)', row.n === 1 && row.with2 === 1, dbq.slice(0, 200))
  const st = await rig.eval(`window.electronAPI.getAdminState().then(s => ({ pro: s.isPro, grace: s.license.graceEndsAt }))`)
  ok('PRO активен', st.pro === true, JSON.stringify(st))
  const r2 = await tryEnable(rig, 'hags')
  ok('PRO с определениями: дошли до проверки прав (needsAdmin), а не отказ PRO/нет данных', r2.ok === false && r2.needsAdmin === true, JSON.stringify(r2))
} finally { await rig.stop() }

// 3. Перезапуск без сети: определения из зашифрованного кэша
rig = await startRig({ dir, env: { ...E, CC_SERVER_URL: 'http://127.0.0.1:9' } })
try {
  await rig.sleep(7000)
  const r3 = await tryEnable(rig, 'hags')
  ok('офлайн: определения берутся из кэша (needsAdmin)', r3.needsAdmin === true, JSON.stringify(r3))
} finally { await rig.stop() }

// 4. Кэша нет, сети нет: понятное сообщение, ничего не применяется
rmSync(join(dir, 'cc-pro-pack.bin'), { force: true })
rig = await startRig({ dir, env: { ...E, CC_SERVER_URL: 'http://127.0.0.1:9' } })
try {
  await rig.sleep(7000)
  const r4 = await tryEnable(rig, 'hags')
  ok('PRO без определений: «ещё не загружены»', r4.ok === false && /не загружены/.test(r4.error || ''), JSON.stringify(r4))
} finally { await rig.stop() }

// 5. Повреждённый кэш не ломает запуск, при связи скачивается заново
writeFileSync(join(dir, 'cc-pro-pack.bin'), Buffer.from('garbage'))
rig = await startRig({ dir, env: E })
try {
  await rig.sleep(9000)
  const r5 = await tryEnable(rig, 'hags')
  ok('битый кэш заменён свежим с сервера', r5.needsAdmin === true, JSON.stringify(r5))
} finally { await rig.stop() }

// 6. ИИ-запрос уходит с токеном и узнаётся как PRO
rig = await startRig({ dir, env: E })
try {
  await rig.sleep(6000)
  const u = await rig.eval(`window.electronAPI.getAiUsage()`)
  ok('ИИ: сервер видит PRO по токену', u && u.pro === true, JSON.stringify(u))
} finally { await rig.stop() }

// 7. Отвязка
rig = await startRig({ dir, env: E })
try {
  await rig.sleep(5000)
  const d = await rig.eval(`window.electronAPI.deactivateLicense()`)
  ok('отвязка устройства', d.ok === true, JSON.stringify(d))
  const u = await rig.eval(`window.electronAPI.getAiUsage()`)
  ok('после отвязки ИИ видит Free', u && u.pro === false, JSON.stringify(u))
} finally { await rig.stop() }
rmSync(dir, { recursive: true, force: true })
