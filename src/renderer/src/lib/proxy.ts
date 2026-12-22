export type ProxyProtocol = 'http' | 'https' | 'socks5'

export interface ProxyForm {
  protocol: ProxyProtocol
  host: string
  port: string
  user: string
  pass: string
}

export const EMPTY_PROXY: ProxyForm = { protocol: 'http', host: '', port: '', user: '', pass: '' }

const isPort = (v: string): boolean => /^\d{1,5}$/.test(v) && Number(v) > 0 && Number(v) <= 65535

/**
 * Разбирает строку из магазина прокси. Понимает: host:port, host:port:логин:пароль, логин:пароль@host:port
 * и полный адрес со схемой (socks5://логин:пароль@host:port). Протокол из строки берётся только если он указан
 * в схеме, иначе остаётся выбранный в форме. Возвращает null, если разобрать не вышло.
 */
export function parseProxyLine(text: string, current: ProxyProtocol): ProxyForm | null {
  const line = text.trim()
  if (!line) return null
  if (/^[a-z0-9]+:\/\//i.test(line)) {
    try {
      const url = new URL(line)
      const proto = url.protocol.replace(':', '')
      const protocol: ProxyProtocol = proto.startsWith('socks') ? 'socks5' : proto === 'https' ? 'https' : 'http'
      if (!url.hostname || !isPort(url.port)) return null
      return { protocol, host: url.hostname, port: url.port, user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) }
    } catch {
      return null
    }
  }
  const at = line.lastIndexOf('@')
  if (at > 0) {
    const [host, port] = line.slice(at + 1).split(':')
    const cred = line.slice(0, at)
    const i = cred.indexOf(':')
    if (!host || !isPort(port ?? '')) return null
    return { protocol: current, host, port, user: i < 0 ? cred : cred.slice(0, i), pass: i < 0 ? '' : cred.slice(i + 1) }
  }
  const parts = line.split(':')
  if (parts.length >= 2 && parts[0] && isPort(parts[1])) {
    return { protocol: current, host: parts[0], port: parts[1], user: parts[2] ?? '', pass: parts.slice(3).join(':') }
  }
  return null
}

/** Адрес для программы; null, пока сервер или порт не заполнены. Логин и пароль кодируются, чтобы спецсимволы не ломали адрес. */
export function buildProxyUrl(f: ProxyForm): string | null {
  const host = f.host.trim()
  if (!host || !isPort(f.port.trim())) return null
  const auth = f.user ? `${encodeURIComponent(f.user)}${f.pass ? `:${encodeURIComponent(f.pass)}` : ''}@` : ''
  return `${f.protocol}://${auth}${host}:${f.port.trim()}`
}

/** Итоговая строка для показа: пароль скрыт. */
export function previewProxy(f: ProxyForm): string {
  const host = f.host.trim()
  if (!host || !f.port.trim()) return ''
  const auth = f.user ? `${f.user}${f.pass ? ':••••••' : ''}@` : ''
  return `${f.protocol.toUpperCase()}://${auth}${host}:${f.port.trim()}`
}
