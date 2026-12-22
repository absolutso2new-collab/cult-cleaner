import clean from '../assets/icons/clean.webp'
import apps from '../assets/icons/apps.webp'
import startup from '../assets/icons/startup.webp'
import disk from '../assets/icons/disk.webp'
import dupes from '../assets/icons/dupes.webp'
import tweaks from '../assets/icons/tweaks.webp'
import tools from '../assets/icons/tools.webp'
import fixes from '../assets/icons/fixes.webp'
import assistant from '../assets/icons/assistant.webp'
import overview from '../assets/icons/overview.webp'
import settings from '../assets/icons/settings.webp'
import network from '../assets/icons/network.webp'
import memory from '../assets/icons/memory.webp'
import timer from '../assets/icons/timer.webp'
import balance from '../assets/icons/balance.webp'
import ready from '../assets/icons/ready.webp'
import catalog from '../assets/icons/catalog.webp'
import crown from '../assets/icons/crown.webp'

/** Объёмные иконки разделов (прозрачный WebP 256 px). Путь собирает Vite, в сборке это файлы рядом с кодом страницы. */
export const ART = { clean, apps, startup, disk, dupes, tweaks, tools, fixes, assistant, overview, settings, network, memory, timer, balance, ready, catalog, crown }
export type ArtId = keyof typeof ART
