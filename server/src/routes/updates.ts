import type { Env } from '../types'
import { HttpError } from '../types'
import { inRollout, sha256Hex } from '../util'
import { latestPublished } from './client'

/**
 * Фид для electron-updater (provider: generic).
 * GET /updates/latest.yml  с заголовком x-cc-hwid, чтобы учитывался процент раскатки.
 */
export async function handleUpdates(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    throw new HttpError(405, 'method_not_allowed', 'Только GET.')
  }
  if (url.pathname !== '/updates/latest.yml') throw new HttpError(404, 'not_found', 'Файл не найден.')

  const release = await latestPublished(env)
  const hwid = request.headers.get('x-cc-hwid') ?? ''
  const hash = hwid ? await sha256Hex(`${env.HWID_SALT}:hwid:${hwid}`) : ''
  const allowed = release && (release.rollout >= 100 || (hash !== '' && inRollout(hash, release.rollout)))
  if (!release || !allowed) throw new HttpError(404, 'no_update', 'Обновлений нет.')

  const q = (s: string): string => JSON.stringify(s) // JSON-строка — валидный YAML-скаляр
  const releaseDate = new Date((release.published_at ?? release.created_at) * 1000).toISOString()
  const yml = [
    `version: ${release.version}`,
    'files:',
    `  - url: ${q(release.url)}`,
    `    sha512: ${release.sha512}`,
    `    size: ${release.size}`,
    `path: ${q(release.url)}`,
    `sha512: ${release.sha512}`,
    `releaseDate: ${q(releaseDate)}`,
    `releaseNotes: ${q(release.notes)}`,
    ''
  ].join('\n')

  return new Response(request.method === 'HEAD' ? null : yml, {
    headers: { 'content-type': 'text/yaml; charset=utf-8', 'cache-control': 'no-store' }
  })
}
