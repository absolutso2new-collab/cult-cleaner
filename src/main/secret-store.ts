import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getState, patchState } from './local-store'
import { maskSecret, revealSecret, wipeSecret, type MaskedSecret } from './memory-mask'

/**
 * Секреты программы. На диске лежат только в зашифрованном виде (Windows DPAPI через safeStorage):
 * прочитать файл можно лишь из этой же учётной записи Windows, а подменить его содержимое нельзя.
 *
 * В cc-secrets.bin теперь два секрета: личный ключ нейросети и сырой лицензионный ключ.
 * В cc-state.json остаётся только маска лицензионного ключа, сам ключ туда не пишется.
 * Открытыми строками секреты живут только в памяти процесса и только на время операции.
 */
export type KeyNote = 'lost' | 'memory' | null

export function canEncrypt(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

const path = (name: string): string => join(app.getPath('userData'), name)

export function writeSecretFile(name: string, text: string): boolean {
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const tmp = `${path(name)}.tmp`
    writeFileSync(tmp, safeStorage.encryptString(text))
    renameSync(tmp, path(name))
    return true
  } catch (error) {
    console.error(`[SecretStore] Не удалось сохранить ${name}:`, error)
    return false
  }
}

/** missing: файла нет; bad: файл есть, но расшифровать не вышло (другой профиль Windows или порча). */
export function readSecretFile(name: string): { text: string } | 'missing' | 'bad' {
  if (!existsSync(path(name))) return 'missing'
  try {
    return { text: safeStorage.decryptString(readFileSync(path(name))) }
  } catch {
    return 'bad'
  }
}

export function removeSecretFile(name: string): void {
  try {
    if (existsSync(path(name))) unlinkSync(path(name))
  } catch (error) {
    console.warn(`[SecretStore] Не удалось удалить ${name}:`, error)
  }
}

/* --------------------------- ключ нейросети и лицензия --------------------------- */

const KEY_FILE = 'cc-secrets.bin'
const BOX_VERSION = 2

interface SecretBox {
  v: number
  aiKey: string
  licenseKey: string
}

// Оба секрета живут в памяти не обычными строками, а Memory Masking: двумя раздельными
// Buffer-долями (см. memory-mask.ts). Собираются в строку только на время вызова.
let maskedAi: MaskedSecret | null = null
let maskedLicense: MaskedSecret | null = null
let loaded = false
let note: KeyNote = null

const setMaskedAi = (value: string): void => {
  wipeSecret(maskedAi)
  maskedAi = value ? maskSecret(value) : null
}

const setMaskedLicense = (value: string): void => {
  wipeSecret(maskedLicense)
  maskedLicense = value ? maskSecret(value) : null
}

/** Маска лицензионного ключа для cc-state.json и окна: CC-•••••-•••••-XXXXX. */
export function maskLicenseKey(value: string): string {
  const clean = (value || '').trim().toUpperCase()
  const tail = clean.replace(/[^A-Z0-9]/g, '').slice(-5)
  return tail ? `CC-•••••-•••••-${tail}` : ''
}

/** Маска — это не ключ: по ней нельзя восстановить исходное значение. */
export function isMaskedLicenseKey(value: string): boolean {
  return value.includes('•')
}

function parseBox(text: string): SecretBox {
  try {
    const parsed = JSON.parse(text) as Partial<SecretBox>
    if (
      parsed &&
      parsed.v === BOX_VERSION &&
      typeof parsed.aiKey === 'string' &&
      typeof parsed.licenseKey === 'string'
    ) {
      return { v: BOX_VERSION, aiKey: parsed.aiKey, licenseKey: parsed.licenseKey }
    }
  } catch {
    // Старый формат: в файле лежал один ключ нейросети открытой строкой.
  }
  return { v: BOX_VERSION, aiKey: text, licenseKey: '' }
}

/** Записывает оба секрета одним зашифрованным пакетом. Возвращает false, если DPAPI недоступен. */
function persist(): boolean {
  const aiKey = revealSecret(maskedAi)
  const licenseKey = revealSecret(maskedLicense)
  if (!aiKey && !licenseKey) {
    removeSecretFile(KEY_FILE)
    return true
  }
  if (!canEncrypt()) return false
  return writeSecretFile(KEY_FILE, JSON.stringify({ v: BOX_VERSION, aiKey, licenseKey }))
}

/** Первое обращение: читаем зашифрованный пакет и переносим старые открытые значения из cc-state.json. */
function load(): void {
  if (loaded) return
  loaded = true

  let box: SecretBox = { v: BOX_VERSION, aiKey: '', licenseKey: '' }
  let lost = false
  let memoryFallback = false
  const stored = readSecretFile(KEY_FILE)
  if (stored === 'bad') {
    removeSecretFile(KEY_FILE)
    lost = true
    patchState({ aiProvider: 'pollinations' })
  } else if (stored !== 'missing') {
    box = parseBox(stored.text)
    if (box.aiKey) setMaskedAi(box.aiKey)
    if (box.licenseKey) setMaskedLicense(box.licenseKey)
  }

  const state = getState()
  const legacyAi = (state.aiApiKey || '').trim()
  const currentLicense = state.license
  const stateKey = (currentLicense?.key || '').trim()
  const rawStateKey = stateKey && !isMaskedLicenseKey(stateKey) ? stateKey : ''

  if (legacyAi && !maskedAi) setMaskedAi(legacyAi)
  if (rawStateKey && !maskedLicense) setMaskedLicense(rawStateKey)

  // Если в cc-state.json ещё лежит открытый ключ (старая версия), переносим его в DPAPI
  // и заменяем в состоянии на маску. При недоступном DPAPI открытое значение не теряем.
  if (legacyAi || rawStateKey) {
    const saved = persist()
    if (saved) {
      patchState({
        aiApiKey: '',
        license: currentLicense
          ? { ...currentLicense, key: maskedLicense ? maskLicenseKey(revealSecret(maskedLicense)) : '' }
          : currentLicense
      })
    } else {
      if (legacyAi) {
        note = 'memory'
        memoryFallback = true
      }
      if (rawStateKey) {
        // Даже если DPAPI недоступен, открытый ключ лицензии в cc-state.json не оставляем:
        // он останется только в памяти до закрытия, после перезапуска потребуется активация.
        patchState({
          license: currentLicense
            ? { ...currentLicense, key: maskedLicense ? maskLicenseKey(revealSecret(maskedLicense)) : '' }
            : currentLicense
        })
      }
      console.warn('[SecretStore] не удалось перенести секреты в DPAPI; они останутся в памяти до закрытия')
    }
  }

  if (memoryFallback) note = 'memory'
  else if (maskedAi) note = null
  else if (lost) note = 'lost'
}

export function getAiKey(): string {
  load()
  return revealSecret(maskedAi)
}

export function getKeyNote(): KeyNote {
  load()
  return note
}

/** Сырой лицензионный ключ нужен только для отвязки устройства; в окно он не отдаётся. */
export function getLicenseKey(): string {
  load()
  return revealSecret(maskedLicense)
}

/** Сохраняет ключ нейросети (пустая строка удаляет). Возвращает false, если на диск записать не удалось. */
export function setAiKey(next: string): boolean {
  load()
  setMaskedAi(next)
  note = null
  if (!maskedAi && !maskedLicense) {
    removeSecretFile(KEY_FILE)
    return true
  }
  if (persist()) return true
  note = 'memory'
  return false
}

/** Сохраняет сырой лицензионный ключ в тот же DPAPI-пакет. Пустая строка удаляет его. */
export function setLicenseKey(next: string): boolean {
  load()
  setMaskedLicense(next)
  if (!maskedAi && !maskedLicense) {
    removeSecretFile(KEY_FILE)
    return true
  }
  if (persist()) return true
  console.warn('[SecretStore] не удалось сохранить ключ лицензии в DPAPI; он останется в памяти до закрытия')
  return false
}

/** Маска для показа в окне: ключ целиком наружу не уходит. */
export function maskKey(value: string): string {
  if (!value) return ''
  return value.length >= 12 ? `${value.slice(0, 4)}••••${value.slice(-4)}` : '••••'
}
