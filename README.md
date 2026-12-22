# Cult Cleaner

**[English](README.md)** · **[Русский](README.ru.md)** · **[简体中文](README.zh-CN.md)**

Open-source Windows optimization, system cleanup, disk space analyzer, and tweaking utility (Electron + React + TypeScript). All features are 100% free and work completely offline — no subscriptions, no license server, no database.

![Cult Cleaner Demo](docs/media/cc_demo.gif)

### Screenshots
| Dashboard | Cleaner |
| :---: | :---: |
| ![Dashboard](docs/media/cc_dashboard.png) | ![Cleaner](docs/media/cc_cleaner.png) |
| **Navigation** | **AI Assistant** |
| ![Menu](docs/media/cc_menu.png) | ![Assistant](docs/media/cc_assistant.png) |

## Features
- **System Cleaner**: safe cleanup of Windows temp files, browser caches, shader caches, update leftovers, and logs.
- **Disk Analyzer & Duplicate Finder**: fast multi-threaded disk space breakdown and duplicate file scanner.
- **Windows Tweaks & Fixes**: curated performance, privacy, gaming profile, and system repair tweaks with rollback support.
- **Startup & App Manager**: manage Windows autostart entries and cleanly uninstall apps with leftover detection.
- **Built-in AI Assistant (Optional)**: plug in your own API key (Groq / Gemini / OpenRouter) and optional proxy directly in the app.
- **100% Local & Open**: zero telemetry, zero remote license server, all features unlocked out of the box.

## Download
Download `Cult-Cleaner-Setup-2.48.6.exe` from [GitHub Releases](../../releases/latest).

## Build from Source
Requires Windows 10/11 and Node.js 20+.

```powershell
npm install
npm run dist
```

## License
MIT — see [LICENSE](LICENSE).
