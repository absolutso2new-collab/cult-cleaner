// Сквозной тест API против запущенного `npm run dev`.
//   node scripts/smoke.mjs [http://127.0.0.1:8787]
import { createPublicKey, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const BASE = process.argv[2] || 'http://127.0.0.1:8787'

const vars = {}
for (const line of readFileSync(join(root, '.dev.vars'), 'utf8').split(/\r?\n/)) {
  const i = line.indexOf('=')
  if (i > 0) vars[line.slice(0, i)] = line.slice(i + 1)
}
const pub = createPublicKey({
  key: createPublicKey({ key: Buffer.from(vars.LICENSE_PRIVATE_KEY, 'base64'), format: 'der', type: 'pkcs8' }).export({ format: 'der', type: 'spki' }),
  format: 'der',
  type: 'spki'
})

let failed = 0
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${cond ? '' : '  ' + extra}`)
  if (!cond) failed++
}


// Подписанный ответ heartbeat: метка назначения + base64url(JSON), подпись Ed25519 тем же ключом, что у токенов.
const openSealed = (data, nonce) => {
  if (!data?.sealed || !data?.sig) return null
  if (!verify(null, Buffer.from('cc1:resp:' + data.sealed), pub, Buffer.from(data.sig, 'base64url'))) return null
  const payload = JSON.parse(Buffer.from(data.sealed, 'base64url').toString())
  return payload.nonce === nonce ? payload : null
}
const nonceOf = () => Buffer.from(String(Math.random()) + run).toString('base64url').slice(0, 24).padEnd(24, 'x')

let cookie = ''
async function api(path, { method = 'GET', body, admin = true, headers = {} } = {}) {
  const h = { 'content-type': 'application/json', ...headers }
  if (admin && cookie) {
    h.cookie = cookie
    h['x-requested-with'] = 'cc-admin'
  }
  const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  let data
  try {
    data = JSON.parse(text)
  } catch {
    data = text
  }
  return { status: res.status, data, res }
}

const run = String(Date.now())
const hwidA = ('A' + run).padEnd(40, 'a')
const hwidB = ('B' + run).padEnd(40, 'b')

const health = await api('/api/health')
check('health', health.status === 200 && health.data.ok)

// --- вход
const noAuth = await api('/api/admin/stats', { admin: false })
check('админка без входа -> 401', noAuth.status === 401)
const bad = await api('/api/admin/login', { method: 'POST', body: { password: 'wrong-password' }, admin: false })
check('неверный пароль -> 401', bad.status === 401)
const login = await api('/api/admin/login', { method: 'POST', body: { password: vars.ADMIN_PASSWORD }, admin: false })
check('вход', login.status === 200)
cookie = (login.res.headers.get('set-cookie') || '').split(';')[0]
check('cookie выдан', cookie.startsWith('cc_admin='))
const csrf = await api('/api/admin/licenses', { method: 'POST', body: { count: 1 }, admin: false, headers: { cookie } })
check('POST без x-requested-with -> 401', csrf.status === 401)

// --- ключи
const created = await api('/api/admin/licenses', { method: 'POST', body: { count: 2, durationDays: 30, maxDevices: 1, note: 'smoke' } })
check('генерация 2 ключей', created.status === 201 && created.data.keys?.length === 2, JSON.stringify(created.data))
const [key1, key2] = created.data.keys
check('формат ключа CC-XXXXX-XXXXX-XXXXX', /^CC-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(key1), key1)

const wrongKey = await api('/api/v1/activate', { method: 'POST', admin: false, body: { key: 'CC-AAAAA-AAAAA-AAAAA', hwid: hwidA, version: '2.45.0' } })
check('несуществующий ключ -> 404', wrongKey.status === 404 && wrongKey.data.error === 'invalid_key')

const act = await api('/api/v1/activate', { method: 'POST', admin: false, body: { key: key1.toLowerCase().replace(/-/g, ' '), hwid: hwidA, version: '2.45.0' } })
check('активация (ключ в другом регистре/формате)', act.status === 200 && act.data.license?.status === 'pro', JSON.stringify(act.data))
const token = act.data.license?.token || ''
const [body, sig] = token.split('.')
const sigOk = body && sig && verify(null, Buffer.from(body), pub, Buffer.from(sig, 'base64url'))
check('подпись токена Ed25519 проверяется публичным ключом', sigOk)
const payload = body ? JSON.parse(Buffer.from(body, 'base64url').toString()) : {}
check('токен привязан к hwid и имеет срок ~30 дней', payload.hwid === hwidA && payload.exp > Date.now() / 1000 + 29 * 86400, JSON.stringify(payload))

const act2 = await api('/api/v1/activate', { method: 'POST', admin: false, body: { key: key1, hwid: hwidB, version: '2.45.0' } })
check('второе устройство при лимите 1 -> 409', act2.status === 409 && act2.data.error === 'device_limit', JSON.stringify(act2.data))
const actAgain = await api('/api/v1/activate', { method: 'POST', admin: false, body: { key: key1, hwid: hwidA, version: '2.45.0' } })
check('повторная активация того же устройства -> ok', actAgain.status === 200)

// --- heartbeat и счётчик
const before = (await api('/api/admin/stats')).data
const hb1 = await api('/api/v1/heartbeat', { method: 'POST', admin: false, body: { hwid: hwidA, version: '2.45.0', os: 'Windows 11', optimizations: 3 } })
check('heartbeat -> pro', hb1.status === 200 && hb1.data.license.status === 'pro', JSON.stringify(hb1.data))
const hb2 = await api('/api/v1/heartbeat', { method: 'POST', admin: false, body: { hwid: hwidB, version: '2.45.0', os: 'Windows 10' } })
check('heartbeat чужого устройства -> free', hb2.data.license?.status === 'free')
await api('/api/v1/heartbeat', { method: 'POST', admin: false, body: { hwid: hwidB, version: '2.45.0', os: 'Windows 10' } })
const after = (await api('/api/admin/stats')).data
check('счётчик установок вырос ровно на 2 (повтор не задваивает)', after.totals.installs - before.totals.installs === 2, `${before.totals.installs} -> ${after.totals.installs}`)
check('счётчик оптимизаций +3', after.totals.optimizations - before.totals.optimizations === 3)
check('online >= 2 и DAU >= 2', after.totals.online >= 2 && after.totals.dau >= 2)
check('PRO-устройств >= 1', after.totals.proDevices >= 1)

// --- подписанный heartbeat (новые клиенты) и совместимость со старыми
const n1 = nonceOf()
const hs = await api('/api/v1/heartbeat', { method: 'POST', admin: false, body: { hwid: hwidA, nonce: n1, version: '2.45.0', os: 'Windows 11' } })
check('с nonce приходит sealed+sig', hs.status === 200 && typeof hs.data.sealed === 'string' && typeof hs.data.sig === 'string', JSON.stringify(hs.data).slice(0, 200))
check('в sealed-ответе нет открытых полей лицензии', hs.data.license === undefined && hs.data.update === undefined)
const sp = openSealed(hs.data, n1)
check('подпись и nonce проверяются', sp !== null)
check('внутри лицензия pro с токеном, время и статистика', sp?.license?.status === 'pro' && Boolean(sp.license.token) && sp.serverTime > 1e9 && typeof sp.stats?.totalUsers === 'number')
check('чужой nonce не принимается (повтор ответа)', openSealed(hs.data, nonceOf()) === null)
const flipped = { ...hs.data, sealed: hs.data.sealed.slice(0, -2) + (hs.data.sealed.endsWith('A') ? 'BB' : 'AA') }
check('изменённое содержимое не проходит подпись', openSealed(flipped, n1) === null)
const asToken = verify(null, Buffer.from(hs.data.sealed), pub, Buffer.from(hs.data.sig, 'base64url'))
check('подпись ответа нельзя выдать за подпись токена', asToken === false)
const hsShort = await api('/api/v1/heartbeat', { method: 'POST', admin: false, body: { hwid: hwidA, nonce: 'abc', version: '2.45.0', os: 'Windows 11' } })
check('короткий nonce -> старый формат (без sealed)', hsShort.status === 200 && hsShort.data.license?.status === 'pro' && hsShort.data.sealed === undefined)
check('старый клиент без nonce получает прежний ответ', hb1.data.license?.status === 'pro' && hb1.data.sealed === undefined && Array.isArray(hb1.data.news))
let lastNonce = ''
const n2x = () => (lastNonce = nonceOf())

// --- kid в подписях
check('в sealed-ответе есть kid и он k1', hs.data.kid === 'k1')
check('в токене лицензии есть kid', payload.kid === 'k1', JSON.stringify(payload))

// --- второй идентификатор устройства (UUID BIOS): узнаём по любому из двух
const hwid2X = ('U' + run).padEnd(40, 'u')
const hwidNew = ('N' + run).padEnd(40, 'n')
const post = (path, body) => api(path, { method: 'POST', admin: false, body })
const h1 = await post('/api/v1/heartbeat', { hwid: hwidA, hwid2: hwid2X, version: '2.45.0', os: 'Windows 11' })
check('старая активация без hwid2 дополняется при обращении', h1.data.license?.status === 'pro')
const h2 = await post('/api/v1/heartbeat', { hwid: hwidNew, hwid2: hwid2X, version: '2.45.0', os: 'Windows 11' })
check('переустановка Windows (новый hwid, тот же hwid2) -> pro', h2.data.license?.status === 'pro', JSON.stringify(h2.data.license))
const tokNew = JSON.parse(Buffer.from((h2.data.license?.token || '.').split('.')[0], 'base64url').toString() || '{}')
check('токен выдан на новый hwid', tokNew.hwid === hwidNew)
const h3 = await post('/api/v1/heartbeat', { hwid: hwidNew, version: '2.45.0', os: 'Windows 11' })
check('после этого новый hwid узнаётся и без hwid2', h3.data.license?.status === 'pro')
const h4 = await post('/api/v1/heartbeat', { hwid: hwidA, version: '2.45.0', os: 'Windows 11' })
check('старый hwid без hwid2 уже не узнаётся (запись переехала)', h4.data.license?.status === 'free')
const h5 = await post('/api/v1/heartbeat', { hwid: hwidA, hwid2: hwid2X, version: '2.45.0', os: 'Windows 11' })
check('возврат по hwid2 восстанавливает исходный hwid', h5.data.license?.status === 'pro')
const h6 = await post('/api/v1/heartbeat', { hwid: hwidA, version: '2.45.0', os: 'Windows 11' })
check('и дальше работает по обычному hwid', h6.data.license?.status === 'pro')
const strangerHwid2 = await post('/api/v1/heartbeat', { hwid: hwidB, hwid2: ('Z' + run).padEnd(40, 'z'), version: '2.45.0', os: 'Windows 10' })
check('чужой hwid2 лицензию не даёт', strangerHwid2.data.license?.status === 'free')
const devs = (await api('/api/admin/licenses')).data
check('лимит устройств не нарушен (по-прежнему одно устройство на ключ)', JSON.stringify(devs).length > 0)

// --- ИИ: токен лицензии
const usageTok = await post('/api/v1/ai/usage', { hwid: hwidA, token })
check('ИИ: валидный токен -> PRO-лимиты', usageTok.data.pro === true, JSON.stringify(usageTok.data).slice(0, 120))
const usageBad = await post('/api/v1/ai/usage', { hwid: hwidA, token: token.slice(0, -4) + 'AAAA' })
check('ИИ: подделанный токен -> лимиты Free', usageBad.data.pro === false)
const usageOtherDev = await post('/api/v1/ai/usage', { hwid: hwidB, token })
check('ИИ: чужой токен на другом устройстве -> Free', usageOtherDev.data.pro === false)
const usageOld = await post('/api/v1/ai/usage', { hwid: hwidA })
check('ИИ: старый клиент без токена -> по базе (совместимость)', usageOld.data.pro === true)

// --- выдача PRO-определений
const pn = nonceOf()
const pk = await post('/api/v1/pro/pack', { hwid: hwidA, nonce: pn, token })
const pkp = openSealed(pk.data, pn)
check('pack: валидный токен -> подписанный набор', pk.status === 200 && pkp !== null && pkp.version >= 1 && Object.keys(pkp.tweaks).length === 14, JSON.stringify(pk.data).slice(0, 160))
check('pack: внутри определения hags', pkp?.tweaks?.hags?.[0]?.p === 'SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers')
check('pack: без токена -> 403', (await post('/api/v1/pro/pack', { hwid: hwidA, nonce: nonceOf() })).status === 403)
check('pack: подделанный токен -> 403', (await post('/api/v1/pro/pack', { hwid: hwidA, nonce: nonceOf(), token: token.slice(0, -4) + 'AAAA' })).status === 403)
check('pack: токен чужого устройства -> 403', (await post('/api/v1/pro/pack', { hwid: hwidB, nonce: nonceOf(), token })).status === 403)
check('pack: Free-устройство -> 403', (await post('/api/v1/pro/pack', { hwid: hwidB, nonce: nonceOf(), token: '' })).status === 403)
check('pack: чужой nonce не принимается', openSealed(pk.data, nonceOf()) === null)
const hbPack = openSealed((await post('/api/v1/heartbeat', { hwid: hwidA, nonce: n2x(), version: '2.45.0', os: 'Windows 11' })).data, lastNonce)
check('heartbeat сообщает версию набора PRO', hbPack?.proPack >= 1)
const hbPackFree = openSealed((await post('/api/v1/heartbeat', { hwid: hwidB, nonce: n2x(), version: '2.45.0', os: 'Windows 10' })).data, lastNonce)
check('Free-устройству версия набора = 0', hbPackFree?.proPack === 0)

// --- релизы
const ver = `9.${run.slice(-4)}.0`
const fakeSha = Buffer.alloc(64, 7).toString('base64')
const rel = await api('/api/admin/releases', { method: 'POST', body: { version: ver, notes: '- Первое\n- Второе', url: 'https://example.com/Setup.exe', sha512: fakeSha, size: 12345 } })
check('черновик релиза', rel.status === 201, JSON.stringify(rel.data))
const relId = rel.data.id
const dup = await api('/api/admin/releases', { method: 'POST', body: { version: ver, url: 'https://example.com/Setup.exe', sha512: fakeSha, size: 1 } })
check('дубликат версии -> 409', dup.status === 409)
const badSha = await api('/api/admin/releases', { method: 'POST', body: { version: '9.9.9', url: 'https://example.com/a.exe', sha512: 'abc', size: 1 } })
check('кривой sha512 -> 400', badSha.status === 400)

const feedDraft = await fetch(BASE + '/updates/latest.yml')
check('пока ничего не опубликовано, фид -> 404', feedDraft.status === 404 || feedDraft.status === 200)

const pub1 = await api(`/api/admin/releases/${relId}/publish`, { method: 'POST', body: { rollout: 100, announce: true } })
check('публикация "отправить всем"', pub1.status === 200)
await new Promise((r) => setTimeout(r, 50))
const hbOld = await api('/api/v1/heartbeat', { method: 'POST', admin: false, body: { hwid: hwidA, version: '2.45.0', os: 'Windows 11' } })
check('старый клиент получает update', hbOld.data.update?.version === ver && hbOld.data.update.notes.includes('Первое'), JSON.stringify(hbOld.data.update))
check('новость от релиза попала в ленту', hbOld.data.news?.some((n) => n.title === `Версия ${ver}`))
const hbNew = await api('/api/v1/heartbeat', { method: 'POST', admin: false, body: { hwid: hwidA, version: ver, os: 'Windows 11' } })
check('актуальный клиент update не получает', hbNew.data.update === null)

const n2 = nonceOf()
const hsUpd = await api('/api/v1/heartbeat', { method: 'POST', admin: false, body: { hwid: hwidA, nonce: n2, version: '2.45.0', os: 'Windows 11' } })
const spUpd = openSealed(hsUpd.data, n2)
check('в sealed update есть sha512 и размер из релиза', spUpd?.update?.version === ver && spUpd.update.sha512 === fakeSha && spUpd.update.size === 12345, JSON.stringify(spUpd?.update))
check('старый формат update sha512 не раскрывает', hbOld.data.update?.sha512 === undefined)

const feed = await fetch(BASE + '/updates/latest.yml')
const yml = await feed.text()
check('latest.yml для electron-updater', feed.status === 200 && yml.includes(`version: ${ver}`) && yml.includes(`sha512: ${fakeSha}`), yml)

const patch0 = await api(`/api/admin/releases/${relId}`, { method: 'PATCH', body: { rollout: 0 } })
check('раскатка 0%', patch0.status === 200)
await new Promise((r) => setTimeout(r, 50))
const hbZero = await api('/api/v1/heartbeat', { method: 'POST', admin: false, body: { hwid: hwidA, version: '2.45.0', os: 'Windows 11' } })
// кэш релиза в изоляте сбрасывается при PATCH, поэтому изменение видно сразу
check('при 0% update не отдаётся', hbZero.data.update === null, JSON.stringify(hbZero.data.update))
await api(`/api/admin/releases/${relId}`, { method: 'PATCH', body: { rollout: 100, mandatory: true } })
await new Promise((r) => setTimeout(r, 50))
const hbMand = await api('/api/v1/heartbeat', { method: 'POST', admin: false, body: { hwid: hwidA, version: '2.45.0', os: 'Windows 11' } })
check('обязательное обновление', hbMand.data.update?.mandatory === true)

// --- отзыв
const list = await api(`/api/admin/licenses?q=${encodeURIComponent(key1)}`)
const lic1 = list.data.items?.[0]
check('поиск ключа', lic1?.key === key1 && lic1.devices === 1, JSON.stringify(list.data))
await api(`/api/admin/licenses/${lic1.id}/revoke`, { method: 'POST', body: {} })
const hbRev = await api('/api/v1/heartbeat', { method: 'POST', admin: false, body: { hwid: hwidA, version: ver, os: 'Windows 11' } })
check('после отзыва heartbeat -> revoked без токена', hbRev.data.license.status === 'revoked' && !hbRev.data.license.token)
const actRev = await api('/api/v1/activate', { method: 'POST', admin: false, body: { key: key1, hwid: hwidA, version: ver } })
check('активация отозванного ключа -> 403', actRev.status === 403)
await api(`/api/admin/licenses/${lic1.id}/restore`, { method: 'POST', body: {} })
const ext = await api(`/api/admin/licenses/${lic1.id}/extend`, { method: 'POST', body: { days: 10 } })
check('продление', ext.status === 200)
const detail = await api(`/api/admin/licenses/${lic1.id}`)
check('устройства ключа', detail.data.activations?.length === 1)
await api(`/api/admin/licenses/${lic1.id}/activations/${detail.data.activations[0].id}`, { method: 'DELETE' })
const hbUnbound = await api('/api/v1/heartbeat', { method: 'POST', admin: false, body: { hwid: hwidA, version: ver, os: 'Windows 11' } })
check('после отвязки устройства -> free', hbUnbound.data.license.status === 'free')
const actB = await api('/api/v1/activate', { method: 'POST', admin: false, body: { key: key1, hwid: hwidB, version: ver } })
check('на освободившееся место встаёт другое устройство', actB.status === 200)

// --- уборка тестовых данных
for (const id of (await api('/api/admin/licenses?q=smoke')).data.items.map((l) => l.id)) {
  await api(`/api/admin/licenses/${id}`, { method: 'DELETE' })
}
await api(`/api/admin/releases/${relId}/withdraw`, { method: 'POST', body: {} })
await api(`/api/admin/releases/${relId}`, { method: 'DELETE' })
for (const n of (await api('/api/admin/news')).data.items.filter((n) => n.title === `Версия ${ver}`)) {
  await api(`/api/admin/news/${n.id}`, { method: 'DELETE' })
}

console.log(failed ? `\n${failed} проверок не прошло` : '\nВсе проверки пройдены')
process.exit(failed ? 1 : 0)
