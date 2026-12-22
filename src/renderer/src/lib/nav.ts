export type NavId =
  | 'dashboard'
  | 'cleaner'
  | 'apps'
  | 'autostart'
  | 'disk'
  | 'duplicates'
  | 'tweaks'
  | 'tools'
  | 'fixes'
  | 'assistant'
  | 'settings'

export const NAV_TITLES: Record<NavId, string> = {
  dashboard: 'Обзор',
  cleaner: 'Очистка мусора',
  apps: 'Приложения',
  autostart: 'Автозагрузка',
  disk: 'Анализ диска',
  duplicates: 'Дубликаты',
  tweaks: 'Твики и профили',
  tools: 'Инструменты',
  fixes: 'Исправления',
  assistant: 'Ассистент',
  settings: 'Параметры'
}
