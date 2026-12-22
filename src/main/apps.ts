import { spawn } from 'node:child_process'
import { readdir, stat } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type { InstalledApp, LeftoverFolder } from '@shared/types'
import { sumDirSize } from './fs-utils'

const UNINSTALL_ROOTS = [
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
]

export async function listInstalledApps(): Promise<InstalledApp[]> {
  const settled = await Promise.allSettled(UNINSTALL_ROOTS.map(queryUninstallHive))
  const apps: InstalledApp[] = []
  for (const result of settled) {
    if (result.status === 'rejected') continue
    for (const [key, values] of parseRegOutput(result.value)) {
      const app = toInstalledApp(key, values)
      if (app) apps.push(app)
    }
  }
  return apps
}

export async function findAppByKey(key: string): Promise<InstalledApp | null> {
  const apps = await listInstalledApps()
  return apps.find((app) => app.key === key) ?? null
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return
  spawn('taskkill.exe', ['/pid', String(pid), '/t', '/f'], { windowsHide: true })
}

function queryUninstallHive(root: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const command = `chcp 65001 >nul & reg query ${root} /s`
    const child = spawn('cmd.exe', ['/d', '/c', command], { windowsHide: true })
    const chunks: Buffer[] = []
    const timeout = setTimeout(() => {
      killProcessTree(child.pid)
      reject(new Error(`reg query timed out for ${root}`))
    }, 30000)

    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.on('error', (error) => {
      clearTimeout(timeout)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timeout)
      if (code !== 0) {
        reject(new Error(`reg query exited with code ${code}`))
        return
      }
      resolvePromise(Buffer.concat(chunks).toString('utf8'))
    })
  })
}

function parseRegOutput(output: string): Map<string, Record<string, string>> {
  const apps = new Map<string, Record<string, string>>()
  let current: string | null = null
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('HKEY_')) {
      current = line.trim()
      apps.set(current, {})
      continue
    }
    if (!current) continue
    const match = line.match(
      /^\s*(.+?)\s+(REG_SZ|REG_EXPAND_SZ|REG_DWORD|REG_MULTI_SZ|REG_BINARY)\s+(.*)$/
    )
    if (!match) continue
    const name = match[1]
    let value = match[3]
    if (match[2] === 'REG_DWORD') {
      value = String(Number.parseInt(value.replace(/^0x/, ''), 16) || 0)
    }
    apps.get(current)![name] = value
  }
  return apps
}

function toInstalledApp(key: string, values: Record<string, string>): InstalledApp | null {
  const displayName = values.DisplayName?.trim()
  if (!displayName) return null
  if (values.SystemComponent === '1') return null
  if (values.ParentKeyName) return null

  const releaseType = values.ReleaseType ?? ''
  if (/update|security|hotfix/i.test(releaseType)) return null
  if (/^KB\d{6,}/.test(displayName)) return null
  if (/^(Update for|Security Update|Hotfix|Cumulative Update|Service Pack)/i.test(displayName)) {
    return null
  }

  const uninstallString = values.UninstallString?.trim() || ''
  const isMsi = uninstallString.toLowerCase().includes('msiexec') || values.WindowsInstaller === '1'
  const installLocation = values.InstallLocation?.trim() || undefined

  return {
    key,
    name: displayName,
    version: values.DisplayVersion?.trim() || undefined,
    publisher: values.Publisher?.trim() || undefined,
    installDate: values.InstallDate?.trim() || undefined,
    sizeKb: values.EstimatedSize ? Number(values.EstimatedSize) || undefined : undefined,
    uninstallString: uninstallString || undefined,
    displayIcon: values.DisplayIcon?.trim() || undefined,
    isMsi,
    installLocation
  }
}

export function expandEnv(input: string): string {
  return input.replace(/%([^%]+)%/g, (_match, name: string) => process.env[name] ?? `%${name}%`)
}

export function parseCommandLine(commandLine: string): { exe: string; args: string[] } {
  const trimmed = commandLine.trim()
  if (!trimmed) return { exe: '', args: [] }

  if (trimmed.startsWith('"')) {
    const endQuote = trimmed.indexOf('"', 1)
    if (endQuote !== -1) {
      const exe = trimmed.slice(1, endQuote)
      const rest = trimmed.slice(endQuote + 1).trim()
      const args: string[] = []
      const pattern = /"([^"]*)"|(\S+)/g
      let match: RegExpExecArray | null
      while ((match = pattern.exec(rest)) !== null) {
        args.push(match[1] ?? match[2])
      }
      return { exe, args }
    }
  }

  const exeMatch = trimmed.match(/^(.*?\.(?:exe|bat|cmd))(?:\s+(.*))?$/i)
  if (exeMatch) {
    const exe = exeMatch[1]
    const rest = (exeMatch[2] ?? '').trim()
    const args: string[] = []
    if (rest) {
      const pattern = /"([^"]*)"|(\S+)/g
      let match: RegExpExecArray | null
      while ((match = pattern.exec(rest)) !== null) {
        args.push(match[1] ?? match[2])
      }
    }
    return { exe, args }
  }

  const tokens: string[] = []
  const pattern = /"([^"]*)"|(\S+)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(trimmed)) !== null) {
    tokens.push(match[1] ?? match[2])
  }
  return { exe: tokens.shift() ?? '', args: tokens }
}

export function resolveUninstallCommand(app: InstalledApp): { exe: string; args: string[] } {
  if (app.isMsi) {
    const code = extractMsiCode(app)
    return { exe: 'msiexec.exe', args: ['/x', code] }
  }
  const parsed = parseCommandLine(expandEnv(app.uninstallString ?? ''))
  return { exe: parsed.exe, args: parsed.args }
}

function extractMsiCode(app: InstalledApp): string {
  const source = app.uninstallString ?? app.key
  const match = source.match(/\{([0-9A-Fa-f-]{36})\}/)
  if (match) return `{${match[1]}}`
  throw new Error(`Could not determine the MSI product code for "${app.name}".`)
}

interface LeftoverRoot {
  root: string
  source: string
}

function leftoverRoots(): LeftoverRoot[] {
  const roots: LeftoverRoot[] = []
  const add = (root: string | undefined, source: string): void => {
    if (root) roots.push({ root, source })
  }
  add(process.env.APPDATA, 'APPDATA')
  add(process.env.LOCALAPPDATA, 'LOCALAPPDATA')
  add(process.env.ProgramFiles, 'PROGRAMFILES')
  add(process.env['ProgramFiles(x86)'], 'PROGRAMFILESX86')
  add(process.env.ProgramData, 'PROGRAMDATA')
  return roots
}

export function isLeftoverRoot(targetPath: string): boolean {
  const abs = resolve(targetPath).toLowerCase()
  return leftoverRoots().some(({ root }) => {
    const normalized = resolve(root).toLowerCase().replace(/\\+$/, '')
    // Must be strictly INSIDE the root directory, never the root itself!
    return abs.startsWith(normalized + sep) && abs !== normalized
  })
}

/**
 * Top-level vendor directories that host MULTIPLE independent apps/products.
 * We must NEVER treat these root directories as a leftover of a single app!
 */
const PROTECTED_VENDORS = new Set([
  'google',
  'microsoft',
  'apple',
  'adobe',
  'nvidia',
  'amd',
  'intel',
  'razer',
  'corsair',
  'valve',
  'steam',
  'epic games',
  'ubisoft',
  'electronic arts',
  'ea games',
  'jetbrains',
  'mozilla',
  'oracle',
  'autodesk',
  'asus',
  'logitech',
  'sony',
  'tencent',
  'mail.ru',
  'yandex',
  'common files',
  'windows defender',
  'windows nt',
  'windows mail'
])

function sanitizeKeyword(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s*\((?:64-bit|32-bit|x64|x86)\)/g, '')
    .replace(/\s*v?\d+(\.\d+)+/g, '')
    .replace(/\s*(?:desktop|setup|community|client|player|edition|corporation|inc\.?|llc|gmbh)/g, '')
    .trim()
}

/**
 * Safely search for leftover folders without wiping vendor parent directories.
 */
export async function findLeftovers(app: InstalledApp): Promise<LeftoverFolder[]> {
  const primaryName = sanitizeKeyword(app.name)

  // Product-specific keywords (excluding generic vendor names)
  const productWords = primaryName
    .split(/\s+/)
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w.length >= 4 && !/^(the|and|for|with|pro|plus|free|edition)$/i.test(w))

  const specificKeywords = new Set<string>()
  if (primaryName.length >= 3 && !PROTECTED_VENDORS.has(primaryName)) {
    specificKeywords.add(primaryName)
  }
  const cleanFullName = app.name.toLowerCase().trim()
  if (cleanFullName.length >= 3 && !PROTECTED_VENDORS.has(cleanFullName)) {
    specificKeywords.add(cleanFullName)
  }

  for (const word of productWords) {
    if (!PROTECTED_VENDORS.has(word)) {
      specificKeywords.add(word)
    }
  }

  const found: LeftoverFolder[] = []
  const seenPaths = new Set<string>()

  // 1. Direct check of InstallLocation if specified in registry
  if (app.installLocation) {
    try {
      const loc = resolve(app.installLocation)
      if (isLeftoverRoot(loc)) {
        const locLower = loc.toLowerCase()
        const folderName = loc.split(/[\\/]/).pop()?.toLowerCase() || ''
        if (!PROTECTED_VENDORS.has(folderName)) {
          const stats = await stat(loc)
          if (stats.isDirectory() && !seenPaths.has(locLower)) {
            seenPaths.add(locLower)
            const sum = await sumDirSize(loc)
            if (sum.files > 0 || sum.bytes > 0) {
              found.push({ path: loc, name: loc.split(/[\\/]/).pop() || loc, size: sum.bytes, source: 'INSTALL_DIR' })
            }
          }
        }
      }
    } catch {}
  }

  // 2. Scan standard roots safely
  for (const { root, source } of leftoverRoots()) {
    let entries: Dirent[]
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const entryLower = entry.name.toLowerCase()

      // CASE A: The directory is a multi-product vendor folder (e.g., AppData\Local\Google)
      // DO NOT delete the vendor folder! Look inside it for the specific product!
      if (PROTECTED_VENDORS.has(entryLower)) {
        const vendorPath = join(root, entry.name)
        try {
          const subEntries = await readdir(vendorPath, { withFileTypes: true })
          for (const sub of subEntries) {
            if (!sub.isDirectory()) continue
            const subLower = sub.name.toLowerCase()
            const subMatches = Array.from(specificKeywords).some(
              (kw) => subLower === kw || subLower.startsWith(kw) || subLower.includes(kw)
            )
            if (subMatches) {
              const subPath = join(vendorPath, sub.name)
              const normSub = subPath.toLowerCase()
              if (!seenPaths.has(normSub)) {
                seenPaths.add(normSub)
                const sum = await sumDirSize(subPath)
                if (sum.files > 0 || sum.bytes > 0) {
                  found.push({ path: subPath, name: `${entry.name}\\${sub.name}`, size: sum.bytes, source })
                }
              }
            }
          }
        } catch {}
        continue
      }

      // CASE B: Regular application directory
      const matches = Array.from(specificKeywords).some((kw) => {
        return entryLower === kw || entryLower.startsWith(kw)
      })

      if (!matches) continue
      const path = join(root, entry.name)
      const norm = path.toLowerCase()
      if (seenPaths.has(norm)) continue
      seenPaths.add(norm)

      const sum = await sumDirSize(path)
      if (sum.files > 0 || sum.bytes > 0) {
        found.push({ path, name: entry.name, size: sum.bytes, source })
      }
    }
  }

  return found
}
