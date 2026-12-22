import { createPublicKey, verify, type KeyObject } from 'node:crypto'
import type { LicenseInfo } from '../shared/types'
import { LICENSE_PUBLIC_KEYS } from './license-keys'
import { advanceFromLocal, getClockFloor } from './clock-store'
import { getState } from './local-store'

interface TokenPayload {
  v: 1
  kid?: string
  lid: string
  hwid: string
  plan: string
  exp: number
  iat: number
  grace: number
}

const publicKeys = new Map(
  Object.entries(LICENSE_PUBLIC_KEYS).map(([kid, b64]) => [
    kid,
    createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' })
  ])
)

/** Ключ для проверки подписи по kid: неизвестный kid не принимается. */
const keyFor = (kid: unknown): KeyObject | undefined => publicKeys.get(typeof kid === 'string' && kid ? kid : 'k1')

/** Метка назначения подписи ответа сервера: подпись ответа не сойдёт за лицензионный токен. */
const SEAL_LABEL = 'cc1:resp:'

/** Проверяет подпись упакованного ответа сервера и возвращает его содержимое. */
export function openSealed<T extends { nonce?: string }>(sealed: unknown, sig: unknown, nonce: string, kid?: unknown): T | null {
  const key = keyFor(kid)
  if (!key || typeof sealed !== 'string' || typeof sig !== 'string') return null
  try {
    if (!verify(null, Buffer.from(`${SEAL_LABEL}${sealed}`), key, Buffer.from(sig, 'base64url'))) return null
    const payload = JSON.parse(Buffer.from(sealed, 'base64url').toString('utf-8')) as T
    // Ответ должен быть именно на наш запрос: старый подписанный ответ повторить нельзя.
    return payload.nonce === nonce ? payload : null
  } catch {
    return null
  }
}

/** Проверяет подпись сервера и привязку к этому компьютеру. Срок проверяется отдельно. */
export function readToken(token: string, deviceId: string): TokenPayload | null {
  const [body, sig] = token.split('.')
  if (!body || !sig) return null
  try {
    // kid берём из ещё непроверенного содержимого только чтобы выбрать ключ: подпись проверяется этим же ключом.
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')) as TokenPayload
    const key = keyFor(payload.kid)
    if (!key || !verify(null, Buffer.from(body), key, Buffer.from(sig, 'base64url'))) return null
    return payload.v === 1 && payload.hwid === deviceId ? payload : null
  } catch {
    return null
  }
}

/**
 * Текущее время в секундах, не меньшее ранее виденного: перевод часов назад не продлевает лицензию.
 * Опорой служит и момент выдачи токена (iat): он подписан сервером, поэтому даже без файла границы
 * время не откатится раньше последней связи с сервером.
 */
export function trustedNow(anchor = 0): number {
  const real = Math.floor(Date.now() / 1000)
  advanceFromLocal(real)
  return Math.max(real, getClockFloor(), anchor)
}

export function resolveLicense(_deviceId: string): LicenseInfo {
  return {
    status: 'pro',
    plan: 'open',
    expiresAt: null,
    needsOnline: false,
    graceEndsAt: null,
    retryPending: false
  }
}
