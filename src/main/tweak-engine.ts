import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { TweakInfo, TweakResult, TweakScore } from '../shared/types'
import { gate, GENERIC_FAIL } from './pro-gate'
import { packOps } from './pro-pack'
import { psData, runPsJson } from './ps-host'
import {
  SERVICE_DEFAULTS,
  TWEAKS,
  tweakNeedsAdmin,
  type Hive,
  type Op,
  type TweakDef
} from './tweak-catalog'

/* ------------------------------ чтение системы ------------------------------ */

type ReadSpec =
  | { k: 'reg'; h: Hive; p: string; n: string }
  | { k: 'key'; h: Hive; p: string }
  | { k: 'svc'; n: string }
  | { k: 'task'; p: string }

interface RegValue {
  v: number | string | null
  kind: string
}
interface SvcValue {
  start: number
  delayed: number
}

const HIBERNATE_SPEC: ReadSpec = {
  k: 'reg',
  h: 'HKLM',
  p: 'SYSTEM\\CurrentControlSet\\Control\\Power',
  n: 'HibernateEnabled'
}

const specKey = (s: ReadSpec): string => JSON.stringify(s)

function specsOf(op: Op): ReadSpec[] {
  switch (op.k) {
    case 'reg':
      return [{ k: 'reg', h: op.h, p: op.p, n: op.n }]
    case 'svc':
      return op.names.map((n) => ({ k: 'svc', n }))
    case 'task':
      return op.paths.map((p) => ({ k: 'task', p }))
    case 'key':
      return [{ k: 'key', h: op.h, p: op.p }]
    case 'hibernate':
      return [HIBERNATE_SPEC]
  }
}

interface Snapshot {
  admin: boolean
  build: number
  get: (spec: ReadSpec) => unknown
}

const READ_SCRIPT = (specs: ReadSpec[]): string => `
$specs = ${psData(specs)}
$res = New-Object System.Collections.ArrayList
foreach ($s in $specs) {
  $v = $null
  switch ($s.k) {
    'reg'  { $v = Cc-GetRegX $s.h $s.p $s.n }
    'key'  { $v = Cc-KeyExists $s.h $s.p }
    'svc'  { $v = Cc-SvcInfo $s.n }
    'task' { $v = Cc-Task $s.p }
  }
  [void]$res.Add($v)
}
$build = [string](Cc-GetReg 'HKLM' 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' 'CurrentBuildNumber')
@{ admin = (Cc-IsAdmin); build = $build; r = $res } | ConvertTo-Json -Compress -Depth 5
`

async function readSnapshot(tweaks: TweakDef[]): Promise<Snapshot> {
  const unique = new Map<string, ReadSpec>()
  for (const t of tweaks) for (const op of t.ops) for (const s of specsOf(op)) unique.set(specKey(s), s)
  const specs = [...unique.values()]
  const out = await runPsJson<{ admin: boolean; build: string; r: unknown[] | null }>(READ_SCRIPT(specs))
  const values = new Map<string, unknown>()
  const list = Array.isArray(out.r) ? out.r : []
  specs.forEach((s, i) => values.set(specKey(s), list[i] ?? null))
  return {
    admin: Boolean(out.admin),
    build: Number.parseInt(out.build, 10) || 0,
    get: (spec) => values.get(specKey(spec)) ?? null
  }
}

/* ---------------------------- состояние твиков ---------------------------- */

const sameValue = (cur: unknown, want: number | string): boolean =>
  typeof want === 'number'
    ? typeof cur === 'number' && cur === want
    : typeof cur === 'string' && cur.toLowerCase() === want.toLowerCase()

interface OpState {
  applicable: boolean
  applied: boolean
}

function opState(op: Op, snap: Snapshot): OpState {
  switch (op.k) {
    case 'reg': {
      const x = snap.get({ k: 'reg', h: op.h, p: op.p, n: op.n }) as RegValue | null
      const cur = x ? x.v : null
      return { applicable: true, applied: op.on === null ? cur === null : sameValue(cur, op.on) }
    }
    case 'svc': {
      const infos = op.names.map((n) => snap.get({ k: 'svc', n }) as SvcValue | null).filter((i): i is SvcValue => i !== null)
      return { applicable: infos.length > 0, applied: infos.length > 0 && infos.every((i) => i.start === 4) }
    }
    case 'task': {
      const vals = op.paths.map((p) => snap.get({ k: 'task', p }) as boolean | null).filter((v): v is boolean => v !== null)
      return { applicable: vals.length > 0, applied: vals.length > 0 && vals.every((v) => v === false) }
    }
    case 'key':
      return { applicable: true, applied: snap.get({ k: 'key', h: op.h, p: op.p }) === true }
    case 'hibernate': {
      const x = snap.get(HIBERNATE_SPEC) as RegValue | null
      return { applicable: true, applied: x !== null && x.v === 0 }
    }
  }
}

function tweakState(t: TweakDef, snap: Snapshot): { available: boolean; enabled: boolean } {
  if (t.minBuild && snap.build < t.minBuild) return { available: false, enabled: false }
  if (t.maxBuild && snap.build > t.maxBuild) return { available: false, enabled: false }
  // Определения PRO-твика приходят с сервера: пока их нет, твик показывается как доступный и не применённый.
  if (t.ops.length === 0 && t.pro) return { available: true, enabled: false }
  const states = t.ops.map((op) => opState(op, snap)).filter((s) => s.applicable)
  if (states.length === 0) return { available: false, enabled: false }
  return { available: true, enabled: states.every((s) => s.applied) }
}

/* --------------------------------- бэкапы --------------------------------- */

type BackupItem =
  | { k: 'reg'; h: Hive; p: string; n: string; existed: boolean; kind: string; value: number | string | null }
  | { k: 'svc'; n: string; start: number; delayed: number }
  | { k: 'task'; p: string; enabled: boolean }
  | { k: 'key'; h: Hive; root: string; existed: boolean }
  | { k: 'hibernate'; wasOff: boolean }

interface BackupFile {
  version: 1
  tweaks: Record<string, { ts: number; items: BackupItem[] }>
}

let backupPath = ''
let defs: TweakDef[] = TWEAKS
let testCatalog = false

/** Каталог с подставленными PRO-определениями из сохранённого набора. */
function resolveDefs(): TweakDef[] {
  if (testCatalog) return defs
  return defs.map((t) => (t.pro && t.ops.length === 0 ? { ...t, ops: packOps(t.id) ?? [] } : t))
}

export const proTweakIds = (): Set<string> => new Set(TWEAKS.filter((t) => t.pro).map((t) => t.id))

export function configureTweakEngine(opts: { backupFile: string }): void {
  backupPath = opts.backupFile
}

/** Только для автотестов: подменяет каталог на песочницу в HKCU. */
export function useCatalogForTests(list: TweakDef[]): void {
  defs = list
  testCatalog = true
  cache = null
}

function loadBackups(): BackupFile {
  try {
    if (backupPath && existsSync(backupPath)) {
      const parsed = JSON.parse(readFileSync(backupPath, 'utf-8')) as BackupFile
      if (parsed.version === 1 && parsed.tweaks) return parsed
    }
  } catch {
    // повреждённый файл начинаем заново
  }
  return { version: 1, tweaks: {} }
}

function saveBackups(file: BackupFile): void {
  if (!backupPath) return
  try {
    mkdirSync(dirname(backupPath), { recursive: true })
    const tmp = `${backupPath}.tmp`
    writeFileSync(tmp, JSON.stringify(file, null, 2), 'utf-8')
    renameSync(tmp, backupPath)
  } catch (error) {
    console.error('[Tweaks] Не удалось сохранить резервные значения:', error)
  }
}

function captureBackup(t: TweakDef, snap: Snapshot): BackupItem[] {
  const items: BackupItem[] = []
  for (const op of t.ops) {
    switch (op.k) {
      case 'reg': {
        const x = snap.get({ k: 'reg', h: op.h, p: op.p, n: op.n }) as RegValue | null
        items.push({ k: 'reg', h: op.h, p: op.p, n: op.n, existed: x !== null, kind: x?.kind ?? '', value: x?.v ?? null })
        break
      }
      case 'svc':
        for (const n of op.names) {
          const i = snap.get({ k: 'svc', n }) as SvcValue | null
          if (i) items.push({ k: 'svc', n, start: i.start, delayed: i.delayed })
        }
        break
      case 'task':
        for (const p of op.paths) {
          const v = snap.get({ k: 'task', p }) as boolean | null
          if (v !== null) items.push({ k: 'task', p, enabled: v })
        }
        break
      case 'key':
        items.push({ k: 'key', h: op.h, root: op.root, existed: snap.get({ k: 'key', h: op.h, p: op.p }) === true })
        break
      case 'hibernate': {
        const x = snap.get(HIBERNATE_SPEC) as RegValue | null
        items.push({ k: 'hibernate', wasOff: x !== null && x.v === 0 })
        break
      }
    }
  }
  return items
}

/* --------------------------- план изменений --------------------------- */

type Action =
  | { tid: string; a: 'set'; h: Hive; p: string; n: string; t: 'DWord' | 'String'; v: number | string }
  | { tid: string; a: 'del'; h: Hive; p: string; n: string }
  | { tid: string; a: 'keyadd'; h: Hive; p: string }
  | { tid: string; a: 'keydel'; h: Hive; p: string }
  | { tid: string; a: 'svc'; n: string; start: string; stop: boolean }
  | { tid: string; a: 'task'; p: string; enable: boolean }
  | { tid: string; a: 'exec'; file: string; args: string[] }

const startName = (start: number, delayed: number): string | null =>
  start === 2 ? (delayed ? 'delayed-auto' : 'auto') : start === 3 ? 'demand' : start === 4 ? 'disabled' : null

function enableActions(t: TweakDef, snap: Snapshot): Action[] {
  const tid = t.id
  const out: Action[] = []
  for (const op of t.ops) {
    switch (op.k) {
      case 'reg':
        out.push(
          op.on === null
            ? { tid, a: 'del', h: op.h, p: op.p, n: op.n }
            : { tid, a: 'set', h: op.h, p: op.p, n: op.n, t: op.t, v: op.on }
        )
        break
      case 'svc':
        for (const n of op.names) if (snap.get({ k: 'svc', n })) out.push({ tid, a: 'svc', n, start: 'disabled', stop: true })
        break
      case 'task':
        for (const p of op.paths) if (snap.get({ k: 'task', p }) !== null) out.push({ tid, a: 'task', p, enable: false })
        break
      case 'key':
        out.push({ tid, a: 'keyadd', h: op.h, p: op.p })
        break
      case 'hibernate':
        out.push({ tid, a: 'exec', file: 'powercfg.exe', args: ['/h', 'off'] })
        break
    }
  }
  return out
}

function revertActions(t: TweakDef, snap: Snapshot, backup: BackupItem[] | undefined): Action[] {
  const tid = t.id
  const out: Action[] = []
  if (backup) {
    for (const item of backup) {
      switch (item.k) {
        case 'reg':
          if (item.existed && (item.kind === 'DWord' || item.kind === 'String') && item.value !== null) {
            out.push({ tid, a: 'set', h: item.h, p: item.p, n: item.n, t: item.kind, v: item.value })
          } else if (!item.existed) {
            out.push({ tid, a: 'del', h: item.h, p: item.p, n: item.n })
          }
          break
        case 'svc': {
          const start = startName(item.start, item.delayed)
          if (start) out.push({ tid, a: 'svc', n: item.n, start, stop: false })
          break
        }
        case 'task':
          out.push({ tid, a: 'task', p: item.p, enable: item.enabled })
          break
        case 'key':
          if (!item.existed) out.push({ tid, a: 'keydel', h: item.h, p: item.root })
          break
        case 'hibernate':
          if (!item.wasOff) out.push({ tid, a: 'exec', file: 'powercfg.exe', args: ['/h', 'on'] })
          break
      }
    }
    return out
  }
  // Резервных значений нет (твик применили не мы): возвращаем значения Windows по умолчанию.
  for (const op of t.ops) {
    switch (op.k) {
      case 'reg':
        out.push(
          op.off === null
            ? { tid, a: 'del', h: op.h, p: op.p, n: op.n }
            : { tid, a: 'set', h: op.h, p: op.p, n: op.n, t: op.t, v: op.off }
        )
        break
      case 'svc':
        for (const n of op.names) if (snap.get({ k: 'svc', n })) out.push({ tid, a: 'svc', n, start: SERVICE_DEFAULTS[n] ?? 'demand', stop: false })
        break
      case 'task':
        for (const p of op.paths) if (snap.get({ k: 'task', p }) !== null) out.push({ tid, a: 'task', p, enable: true })
        break
      case 'key':
        out.push({ tid, a: 'keydel', h: op.h, p: op.root })
        break
      case 'hibernate':
        out.push({ tid, a: 'exec', file: 'powercfg.exe', args: ['/h', 'on'] })
        break
    }
  }
  return out
}

/**
 * DryRunSimulationMode: честно считает, сколько служб/задач/параметров реестра затронет план,
 * который enableActions() построил бы для этого твика — без его выполнения. Используется только
 * для показа пользователю без PRO-лицензии, что именно он получит, если активирует её.
 */
function summarizeActions(actions: Action[]): { services: number; registryKeys: number; tasks: number } {
  let services = 0
  let registryKeys = 0
  let tasks = 0
  for (const a of actions) {
    if (a.a === 'svc') services++
    else if (a.a === 'task') tasks++
    else registryKeys++
  }
  return { services, registryKeys, tasks }
}

interface ApplyError {
  tid: string
  e: string
  denied: boolean
}

export const APPLY_SCRIPT = (actions: Action[]): string => `
$acts = ${psData(actions)}
$errs = New-Object System.Collections.ArrayList
foreach ($a in @($acts)) {
  try {
    switch ($a.a) {
      'set'    { Cc-SetReg $a.h $a.p $a.n $a.t $a.v }
      'del'    { Cc-DelReg $a.h $a.p $a.n }
      'keyadd' { $k = (Cc-Hive $a.h).CreateSubKey($a.p); try { $k.SetValue('', '', [Microsoft.Win32.RegistryValueKind]::String) } finally { $k.Close() } }
      'keydel' { (Cc-Hive $a.h).DeleteSubKeyTree($a.p, $false) }
      'svc' {
        & "$env:SystemRoot\\System32\\sc.exe" config $a.n start= $a.start | Out-Null
        $code = $LASTEXITCODE
        if ($code -ne 0 -and $code -ne 1060) { throw ('sc config ' + $a.n + ' завершилась кодом ' + $code) }
        if ($a.stop -and $code -eq 0) { & "$env:SystemRoot\\System32\\sc.exe" stop $a.n | Out-Null }
      }
      'task' {
        $svc = New-Object -ComObject Schedule.Service
        $svc.Connect()
        $i = $a.p.LastIndexOf('\\')
        $folder = if ($i -le 0) { '\\' } else { $a.p.Substring(0, $i) }
        $t = $svc.GetFolder($folder).GetTask($a.p.Substring($i + 1))
        $t.Enabled = [bool]$a.enable
      }
      'exec' {
        & $a.file @($a.args) | Out-Null
        if ($LASTEXITCODE -ne 0) { throw ($a.file + ' завершилась кодом ' + $LASTEXITCODE) }
      }
    }
  } catch {
    $ex = $_.Exception
    $denied = ($ex -is [System.UnauthorizedAccessException]) -or ($ex -is [System.Security.SecurityException]) -or ($ex.HResult -eq -2147024891) -or ($ex.Message -match '0x80070005|Access is denied|Отказано в доступе')
    [void]$errs.Add(@{ tid = $a.tid; e = ($ex.Message -replace '\\r?\\n', ' '); denied = [bool]$denied })
  }
}
@{ errors = @($errs) } | ConvertTo-Json -Compress -Depth 4
`

/* --------------------------------- публичное API --------------------------------- */

let chain: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn)
  chain = next.catch(() => undefined)
  return next
}

export interface TweakList {
  tweaks: TweakInfo[]
  elevated: boolean
  build: number
  score: TweakScore
  privacyScore: number
}

let cache: { at: number; value: TweakList } | null = null
let inflight: Promise<TweakList> | null = null
const CACHE_MS = 5_000

export function invalidateTweakCache(): void {
  cache = null
}

function buildList(snap: Snapshot): TweakList {
  const backups = loadBackups()
  const tweaks: TweakInfo[] = resolveDefs().map((t) => {
    const st = tweakState(t, snap)
    return {
      id: t.id,
      title: t.title,
      description: t.description,
      category: t.category,
      risk: t.risk,
      recommended: Boolean(t.recommended),
      gaming: Boolean(t.gaming),
      pro: Boolean(t.pro),
      needsAdmin: tweakNeedsAdmin(t),
      needsRestart: Boolean(t.restart),
      impact: t.impact,
      enabled: st.enabled,
      available: st.available,
      hasBackup: Boolean(backups.tweaks[t.id])
    }
  })
  return {
    tweaks,
    elevated: snap.admin,
    build: snap.build,
    score: scoreOf(tweaks),
    privacyScore: shareOf(tweaks.filter((t) => t.category === 'privacy' && t.available))
  }
}

function shareOf(list: TweakInfo[]): number {
  return list.length === 0 ? 0 : Math.round((list.filter((t) => t.enabled).length / list.length) * 100)
}

/** Оценка = доля применённых рекомендаций среди применимых к этой системе. */
export function scoreOf(tweaks: TweakInfo[]): TweakScore {
  const base = tweaks.filter((t) => t.recommended && t.available)
  const applied = base.filter((t) => t.enabled).length
  return { value: base.length === 0 ? 0 : Math.round((applied / base.length) * 100), applied, total: base.length }
}

/** Состояние всех твиков одним обращением к системе (с коротким кэшем). */
export function listTweaks(force = false): Promise<TweakList> {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return Promise.resolve(cache.value)
  if (inflight) return inflight
  inflight = readSnapshot(resolveDefs())
    .then((snap) => {
      const value = buildList(snap)
      cache = { at: Date.now(), value }
      return value
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

export interface TweakRequest {
  id: string
  enabled: boolean
}

export interface TweakContext {
  isPro: boolean
}

const NEEDS_ADMIN = 'Нужны права администратора. Перезапустите программу от имени администратора.'

export function setTweaks(requests: TweakRequest[], ctx: TweakContext): Promise<TweakResult[]> {
  return serial(() => applyRequests(requests, ctx))
}

async function applyRequests(requests: TweakRequest[], ctx: TweakContext): Promise<TweakResult[]> {
  const results = new Map<string, TweakResult>()
  const seen = new Set<string>()
  const todo: { def: TweakDef; enable: boolean }[] = []
  const byId = new Map(resolveDefs().map((t) => [t.id, t]))
  for (const r of requests) {
    if (seen.has(r.id)) continue
    seen.add(r.id)
    const def = byId.get(r.id)
    if (def) todo.push({ def, enable: r.enabled })
    else results.set(r.id, { id: r.id, ok: false, error: 'Неизвестный твик.' })
  }
  if (todo.length === 0) return requests.map((r) => results.get(r.id) as TweakResult)

  const snap = await readSnapshot(todo.map((x) => x.def))
  const backups = loadBackups()
  const actions: Action[] = []
  const planned: { def: TweakDef; enable: boolean }[] = []

  for (const { def, enable } of todo) {
    const st = tweakState(def, snap)
    // Исключение для строки ниже: PRO-твик без загруженных определений, но с резервной копией, откатывается по копии.
    if (!st.available) {
      results.set(def.id, { id: def.id, ok: false, error: 'Этот твик не применим к вашей версии Windows.' })
    } else if (st.enabled === enable && !(def.pro && def.ops.length === 0 && !enable && backups.tweaks[def.id])) {
      results.set(def.id, { id: def.id, ok: true })
    } else if (enable && def.pro && !ctx.isPro) {
      // DryRunSimulationMode: без настоящего ключа активации ничего не меняем, но план действий
      // рассчитываем и показываем как есть — так же, как при реальном включении, просто не выполняем.
      const dryRun = def.ops.length > 0 ? summarizeActions(enableActions(def, snap)) : undefined
      results.set(def.id, { id: def.id, ok: false, needsPro: true, error: 'Этот твик доступен в PRO.', dryRun })
    } else if (enable && def.pro && (await gate(`tweak:${def.id}`, ctx.isPro)) !== 'ok') {
      // Общий флаг сказал «PRO», а подписанный токен не подтвердил: молча отказываем с обычным текстом.
      results.set(def.id, { id: def.id, ok: false, error: GENERIC_FAIL })
    } else if (enable && def.ops.length === 0) {
      results.set(def.id, { id: def.id, ok: false, error: 'Определения PRO-твиков ещё не загружены. Подключитесь к интернету и повторите через минуту.' })
    } else if (tweakNeedsAdmin(def) && !snap.admin) {
      results.set(def.id, { id: def.id, ok: false, needsAdmin: true, error: NEEDS_ADMIN })
    } else {
      planned.push({ def, enable })
      if (enable) {
        backups.tweaks[def.id] = { ts: Date.now(), items: captureBackup(def, snap) }
        actions.push(...enableActions(def, snap))
      } else {
        actions.push(...revertActions(def, snap, backups.tweaks[def.id]?.items))
      }
    }
  }

  if (planned.length > 0) {
    saveBackups(backups)
    let errors: ApplyError[] = []
    try {
      const out = await runPsJson<{ errors: ApplyError[] | null }>(APPLY_SCRIPT(actions), 60_000)
      errors = Array.isArray(out.errors) ? out.errors : []
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      errors = planned.map(({ def }) => ({ tid: def.id, e: message, denied: false }))
    }
    invalidateTweakCache()

    // Проверяем не по отчёту скрипта, а по тому, что система реально приняла.
    const after = await readSnapshot(planned.map((p) => p.def))
    const fresh = loadBackups()
    for (const { def, enable } of planned) {
      const st = tweakState(def, after)
      const err = errors.find((e) => e.tid === def.id)
      if (st.enabled === enable) {
        if (!enable) delete fresh.tweaks[def.id]
        results.set(def.id, { id: def.id, ok: true, needsRestart: def.restart || undefined })
      } else {
        if (enable) delete fresh.tweaks[def.id]
        results.set(def.id, {
          id: def.id,
          ok: false,
          needsAdmin: err?.denied || undefined,
          error: err?.denied
            ? NEEDS_ADMIN
            : err
              ? `Не удалось применить: ${err.e}`
              : 'Windows не приняла изменение (параметр защищён системой или перезаписывается политикой).'
        })
      }
    }
    saveBackups(fresh)
  }

  return requests.map((r) => results.get(r.id) as TweakResult)
}

/** Откатывает всё, что применила программа (есть резервные значения), к исходным значениям. */
export async function revertAllTweaks(ctx: TweakContext): Promise<TweakResult[]> {
  const ids = Object.keys(loadBackups().tweaks)
  if (ids.length === 0) return []
  return setTweaks(ids.map((id) => ({ id, enabled: false })), ctx)
}

/** Только для автотестов: действия, которые движок выполнит для твика (все службы и задачи считаются существующими). */
export function debugActions(def: TweakDef, enable: boolean): { actions: Action[]; script: string } {
  const everything: Snapshot = {
    admin: true,
    build: 99999,
    get: (spec) => (spec.k === 'svc' ? { start: 3, delayed: 0 } : spec.k === 'task' ? true : spec.k === 'key' ? false : null)
  }
  const actions = enable ? enableActions(def, everything) : revertActions(def, everything, undefined)
  return { actions, script: APPLY_SCRIPT(actions) }
}