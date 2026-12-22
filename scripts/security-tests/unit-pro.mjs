import { build } from 'file:///C:/proga/node_modules/esbuild/lib/main.js'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
await build({
  entryPoints: [join(here, 'unit-pro-entry.ts')], outfile: join(here, 'unit-pro-bundle.mjs'), bundle: true, platform: 'node', format: 'esm', logLevel: 'error',
  alias: { '@shared': 'C:/proga/src/shared', electron: join(here, 'unit-stubs.mjs') },
  plugins: [{ name: 'stubs', setup(b) {
    // подменяем только то, что подключает сам pro-gate: проверка токена и состояние берутся из управляемых заглушек
    for (const [re, f] of [[/^\.\/device-id$/, 'stub-device.mjs'], [/^\.\/local-store$/, 'stub-store.mjs'], [/^\.\/license$/, 'stub-license.mjs']]) {
      b.onResolve({ filter: re }, (a) => (a.importer.includes('pro-gate') ? { path: join(here, f) } : undefined))
    }
  } }]
})
const m = await import(pathToFileURL(join(here, 'unit-pro-bundle.mjs')).href)
let failed = 0
const check = (n, c, e = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${c ? '' : '  ' + e}`); if (!c) failed++ }
const BS = '\\'

// ---------- validatePack ----------
const known = new Set(Object.keys(m.PRO_PACK))
const good = m.validatePack({ version: 1, tweaks: m.PRO_PACK }, known)
check('настоящий набор сервера проходит проверку целиком', good !== null && Object.keys(good.tweaks).length === 14, JSON.stringify(good)?.slice(0, 100))
const reg = (p, extra = {}) => ({ k: 'reg', h: 'HKLM', p, n: 'X', t: 'DWord', on: 1, off: 0, ...extra })
const one = (op) => m.validatePack({ version: 1, tweaks: { hags: [op] } }, known)
const P = (...parts) => parts.join(BS)
check('нормальная операция принимается', one(reg(P('SYSTEM', 'CurrentControlSet', 'Control', 'GraphicsDrivers'))) !== null)
for (const [name, op] of [
  ['автозапуск Run', reg(P('Software', 'Microsoft', 'Windows', 'CurrentVersion', 'Run'))],
  ['RunOnce', reg(P('Software', 'Microsoft', 'Windows', 'CurrentVersion', 'RunOnce'))],
  ['Image File Execution Options', reg(P('SOFTWARE', 'Microsoft', 'Windows NT', 'CurrentVersion', 'Image File Execution Options', 'a.exe'))],
  ['Winlogon', reg(P('SOFTWARE', 'Microsoft', 'Windows NT', 'CurrentVersion', 'Winlogon'))],
  ['ImagePath службы', reg(P('SYSTEM', 'CurrentControlSet', 'Services', 'Foo', 'ImagePath'))],
  ['Windows Defender', reg(P('SOFTWARE', 'Microsoft', 'Windows Defender', 'Exclusions'))],
  ['чужой куст HKCR', reg('Foo', { h: 'HKCR' })],
  ['путь с точкой с запятой', reg('Foo;Bar')],
  ['значение больше 32 бит', reg('Foo', { on: 2 ** 33 })],
  ['дробное значение', reg('Foo', { on: 1.5 })],
  ['слишком длинная строка', reg('Foo', { t: 'String', on: 'x'.repeat(300) })],
  ['тип значения Binary', reg('Foo', { t: 'Binary' })],
  ['служба с пробелом', { k: 'svc', names: ['bad name'] }],
  ['служба с кавычкой', { k: 'svc', names: ["a'b"] }],
  ['пустой список служб', { k: 'svc', names: [] }],
  ['задача без ведущего обратного слэша', { k: 'task', paths: [P('Microsoft', 'Windows', 'X')] }],
  ['операция exec', { k: 'exec', file: 'cmd.exe', args: ['/c', 'calc'] }],
  ['не объект', 'reg']
]) check(`отклоняется: ${name}`, one(op) === null)
check('принимается: задача планировщика с ведущим слэшем', one({ k: 'task', paths: [BS + P('Microsoft', 'Windows', 'X')] }) !== null)
check('отклоняется: версия 0', m.validatePack({ version: 0, tweaks: {} }, known) === null)
check('отклоняется: пустой список операций', m.validatePack({ version: 1, tweaks: { hags: [] } }, known) === null)
check('отклоняется: больше 40 операций', m.validatePack({ version: 1, tweaks: { hags: Array(41).fill(reg('Foo')) } }, known) === null)
const withUnknown = m.validatePack({ version: 2, tweaks: { hags: [reg('Foo')], 'free-tweak': [reg('Bar')] } }, known)
check('операции для неизвестного (не PRO) твика отбрасываются', withUnknown && Object.keys(withUnknown.tweaks).join() === 'hags')

// ---------- gate ----------
const realNow = Date.now
globalThis.__lic = { key: 'K', token: 't' }
globalThis.__now = 1000
globalThis.__payload = { exp: 0, grace: 5000, iat: 900 }
check('gate: флаг Free -> free', (await m.gate('f', false)) === 'free')
check('gate: флаг PRO и токен действителен -> ok', (await m.gate('f', true)) === 'ok')
globalThis.__now = 6000
check('gate: токен за пределом офлайн-срока -> молчаливый отказ', (await m.gate('f', true)) === 'silent')
check('gate: после первого расхождения PRO ещё не выключен', m.isSuspended() === false)
globalThis.__payload = null
check('gate: токена нет, флаг подменён -> молчаливый отказ', (await m.gate('g', true)) === 'silent')
check('gate: после второго расхождения реакция ещё отложена', m.isSuspended() === false)
const t = realNow()
Date.now = () => t + 9 * 60_000
check('gate: через 9 минут PRO ещё не выключен (минимум 10)', m.isSuspended() === false)
Date.now = () => t + 41 * 60_000
check('gate: через 41 минуту PRO выключен целиком', m.isSuspended() === true)
globalThis.__now = 1000
globalThis.__payload = { exp: 0, grace: 5000, iat: 900 }
check('gate: в выключенном запуске даже верный токен не открывает PRO', (await m.gate('h', true)) === 'silent')
Date.now = realNow
console.log(failed ? `\n${failed} проверок не прошло` : '\nPRO-набор и gate: все проверки пройдены')
process.exit(failed ? 1 : 0)
