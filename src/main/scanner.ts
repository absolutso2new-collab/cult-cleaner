import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { ScanError, ScanMessage } from '@shared/types'

const SCANNER_WORKER_PATH = join(__dirname, 'scanner-worker.js')

interface ActiveScan {
  worker: Worker
  id: number
}

let active: ActiveScan | null = null
let nextId = 0

export function startScan(win: BrowserWindow, root: string): void {
  cancelScan()

  const id = ++nextId
  // Ограничение молодого поколения кучи: обход порождает много короткоживущих объектов, и без него куча разрастается в разы больше нужного.
  const worker = new Worker(SCANNER_WORKER_PATH, { workerData: { root }, resourceLimits: { maxYoungGenerationSizeMb: 8 } })
  active = { worker, id }

  const send = (channel: string, payload: unknown): void => {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload)
    }
  }

  const finish = (): void => {
    if (active?.id === id) active = null
  }

  worker.on('message', (message: ScanMessage) => {
    if (message.type === 'progress') {
      send('scan:progress', message)
    } else if (message.type === 'complete') {
      send('scan:complete', message)
      finish()
    } else if (message.type === 'error') {
      send('scan:error', message)
      finish()
    }
  })

  worker.on('error', (error) => {
    const scanError: ScanError = { type: 'error', message: error.message }
    send('scan:error', scanError)
    finish()
  })

  worker.on('exit', (code) => {
    if (active?.id !== id) return
    if (code !== 0) {
      const scanError: ScanError = {
        type: 'error',
        message: `Scanner exited unexpectedly (code ${code})`
      }
      send('scan:error', scanError)
    }
    finish()
  })
}

export function cancelScan(): void {
  if (active) {
    active.worker.terminate().catch(() => {})
    active = null
  }
}
