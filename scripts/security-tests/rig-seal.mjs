import http from 'node:http'
import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync, mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRig } from './rig.mjs'

const vars = {}
for (const l of readFileSync('C:/proga/server/.dev.vars', 'utf8').split(/\r?\n/)) { const i = l.indexOf('='); if (i > 0) vars[l.slice(0, i)] = l.slice(i + 1) }
const priv = createPrivateKey({ key: Buffer.from(vars.LICENSE_PRIVATE_KEY, 'base64'), format: 'der', type: 'pkcs8' })
const b64u = (b) => Buffer.from(b).toString('base64url')
const ok = (n, c, x = '') => console.log((c ? 'OK  ' : 'FAIL') + ' ' + n + (c ? '' : '  ' + x))

let mode = 'valid'
let lastSealed = null
const now = () => Math.floor(Date.now() / 1000)
const server = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => (raw += c))
  req.on('end', () => {
    res.setHeader('content-type', 'application/json')
    if (req.url !== '/api/v1/heartbeat') return res.end(JSON.stringify({ ok: true }))
    const body = JSON.parse(raw || '{}')
    const token = (() => {
      const p = b64u(JSON.stringify({ v: 1, kid: 'k1', lid: 'L1', hwid: body.hwid, plan: 'pro', exp: 0, iat: now(), grace: now() + 3 * 3600 }))
      return p + '.' + b64u(sign(null, Buffer.from(p), priv))
    })()
    const reply = (nonce) => ({ nonce, serverTime: now(), nextCheckSec: 1800, license: { status: 'pro', plan: 'pro', expiresAt: null, token }, update: null, news: [{ title: 'Тест', lines: ['строка'], createdAt: now() }], stats: { totalUsers: 777, totalOptimizations: 5 } })
    const seal = (payload) => { const s = b64u(JSON.stringify(payload)); return { sealed: s, sig: b64u(sign(null, Buffer.from('cc1:resp:' + s), priv)), kid: 'k1' } }
    if (mode === 'legacy') { const r = reply(undefined); delete r.nonce; return res.end(JSON.stringify({ ok: true, ...r })) }
    if (mode === 'replay' && lastSealed) return res.end(JSON.stringify({ ok: true, ...lastSealed }))
    let out = seal(reply(body.nonce))
    if (mode === 'tampered') out = { sealed: out.sealed.slice(0, -2) + 'AA', sig: out.sig }
    if (mode === 'badkid') out = { ...out, kid: 'k9' }
    if (mode === 'wrongkey') { const s = b64u(JSON.stringify(reply(body.nonce))); out = { sealed: s, sig: b64u(Buffer.alloc(64, 1)) } }
    if (mode === 'valid') lastSealed = out
    res.end(JSON.stringify({ ok: true, ...out }))
  })
})
await new Promise((r) => server.listen(8799, '127.0.0.1', r))
const E = { CC_SERVER_URL: 'http://127.0.0.1:8799' }

async function run(m, dir) {
  mode = m
  const rig = await startRig({ dir, env: E, port: 9444 })
  try {
    await rig.sleep(8000)
    const s = await rig.eval(`window.electronAPI.getAdminState().then(s => ({ online: s.serverOnline, users: s.totalUsers, pro: s.isPro, grace: s.license.graceEndsAt, news: s.news.length }))`)
    const toast = await rig.eval(`[...document.querySelectorAll('.notice')].map(n => n.textContent).join('|')`)
    return { s, toast }
  } finally { await rig.stop() }
}

const dir = mkdtempSync(join(tmpdir(), 'cc-seal-'))
const legacyFloor = now() - 5000
writeFileSync(join(dir, 'cc-state.json'), JSON.stringify({ clockFloor: legacyFloor }))
let r = await run('legacy', dir)
ok('ответ без подписи отклонён (сервер «офлайн», данные не приняты)', r.s.online === false && r.s.users !== 777 && !r.s.pro, JSON.stringify(r.s))
r = await run('tampered', dir)
ok('изменённый sealed отклонён', r.s.online === false && r.s.users !== 777, JSON.stringify(r.s))
r = await run('wrongkey', dir)
ok('подпись чужим ключом отклонена', r.s.online === false && r.s.users !== 777, JSON.stringify(r.s))
r = await run('badkid', dir)
ok('неизвестный kid отклонён', r.s.online === false && r.s.users !== 777, JSON.stringify(r.s))
r = await run('valid', dir)
ok('корректный ответ принят: онлайн, PRO, статистика, новость', r.s.online === true && r.s.users === 777 && r.s.pro === true && r.s.news === 1, JSON.stringify(r.s))
ok('предупреждение за сутки до конца офлайн-срока', /PRO работает без интернета ещё [23] ч/.test(r.toast), r.toast)
ok('граница времени ушла в зашифрованный cc-clock.bin', existsSync(join(dir, 'cc-clock.bin')))
const st = JSON.parse(readFileSync(join(dir, 'cc-state.json'), 'utf8'))
ok('старое открытое clockFloor стёрто', st.clockFloor === 0, String(st.clockFloor))
ok('в cc-clock.bin нет открытого числа', !readFileSync(join(dir, 'cc-clock.bin')).toString('latin1').includes(String(now()).slice(0, 8)))
r = await run('replay', dir)
ok('повтор старого подписанного ответа отклонён (nonce)', r.s.online === false, JSON.stringify(r.s))
writeFileSync(join(dir, 'cc-clock.bin'), Buffer.from('garbage'))
r = await run('valid', dir)
ok('битый cc-clock.bin не ломает запуск, PRO восстановлен', r.s.online === true && r.s.pro === true, JSON.stringify(r.s))
server.close()
rmSync(dir, { recursive: true, force: true })
