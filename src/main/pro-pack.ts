import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { canEncrypt, readSecretFile, removeSecretFile, writeSecretFile } from './secret-store'
import type { Op } from './tweak-catalog'

/**
 * Определения PRO-твиков (что именно они меняют в системе) приходят с сервера только по действующей лицензии.
 * Скачанный набор хранится зашифрованным (DPAPI) и работает без интернета.
 *
 * На диске: safeStorage на Windows — это AES-256-GCM с мастер-ключом, защищённым DPAPI учётной записи.
 * В памяти: расшифрованный набор не держим целиком. После чтения файла каждое определение твика запечатывается
 * AES-256-GCM случайным ключом процесса и лежит как Buffer; открывается только на время вызова (`packOps`),
 * открытые байты сразу затираются `fill(0)`. Строку JS затереть нельзя, поэтому открытый текст живёт
 * ровно столько, сколько нужно на разбор, а возвращаемые операции — пока твик применяется или читается.
 *
 * Так как это данные, по которым программа правит реестр и службы, сервер подписывает их, а клиент перед
 * сохранением проверяет форму каждой операции и отвергает опасные области реестра.
 */
const FILE = 'cc-pro-pack.bin'

interface Pack {
  version: number
  tweaks: Record<string, Op[]>
}

/** Набор в запечатанном виде: id твика → iv(12) + tag(16) + шифртекст. */
interface Sealed {
  version: number
  blobs: Map<string, Buffer>
}

const sessionKey = randomBytes(32)
let pack: Sealed | null | undefined // undefined: ещё не читали

function seal(ops: Op[]): Buffer {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', sessionKey, iv)
  const plain = Buffer.from(JSON.stringify(ops), 'utf8')
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  plain.fill(0)
  return Buffer.concat([iv, cipher.getAuthTag(), body])
}

function open(blob: Buffer): Op[] | null {
  const decipher = createDecipheriv('aes-256-gcm', sessionKey, blob.subarray(0, 12))
  decipher.setAuthTag(blob.subarray(12, 28))
  const first = decipher.update(blob.subarray(28))
  const last = decipher.final()
  const plain = Buffer.concat([first, last])
  try {
    return JSON.parse(plain.toString('utf8')) as Op[]
  } catch {
    return null
  } finally {
    first.fill(0)
    last.fill(0)
    plain.fill(0)
  }
}

function sealPack(p: Pack): Sealed {
  const blobs = new Map<string, Buffer>()
  for (const [id, ops] of Object.entries(p.tweaks)) blobs.set(id, seal(ops))
  return { version: p.version, blobs }
}

const HIVES = new Set(['HKLM', 'HKCU'])
const NAME = /^[^\\/\u0000-\u001f]{0,200}$/
const REG_PATH = /^[A-Za-z0-9_ .,&#@+(){}\\-]{1,260}$/
const SVC_NAME = /^[A-Za-z0-9_.-]{1,80}$/
const TASK_PATH = /^\\[A-Za-z0-9_ .,(){}\\-]{1,260}$/
/** Области, которые программа не должна менять ни одним твиком: автозапуск, подмена запуска, вход в систему, защита, службы целиком. */
const FORBIDDEN =
  /(\\Run(Once)?(Ex|Services)?(\\|$)|Image File Execution Options|\\Winlogon|AppInit_DLLs|\\Userinit|\\Windows Defender|\\Policies\\Microsoft\\Windows Defender|\\Control\\Lsa|\\SafeBoot|\\Control\\Session Manager\\(BootExecute|PendingFileRenameOperations)|\\Services\\[^\\]+\\(ImagePath|DLL|Parameters\\ServiceDll)|\\Shell Folders|\\Environment$)/i

const isScalar = (v: unknown): boolean =>
  v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff) || (typeof v === 'string' && v.length <= 200)

function validOp(op: unknown): op is Op {
  if (!op || typeof op !== 'object') return false
  const o = op as Record<string, unknown>
  switch (o.k) {
    case 'reg':
      return (
        typeof o.h === 'string' && HIVES.has(o.h) &&
        typeof o.p === 'string' && REG_PATH.test(o.p) && !FORBIDDEN.test(o.p) &&
        typeof o.n === 'string' && NAME.test(o.n) &&
        (o.t === 'DWord' || o.t === 'String') &&
        isScalar(o.on) && isScalar(o.off)
      )
    case 'svc':
      return Array.isArray(o.names) && o.names.length >= 1 && o.names.length <= 20 && o.names.every((n) => typeof n === 'string' && SVC_NAME.test(n))
    case 'task':
      return Array.isArray(o.paths) && o.paths.length >= 1 && o.paths.length <= 30 && o.paths.every((p) => typeof p === 'string' && TASK_PATH.test(p))
    case 'key':
      return (
        typeof o.h === 'string' && HIVES.has(o.h) &&
        typeof o.p === 'string' && REG_PATH.test(o.p) && !FORBIDDEN.test(o.p) &&
        typeof o.root === 'string' && REG_PATH.test(o.root) && !FORBIDDEN.test(o.root)
      )
    case 'hibernate':
      return true
    default:
      return false
  }
}

/** Проверяет присланный набор. `known` — id твиков, которые в самой программе помечены как PRO: чужие id отбрасываются. */
export function validatePack(raw: unknown, known: Set<string>): Pack | null {
  if (!raw || typeof raw !== 'object') return null
  const { version, tweaks } = raw as { version?: unknown; tweaks?: unknown }
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return null
  if (!tweaks || typeof tweaks !== 'object' || Array.isArray(tweaks)) return null
  const out: Record<string, Op[]> = {}
  for (const [id, ops] of Object.entries(tweaks as Record<string, unknown>)) {
    if (!known.has(id)) continue
    if (!Array.isArray(ops) || ops.length === 0 || ops.length > 40 || !ops.every(validOp)) return null
    out[id] = ops as Op[]
  }
  return { version, tweaks: out }
}

function load(): Sealed | null {
  if (pack !== undefined) return pack
  pack = null
  const stored = readSecretFile(FILE)
  if (stored === 'bad') removeSecretFile(FILE)
  else if (stored !== 'missing') {
    try {
      const parsed = JSON.parse(stored.text) as Pack
      if (typeof parsed.version === 'number' && parsed.tweaks) pack = sealPack(parsed)
    } catch {
      removeSecretFile(FILE)
    }
  }
  return pack
}

export const packVersion = (): number => load()?.version ?? 0

/** Определения операций твика из сохранённого набора (для показа состояния и отката; включать по ним нужно через проверку PRO). */
export function packOps(id: string): Op[] | null {
  const blob = load()?.blobs.get(id)
  return blob ? open(blob) : null
}

/** Принимает уже проверенную подписью и формой версию набора. */
export function storePack(next: Pack): void {
  pack = sealPack(next)
  if (canEncrypt()) writeSecretFile(FILE, JSON.stringify(next))
}
