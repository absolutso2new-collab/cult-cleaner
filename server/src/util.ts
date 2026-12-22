import { HttpError } from './types'

const encoder = new TextEncoder()
export const utf8 = (s: string): Uint8Array => encoder.encode(s)

export function b64url(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function b64urlDecode(s: string): Uint8Array {
  const pad = '='.repeat((4 - (s.length % 4)) % 4)
  return b64decode(s.replace(/-/g, '+').replace(/_/g, '/') + pad)
}

export function b64decode(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', utf8(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Сравнение строк за постоянное время (через хэши одинаковой длины). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', utf8(a)),
    crypto.subtle.digest('SHA-256', utf8(b))
  ])
  const x = new Uint8Array(ha)
  const y = new Uint8Array(hb)
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // без 0/O/1/I

/** CC-XXXXX-XXXXX-XXXXX, 75 бит энтропии. */
export function generateLicenseKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(15))
  const chars = [...bytes].map((b) => KEY_ALPHABET[b & 31])
  return `CC-${chars.slice(0, 5).join('')}-${chars.slice(5, 10).join('')}-${chars.slice(10, 15).join('')}`
}

export function normalizeKey(raw: string): string {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (s.startsWith('CC') && s.length === 17) {
    return `CC-${s.slice(2, 7)}-${s.slice(7, 12)}-${s.slice(12, 17)}`
  }
  return raw.trim().toUpperCase()
}

export const nowSec = (): number => Math.floor(Date.now() / 1000)
export const dayOf = (sec: number): string => new Date(sec * 1000).toISOString().slice(0, 10)

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }
  })
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const len = Number(request.headers.get('content-length') ?? 0)
  if (len > 256 * 1024) throw new HttpError(413, 'too_large', 'Слишком большой запрос.')
  try {
    const body = await request.json()
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>
  } catch {
    // ниже вернём 400
  }
  throw new HttpError(400, 'bad_json', 'Некорректный JSON в запросе.')
}

export function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

export function int(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

/** Сравнение версий вида 2.45.1 / 2.46.0-beta.1. Возвращает >0 если a новее b. */
export function cmpVersion(a: string, b: string): number {
  const parse = (v: string): [number[], string] => {
    const [core, pre = ''] = v.trim().replace(/^v/i, '').split('-', 2)
    return [core.split('.').map((p) => Number.parseInt(p, 10) || 0), pre]
  }
  const [pa, prea] = parse(a)
  const [pb, preb] = parse(b)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  if (prea === preb) return 0
  if (!prea) return 1 // релиз новее пре-релиза
  if (!preb) return -1
  return prea < preb ? -1 : 1
}

export const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]{1,24})?$/

/** Попадает ли устройство в процент раскатки (стабильно для одного устройства). */
export function inRollout(hwidHash: string, percent: number): boolean {
  if (percent >= 100) return true
  if (percent <= 0) return false
  return Number.parseInt(hwidHash.slice(0, 8), 16) % 100 < percent
}

/** Маленький TTL-кэш в памяти изолята: разгружает D1 при частых heartbeat. */
const memo = new Map<string, { exp: number; value: unknown }>()
export async function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = memo.get(key)
  if (hit && hit.exp > Date.now()) return hit.value as T
  const value = await load()
  memo.set(key, { exp: Date.now() + ttlMs, value })
  return value
}
export const dropCache = (): void => memo.clear()
