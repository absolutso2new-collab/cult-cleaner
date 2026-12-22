import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { BrowserWindow } from 'electron'
import { app, nativeImage, shell } from 'electron'
import type {
  DeleteLeftoversResult,
  InstalledApp,
  LeftoverResult,
  StartResult
} from '@shared/types'
import {
  findAppByKey,
  findLeftovers,
  isLeftoverRoot,
  resolveUninstallCommand
} from './apps'
import { isProtectedPath } from './system'

const iconCache = new Map<string, Promise<string | null>>()

/*
 * Windows shell icon extraction is surprisingly heavy (tens of milliseconds,
 * sometimes a quarter of a second per file). The Apps page mounts every visible
 * row at once, so without a cap Chromium asks for dozens of icons in parallel
 * and the main process spikes. Four at a time keeps the list filling smoothly
 * and leaves the UI thread alone.
 */
const ICON_CONCURRENCY = 4
let iconActive = 0
const iconWaiting: Array<() => void> = []

function withIconSlot<T>(run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = (): void => {
      iconActive++
      run()
        .then(resolve, reject)
        .finally(() => {
          iconActive--
          const next = iconWaiting.shift()
          if (next) next()
        })
    }
    if (iconActive < ICON_CONCURRENCY) start()
    else iconWaiting.push(start)
  })
}

/**
 * Значок, который Windows подставляет любому файлу без своей иконки: белый листок. Приложениям с таким значком
 * лучше показать нашу плитку-заглушку, чем белый квадрат посреди тёмного списка.
 */
let genericIcon: Promise<string | null> | null = null
function getGenericIcon(): Promise<string | null> {
  genericIcon ??= app
    .getFileIcon('C:\\__cult_cleaner_no_such_file__.zzz', { size: 'normal' })
    .then((image) => (image.isEmpty() ? null : image.toDataURL()))
    .catch(() => null)
  return genericIcon
}

export function getAppIconDataUrl(displayIcon: string | undefined): Promise<string | null> {
  const path = cleanIconPath(displayIcon)
  if (!path || !existsSync(path)) return Promise.resolve(null)
  const cached = iconCache.get(path)
  if (cached) return cached

  const promise = withIconSlot(async () => {
    try {
      // Для самих файлов .ico оболочка Windows отдаёт общий значок, поэтому читаем рисунок из файла.
      if (path.toLowerCase().endsWith('.ico')) {
        const ico = nativeImage.createFromPath(path)
        return ico.isEmpty() ? null : ico.resize({ width: 48, quality: 'best' }).toDataURL()
      }
      const image = await app.getFileIcon(path, { size: 'normal' })
      if (image.isEmpty()) return null
      const url = image.toDataURL()
      return url === (await getGenericIcon()) ? null : url
    } catch {
      return null
    }
  })
  iconCache.set(path, promise)
  return promise
}

function cleanIconPath(displayIcon: string | undefined): string | null {
  if (!displayIcon) return null
  const raw = displayIcon.split(',')[0].trim().replace(/^"|"$/g, '')
  if (!raw) return null
  return raw.replace(/%([^%]+)%/g, (_match, name: string) => process.env[name] ?? `%${name}%`)
}

/** Blocks obviously system-critical entries that survived the registry filter. */
function isProtectedApp(appToCheck: InstalledApp): boolean {
  const name = appToCheck.name.toLowerCase()
  const publisher = appToCheck.publisher?.toLowerCase() ?? ''
  if (publisher.includes('microsoft corporation') && name.includes('windows')) return true
  return false
}

/**
 * Re-resolves the app from the registry (so the renderer can never target
 * arbitrary data), then launches its uninstaller. When the uninstaller exits,
 * leftover folders are detected and streamed back to the renderer.
 */
export async function startUninstall(
  win: BrowserWindow,
  requestedApp: InstalledApp
): Promise<StartResult> {
  const realApp = await findAppByKey(requestedApp.key)
  if (!realApp) {
    return { ok: false, error: 'Приложение не найдено в реестре.' }
  }
  if (isProtectedApp(realApp)) {
    return { ok: false, error: 'Системный компонент нельзя удалить.' }
  }
  if (!realApp.uninstallString && !realApp.isMsi) {
    return { ok: false, error: 'Для этого приложения недоступен деинсталлятор.' }
  }

  try {
    const { exe, args } = resolveUninstallCommand(realApp)
    const child = spawn(exe, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    })
    child.unref()

    child.on('error', (error) => {
      sendLeftover(win, {
        appKey: realApp.key,
        leftovers: [],
        error: `Не удалось запустить деинсталлятор: ${error.message}`
      })
    })

    child.on('exit', () => {
      // Give the uninstaller a moment to finish writing files, then scan.
      setTimeout(() => {
        void findLeftovers(realApp).then(
          (leftovers) => sendLeftover(win, { appKey: realApp.key, leftovers }),
          (error) =>
            sendLeftover(win, {
              appKey: realApp.key,
              leftovers: [],
              error: error instanceof Error ? error.message : String(error)
            })
        )
      }, 3000)
    })

    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function sendLeftover(win: BrowserWindow, result: LeftoverResult): void {
  if (!win.isDestroyed()) win.webContents.send('apps:leftover-result', result)
}

export async function deleteLeftovers(
  paths: string[],
  permanent?: boolean
): Promise<DeleteLeftoversResult> {
  const deleted: string[] = []
  const failed: string[] = []
  
  for (const rawPath of paths) {
    const abs = resolve(rawPath)
    // Strict: must be a leftover root path AND not a protected system path.
    if (isProtectedPath(abs) || !isLeftoverRoot(abs)) {
      failed.push(rawPath)
      console.warn(`[Uninstaller] Skipped (protected or invalid leftover): ${rawPath}`)
      continue
    }
    
    try {
      // Remove read-only attribute on Windows before deletion
      const { chmod, rm } = await import('node:fs/promises')
      try {
        await chmod(abs, 0o666)
      } catch {
        // If chmod fails, try deletion anyway
      }
      
      if (permanent) {
        await rm(abs, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      } else {
        await shell.trashItem(abs)
      }
      deleted.push(rawPath)
    } catch (error: unknown) {
      const errCode = error && typeof error === 'object' && 'code' in error ? error.code : null
      console.warn(`[Uninstaller] Failed to delete leftover (${errCode || 'unknown'}): ${rawPath}`)
      failed.push(rawPath)
    }
  }
  
  return { ok: failed.length === 0, deleted, failed }
}
