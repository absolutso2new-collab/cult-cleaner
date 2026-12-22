import { handleAdmin } from './routes/admin'
import { handleAi } from './routes/ai'
import { handleClient } from './routes/client'
import { handleUpdates } from './routes/updates'
import type { Env } from './types'
import { HttpError } from './types'
import { json } from './util'

const PAGE_HEADERS: Record<string, string> = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer'
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname

    try {
      if (path === '/api/health') return json({ ok: true, time: Date.now() })
      if (path === '/api/v1/ai' || path === '/api/v1/ai/usage') return await handleAi(request, env, url)
      if (path.startsWith('/api/v1/')) return await handleClient(request, env, url)
      if (path.startsWith('/api/admin/')) return await handleAdmin(request, env, url)
      if (path.startsWith('/updates/')) return await handleUpdates(request, env, url)
      if (path.startsWith('/api/')) return json({ ok: false, error: 'not_found', message: 'Неизвестный метод.' }, 404)

      const asset = await env.ASSETS.fetch(request)
      const headers = new Headers(asset.headers)
      for (const [k, v] of Object.entries(PAGE_HEADERS)) headers.set(k, v)
      return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers })
    } catch (error) {
      if (error instanceof HttpError) {
        return json({ ok: false, error: error.code, message: error.message }, error.status)
      }
      console.error('Unhandled error', error)
      return json({ ok: false, error: 'server_error', message: 'Внутренняя ошибка сервера.' }, 500)
    }
  }
} satisfies ExportedHandler<Env>
