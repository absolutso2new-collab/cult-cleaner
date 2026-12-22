// Определения PRO-твиков (какие параметры реестра, службы и задачи меняет каждый твик).
// В программе их нет: клиент получает этот набор только с действующей PRO-лицензией и хранит зашифрованным.
// Поменяли набор, увеличьте PRO_PACK_VERSION: клиенты подтянут новую версию при ближайшей синхронизации.

export type PackOp =
  | { k: 'reg'; h: 'HKLM' | 'HKCU'; p: string; n: string; t: 'DWord' | 'String'; on: number | string | null; off: number | string | null }
  | { k: 'svc'; names: string[] }
  | { k: 'task'; paths: string[] }
  | { k: 'key'; h: 'HKLM' | 'HKCU'; p: string; root: string }
  | { k: 'hibernate' }

export const PRO_PACK_VERSION = 1

export const PRO_PACK: Record<string, PackOp[]> = {
  "hags": [
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers",
      "n": "HwSchMode",
      "t": "DWord",
      "on": 2,
      "off": 1
    }
  ],
  "mmcssGames": [
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games",
      "n": "Priority",
      "t": "DWord",
      "on": 6,
      "off": 2
    },
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games",
      "n": "Scheduling Category",
      "t": "String",
      "on": "High",
      "off": "Medium"
    },
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games",
      "n": "SFIO Priority",
      "t": "String",
      "on": "High",
      "off": "Normal"
    }
  ],
  "systemResponsiveness": [
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile",
      "n": "SystemResponsiveness",
      "t": "DWord",
      "on": 0,
      "off": 20
    }
  ],
  "networkThrottling": [
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile",
      "n": "NetworkThrottlingIndex",
      "t": "DWord",
      "on": 4294967295,
      "off": 10
    }
  ],
  "powerThrottling": [
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SYSTEM\\CurrentControlSet\\Control\\Power\\PowerThrottling",
      "n": "PowerThrottlingOff",
      "t": "DWord",
      "on": 1,
      "off": null
    }
  ],
  "timerResolution": [
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\kernel",
      "n": "GlobalTimerResolutionRequests",
      "t": "DWord",
      "on": 1,
      "off": null
    }
  ],
  "svc-printer": [
    {
      "k": "svc",
      "names": [
        "Spooler",
        "PrintNotify"
      ]
    }
  ],
  "svc-bluetooth": [
    {
      "k": "svc",
      "names": [
        "bthserv",
        "BthAvctpSvc",
        "BTAGService"
      ]
    }
  ],
  "svc-xbox": [
    {
      "k": "svc",
      "names": [
        "XblAuthManager",
        "XblGameSave",
        "XboxNetApiSvc",
        "XboxGipSvc"
      ]
    }
  ],
  "svc-biometrics": [
    {
      "k": "svc",
      "names": [
        "WbioSrvc"
      ]
    }
  ],
  "svc-diagnostics": [
    {
      "k": "svc",
      "names": [
        "DPS",
        "WdiServiceHost",
        "WdiSystemHost"
      ]
    }
  ],
  "svc-sysmain": [
    {
      "k": "svc",
      "names": [
        "SysMain",
        "WSearch"
      ]
    }
  ],
  "svc-remote": [
    {
      "k": "svc",
      "names": [
        "RemoteRegistry",
        "SCardSvr",
        "ScDeviceEnum",
        "CertPropSvc"
      ]
    }
  ],
  "svc-wlan": [
    {
      "k": "svc",
      "names": [
        "WlanSvc",
        "Wcmsvc"
      ]
    }
  ]
}
