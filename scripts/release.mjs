// Выпуск версии: берёт результат `npm run dist` и создаёт черновик релиза в консоли.
// Отправить его пользователям вы потом сможете одной кнопкой в консоли (раздел «Релизы»).
//
//   npm run release -- --base https://github.com/ВАШ/РЕПО/releases/download/v{version}
//   npm run release -- --url https://.../Cult-Cleaner-Setup-2.46.0.exe --notes "Исправлена очистка"
//   npm run release -- --github ВАШ/РЕПО        (загрузит файлы в GitHub Releases через gh и создаст черновик)
//
// Переменные окружения: CC_SERVER_URL — адрес сервера, CC_ADMIN_TOKEN — ADMIN_API_TOKEN из secrets.prod.json.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const arg = (name) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const die = (msg) => {
  console.error(`\nОшибка: ${msg}`)
  process.exit(1)
}

const server = (process.env.CC_SERVER_URL || '').replace(/\/+$/, '')
const token = process.env.CC_ADMIN_TOKEN || ''
if (!server) die('не задан CC_SERVER_URL (адрес вашего сервера, например https://cc.w3ritt.ru).')
if (!token) die('не задан CC_ADMIN_TOKEN (значение ADMIN_API_TOKEN из server/secrets.prod.json).')

const dist = arg('dist') || join(root, 'dist')
const pkgVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
// Для версий вида 1.0.0-beta.1 electron-builder пишет beta.yml, а не latest.yml: берём тот файл, где версия совпадает с package.json.
const ymlPath = ['latest.yml', 'beta.yml', 'alpha.yml']
  .map((n) => join(dist, n))
  .find((f) => existsSync(f) && new RegExp(`^version:\\s*${pkgVersion.replace(/[.+]/g, '\\$&')}\\s*$`, 'm').test(readFileSync(f, 'utf8')))
if (!ymlPath) die(`в dist нет yml-файла для версии ${pkgVersion}. Сначала выполните \`npm run dist\`.`)
const yml = readFileSync(ymlPath, 'utf8')
const pick = (re) => (yml.match(re) || [])[1]?.trim().replace(/^['"]|['"]$/g, '') || ''
const version = pick(/^version:\s*(.+)$/m)
const sha512 = pick(/^\s+sha512:\s*(.+)$/m) || pick(/^sha512:\s*(.+)$/m)
const fileName = pick(/^path:\s*(.+)$/m) || pick(/^\s*-?\s*url:\s*(.+)$/m)
if (!version || !sha512 || !fileName) die('не удалось разобрать dist/latest.yml.')

const installer = join(dist, fileName)
if (!existsSync(installer)) die(`не найден установщик ${installer}.`)
// electron-builder не всегда пишет size в latest.yml, поэтому берём размер самого файла.
const size = Number(pick(/^\s+size:\s*(\d+)/m)) || statSync(installer).size

let notes = arg('notes') || ''
const notesFile = arg('notes-file')
if (notesFile) notes = readFileSync(notesFile, 'utf8').trim()

let url = arg('url')
const gh = arg('github')
if (gh) {
  console.log(`Загружаю ${fileName} в GitHub Releases (${gh}, тег v${version})...`)
  try {
    execFileSync(
      'gh',
      ['release', 'create', `v${version}`, installer, '--repo', gh, '--title', `Cult Cleaner ${version}`, '--notes', notes || `Версия ${version}`],
      { stdio: 'inherit' }
    )
  } catch {
    die('gh не сработал. Установите GitHub CLI (https://cli.github.com), выполните `gh auth login` и повторите.')
  }
  url = `https://github.com/${gh}/releases/download/v${version}/${fileName}`
}
if (!url && arg('base')) url = `${arg('base').replace('{version}', version).replace(/\/+$/, '')}/${fileName}`
if (!url) die('укажите ссылку на установщик: --url, --base или --github.')

const res = await fetch(`${server}/api/admin/releases`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
  body: JSON.stringify({ version, url, sha512, size, notes })
})
const data = await res.json().catch(() => ({}))
if (!res.ok || data.ok === false) die(data.message || `сервер ответил ${res.status}.`)

console.log(`\nЧерновик версии ${version} создан (${(size / 1048576).toFixed(1)} МБ).`)
console.log(`Откройте ${server}, раздел «Релизы»: проверьте текст и удерживайте кнопку «Отправить пользователям».`)
