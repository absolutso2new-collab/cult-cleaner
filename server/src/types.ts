export interface Env {
  DB: D1Database
  ASSETS: Fetcher
  /** Пароль входа в админку. */
  ADMIN_PASSWORD: string
  /** Секрет подписи cookie-сессии админки. */
  SESSION_SECRET: string
  /** Ed25519 приватный ключ (PKCS#8, base64) для подписи лицензионных токенов. */
  LICENSE_PRIVATE_KEY: string
  /** Идентификатор ключа подписи (по умолчанию k1). Меняется вместе с LICENSE_PRIVATE_KEY при ротации. */
  LICENSE_KEY_ID?: string
  /** 1: запросы к ИИ без токена лицензии получают лимиты Free (по умолчанию старые клиенты ещё допускаются). */
  AI_REQUIRE_TOKEN?: string
  /** Соль для хэширования идентификаторов устройств. */
  HWID_SALT: string
  /** Необязательный токен для скриптов (npm run release) — Authorization: Bearer. */
  ADMIN_API_TOKEN?: string
  /** Ключ Groq для ИИ-ассистента. Живёт только здесь: в программе его нет. Без него работает резервный сервис. */
  GROQ_API_KEY?: string
  /** Необязательный ключ Tavily для поиска в интернете. Без него поиск идёт через выдачу Brave. */
  TAVILY_API_KEY?: string
}

export interface LicenseRow {
  id: string
  key: string
  plan: string
  duration_days: number | null
  max_devices: number
  note: string
  status: 'active' | 'revoked'
  created_at: number
  activated_at: number | null
  expires_at: number | null
}

export interface ReleaseRow {
  id: number
  version: string
  notes: string
  url: string
  sha512: string
  size: number
  mandatory: number
  min_supported: string
  rollout: number
  status: 'draft' | 'published' | 'withdrawn'
  created_at: number
  published_at: number | null
}

export interface NewsRow {
  id: number
  title: string
  lines: string
  pinned: number
  created_at: number
}

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message)
  }
}
