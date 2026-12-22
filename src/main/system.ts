import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { statfs } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { runPs } from './ps-host'
import type { DriveInfo, RestorePointResult } from '@shared/types'

const execFileAsync = promisify(execFile)

/** Подписи дисков (метки томов). Узнаём один раз за запуск через общий PowerShell, не задерживая список дисков. */
let driveLabels: Record<string, string> = {}
let labelsLoadedAt = 0
let labelsInflight: Promise<void> | null = null

export function loadDriveLabels(): Promise<void> {
  if (labelsInflight) return labelsInflight
  if (labelsLoadedAt && Date.now() - labelsLoadedAt < 10 * 60_000) return Promise.resolve()
  labelsInflight = runPs(
    "Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -in 2,3 } | ForEach-Object { $_.DeviceID + '|' + $_.VolumeName }",
    10_000
  )
    .then((out) => {
      const map: Record<string, string> = {}
      for (const line of out.split(/\r?\n/)) {
        const at = line.indexOf('|')
        if (at > 0) map[line.slice(0, at).trim().toUpperCase()] = line.slice(at + 1).trim()
      }
      driveLabels = map
      labelsLoadedAt = Date.now()
    })
    .catch(() => {})
    .finally(() => {
      labelsInflight = null
    })
  return labelsInflight
}

const DRIVE_PROBE_MS = 1500
const DRIVE_LETTERS = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('') // A и B заняты под дискеты

async function probeDrive(letter: string): Promise<DriveInfo | null> {
  const rootPath = `${letter}:\\`
  try {
    // Отключённый сетевой диск может отвечать десятки секунд: ждём не дольше DRIVE_PROBE_MS.
    const stats = await Promise.race([
      statfs(rootPath),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), DRIVE_PROBE_MS).unref())
    ])
    const bsize = stats.bsize || 4096
    const size = Number(stats.blocks) * bsize
    if (size <= 0) return null
    const name = driveLabels[`${letter}:`]
    const label = name
      ? `${name} (${letter}:)`
      : letter === 'C'
        ? 'Системный диск (C:)'
        : `Локальный диск (${letter}:)`
    return { id: rootPath, label, size, free: Number(stats.bavail) * bsize }
  } catch {
    return null // такой буквы нет
  }
}

let drivesCache: { at: number; value: DriveInfo[] } | null = null

export async function listDrives(): Promise<DriveInfo[]> {
  if (drivesCache && Date.now() - drivesCache.at < 5_000) return drivesCache.value
  const probed = await Promise.all(DRIVE_LETTERS.map(probeDrive))
  const value = probed.filter((d): d is DriveInfo => d !== null)
  drivesCache = { at: Date.now(), value }
  void loadDriveLabels()
  return value
}

/** Запущена ли программа с правами администратора. Права не меняются, пока процесс жив, поэтому проверяем один раз. */
let elevatedCache: Promise<boolean> | null = null
export function isElevatedAdmin(): Promise<boolean> {
  elevatedCache ??= execFileAsync('net.exe', ['session'], { windowsHide: true, timeout: 3000 }).then(
    () => true,
    () => false
  )
  return elevatedCache
}

/**
 * Directories that must NEVER be deleted themselves or whose subtrees are strictly protected.
 */
const EXACT_PROTECTED_ROOTS = new Set([
  'c:\\',
  'd:\\',
  'e:\\',
  'c:\\program files',
  'c:\\program files (x86)',
  'c:\\programdata',
  'c:\\users',
  'c:\\users\\default',
  'c:\\users\\default user',
  'c:\\users\\all users',
  'c:\\users\\public'
])

// Subpaths inside Program Files that are critical Windows components
const PROTECTED_SUBPATHS = [
  'c:\\windows',
  'c:\\program files\\windows defender',
  'c:\\program files\\windows nt',
  'c:\\program files\\windows mail',
  'c:\\program files\\windows media player',
  'c:\\program files\\windowsphotoviewer',
  'c:\\program files\\internet explorer',
  'c:\\program files (x86)\\windows defender',
  'c:\\program files (x86)\\windows nt',
  'c:\\program files (x86)\\windows mail',
  'c:\\program files (x86)\\windows media player',
  'c:\\program files (x86)\\internet explorer',
  'c:\\program files\\common files\\system',
  'c:\\program files (x86)\\common files\\system'
]

function getDynamicRoots(): { exact: Set<string>; subtrees: string[] } {
  const exact = new Set(EXACT_PROTECTED_ROOTS)
  const subtrees = [...PROTECTED_SUBPATHS]

  const addExact = (p: string | undefined): void => {
    if (p) exact.add(resolve(p).toLowerCase().replace(/\\+$/, ''))
  }
  const addSubtree = (p: string | undefined): void => {
    if (p) subtrees.push(resolve(p).toLowerCase().replace(/\\+$/, ''))
  }

  addExact(process.env.ProgramFiles)
  addExact(process.env['ProgramFiles(x86)'])
  addExact(process.env.ProgramData)
  addSubtree(process.env.SystemRoot)

  if (process.env.USERPROFILE) {
    const userProfile = resolve(process.env.USERPROFILE).toLowerCase().replace(/\\+$/, '')
    exact.add(userProfile) // Never delete the current user's profile folder itself!
    const usersDir = dirname(userProfile)
    exact.add(usersDir)
    exact.add(join(usersDir, 'Default').toLowerCase())
    exact.add(join(usersDir, 'Default User').toLowerCase())
    exact.add(join(usersDir, 'Public').toLowerCase())
  }

  return { exact, subtrees }
}

/**
 * Returns true if targetPath is a protected system directory or root.
 * NOTE: App subdirectories like "C:\Program Files\SomeApp" are allowed to be deleted!
 */
export function isProtectedPath(targetPath: string): boolean {
  const abs = resolve(targetPath).toLowerCase().replace(/\\+$/, '')
  // Drive roots: "c:", "c:\", "d:"
  if (abs.length <= 3 && (abs.endsWith(':') || abs.endsWith(':\\'))) return true

  const { exact, subtrees } = getDynamicRoots()

  // Exact root match (e.g. "C:\Program Files", "C:\Users\username")
  if (exact.has(abs)) return true

  // Subtree protection (e.g. C:\Windows or C:\Program Files\Windows Defender)
  for (const root of subtrees) {
    if (abs === root || abs.startsWith(root + sep)) return true
  }

  return false
}

/** Create a Windows System Restore Point via PowerShell / WMI */
export async function createSystemRestorePoint(description: string): Promise<RestorePointResult> {
  const isAdmin = await isElevatedAdmin()
  if (!isAdmin) {
    return {
      ok: false,
      error: 'Для создания точки восстановления требуются права администратора.'
    }
  }

  try {
    const safeDesc = description.replace(/['"\\]/g, '').slice(0, 80) || 'Cult Cleaner Restore Point'
    const script = [
      'Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force;',
      'Enable-ComputerRestore -Drive "C:\\" -ErrorAction SilentlyContinue;',
      // Allow frequent restore points by resetting frequency limit in registry
      'Set-ItemProperty -Path "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore" -Name "SystemRestorePointCreationFrequency" -Value 0 -Type DWord -Force -ErrorAction SilentlyContinue;',
      `Checkpoint-Computer -Description "${safeDesc}" -RestorePointType "MODIFY_SETTINGS" -ErrorAction Stop`
    ].join(' ')

    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 30000 }
    )
    return { ok: true }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (/disabled|0x80042306|0x80042308/i.test(msg)) {
      return { ok: false, error: 'Служба защиты системы (System Restore) отключена в параметрах Windows.' }
    }
    return { ok: false, error: msg }
  }
}
