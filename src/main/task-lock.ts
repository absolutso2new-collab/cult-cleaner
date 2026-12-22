/**
 * Белый список идентификаторов фоновых задач и блокировка от одновременного запуска.
 * Из интерфейса в эти функции никогда не передаётся сырая shell-команда: таск-ключ фиксирован
 * в коде, а не приходит из окна, поэтому компрометация рендерера не даёт запустить что-то новое.
 */
export const ALLOWED_TASK_IDS = [
  'junk-clean',
  'dup-delete',
  'uninstall-app',
  'delete-leftovers',
  'delete-crash-dumps',
  'revert-all-tweaks'
] as const

export type AllowedTaskId = (typeof ALLOWED_TASK_IDS)[number]

/** Задачи, которые выполняются прямо сейчас. */
const locks = new Set<AllowedTaskId>()

export class TaskBusyError extends Error {
  constructor(taskKey: AllowedTaskId) {
    super(`Операция «${taskKey}» уже выполняется. Подождите её завершения.`)
    this.name = 'TaskBusyError'
  }
}

/**
 * Выполняет fn под именованной блокировкой: повторный вызов с тем же taskKey, пока первый не
 * завершился, отклоняется немедленно. Ключ снимается в finally. Времени жизни у блокировки нет
 * намеренно: очистка десятков гигабайт идёт минутами, и «устаревшая» блокировка пустила бы вторую
 * очистку параллельно с первой.
 */
export async function withTaskLock<T>(taskKey: AllowedTaskId, fn: () => Promise<T>): Promise<T> {
  if (locks.has(taskKey)) throw new TaskBusyError(taskKey)
  locks.add(taskKey)
  try {
    return await fn()
  } finally {
    locks.delete(taskKey)
  }
}

/** Только для автотестов: сбрасывает все блокировки. */
export function resetTaskLocksForTests(): void {
  locks.clear()
}
