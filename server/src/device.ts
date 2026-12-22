import type { Env, LicenseRow } from './types'
import { HttpError } from './types'
import { sha256Hex, str } from './util'

/** Хэш первого идентификатора устройства (хэш MachineGuid, который присылает клиент). */
export async function hashHwid(env: Env, body: Record<string, unknown>): Promise<{ hwid: string; hash: string }> {
  const hwid = str(body.hwid, 128)
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(hwid)) {
    throw new HttpError(400, 'bad_hwid', 'Не удалось определить идентификатор устройства.')
  }
  return { hwid, hash: await sha256Hex(`${env.HWID_SALT}:hwid:${hwid}`) }
}

/** Хэш второго идентификатора (UUID BIOS). Пустая строка, если клиент его не прислал: старые версии, виртуальные машины. */
export async function hashHwid2(env: Env, body: Record<string, unknown>): Promise<string> {
  const hwid2 = str(body.hwid2, 128)
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(hwid2)) return ''
  return sha256Hex(`${env.HWID_SALT}:hwid2:${hwid2}`)
}

export interface DeviceLicense {
  lic: LicenseRow
  act: { id: string; hwid_hash: string; hwid2_hash: string | null }
}

/**
 * Лицензия устройства. Устройство то же, если совпал любой из двух идентификаторов:
 * замена диска или переустановка Windows (меняется MachineGuid) не отвязывает ключ.
 */
export async function findDeviceLicense(env: Env, hash: string, hash2: string): Promise<DeviceLicense | null> {
  const row = await env.DB.prepare(
    `SELECT l.*, a.id AS act_id, a.hwid_hash AS act_hwid, a.hwid2_hash AS act_hwid2
     FROM activations a JOIN licenses l ON l.id = a.license_id
     WHERE a.hwid_hash = ?1 OR (?2 != '' AND a.hwid2_hash = ?2)
     ORDER BY (l.status = 'active') DESC, COALESCE(l.expires_at, 9000000000000) DESC LIMIT 1`
  )
    .bind(hash, hash2)
    .first<LicenseRow & { act_id: string; act_hwid: string; act_hwid2: string | null }>()
  if (!row) return null
  const { act_id, act_hwid, act_hwid2, ...lic } = row
  return { lic: lic as LicenseRow, act: { id: act_id, hwid_hash: act_hwid, hwid2_hash: act_hwid2 } }
}

/** Дописывает новые идентификаторы в запись активации (замена диска, переустановка, первый запуск новой версии). */
export function healStatement(env: Env, act: DeviceLicense['act'], hash: string, hash2: string): D1PreparedStatement | null {
  const same1 = act.hwid_hash === hash
  const same2 = hash2 === '' || act.hwid2_hash === hash2
  if (same1 && same2) return null
  return env.DB.prepare(
    `UPDATE activations SET hwid_hash = ?, hwid2_hash = COALESCE(NULLIF(?, ''), hwid2_hash)
     WHERE id = ? AND NOT EXISTS (
       SELECT 1 FROM activations o WHERE o.license_id = activations.license_id AND o.hwid_hash = ? AND o.id != activations.id)`
  ).bind(hash, hash2, act.id, hash)
}
