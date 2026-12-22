import type { Env } from './types'
import { HttpError } from './types'
import { nowSec } from './util'

/** Бросает 429, если за окно было слишком много неудачных попыток. */
export async function assertNotBlocked(
  env: Env,
  kind: string,
  ipHash: string,
  maxFails: number,
  windowSec: number
): Promise<void> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM attempts WHERE kind = ? AND ip_hash = ? AND ts > ?')
    .bind(kind, ipHash, nowSec() - windowSec)
    .first<{ n: number }>()
  if ((row?.n ?? 0) >= maxFails) {
    throw new HttpError(429, 'rate_limited', 'Слишком много неудачных попыток. Подождите несколько минут.')
  }
}

export async function recordFailure(env: Env, kind: string, ipHash: string): Promise<void> {
  const ts = nowSec()
  await env.DB.batch([
    env.DB.prepare('INSERT INTO attempts (kind, ip_hash, ts) VALUES (?, ?, ?)').bind(kind, ipHash, ts),
    // Подчищаем старое, чтобы таблица не росла.
    env.DB.prepare('DELETE FROM attempts WHERE ts < ?').bind(ts - 86400)
  ])
}
