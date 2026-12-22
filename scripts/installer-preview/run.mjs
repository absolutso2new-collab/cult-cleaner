/**
 * Стенд страниц установщика: собирает preview.nsi теми же стилями, что и настоящий установщик (resources/installer.nsh),
 * запускает пустую «установку» во временную папку и снимает окно на каждой странице. Приложение и реестр не затрагиваются.
 * Запуск: node scripts/installer-preview/run.mjs --out=<папка>
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')))
const OUT = resolve(args.out || 'installer-shots')
mkdirSync(OUT, { recursive: true })
const makensis = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'electron-builder', 'Cache', 'nsis', 'nsis-3.0.4.1', 'makensis.exe')
if (!existsSync(makensis)) throw new Error('Нет makensis: один раз выполните npm run dist, electron-builder скачает NSIS')
const exe = join(tmpdir(), 'cc-preview-setup.exe')
const b = spawnSync(makensis, [`-DOUTFILE=${exe}`, join(HERE, 'preview.nsi')], { encoding: 'utf8', cwd: HERE })
if (b.status !== 0) {
  console.error(b.stdout.slice(-2500), b.stderr)
  process.exit(1)
}
const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(HERE, 'capture.ps1'), '-Exe', exe, '-Out', OUT], { encoding: 'utf8' })
console.log((r.stdout || '').trim() || r.stderr)
process.exit(r.status ?? 1)
