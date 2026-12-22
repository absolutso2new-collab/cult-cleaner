import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'node:path'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    build: {
      // Production hardening: без карт исходников и с минификацией — собранный код не читается как исходник.
      sourcemap: false,
      minify: true,
      // Байткод V8 (bytenode): основной бандл (license, pro-gate, tweak-engine, server-sync и остальной main)
      // компилируется в index.jsc, а index.js остаётся лёгким загрузчиком. Воркеры и общий чанк остаются обычным JS.
      // Работает только в production-сборке; компиляция идёт бинарником Electron той же версии.
      bytecode: { chunkAlias: ['index'] },
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          'scanner-worker': resolve('src/main/scanner-worker.ts'),
          'junk-worker': resolve('src/main/junk-worker.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    build: {
      sourcemap: false,
      minify: true
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react(), tailwindcss()],
    server: {
      // Force IPv4 loopback. Vite's default `localhost` binding resolved to ::1 on
      // this machine, which Electron/Chromium could not connect to (ERR_CONNECTION_REFUSED).
      host: '127.0.0.1',
      port: 5173
    },
    build: {
      sourcemap: false,
      minify: true
    }
  }
})
