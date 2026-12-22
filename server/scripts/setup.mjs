// Первичная настройка: ключ подписи лицензий, секреты для локального запуска и продакшна,
// публичный ключ для клиента. Безопасно запускать повторно — существующий ключ не меняется.
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const devVarsPath = join(root, '.dev.vars')
const prodPath = join(root, 'secrets.prod.json')
const pubKeyPath = join(root, '..', 'src', 'main', 'license-pubkey.ts')

const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const password = () => [...randomBytes(22)].map((b) => ALPHABET[b % ALPHABET.length]).join('')
const secret = (n) => randomBytes(n).toString('base64')

function parseVars(path) {
  const out = {}
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const i = line.indexOf('=')
    if (i > 0 && !line.startsWith('#')) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}

let existing = existsSync(devVarsPath) ? parseVars(devVarsPath) : {}
let prod = existsSync(prodPath) ? JSON.parse(readFileSync(prodPath, 'utf8')) : {}

let privateKeyB64 = existing.LICENSE_PRIVATE_KEY || prod.LICENSE_PRIVATE_KEY
if (!privateKeyB64) {
  const { privateKey } = generateKeyPairSync('ed25519')
  privateKeyB64 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
  console.log('Создан новый ключ подписи лицензий (Ed25519).')
}
const hwidSalt = existing.HWID_SALT || prod.HWID_SALT || secret(24)

if (!existsSync(devVarsPath)) {
  const dev = {
    ADMIN_PASSWORD: password(),
    SESSION_SECRET: secret(32),
    LICENSE_PRIVATE_KEY: privateKeyB64,
    HWID_SALT: hwidSalt,
    ADMIN_API_TOKEN: secret(24).replace(/[+/=]/g, 'x')
  }
  writeFileSync(devVarsPath, Object.entries(dev).map(([k, v]) => `${k}=${v}`).join('\n') + '\n')
  console.log('Создан .dev.vars (локальные секреты).')
}

if (!existsSync(prodPath)) {
  const p = {
    ADMIN_PASSWORD: password(),
    SESSION_SECRET: secret(32),
    LICENSE_PRIVATE_KEY: privateKeyB64,
    HWID_SALT: hwidSalt,
    ADMIN_API_TOKEN: secret(24).replace(/[+/=]/g, 'x')
  }
  writeFileSync(prodPath, JSON.stringify(p, null, 2) + '\n')
  console.log('Создан secrets.prod.json (секреты для продакшна).')
}

// Публичный ключ нужен клиенту, чтобы проверять подпись токена.
const publicKeyB64 = createPublicKey(createPrivateKey({ key: Buffer.from(privateKeyB64, 'base64'), format: 'der', type: 'pkcs8' }))
  .export({ format: 'der', type: 'spki' })
  .toString('base64')

writeFileSync(
  pubKeyPath,
  `// Сгенерировано server/scripts/setup.mjs. Публичный ключ проверки лицензий (Ed25519, SPKI, base64).\n` +
    `// Это НЕ секрет: приватный ключ хранится только на сервере.\n` +
    `export const LICENSE_PUBLIC_KEY_SPKI_B64 = '${publicKeyB64}'\n`
)

console.log('Публичный ключ записан в src/main/license-pubkey.ts')
console.log('\nПароль админки: server/.dev.vars (локально) и server/secrets.prod.json (продакшн).')
console.log('Эти файлы в .gitignore. Никому их не отправляйте.')
