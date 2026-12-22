import { readFileSync, writeFileSync, statSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = process.cwd()
const TARGET = join(ROOT, 'PROJECT_SOURCES.txt')

const INCLUDE_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.json',
  '.css',
  '.html',
  '.bat',
  '.ps1',
  '.md'
])

const IGNORE_DIRS = new Set([
  'node_modules',
  'dist',
  'out',
  '.git',
  '.idea',
  '.vscode'
])

const IGNORE_FILES = new Set([
  'package-lock.json',
  'PROJECT_SOURCES.txt'
])

function scanDir(dir, fileList = []) {
  const entries = readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (IGNORE_DIRS.has(entry.name)) continue
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      scanDir(fullPath, fileList)
    } else if (entry.isFile()) {
      if (IGNORE_FILES.has(entry.name)) continue
      const ext = entry.name.includes('.') ? entry.name.slice(entry.name.lastIndexOf('.')) : ''
      if (INCLUDE_EXTS.has(ext)) {
        fileList.push(fullPath)
      }
    }
  }
  return fileList
}

const allFiles = scanDir(ROOT)
allFiles.sort()

let out = `================================================================================\n`
out += `CULT CLEANER / BOOSTERX PRO v2.45 — ПОЛНЫЙ СБОРНИК ИСХОДНОГО КОДА ПРОЕКТА\n`
out += `Сгенерировано: ${new Date().toISOString()}\n`
out += `Всего файлов: ${allFiles.length}\n`
out += `================================================================================\n\n`

for (const filePath of allFiles) {
  const rel = relative(ROOT, filePath).replace(/\\/g, '/')
  const content = readFileSync(filePath, 'utf-8')
  out += `\n`
  out += `--------------------------------------------------------------------------------\n`
  out += `ФАЙЛ: ${rel}\n`
  out += `--------------------------------------------------------------------------------\n`
  out += content
  out += `\n`
}

writeFileSync(TARGET, out, 'utf-8')
console.log(`[OK] Собрано ${allFiles.length} файлов в ${TARGET} (${(statSync(TARGET).size / 1024).toFixed(1)} КБ)`)
