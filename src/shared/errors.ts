/**
 * Превращает сырой текст ошибки (вывод PowerShell, стек Node, коды Windows) в короткую фразу для человека.
 * Используется и в главном процессе (ответы IPC), и в окне (последний рубеж перед показом сообщения),
 * поэтому пользователь никогда не увидит `Command failed: powershell.exe ...`.
 */

export interface HumanError {
  text: string
  /** Причина в нехватке прав: к сообщению стоит добавить кнопку «Запустить от администратора». */
  needsAdmin: boolean
}

const ADMIN_RE =
  /access is denied|accessdenied|permissiondenied|unauthorizedaccess|0x80070005|requires elevation|requested operation requires|отказано в доступе|доступ запрещ|отказано в разрешении|нужны права администратора|требуются права администратора|недостаточно прав|\bEPERM\b|\bEACCES\b/i

const RAW_RE =
  /command failed|powershell|categoryinfo|fullyqualifiederrorid|\bat line:\d+|\bat <scriptblock>|\n\s+at\s|\bat .+\(.+:\d+:\d+\)|error invoking remote method|\bENOENT\b|\bEBUSY\b|\bEPERM\b|\bEACCES\b|\bETIMEDOUT\b|\bEEXIST\b|\bENOTEMPTY\b|\bEMFILE\b|spawn |exit code|0x[0-9a-f]{8}|\.exe['"\s]|-NoProfile|-NonInteractive|\[Console\]|Exception/i

const IPC_PREFIX_RE = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i

/** @param what что пытались сделать, в родительном падеже после «для»: «изменения службы». */
export function humanizeError(raw: unknown, what = 'этого действия'): HumanError {
  let text = (raw instanceof Error ? raw.message : String(raw ?? '')).trim()
  text = text.replace(IPC_PREFIX_RE, '').trim()
  if (!text) return { text: 'Не удалось выполнить действие. Попробуйте ещё раз', needsAdmin: false }

  if (ADMIN_RE.test(text)) {
    // Фраза уже собрана нами с точным указанием, что менялось: не затираем её общей.
    const done = /^Недостаточно прав для .{3,60}\. Запустите программу от имени администратора$/.test(text)
    return { text: done ? text : `Недостаточно прав для ${what}. Запустите программу от имени администратора`, needsAdmin: true }
  }

  // Уже человеческая фраза (написана нами): короткая, на русском, без технических следов.
  const looksHuman = !RAW_RE.test(text) && !text.includes('\n') && text.length <= 180 && /[А-Яа-яЁё]/.test(text)
  if (looksHuman) return { text, needsAdmin: false }

  if (/timed out|etimedout|killed|превышено время|timeout/i.test(text)) {
    return { text: 'Операция заняла слишком много времени. Попробуйте ещё раз', needsAdmin: false }
  }
  if (/\bEBUSY\b|being used by another process|занят другим процессом|используется другим процессом/i.test(text)) {
    return { text: 'Файл сейчас занят другой программой. Закройте её и повторите', needsAdmin: false }
  }
  if (/\bENOENT\b|cannot find|objectnotfound|nosuchservice|no service found|не удается найти|не удалось найти|не найден/i.test(text)) {
    return { text: 'Объект не найден: возможно, он уже удалён или изменён', needsAdmin: false }
  }
  if (/\bENOSPC\b|not enough space|недостаточно места/i.test(text)) {
    return { text: 'Не хватает места на диске', needsAdmin: false }
  }
  if (/network|fetch failed|getaddrinfo|ECONN|ENOTFOUND|offline/i.test(text)) {
    return { text: 'Нет связи с сервером. Проверьте подключение к интернету', needsAdmin: false }
  }
  return { text: 'Не удалось выполнить действие. Попробуйте ещё раз', needsAdmin: false }
}

/** Ответы IPC вида `{ ok:false, error }`: чистит текст, не трогая остальные поля. */
export function sanitizeResult<T>(value: T, what?: string): T {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const rec = value as Record<string, unknown>
  if (rec.ok === false && typeof rec.error === 'string') {
    const h = humanizeError(rec.error, what)
    return { ...rec, error: h.text, ...(h.needsAdmin ? { needsAdmin: true } : {}) } as T
  }
  return value
}
