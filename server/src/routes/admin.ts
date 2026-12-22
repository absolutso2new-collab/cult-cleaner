import { assertNotBlocked, recordFailure } from '../attempts'
import { checkPassword, createSession, hashIp, SESSION_MAX_AGE, verifySession } from '../crypto'
import type { Env, LicenseRow, NewsRow, ReleaseRow } from '../types'
import { HttpError } from '../types'
import {
  cmpVersion,
  dayOf,
  dropCache,
  generateLicenseKey,
  int,
  json,
  nowSec,
  readJson,
  safeEqual,
  str,
  VERSION_RE
} from '../util'
import { safeLines } from './client'

const COOKIE = 'cc_admin'

function readCookie(header: string | null, name: string): string {
  if (!header) return ''
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return v.join('=')
  }
  return ''
}

async function authorize(request: Request, env: Env): Promise<boolean> {
  const bearer = request.headers.get('authorization')
  if (bearer?.startsWith('Bearer ') && env.ADMIN_API_TOKEN) {
    return safeEqual(bearer.slice(7).trim(), env.ADMIN_API_TOKEN)
  }
  const token = readCookie(request.headers.get('cookie'), COOKIE)
  if (!token || !(await verifySession(env, token))) return false
  // Защита от CSRF: изменяющие запросы с cookie должны нести наш заголовок.
  if (request.method !== 'GET' && request.headers.get('x-requested-with') !== 'cc-admin') return false
  return true
}

export async function handleAdmin(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.replace(/^\/api\/admin\//, '').replace(/\/+$/, '')
  const seg = path.split('/')
  const method = request.method

  if (path === 'login' && method === 'POST') return login(request, env, url)
  if (path === 'logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'set-cookie': cookie('', 0, url) })
  }

  if (!(await authorize(request, env))) throw new HttpError(401, 'unauthorized', 'Нужно войти в админку.')

  if (path === 'me' && method === 'GET') return json({ ok: true })
  if (path === 'stats' && method === 'GET') return stats(env)
  if (path === 'installs' && method === 'GET') return listInstalls(env, url)

  if (seg[0] === 'licenses') return licenses(request, env, url, seg, method)
  if (seg[0] === 'releases') return releases(request, env, url, seg, method)
  if (seg[0] === 'news') return news(request, env, seg, method)

  throw new HttpError(404, 'not_found', 'Неизвестный метод.')
}

function cookie(value: string, maxAge: number, url: URL): string {
  const secure = url.protocol === 'https:' ? '; Secure' : ''
  return `${COOKIE}=${value}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`
}

async function login(request: Request, env: Env, url: URL): Promise<Response> {
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 8) {
    throw new HttpError(500, 'not_configured', 'ADMIN_PASSWORD не задан или короче 8 символов.')
  }
  const ipHash = await hashIp(env, request)
  await assertNotBlocked(env, 'login', ipHash, 8, 900)
  const body = await readJson(request)
  if (!(await checkPassword(env, str(body.password, 200)))) {
    await recordFailure(env, 'login', ipHash)
    throw new HttpError(401, 'bad_password', 'Неверный пароль.')
  }
  const token = await createSession(env)
  return json({ ok: true }, 200, { 'set-cookie': cookie(token, SESSION_MAX_AGE, url) })
}

/* --------------------------------- статистика -------------------------------- */

async function stats(env: Env): Promise<Response> {
  const now = nowSec()
  const today = dayOf(now)
  const since30 = dayOf(now - 29 * 86400)
  const db = env.DB

  const [counters, online, dau, mau, pro, lic, activity, fresh, versions, countries] = await Promise.all([
    db.prepare('SELECT name, value FROM counters').all<{ name: string; value: number }>(),
    db.prepare('SELECT COUNT(*) AS n FROM installs WHERE last_seen > ?').bind(now - 40 * 60).first<{ n: number }>(),
    db.prepare('SELECT COUNT(*) AS n FROM activity WHERE day = ?').bind(today).first<{ n: number }>(),
    db.prepare('SELECT COUNT(*) AS n FROM installs WHERE last_seen > ?').bind(now - 30 * 86400).first<{ n: number }>(),
    db
      .prepare(
        `SELECT COUNT(DISTINCT a.hwid_hash) AS n FROM activations a JOIN licenses l ON l.id = a.license_id
         WHERE l.status = 'active' AND (l.expires_at IS NULL OR l.expires_at > ?)`
      )
      .bind(now)
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS total,
           SUM(status = 'active' AND activated_at IS NULL) AS unused,
           SUM(status = 'active' AND activated_at IS NOT NULL AND (expires_at IS NULL OR expires_at > ?)) AS active,
           SUM(status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?) AS expired,
           SUM(status = 'revoked') AS revoked
         FROM licenses`
      )
      .bind(now, now)
      .first<Record<string, number | null>>(),
    db.prepare('SELECT day, COUNT(*) AS n FROM activity WHERE day >= ? GROUP BY day').bind(since30).all<{ day: string; n: number }>(),
    db.prepare('SELECT first_day AS day, COUNT(*) AS n FROM installs WHERE first_day >= ? GROUP BY first_day').bind(since30).all<{ day: string; n: number }>(),
    db.prepare("SELECT app_version AS label, COUNT(*) AS n FROM installs GROUP BY app_version ORDER BY n DESC LIMIT 12").all<{ label: string; n: number }>(),
    db.prepare("SELECT country AS label, COUNT(*) AS n FROM installs WHERE country != '' GROUP BY country ORDER BY n DESC LIMIT 10").all<{ label: string; n: number }>()
  ])

  const c = Object.fromEntries(counters.results.map((r) => [r.name, r.value]))
  const activeBy = new Map(activity.results.map((r) => [r.day, r.n]))
  const newBy = new Map(fresh.results.map((r) => [r.day, r.n]))
  const daily = Array.from({ length: 30 }, (_, i) => {
    const day = dayOf(now - (29 - i) * 86400)
    return { day, active: activeBy.get(day) ?? 0, fresh: newBy.get(day) ?? 0 }
  })

  return json({
    ok: true,
    totals: {
      installs: c.installs ?? 0,
      optimizations: c.optimizations ?? 0,
      online: online?.n ?? 0,
      dau: dau?.n ?? 0,
      mau: mau?.n ?? 0,
      proDevices: pro?.n ?? 0
    },
    licenses: {
      total: lic?.total ?? 0,
      unused: lic?.unused ?? 0,
      active: lic?.active ?? 0,
      expired: lic?.expired ?? 0,
      revoked: lic?.revoked ?? 0
    },
    daily,
    versions: versions.results,
    countries: countries.results
  })
}

async function listInstalls(env: Env, url: URL): Promise<Response> {
  const limit = int(url.searchParams.get('limit'), 1, 200, 50)
  const offset = int(url.searchParams.get('offset'), 0, 1_000_000, 0)
  const now = nowSec()
  const { results } = await env.DB.prepare(
    `SELECT i.hwid_hash, i.first_seen, i.last_seen, i.app_version, i.os, i.country, i.launches, i.optimizations,
       EXISTS (SELECT 1 FROM activations a JOIN licenses l ON l.id = a.license_id
               WHERE a.hwid_hash = i.hwid_hash AND l.status = 'active' AND (l.expires_at IS NULL OR l.expires_at > ?)) AS pro
     FROM installs i ORDER BY i.last_seen DESC LIMIT ? OFFSET ?`
  )
    .bind(now, limit, offset)
    .all()
  return json({ ok: true, items: results.map((r) => ({ ...r, hwid_hash: String(r.hwid_hash).slice(0, 12) })) })
}

/* ---------------------------------- лицензии --------------------------------- */

const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (m) => `\\${m}`)

async function licenses(request: Request, env: Env, url: URL, seg: string[], method: string): Promise<Response> {
  const now = nowSec()
  const id = seg[1]

  if (!id) {
    if (method === 'GET') {
      const limit = int(url.searchParams.get('limit'), 1, 200, 50)
      const offset = int(url.searchParams.get('offset'), 0, 1_000_000, 0)
      const q = str(url.searchParams.get('q'), 64)
      const state = str(url.searchParams.get('state'), 16)
      const where: string[] = []
      const args: (string | number)[] = []
      if (q) {
        where.push("(l.key LIKE ? ESCAPE '\\' OR l.note LIKE ? ESCAPE '\\')")
        args.push(`%${likeEscape(q)}%`, `%${likeEscape(q)}%`)
      }
      if (state === 'unused') where.push("l.status = 'active' AND l.activated_at IS NULL")
      else if (state === 'active') {
        where.push("l.status = 'active' AND l.activated_at IS NOT NULL AND (l.expires_at IS NULL OR l.expires_at > ?)")
        args.push(now)
      } else if (state === 'expired') {
        where.push("l.status = 'active' AND l.expires_at IS NOT NULL AND l.expires_at <= ?")
        args.push(now)
      } else if (state === 'revoked') where.push("l.status = 'revoked'")

      const sql = `SELECT l.*, (SELECT COUNT(*) FROM activations a WHERE a.license_id = l.id) AS devices
        FROM licenses l ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY l.created_at DESC, l.rowid DESC LIMIT ? OFFSET ?`
      const { results } = await env.DB.prepare(sql).bind(...args, limit, offset).all()
      return json({ ok: true, items: results })
    }

    if (method === 'POST') {
      const body = await readJson(request)
      const count = int(body.count, 1, 200, 1)
      const maxDevices = int(body.maxDevices, 1, 50, 1)
      const note = str(body.note, 200)
      const durationDays =
        body.durationDays === null || body.durationDays === undefined || body.durationDays === ''
          ? null
          : int(body.durationDays, 1, 3650, 30)
      const keys: string[] = []
      const stmts: D1PreparedStatement[] = []
      for (let i = 0; i < count; i++) {
        const key = generateLicenseKey()
        keys.push(key)
        stmts.push(
          env.DB.prepare(
            `INSERT INTO licenses (id, key, plan, duration_days, max_devices, note, status, created_at)
             VALUES (?, ?, 'pro', ?, ?, ?, 'active', ?)`
          ).bind(crypto.randomUUID(), key, durationDays, maxDevices, note, now)
        )
      }
      for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50))
      return json({ ok: true, keys, durationDays, maxDevices }, 201)
    }
    throw new HttpError(405, 'method_not_allowed', 'Метод не поддерживается.')
  }

  const lic = await env.DB.prepare('SELECT * FROM licenses WHERE id = ?').bind(id).first<LicenseRow>()
  if (!lic) throw new HttpError(404, 'not_found', 'Ключ не найден.')
  const action = seg[2]

  if (!action && method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT id, substr(hwid_hash, 1, 12) AS hwid, app_version, created_at, last_seen FROM activations WHERE license_id = ? ORDER BY created_at'
    )
      .bind(id)
      .all()
    return json({ ok: true, license: lic, activations: results })
  }

  if (!action && method === 'PATCH') {
    const body = await readJson(request)
    const note = body.note === undefined ? lic.note : str(body.note, 200)
    const maxDevices = body.maxDevices === undefined ? lic.max_devices : int(body.maxDevices, 1, 50, lic.max_devices)
    await env.DB.prepare('UPDATE licenses SET note = ?, max_devices = ? WHERE id = ?').bind(note, maxDevices, id).run()
    return json({ ok: true })
  }

  if (!action && method === 'DELETE') {
    await env.DB.prepare('DELETE FROM licenses WHERE id = ?').bind(id).run()
    return json({ ok: true })
  }

  if (action === 'revoke' && method === 'POST') {
    await env.DB.prepare("UPDATE licenses SET status = 'revoked' WHERE id = ?").bind(id).run()
    return json({ ok: true })
  }
  if (action === 'restore' && method === 'POST') {
    await env.DB.prepare("UPDATE licenses SET status = 'active' WHERE id = ?").bind(id).run()
    return json({ ok: true })
  }

  if (action === 'extend' && method === 'POST') {
    const body = await readJson(request)
    const days = int(body.days, 1, 3650, 30)
    if (lic.activated_at === null) {
      await env.DB.prepare('UPDATE licenses SET duration_days = COALESCE(duration_days, 0) + ? WHERE id = ?')
        .bind(days, id)
        .run()
    } else if (lic.expires_at !== null) {
      const base = Math.max(now, lic.expires_at)
      await env.DB.prepare('UPDATE licenses SET expires_at = ? WHERE id = ?').bind(base + days * 86400, id).run()
    } else {
      throw new HttpError(400, 'lifetime', 'Бессрочный ключ продлевать не нужно.')
    }
    return json({ ok: true })
  }

  if (action === 'activations' && seg[3] && method === 'DELETE') {
    await env.DB.prepare('DELETE FROM activations WHERE id = ? AND license_id = ?').bind(seg[3], id).run()
    return json({ ok: true })
  }

  throw new HttpError(404, 'not_found', 'Неизвестный метод.')
}

/* ----------------------------------- релизы ---------------------------------- */

function validateRelease(body: Record<string, unknown>, partial: boolean) {
  const out: Partial<Pick<ReleaseRow, 'version' | 'url' | 'sha512' | 'size' | 'notes' | 'min_supported'>> = {}
  if (!partial || body.version !== undefined) {
    const v = str(body.version, 32).replace(/^v/i, '')
    if (!VERSION_RE.test(v)) throw new HttpError(400, 'bad_version', 'Версия должна быть вида 2.46.0.')
    out.version = v
  }
  if (!partial || body.url !== undefined) {
    const u = str(body.url, 600)
    if (!/^https:\/\//.test(u) && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(u)) {
      throw new HttpError(400, 'bad_url', 'Ссылка на установщик должна начинаться с https://.')
    }
    out.url = u
  }
  if (!partial || body.sha512 !== undefined) {
    const s = str(body.sha512, 128)
    if (!/^[A-Za-z0-9+/]{86}==$/.test(s)) {
      throw new HttpError(400, 'bad_sha512', 'SHA-512 должен быть в base64 (88 символов), как в latest.yml.')
    }
    out.sha512 = s
  }
  if (!partial || body.size !== undefined) {
    const size = int(body.size, 0, 2_000_000_000, 0)
    if (size <= 0) throw new HttpError(400, 'bad_size', 'Укажите размер установщика в байтах.')
    out.size = size
  }
  if (body.notes !== undefined) out.notes = str(body.notes, 4000)
  if (body.minSupported !== undefined) {
    const m = str(body.minSupported, 32)
    if (m && !VERSION_RE.test(m)) throw new HttpError(400, 'bad_version', 'Минимальная версия указана неверно.')
    out.min_supported = m
  }
  return out
}

async function releases(request: Request, env: Env, _url: URL, seg: string[], method: string): Promise<Response> {
  const now = nowSec()
  const id = seg[1]

  if (!id) {
    if (method === 'GET') {
      const [{ results }, adoption] = await Promise.all([
        env.DB.prepare('SELECT * FROM releases').all<ReleaseRow>(),
        env.DB.prepare('SELECT app_version AS v, COUNT(*) AS n FROM installs GROUP BY app_version').all<{ v: string; n: number }>()
      ])
      const installed = new Map(adoption.results.map((r) => [r.v, r.n]))
      const items = results
        .sort((a, b) => cmpVersion(b.version, a.version))
        .map((r) => ({ ...r, installed: installed.get(r.version) ?? 0 }))
      return json({ ok: true, items })
    }
    if (method === 'POST') {
      const body = await readJson(request)
      const data = validateRelease(body, false)
      const exists = await env.DB.prepare('SELECT id FROM releases WHERE version = ?').bind(data.version).first()
      if (exists) throw new HttpError(409, 'duplicate', `Версия ${data.version} уже есть в списке.`)
      const res = await env.DB.prepare(
        `INSERT INTO releases (version, notes, url, sha512, size, mandatory, min_supported, rollout, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`
      )
        .bind(
          data.version,
          data.notes ?? '',
          data.url,
          data.sha512,
          data.size,
          body.mandatory ? 1 : 0,
          data.min_supported ?? '',
          int(body.rollout, 0, 100, 100),
          now
        )
        .run()
      return json({ ok: true, id: res.meta.last_row_id }, 201)
    }
    throw new HttpError(405, 'method_not_allowed', 'Метод не поддерживается.')
  }

  const rel = await env.DB.prepare('SELECT * FROM releases WHERE id = ?').bind(id).first<ReleaseRow>()
  if (!rel) throw new HttpError(404, 'not_found', 'Версия не найдена.')
  const action = seg[2]

  if (!action && method === 'PATCH') {
    const body = await readJson(request)
    const locked = rel.status === 'published'
    const data = validateRelease(body, true)
    if (locked && (data.version || data.url || data.sha512 || data.size)) {
      throw new HttpError(409, 'published', 'У опубликованной версии нельзя менять файл. Снимите её с публикации.')
    }
    await env.DB.prepare(
      `UPDATE releases SET version = ?, url = ?, sha512 = ?, size = ?, notes = ?, min_supported = ?, mandatory = ?, rollout = ? WHERE id = ?`
    )
      .bind(
        data.version ?? rel.version,
        data.url ?? rel.url,
        data.sha512 ?? rel.sha512,
        data.size ?? rel.size,
        data.notes ?? rel.notes,
        data.min_supported ?? rel.min_supported,
        body.mandatory === undefined ? rel.mandatory : body.mandatory ? 1 : 0,
        body.rollout === undefined ? rel.rollout : int(body.rollout, 0, 100, rel.rollout),
        id
      )
      .run()
    dropCache()
    return json({ ok: true })
  }

  if (action === 'publish' && method === 'POST') {
    const body = await readJson(request)
    const rollout = body.rollout === undefined ? rel.rollout : int(body.rollout, 0, 100, rel.rollout)
    const stmts = [
      env.DB.prepare("UPDATE releases SET status = 'published', published_at = ?, rollout = ? WHERE id = ?").bind(now, rollout, id)
    ]
    if (body.announce) {
      const lines = rel.notes.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      stmts.push(
        env.DB.prepare('INSERT INTO news (title, lines, pinned, created_at) VALUES (?, ?, 0, ?)').bind(
          `Версия ${rel.version}`,
          JSON.stringify(lines),
          now
        )
      )
    }
    await env.DB.batch(stmts)
    dropCache()
    return json({ ok: true, rollout })
  }

  if (action === 'withdraw' && method === 'POST') {
    await env.DB.prepare("UPDATE releases SET status = 'withdrawn' WHERE id = ?").bind(id).run()
    dropCache()
    return json({ ok: true })
  }

  if (!action && method === 'DELETE') {
    if (rel.status === 'published') {
      throw new HttpError(409, 'published', 'Сначала снимите версию с публикации.')
    }
    await env.DB.prepare('DELETE FROM releases WHERE id = ?').bind(id).run()
    return json({ ok: true })
  }

  throw new HttpError(404, 'not_found', 'Неизвестный метод.')
}

/* ----------------------------------- новости --------------------------------- */

async function news(request: Request, env: Env, seg: string[], method: string): Promise<Response> {
  const id = seg[1]
  if (!id && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM news ORDER BY pinned DESC, created_at DESC LIMIT 100').all<NewsRow>()
    return json({ ok: true, items: results.map((n) => ({ ...n, lines: safeLines(n.lines) })) })
  }
  if (!id && method === 'POST') {
    const body = await readJson(request)
    const title = str(body.title, 120)
    const lines = (Array.isArray(body.lines) ? body.lines : String(body.lines ?? '').split(/\r?\n/))
      .map((l) => str(l, 300))
      .filter(Boolean)
      .slice(0, 20)
    if (!title) throw new HttpError(400, 'bad_title', 'Укажите заголовок новости.')
    if (!lines.length) throw new HttpError(400, 'bad_lines', 'Добавьте хотя бы одну строку текста.')
    await env.DB.prepare('INSERT INTO news (title, lines, pinned, created_at) VALUES (?, ?, ?, ?)')
      .bind(title, JSON.stringify(lines), body.pinned ? 1 : 0, nowSec())
      .run()
    dropCache()
    return json({ ok: true }, 201)
  }
  if (id && method === 'DELETE') {
    await env.DB.prepare('DELETE FROM news WHERE id = ?').bind(id).run()
    dropCache()
    return json({ ok: true })
  }
  throw new HttpError(404, 'not_found', 'Неизвестный метод.')
}
