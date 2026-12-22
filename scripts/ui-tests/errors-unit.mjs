import { humanizeError, sanitizeResult } from '../../src/shared/errors.ts'
let bad = 0
const t = (name, raw, expect, admin = false, what) => {
  const h = humanizeError(raw, what)
  const ok = h.text.includes(expect) && h.needsAdmin === admin
  if (!ok) bad++
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + name + ' -> ' + h.text.slice(0, 90) + (admin ? ' [admin]' : ''))
}
const ps = "Command failed: powershell.exe -NoProfile -NonInteractive -Command [Console]::OutputEncoding=[Text.Encoding]::UTF8; Set-Service -Name 'CodexSandboxService' -StartupType ('Manual')\nSet-Service : Service 'CodexSandboxService' cannot be configured due to the following error: Access is denied\nAt line:1 char:50\n    + CategoryInfo          : PermissionDenied: (System.ServiceProcess.ServiceController:ServiceController) [Set-Service], ServiceCommandException\n    + FullyQualifiedErrorId : CouldNotSetService,Microsoft.PowerShell.Commands.SetServiceCommand"
t('PowerShell Access denied', ps, 'Недостаточно прав для изменения службы', true, 'изменения службы')
t('русская ошибка', 'Set-Service : Отказано в доступе', 'Недостаточно прав', true)
t('IPC-префикс + EPERM', "Error invoking remote method 'x': Error: EPERM: operation not permitted, unlink 'C:\a'", 'Недостаточно прав', true)
t('наш текст остаётся', 'Запись не найдена.', 'Запись не найдена.')
t('собранная фраза не затирается', 'Недостаточно прав для изменения службы. Запустите программу от имени администратора', 'для изменения службы', true, 'чего-то другого')
t('таймаут', 'Command failed: powershell.exe ... ETIMEDOUT', 'слишком много времени')
t('служба не найдена', "Set-Service : Cannot find any service with service name 'X'. CategoryInfo : ObjectNotFound", 'не найден')
t('стек Node', "TypeError: x is not a function\n    at foo (C:\a.js:1:2)", 'Не удалось выполнить действие')
t('пусто', '', 'Не удалось выполнить действие')
const r = sanitizeResult({ ok: false, error: ps })
console.log(JSON.stringify(r))
process.exit(bad ? 1 : 0)
