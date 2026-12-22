import { assertNotBlocked, recordFailure } from '../attempts'
import { findDeviceLicense, hashHwid, hashHwid2, healStatement } from '../device'
import { hashIp, keyId, OFFLINE_GRACE_SEC, readOwnToken, sealResponse, signLicenseToken } from '../crypto'
import type { Env, LicenseRow, NewsRow, ReleaseRow } from '../types'
import { HttpError } from '../types'
import { PRO_PACK, PRO_PACK_VERSION } from '../pro-pack'
import {
  cached,
  cmpVersion,
  dayOf,
  inRollout,
  int,
  json,
  normalizeKey,
  nowSec,
  readJson,
  sha256Hex,
  str
} from '../util'

/** Как часто клиенту стоит присылать heartbeat (сервер может менять это под нагрузкой). */
const NEXT_CHECK_SEC = 30 * 60
/** Не пишем в БД чаще, чем раз в 10 минут на устройство — экономим лимит записей D1. */
const TOUCH_INTERVAL_SEC = 10 * 60

export async function handleClient(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Только POST.')
  const body = await readJson(request)

  switch (url.pathname) {
    case '/api/v1/activate':
      return activate(request, env, body)
    case '/api/v1/heartbeat':
      return heartbeat(request, env, body)
    case '/api/v1/deactivate':
      return deactivate(env, body)
    case '/api/v1/pro/pack':
      return proPack(env, body)
    default:
      throw new HttpError(404, 'not_found', 'Неизвестный метод.')
  }
}

type LicenseState = 'pro' | 'expired' | 'revoked'

export function licenseState(lic: LicenseRow, now: number): LicenseState {
  if (lic.status === 'revoked') return 'revoked'
  if (lic.expires_at !== null && lic.expires_at <= now) return 'expired'
  return 'pro'
}

async function licenseInfo(env: Env, lic: LicenseRow, hwid: string, now: number) {
  const state = licenseState(lic, now)
  const info = {
    status: state as LicenseState | 'free',
    plan: lic.plan,
    expiresAt: lic.expires_at,
    token: undefined as string | undefined
  }
  if (state === 'pro') {
    info.token = await signLicenseToken(env, {
      v: 1,
      kid: keyId(env),
      lid: lic.id,
      hwid,
      plan: lic.plan,
      exp: lic.expires_at ?? 0,
      iat: now,
      grace: now + OFFLINE_GRACE_SEC
    })
  }
  return info
}

async function activate(request: Request, env: Env, body: Record<string, unknown>): Promise<Response> {
  const ipHash = await hashIp(env, request)
  await assertNotBlocked(env, 'activate', ipHash, 10, 600)

  const key = normalizeKey(str(body.key, 64))
  const { hwid, hash } = await hashHwid(env, body)
  const hash2 = await hashHwid2(env, body)
  const version = str(body.version, 32)
  const now = nowSec()

  if (!key) throw new HttpError(400, 'empty_key', 'Введите лицензионный ключ.')

  const lic = await env.DB.prepare('SELECT * FROM licenses WHERE key = ?').bind(key).first<LicenseRow>()
  if (!lic) {
    await recordFailure(env, 'activate', ipHash)
    throw new HttpError(404, 'invalid_key', 'Ключ не найден. Проверьте, что он введён без ошибок.')
  }
  if (lic.status === 'revoked') throw new HttpError(403, 'revoked', 'Этот ключ отозван. Обратитесь к продавцу.')
  if (lic.expires_at !== null && lic.expires_at <= now) {
    throw new HttpError(403, 'expired', 'Срок действия ключа истёк.')
  }

  const existing = await env.DB.prepare(
    `SELECT id, hwid_hash, hwid2_hash FROM activations
     WHERE license_id = ?1 AND (hwid_hash = ?2 OR (?3 != '' AND hwid2_hash = ?3)) LIMIT 1`
  )
    .bind(lic.id, hash, hash2)
    .first<{ id: string; hwid_hash: string; hwid2_hash: string | null }>()

  if (existing) {
    const heal = healStatement(env, existing, hash, hash2)
    if (heal) await heal.run()
  } else {
    // Атомарная проверка лимита устройств: вставка пройдёт, только если место ещё есть.
    const ins = await env.DB.prepare(
      `INSERT INTO activations (id, license_id, hwid_hash, hwid2_hash, app_version, created_at, last_seen)
       SELECT ?, ?, ?, NULLIF(?, ''), ?, ?, ? WHERE (SELECT COUNT(*) FROM activations WHERE license_id = ?) < ?`
    )
      .bind(crypto.randomUUID(), lic.id, hash, hash2, version, now, now, lic.id, lic.max_devices)
      .run()
    if (!ins.meta.changes) {
      await recordFailure(env, 'activate', ipHash)
      throw new HttpError(
        409,
        'device_limit',
        `Ключ уже активирован на максимальном числе устройств (${lic.max_devices}). Отвяжите старое устройство или попросите продавца увеличить лимит.`
      )
    }
    if (lic.activated_at === null) {
      const expires = lic.duration_days ? now + lic.duration_days * 86400 : null
      await env.DB.prepare('UPDATE licenses SET activated_at = ?, expires_at = ? WHERE id = ? AND activated_at IS NULL')
        .bind(now, expires, lic.id)
        .run()
    }
  }

  const fresh = await env.DB.prepare('SELECT * FROM licenses WHERE id = ?').bind(lic.id).first<LicenseRow>()
  if (!fresh) throw new HttpError(500, 'server_error', 'Не удалось прочитать лицензию.')
  const info = await licenseInfo(env, fresh, hwid, now)
  return json({ ok: true, license: info, message: 'Лицензия PRO активирована.' })
}

async function deactivate(env: Env, body: Record<string, unknown>): Promise<Response> {
  const key = normalizeKey(str(body.key, 64))
  const { hash } = await hashHwid(env, body)
  const hash2 = await hashHwid2(env, body)
  await env.DB.prepare(
    `DELETE FROM activations WHERE (hwid_hash = ?1 OR (?2 != '' AND hwid2_hash = ?2))
     AND license_id = (SELECT id FROM licenses WHERE key = ?3)`
  )
    .bind(hash, hash2, key)
    .run()
  return json({ ok: true })
}

async function heartbeat(request: Request, env: Env, body: Record<string, unknown>): Promise<Response> {
  const { hwid, hash } = await hashHwid(env, body)
  const hash2 = await hashHwid2(env, body)
  const version = str(body.version, 32)
  const os = str(body.os, 64)
  const optimizations = int(body.optimizations, 0, 1000, 0)
  const country = (request as Request & { cf?: { country?: string } }).cf?.country ?? ''
  // Новые клиенты присылают одноразовый nonce и получают подписанный ответ; старые его не шлют и получают прежний.
  const nonce = str(body.nonce, 64)
  const wantSealed = /^[A-Za-z0-9_-]{16,64}$/.test(nonce)
  const now = nowSec()
  const day = dayOf(now)

  const inst = await env.DB.prepare('SELECT last_seen, last_day, app_version FROM installs WHERE hwid_hash = ?')
    .bind(hash)
    .first<{ last_seen: number; last_day: string; app_version: string }>()

  const writes: D1PreparedStatement[] = []
  if (!inst) {
    writes.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO installs (hwid_hash, first_seen, first_day, last_seen, last_day, app_version, os, country, launches, optimizations)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      ).bind(hash, now, day, now, day, version, os, country, optimizations),
      // Счётчик растёт только если строка действительно была добавлена этим запросом.
      env.DB.prepare(
        `UPDATE counters SET value = value + 1 WHERE name = 'installs' AND changes() > 0`
      ),
      env.DB.prepare('INSERT OR IGNORE INTO activity (day, hwid_hash) VALUES (?, ?)').bind(day, hash)
    )
  } else {
    const stale = now - inst.last_seen > TOUCH_INTERVAL_SEC
    if (stale || inst.app_version !== version || optimizations > 0 || inst.last_day !== day) {
      writes.push(
        env.DB.prepare(
          `UPDATE installs SET last_seen = ?, last_day = ?, app_version = ?, os = ?,
             country = CASE WHEN ? != '' THEN ? ELSE country END,
             launches = launches + ?, optimizations = optimizations + ?
           WHERE hwid_hash = ?`
        ).bind(now, day, version, os, country, country, stale ? 1 : 0, optimizations, hash)
      )
      if (inst.last_day !== day) {
        writes.push(env.DB.prepare('INSERT OR IGNORE INTO activity (day, hwid_hash) VALUES (?, ?)').bind(day, hash))
      }
    }
  }
  if (optimizations > 0) {
    writes.push(env.DB.prepare(`UPDATE counters SET value = value + ? WHERE name = 'optimizations'`).bind(optimizations))
  }

  // Лицензия этого устройства (если есть). Устройство узнаётся по любому из двух идентификаторов.
  const found = await findDeviceLicense(env, hash, hash2)
  const lic = found?.lic ?? null
  if (found) {
    const heal = healStatement(env, found.act, hash, hash2)
    if (heal) writes.push(heal)
  }

  if (lic && licenseState(lic, now) === 'pro') {
    writes.push(
      env.DB.prepare('UPDATE activations SET last_seen = ?, app_version = ? WHERE license_id = ? AND id = ? AND last_seen < ?')
        .bind(now, version, lic.id, found!.act.id, now - TOUCH_INTERVAL_SEC)
    )
  }
  if (writes.length) await env.DB.batch(writes)

  const license = lic ? await licenseInfo(env, lic, hwid, now) : { status: 'free' as const, plan: 'free', expiresAt: null }

  const [release, news, totals] = await Promise.all([
    cached('release', 30_000, () => latestPublished(env)),
    cached('news', 30_000, () => latestNews(env)),
    cached('totals', 60_000, () => loadTotals(env))
  ])

  let update: Record<string, unknown> | null = null
  if (release && version && cmpVersion(release.version, version) > 0 && inRollout(hash, release.rollout)) {
    update = {
      version: release.version,
      notes: release.notes,
      url: release.url,
      mandatory: Boolean(release.mandatory) || (release.min_supported !== '' && cmpVersion(version, release.min_supported) < 0),
      publishedAt: release.published_at
    }
  }

  // proPack: версия набора PRO-определений, чтобы клиент с лицензией знал, нужно ли его обновить.
  const proPackVersion = license.status === 'pro' ? PRO_PACK_VERSION : 0
  const reply = { serverTime: now, nextCheckSec: NEXT_CHECK_SEC, license, update, news, stats: totals, proPack: proPackVersion }
  if (!wantSealed) return json({ ok: true, ...reply })

  // В подписанную часть добавляем хэш и размер установщика: клиент сверит скачанный файл с ними до установки.
  const sealedUpdate = update && release ? { ...update, sha512: release.sha512, size: release.size } : null
  const sealedReply = await sealResponse(env, { ...reply, update: sealedUpdate, nonce })
  return json({ ok: true, ...sealedReply })
}

async function latestPublished(env: Env): Promise<ReleaseRow | null> {
  const { results } = await env.DB.prepare("SELECT * FROM releases WHERE status = 'published'").all<ReleaseRow>()
  if (!results.length) return null
  return results.reduce((best, r) => (cmpVersion(r.version, best.version) > 0 ? r : best))
}

async function latestNews(env: Env) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM news ORDER BY pinned DESC, created_at DESC LIMIT 10'
  ).all<NewsRow>()
  return results.map((n) => ({
    id: n.id,
    title: n.title,
    lines: safeLines(n.lines),
    createdAt: n.created_at
  }))
}

async function loadTotals(env: Env) {
  const { results } = await env.DB.prepare('SELECT name, value FROM counters').all<{ name: string; value: number }>()
  const map = Object.fromEntries(results.map((r) => [r.name, r.value]))
  return { totalUsers: map.installs ?? 0, totalOptimizations: map.optimizations ?? 0 }
}

export function safeLines(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    return []
  }
}

export { latestPublished }

/**
 * Определения PRO-твиков. Отдаются только устройству с действующей лицензией и токеном, выданным именно ему;
 * ответ подписан и привязан к nonce, как и heartbeat.
 */
async function proPack(env: Env, body: Record<string, unknown>): Promise<Response> {
  const { hwid, hash } = await hashHwid(env, body)
  const hash2 = await hashHwid2(env, body)
  const nonce = str(body.nonce, 64)
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) throw new HttpError(400, 'bad_nonce', 'Нужен одноразовый nonce.')
  const now = nowSec()

  const found = await findDeviceLicense(env, hash, hash2)
  if (!found || licenseState(found.lic, now) !== 'pro') {
    throw new HttpError(403, 'needs_pro', 'Определения PRO доступны только с действующей лицензией.')
  }
  const token = await readOwnToken(env, str(body.token, 2048), now)
  if (!token || token.hwid !== hwid || token.lid !== found.lic.id) {
    throw new HttpError(403, 'bad_token', 'Токен лицензии не подходит этому устройству. Обновите лицензию и повторите.')
  }
  return json({ ok: true, ...(await sealResponse(env, { nonce, serverTime: now, version: PRO_PACK_VERSION, tweaks: PRO_PACK })) })
}
