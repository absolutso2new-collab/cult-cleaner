import { join } from 'node:path'
import { readdirSync } from 'node:fs'
import type { JunkCategory, JunkGroup } from '@shared/types'

function env(...names: string[]): string | undefined {
  for (const name of names) {
    const value = process.env[name]
    if (value) return value
  }
  return undefined
}

export function resolveJunkCategories(): JunkCategory[] {
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const userProfile = process.env.USERPROFILE ?? 'C:\\Users'
  const localAppData =
    env('LOCALAPPDATA') ?? join(userProfile, 'AppData', 'Local')
  const appData =
    env('APPDATA') ?? join(userProfile, 'AppData', 'Roaming')
  const localLow = join(userProfile, 'AppData', 'LocalLow')
  const programData = process.env.ProgramData ?? 'C:\\ProgramData'
  const userTemp = env('TEMP', 'TMP') ?? join(localAppData, 'Temp')

  // Кэши по программам: в окне каждую можно отметить отдельно.
  const appGroups: JunkGroup[] = []
  const addGroup = (id: string, label: string, ...paths: string[]): void => {
    const existing = appGroups.find((g) => g.id === id)
    if (existing) existing.paths.push(...paths)
    else appGroups.push({ id, label, paths })
  }

  // Chromium-браузеры: профили Default, Profile 1, Profile 2 и т. д. находятся на лету.
  const addChromiumProfiles = (id: string, label: string, userDataDir: string): void => {
    try {
      for (const entry of readdirSync(userDataDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        if (entry.name === 'Default' || entry.name.startsWith('Profile ')) {
          addGroup(
            id,
            label,
            join(userDataDir, entry.name, 'Cache'),
            join(userDataDir, entry.name, 'Code Cache'),
            join(userDataDir, entry.name, 'GPUCache'),
            join(userDataDir, entry.name, 'Service Worker', 'CacheStorage')
          )
        }
      }
    } catch {
      // Браузер не установлен или недоступен
    }
  }

  addChromiumProfiles('chrome', 'Google Chrome', join(localAppData, 'Google', 'Chrome', 'User Data'))
  addChromiumProfiles('edge', 'Microsoft Edge', join(localAppData, 'Microsoft', 'Edge', 'User Data'))
  addChromiumProfiles('brave', 'Brave', join(localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data'))
  addChromiumProfiles('yandex', 'Яндекс Браузер', join(localAppData, 'Yandex', 'YandexBrowser', 'User Data'))
  addChromiumProfiles('vivaldi', 'Vivaldi', join(localAppData, 'Vivaldi', 'User Data'))

  addGroup(
    'opera',
    'Opera и Opera GX',
    join(appData, 'Opera Software', 'Opera Stable', 'Cache'),
    join(appData, 'Opera Software', 'Opera Stable', 'GPUCache'),
    join(appData, 'Opera Software', 'Opera GX Stable', 'Cache'),
    join(appData, 'Opera Software', 'Opera GX Stable', 'GPUCache')
  )

  try {
    const firefoxProfiles = join(localAppData, 'Mozilla', 'Firefox', 'Profiles')
    for (const profile of readdirSync(firefoxProfiles, { withFileTypes: true })) {
      if (profile.isDirectory()) {
        addGroup('firefox', 'Mozilla Firefox', join(firefoxProfiles, profile.name, 'cache2'), join(firefoxProfiles, profile.name, 'startupCache'))
      }
    }
  } catch {
    // Firefox не установлен
  }

  addGroup(
    'discord',
    'Discord',
    join(appData, 'discord', 'Cache'),
    join(appData, 'discord', 'Code Cache'),
    join(appData, 'discord', 'GPUCache'),
    join(appData, 'discordcanary', 'Cache'),
    join(appData, 'discordptb', 'Cache')
  )
  addGroup(
    'telegram',
    'Telegram',
    join(appData, 'Telegram Desktop', 'tdata', 'user_data', 'cache'),
    join(appData, 'Telegram Desktop', 'tdata', 'user_data', 'media_cache')
  )
  addGroup('slack', 'Slack', join(appData, 'Slack', 'Cache'), join(appData, 'Slack', 'Code Cache'), join(appData, 'Slack', 'GPUCache'))
  addGroup('spotify', 'Spotify', join(appData, 'Spotify', 'Data'), join(localAppData, 'Spotify', 'Storage'))
  addGroup('steam', 'Steam', join(localAppData, 'Steam', 'htmlcache'), join(localAppData, 'Steam', 'dumps'))
  addGroup('epic', 'Epic Games Launcher', join(localAppData, 'EpicGamesLauncher', 'Saved', 'webcache'), join(localAppData, 'EpicGamesLauncher', 'Saved', 'Logs'))
  addGroup(
    'winreports',
    'Отчёты об ошибках Windows',
    join(localAppData, 'CrashDumps'),
    join(programData, 'Microsoft', 'Windows', 'WER', 'ReportArchive'),
    join(programData, 'Microsoft', 'Windows', 'WER', 'ReportQueue'),
    join(localAppData, 'Microsoft', 'Windows', 'WER', 'ReportArchive'),
    join(localAppData, 'Microsoft', 'Windows', 'WER', 'ReportQueue'),
    join(localLow, 'Microsoft', 'CryptnetUrlCache', 'Content'),
    join(localLow, 'Microsoft', 'CryptnetUrlCache', 'MetaData')
  )
  const appCaches = appGroups.flatMap((g) => g.paths)

  return [
    {
      id: 'systemTemp',
      label: 'Системный Temp и журналы',
      description: 'Временные файлы Windows и диагностические логи (C:\\Windows\\Temp, Logs).',
      paths: [
        join(systemRoot, 'Temp'),
        join(systemRoot, 'Logs'),
        join(systemRoot, 'Debug')
      ],
      deleteMethod: 'rm'
    },
    {
      id: 'userTemp',
      label: 'Temp пользователя',
      description: 'Ваши персональные временные файлы (%TEMP%, AppData\\Local\\Temp).',
      paths: [
        userTemp,
        join(localAppData, 'Temp'),
        join(localLow, 'Temp')
      ],
      deleteMethod: 'rm'
    },
    {
      id: 'windowsUpdate',
      label: 'Кэш Центра обновления Windows',
      description: 'Скачанные файлы обновлений и кэш Delivery Optimization.',
      paths: [
        join(systemRoot, 'SoftwareDistribution', 'Download'),
        join(systemRoot, 'SoftwareDistribution', 'DeliveryOptimization')
      ],
      deleteMethod: 'rm'
    },
    {
      id: 'prefetch',
      label: 'Prefetch',
      description: 'Файлы предзагрузки для ускорения запуска приложений.',
      warning: 'Очистка может кратковременно замедлить первый запуск приложений.',
      paths: [join(systemRoot, 'Prefetch')],
      deleteMethod: 'rm'
    },
    {
      id: 'shaderCache',
      label: 'Кэши DirectX и шейдеров GPU',
      description: 'Кэши шейдеров NVIDIA, AMD, Intel и DirectX, которые воссоздаются автоматически.',
      paths: [
        join(localAppData, 'D3DSCache'),
        join(localAppData, 'NVIDIA', 'DXCache'),
        join(localAppData, 'NVIDIA', 'GLCache'),
        join(appData, 'NVIDIA', 'DXCache'),
        join(appData, 'NVIDIA', 'GLCache'),
        join(localAppData, 'AMD', 'DxcCache'),
        join(localAppData, 'AMD', 'DxCache'),
        join(localAppData, 'Intel', 'ShaderCache')
      ],
      deleteMethod: 'rm'
    },
    {
      id: 'appCaches',
      label: 'Кэши браузеров и приложений',
      description: 'Кэши Chrome, Edge, Brave, Telegram, Discord, Steam, Spotify и отчеты об ошибках.',
      paths: appCaches,
      groups: appGroups,
      deleteMethod: 'rm'
    }
  ]
}
