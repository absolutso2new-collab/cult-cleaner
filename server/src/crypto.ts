import type { Env } from './types'
import { b64decode, b64url, b64urlDecode, safeEqual, sha256Hex, utf8 } from './util'

/** Срок, в течение которого клиент может работать офлайн с уже выданным токеном. */
export const OFFLINE_GRACE_SEC = 7 * 24 * 3600

export interface LicenseTokenPayload {
  v: 1
  /** Идентификатор ключа подписи: позволяет сменить ключ, не ломая клиентов, у которых уже есть новый публичный ключ. */
  kid: string
  /** ID лицензии. */
  lid: string
  /** Идентификатор устройства, как его прислал клиент (уже хэш MachineGuid на стороне клиента). */
  hwid: string
  plan: string
  /** Окончание лицензии (сек Unix), 0 — бессрочно. */
  exp: number
  iat: number
  /** До какого момента токен годен без связи с сервером. */
  grace: number
}

/** Идентификатор текущего ключа подписи. При смене ключа выставьте LICENSE_KEY_ID вместе с новым LICENSE_PRIVATE_KEY. */
export const keyId = (env: Env): string => env.LICENSE_KEY_ID || 'k1'

let signKey: Promise<CryptoKey> | null = null
let verifyKey: Promise<CryptoKey> | null = null

function getSignKey(env: Env): Promise<CryptoKey> {
  signKey ??= crypto.subtle.importKey(
    'pkcs8',
    b64decode(env.LICENSE_PRIVATE_KEY),
    { name: 'Ed25519' },
    false,
    ['sign']
  )
  return signKey
}

/** Публичная половина того же ключа: нужна, чтобы сервер мог проверить выданный им токен. */
function getVerifyKey(env: Env): Promise<CryptoKey> {
  verifyKey ??= (async () => {
    const priv = await crypto.subtle.importKey('pkcs8', b64decode(env.LICENSE_PRIVATE_KEY), { name: 'Ed25519' }, true, ['sign'])
    const jwk = (await crypto.subtle.exportKey('jwk', priv)) as JsonWebKey
    return crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, { name: 'Ed25519' }, false, ['verify'])
  })()
  return verifyKey
}

/** Проверяет токен лицензии (подпись текущим ключом, срок). Привязку к устройству вызывающий проверяет сам. */
export async function readOwnToken(env: Env, token: string, now: number): Promise<LicenseTokenPayload | null> {
  const [body, sig] = token.split('.')
  if (!body || !sig) return null
  try {
    if (!(await crypto.subtle.verify('Ed25519', await getVerifyKey(env), b64urlDecode(sig), utf8(body)))) return null
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as LicenseTokenPayload
    if (payload.v !== 1 || (payload.exp !== 0 && payload.exp <= now)) return null
    return payload
  } catch {
    return null
  }
}

/** Подписывает произвольный текст тем же ключом Ed25519, возвращает подпись в base64url. */
async function signText(env: Env, text: string): Promise<string> {
  return b64url(await crypto.subtle.sign('Ed25519', await getSignKey(env), utf8(text)))
}

/**
 * Подписанная «упаковка» ответа: клиент проверяет подпись и nonce, и только потом верит содержимому.
 * Перед подписью к тексту добавляется метка назначения: подпись ответа нельзя выдать за лицензионный токен.
 */
export async function sealResponse(env: Env, payload: Record<string, unknown>): Promise<{ sealed: string; sig: string; kid: string }> {
  const sealed = b64url(utf8(JSON.stringify(payload)))
  return { sealed, sig: await signText(env, `${SEAL_LABEL}${sealed}`), kid: keyId(env) }
}

export const SEAL_LABEL = 'cc1:resp:'

/** Формат токена: base64url(payload).base64url(signature Ed25519 над первой частью). */
export async function signLicenseToken(env: Env, payload: LicenseTokenPayload): Promise<string> {
  const body = b64url(utf8(JSON.stringify(payload)))
  const sig = await crypto.subtle.sign('Ed25519', await getSignKey(env), utf8(body))
  return `${body}.${b64url(sig)}`
}

/* ------------------------------ сессия админки ----------------------------- */

const SESSION_TTL_SEC = 7 * 24 * 3600

async function hmacKey(env: Env): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', utf8(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify'
  ])
}

export async function createSession(env: Env): Promise<string> {
  const body = b64url(utf8(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC })))
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env), utf8(body))
  return `${body}.${b64url(sig)}`
}

export async function verifySession(env: Env, token: string): Promise<boolean> {
  const [body, sig] = token.split('.')
  if (!body || !sig) return false
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(env), b64urlDecode(sig), utf8(body))
    if (!ok) return false
    const { exp } = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as { exp: number }
    return typeof exp === 'number' && exp > Date.now() / 1000
  } catch {
    return false
  }
}

export const SESSION_MAX_AGE = SESSION_TTL_SEC

export async function checkPassword(env: Env, given: string): Promise<boolean> {
  return safeEqual(given, env.ADMIN_PASSWORD)
}

export async function hashIp(env: Env, request: Request): Promise<string> {
  const ip = request.headers.get('cf-connecting-ip') ?? 'local'
  return (await sha256Hex(`${env.HWID_SALT}:ip:${ip}`)).slice(0, 24)
}
