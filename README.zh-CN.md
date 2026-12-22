# Cult Cleaner

**[English](README.md)** · **[Русский](README.ru.md)** · **[简体中文](README.zh-CN.md)**

开源 Windows 系统优化、垃圾清理、磁盘空间分析与系统调优工具（Electron + React + TypeScript）。所有功能完全免费且 100% 离线运行——无订阅、无授权服务器、无数据库依赖。

![Cult Cleaner Demo](docs/media/cc_demo.gif)

### 界面截图
| 概览 | 垃圾清理 |
| :---: | :---: |
| ![概览](docs/media/cc_dashboard.png) | ![清理](docs/media/cc_cleaner.png) |
| **导航菜单** | **AI 助手** |
| ![菜单](docs/media/cc_menu.png) | ![助手](docs/media/cc_assistant.png) |

## 核心功能
- **系统清理**：安全清理 Windows 临时文件、浏览器缓存、着色器缓存、日志与更新残留。
- **磁盘分析与重复文件查找**：多线程快速扫描磁盘占用与重复文件。
- **Windows 调优与修复**：性能、隐私、游戏模式与系统修复选项。
- **启动项与应用管理**：管理开机自启并支持残留清理的应用卸载。
- **可选内置 AI 助手**：支持在应用内填入自己的 API 密钥（Groq / Gemini / OpenRouter）和代理。
- **100% 本地开源**：无遥测、无远程授权服务器，开箱即用全部功能。

## 下载
在 [GitHub Releases](../../releases/latest) 下载 `Cult-Cleaner-Setup-2.48.6.exe`。

## 从源码构建
需要 Windows 10/11 和 Node.js 20+。

```powershell
npm install
npm run dist
```

## 许可证
MIT — 详见 [LICENSE](LICENSE)。
