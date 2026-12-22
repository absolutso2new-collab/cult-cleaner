import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { CrashInfo, DeleteCrashResult } from '@shared/types'

const MINIDUMP_DIR = 'C:\\Windows\\Minidump'

async function listDumps(): Promise<string[]> {
  try {
    const entries = await readdir(MINIDUMP_DIR)
    return entries.filter((name) => name.toLowerCase().endsWith('.dmp'))
  } catch {
    return []
  }
}

export async function getCrashInfo(): Promise<CrashInfo> {
  const dumps = await listDumps()
  if (dumps.length === 0) {
    // Empty or inaccessible — distinguish between "no crashes" and "no access".
    try {
      await readdir(MINIDUMP_DIR)
      return { ok: true, count: 0, bytes: 0 }
    } catch {
      return {
        ok: false,
        count: 0,
        bytes: 0,
        error: 'Нет доступа к папке C:\\Windows\\Minidump (нужны права администратора).'
      }
    }
  }

  let bytes = 0
  for (const name of dumps) {
    try {
      bytes += (await stat(join(MINIDUMP_DIR, name))).size
    } catch {
      // Skip files that disappeared between listing and stat.
    }
  }
  return { ok: true, count: dumps.length, bytes }
}

export async function deleteCrashDumps(): Promise<DeleteCrashResult> {
  const dumps = await listDumps()
  if (dumps.length === 0) return { ok: true, deleted: 0, failed: 0 }

  let deleted = 0
  let failed = 0
  for (const name of dumps) {
    const target = join(MINIDUMP_DIR, name)
    try {
      await rm(target, { force: true })
      deleted++
    } catch {
      failed++
    }
  }
  if (deleted === 0 && failed > 0) {
    return { ok: false, deleted, failed, error: 'Требуются права администратора.' }
  }
  return { ok: failed === 0, deleted, failed }
}
