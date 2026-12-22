import { LICENSE_PUBLIC_KEY_SPKI_B64 } from './license-pubkey'

/**
 * Публичные ключи проверки подписей сервера по идентификатору kid.
 * Смена ключа без поломки старых программ: сначала выпустите версию, где здесь уже есть НОВЫЙ ключ рядом со старым,
 * дождитесь обновления пользователей и только потом переведите сервер на новый ключ (LICENSE_KEY_ID + LICENSE_PRIVATE_KEY).
 * Подписи без kid (старый сервер) считаются подписями ключа k1.
 */
export const LICENSE_PUBLIC_KEYS: Record<string, string> = {
  k1: LICENSE_PUBLIC_KEY_SPKI_B64
  // k2: 'MCowBQYDK2VwAyEA…'
}
