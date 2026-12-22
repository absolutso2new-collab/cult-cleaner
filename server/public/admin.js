// Консоль Cult Cleaner: ключи, релизы, новости, счётчик.
// Без сборки и без зависимостей. Весь вывод экранируется (см. html``), CSP запрещает inline-скрипты.

const $ = (sel, root = document) => root.querySelector(sel)
const app = $('#app')

/* -------------------------------- шаблоны -------------------------------- */
class Raw {
  constructor(s) { this.s = s }
}
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c])
const fmt = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(fmt).join('') : esc(v))
const html = (strings, ...vals) => new Raw(strings.reduce((out, s, i) => out + s + (i < vals.length ? fmt(vals[i]) : ''), ''))
const put = (el, tpl) => { el.innerHTML = tpl.s; applyDynamic(el) }

/** CSP не пускает style="", поэтому числовые значения ставим через CSSOM. */
function applyDynamic(root) {
  root.querySelectorAll('[data-var]').forEach((el) => {
    for (const pair of el.dataset.var.split(';')) {
      const [k, v] = pair.split(':')
      if (k) el.style.setProperty(k.trim(), v.trim())
    }
  })
}

/* --------------------------------- формат --------------------------------- */
const num = (n) => new Intl.NumberFormat('ru-RU').format(n ?? 0)
const plural = (n, [one, few, many]) => {
  const a = Math.abs(n) % 100, b = a % 10
  if (a > 10 && a < 20) return many
  if (b > 1 && b < 5) return few
  return b === 1 ? one : many
}
const dateOf = (sec) => new Date(sec * 1000).toLocaleDateString('ru-RU')
const stampOf = (sec) => new Date(sec * 1000).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })
const ago = (sec) => {
  const d = Date.now() / 1000 - sec
  if (d < 90) return 'только что'
  if (d < 3600) return `${Math.round(d / 60)} мин назад`
  if (d < 86400) return `${Math.round(d / 3600)} ч назад`
  return `${Math.round(d / 86400)} дн назад`
}
const days = (n) => `${n} ${plural(n, ['день', 'дня', 'дней'])}`

/* ----------------------------------- API ----------------------------------- */
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api/admin/${path}`, {
    method,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'cc-admin' },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  let data = {}
  try { data = await res.json() } catch { /* пустой ответ */ }
  if (res.status === 401 && path !== 'login') {
    showLogin()
    throw new Error('Сессия закончилась. Войдите снова.')
  }
  if (!res.ok || data.ok === false) throw new Error(data.message || `Ошибка сервера (${res.status})`)
  return data
}

let toastTimer
function toast(text, bad = false) {
  const el = $('#toast')
  el.textContent = text
  el.className = `show${bad ? ' bad' : ''}`
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { el.className = '' }, bad ? 5200 : 2400)
}
const fail = (e) => toast(e.message || 'Что-то пошло не так', true)

async function copy(text, done = 'Скопировано') {
  try {
    await navigator.clipboard.writeText(text)
    toast(done)
    return
  } catch {
    // Встроенные браузеры и страницы без разрешения не дают Clipboard API: пробуем старый способ.
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
  document.body.appendChild(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  area.remove()
  if (ok) toast(done)
  else toast('Не удалось скопировать. Выделите текст и нажмите Ctrl+C.', true)
}

function dialog({ title, body = '', ok = 'Готово', danger = false, cancel = 'Отмена' }) {
  const dlg = $('#dlg')
  put(dlg, html`<form method="dialog">
    <h2>${title}</h2>
    <div class="dlg-body">${body}</div>
    <div class="dlg-actions">
      <button class="btn ${danger ? 'danger' : 'primary'}" value="ok">${ok}</button>
      <button class="btn" value="cancel" formnovalidate>${cancel}</button>
    </div></form>`)
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const form = dlg.querySelector('form')
      resolve(dlg.returnValue === 'ok' ? Object.fromEntries(new FormData(form)) : null)
    }, { once: true })
    dlg.showModal()
  })
}
const confirmDialog = async (title, text, ok, danger = true) =>
  (await dialog({ title, body: html`<p>${text}</p>`, ok, danger })) !== null

/* --------------------------------- каркас --------------------------------- */
const NAV = [
  { id: 'overview', label: 'Обзор', page: pageOverview },
  { id: 'keys', label: 'Ключи', page: pageKeys },
  { id: 'releases', label: 'Релизы', page: pageReleases },
  { id: 'news', label: 'Новости', page: pageNews },
  { id: 'installs', label: 'Установки', page: pageInstalls }
]

function showLogin() {
  put(app, html`<div class="login"><form id="login">
    <div class="mark">Cult Cleaner<small>Консоль лицензий и обновлений</small></div>
    <label class="f">Пароль администратора
      <input type="password" name="password" autocomplete="current-password" required autofocus></label>
    <p class="err" id="login-err" role="alert"></p>
    <button class="btn primary" type="submit">Войти</button>
  </form></div>`)
  document.title = 'Вход в консоль Cult Cleaner'
}

function showShell() {
  put(app, html`<div class="shell">
    <aside class="rail">
      <div class="mark">Cult Cleaner<small>Консоль выпуска</small></div>
      <nav class="nav" aria-label="Разделы">
        ${NAV.map((n) => html`<a href="#/${n.id}" data-nav="${n.id}">${n.label}</a>`)}
      </nav>
      <div class="rail-foot"><button class="link" data-act="logout">Выйти</button></div>
    </aside>
    <main id="view" tabindex="-1"></main></div>`)
}

let routeToken = 0
async function route() {
  const id = (location.hash.match(/^#\/(\w+)/) || [])[1] || 'overview'
  const item = NAV.find((n) => n.id === id) || NAV[0]
  if (!$('#view')) showShell()
  document.querySelectorAll('[data-nav]').forEach((a) => {
    if (a.dataset.nav === item.id) a.setAttribute('aria-current', 'page')
    else a.removeAttribute('aria-current')
  })
  document.title = `${item.label}: консоль Cult Cleaner`
  const view = $('#view')
  const token = ++routeToken
  put(view, html`<p class="skeleton">Загружаю…</p>`)
  try {
    await item.page(view, () => token === routeToken)
  } catch (e) {
    if (token === routeToken && $('#view')) put(view, html`<p class="empty"><b>Не удалось загрузить раздел.</b><br>${e.message}</p>`)
  }
}

/* --------------------------------- обзор --------------------------------- */
function barRows(list, total) {
  if (!list.length) return html`<p class="muted">Пока нет данных.</p>`
  const max = Math.max(1, ...list.map((r) => r.n))
  return html`<ul class="rows">${list.map((r) => html`<li>
    <span class="mono">${r.label || 'неизвестно'}</span>
    <span class="track"><span class="fill" data-var="--w:${(r.n / max) * 100}"></span></span>
    <span class="cnt" title="${total ? Math.round((r.n / total) * 100) + '% установок' : ''}">${num(r.n)}</span></li>`)}</ul>`
}

async function pageOverview(view, alive) {
  const [s, rel] = await Promise.all([api('stats'), api('releases')])
  if (!alive()) return
  const t = s.totals
  const maxActive = Math.max(1, ...s.daily.map((d) => d.active))
  const live = rel.items.find((r) => r.status === 'published')
  const liveLine = live
    ? html`Версия <b>${live.version}</b> опубликована для ${live.rollout}% пользователей и стоит у <b>${t.installs ? Math.round((live.installed / t.installs) * 100) : 0}%</b> установок.`
    : html`Опубликованных версий пока нет. Добавьте первую в разделе «Релизы».`

  put(view, html`
    <header class="page-head"><h1>Обзор</h1><span class="muted">Данные обновляются при каждом открытии</span></header>
    <p class="hero"><span class="n">${num(t.installs)}</span> ${plural(t.installs, ['установка', 'установки', 'установок'])}, <span class="n">${num(t.online)}</span> из них сейчас в сети</p>
    <p class="hero-sub">${liveLine}</p>

    <div class="two">
      <section aria-label="Активность за 30 дней">
        <h2>Активность за 30 дней</h2>
        <div class="legend"><span class="fresh">Новые установки</span><span>Вернувшиеся</span></div>
        <div class="pulse">${s.daily.map((d, i) => html`<div class="bar" data-var="--h:${(d.active / maxActive) * 100};--f:${d.active ? (Math.min(d.fresh, d.active) / d.active) * 100 : 0};--i:${i}"
          title="${d.day}: ${d.active} активных, ${d.fresh} новых"><i></i></div>`)}</div>
        <div class="axis"><span>${dateOf(Date.parse(s.daily[0].day) / 1000)}</span><span>Сегодня</span></div>
      </section>
      <section aria-label="Сводка">
        <h2>Сводка</h2>
        <ul class="ledger">
          <li><span>Активны сегодня</span><i class="lead"></i><b>${num(t.dau)}</b></li>
          <li><span>Активны за 30 дней</span><i class="lead"></i><b>${num(t.mau)}</b></li>
          <li class="pro"><span>Устройства с PRO</span><i class="lead"></i><b>${num(t.proDevices)}</b></li>
          <li><span>Оптимизаций выполнено</span><i class="lead"></i><b>${num(t.optimizations)}</b></li>
          <li><span>Ключей свободно</span><i class="lead"></i><b>${num(s.licenses.unused)}</b></li>
          <li><span>Ключей активно</span><i class="lead"></i><b>${num(s.licenses.active)}</b></li>
          <li><span>Истекли или отозваны</span><i class="lead"></i><b>${num(s.licenses.expired + s.licenses.revoked)}</b></li>
        </ul>
      </section>
    </div>

    <div class="two">
      <section><h2>Версии у пользователей</h2>${barRows(s.versions, t.installs)}</section>
      <section><h2>Страны</h2>${barRows(s.countries, t.installs)}</section>
    </div>`)
}

/* ---------------------------------- ключи ---------------------------------- */
const keyState = (l) => {
  const now = Date.now() / 1000
  if (l.status === 'revoked') return { cls: 'bad', label: 'Отозван' }
  if (l.activated_at === null) return { cls: 'free', label: 'Свободен' }
  if (l.expires_at !== null && l.expires_at <= now) return { cls: 'warn', label: 'Истёк' }
  return { cls: 'ok', label: 'Активен' }
}
const keyTerm = (l) => {
  if (l.activated_at === null) return l.duration_days ? `${days(l.duration_days)} после активации` : 'Бессрочный'
  if (l.expires_at === null) return 'Бессрочный'
  const left = Math.ceil((l.expires_at - Date.now() / 1000) / 86400)
  return left > 0 ? `до ${dateOf(l.expires_at)}, ещё ${days(left)}` : `закончился ${dateOf(l.expires_at)}`
}

const keysUi = { state: '', q: '', open: new Set(), items: [] }
const TAB_LABELS = { '': 'Все', unused: 'Свободные', active: 'Активные', expired: 'Истёкшие', revoked: 'Отозванные' }

async function pageKeys(view, alive) {
  const s = (await api('stats')).licenses
  if (!alive()) return
  const counts = { '': s.total, unused: s.unused, active: s.active, expired: s.expired, revoked: s.revoked }
  const tabs = [['', 'Все'], ['unused', 'Свободные'], ['active', 'Активные'], ['expired', 'Истёкшие'], ['revoked', 'Отозванные']]
  put(view, html`
    <header class="page-head"><h1>Ключи</h1><span class="muted">Лицензия привязывается к компьютеру при первой активации</span></header>
    <form class="maker" id="maker">
      <label class="f">Количество<input class="num" type="number" name="count" min="1" max="200" value="1" required></label>
      <div class="f"><span>Срок после активации</span>
        <div class="seg" id="term" role="group" aria-label="Срок">
          <button type="button" aria-pressed="false" data-days="30">30 дней</button>
          <button type="button" aria-pressed="false" data-days="90">90 дней</button>
          <button type="button" aria-pressed="true" data-days="365">Год</button>
          <button type="button" aria-pressed="false" data-days="">Навсегда</button>
        </div></div>
      <label class="f">Устройств<input class="num" type="number" name="maxDevices" min="1" max="50" value="1" required></label>
      <label class="f grow">Кому или за что<input type="text" name="note" maxlength="200" placeholder="Например: Иван, Telegram, оплата 15.10"></label>
      <button class="btn primary" type="submit">Создать ключи</button>
    </form>
    <div id="made"></div>
    <div class="tabs">
      <div class="seg" id="state-tabs" role="group" aria-label="Фильтр по состоянию">
        ${tabs.map(([v, l]) => html`<button type="button" data-state="${v}" aria-pressed="${keysUi.state === v}">${l} ${counts[v === '' ? '' : v]}</button>`)}
      </div>
      <input class="search" id="key-search" type="search" placeholder="Найти по ключу или заметке" value="${keysUi.q}">
    </div>
    <div id="keys-list"></div>`)
  await loadKeys()
}

async function loadKeys() {
  const box = $('#keys-list')
  if (!box) return
  const qs = new URLSearchParams({ limit: '100' })
  if (keysUi.state) qs.set('state', keysUi.state)
  if (keysUi.q) qs.set('q', keysUi.q)
  const [{ items }, stats] = await Promise.all([api(`licenses?${qs}`), api('stats')])
  keysUi.items = items
  const c = stats.licenses
  const counts = { '': c.total, unused: c.unused, active: c.active, expired: c.expired, revoked: c.revoked }
  document.querySelectorAll('#state-tabs button').forEach((b) => {
    b.textContent = `${TAB_LABELS[b.dataset.state]} ${counts[b.dataset.state]}`
  })
  if (!items.length) {
    put(box, html`<p class="empty">${keysUi.q || keysUi.state
      ? html`<b>Ничего не найдено.</b> Сбросьте фильтр или проверьте запрос.`
      : html`<b>Ключей пока нет.</b> Выберите срок выше и нажмите «Создать ключи». Готовые ключи можно сразу скопировать и отправить покупателю.`}</p>`)
    return
  }
  put(box, html`<table class="tbl">
    <thead><tr><th>Ключ</th><th>Состояние</th><th>Срок</th><th>Устройства</th><th>Заметка</th><th></th></tr></thead>
    <tbody>${items.map((l) => {
      const st = keyState(l)
      const open = keysUi.open.has(l.id)
      return html`<tr>
        <td><button class="keycell" data-act="copy" data-text="${l.key}" title="Нажмите, чтобы скопировать">${l.key}</button></td>
        <td><span class="st ${st.cls}">${st.label}</span></td>
        <td>${keyTerm(l)}</td>
        <td>${l.devices} из ${l.max_devices}</td>
        <td class="note">${l.note || '—'}</td>
        <td><div class="acts">
          <button class="btn sm" data-act="devices" data-id="${l.id}">${open ? 'Скрыть' : 'Устройства'}</button>
          <button class="btn sm" data-act="edit" data-id="${l.id}">Изменить</button>
          ${l.expires_at !== null || l.activated_at === null ? html`<button class="btn sm" data-act="extend" data-id="${l.id}">Продлить</button>` : ''}
          ${l.status === 'revoked'
            ? html`<button class="btn sm" data-act="restore" data-id="${l.id}">Вернуть</button>`
            : html`<button class="btn sm danger" data-act="revoke" data-id="${l.id}">Отозвать</button>`}
          <button class="btn sm danger" data-act="delete-key" data-id="${l.id}">Удалить</button>
        </div></td></tr>
        ${open ? html`<tr class="sub-row"><td colspan="6" id="dev-${l.id}">Загружаю устройства…</td></tr>` : ''}`
    })}</tbody></table>`)
  for (const id of keysUi.open) if (items.some((l) => l.id === id)) renderDevices(id)
}

async function renderDevices(id) {
  const cell = $(`#dev-${CSS.escape(id)}`)
  if (!cell) return
  try {
    const { activations } = await api(`licenses/${id}`)
    put(cell, activations.length
      ? html`<table class="tbl"><tbody>${activations.map((a) => html`<tr>
          <td class="mono">${a.hwid}</td><td>версия ${a.app_version || '—'}</td>
          <td>активирован ${stampOf(a.created_at)}</td><td>был в сети ${ago(a.last_seen)}</td>
          <td><div class="acts"><button class="btn sm danger" data-act="unbind" data-id="${id}" data-aid="${a.id}">Отвязать</button></div></td></tr>`)}</tbody></table>`
      : html`<span class="muted">Ключ ещё не активирован ни на одном устройстве.</span>`)
  } catch (e) { put(cell, html`<span class="err">${e.message}</span>`) }
}

/* --------------------------------- релизы --------------------------------- */
function parseLatestYml(text) {
  const pick = (re) => (text.match(re) || [])[1]?.trim().replace(/^['"]|['"]$/g, '') || ''
  return {
    version: pick(/^version:\s*(.+)$/m),
    sha512: pick(/^\s+sha512:\s*(.+)$/m) || pick(/^sha512:\s*(.+)$/m),
    size: pick(/^\s+size:\s*(\d+)/m),
    url: /^https?:/i.test(pick(/^\s*-?\s*url:\s*(.+)$/m)) ? pick(/^\s*-?\s*url:\s*(.+)$/m) : ''
  }
}
const statusInfo = { draft: ['warn', 'Черновик'], published: ['ok', 'Опубликована'], withdrawn: ['off', 'Снята с публикации'] }
const bytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} МБ` : `${Math.round(n / 1024)} КБ`)

async function pageReleases(view, alive) {
  const [{ items }, stats] = await Promise.all([api('releases'), api('stats')])
  if (!alive()) return
  const total = stats.totals.installs
  put(view, html`
    <header class="page-head"><h1>Релизы</h1><span class="muted">Сначала собираете установщик, потом отправляете его пользователям одной кнопкой</span></header>

    <form class="composer" id="composer">
      <h2>Новая версия</h2>
      <label class="f">Вставьте содержимое файла latest.yml из папки dist, поля ниже заполнятся сами
        <textarea id="yml" name="yml" rows="3" placeholder="version: 2.46.0&#10;files:&#10;  - url: ...&#10;    sha512: ...&#10;    size: ..."></textarea></label>
      <div class="grid">
        <label class="f">Версия<input type="text" name="version" class="mono" placeholder="2.46.0" required pattern="v?\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.\\-]+)?"></label>
        <label class="f">Размер установщика, байт<input type="text" name="size" class="mono" inputmode="numeric" required></label>
        <label class="f wide">Ссылка на установщик (например, из GitHub Releases)<input type="text" name="url" class="mono" placeholder="https://github.com/…/Cult-Cleaner-Setup-2.46.0.exe" required></label>
        <label class="f wide">SHA-512 в base64<input type="text" name="sha512" class="mono" required></label>
        <label class="f wide">Что нового (по одному пункту в строке, это увидят пользователи)
          <textarea name="notes" rows="4" placeholder="Исправлена очистка защищённых файлов&#10;Ускорен запуск"></textarea></label>
      </div>
      <details><summary>Дополнительно</summary>
        <label class="f">Минимальная поддерживаемая версия: все, у кого версия ниже, обязаны обновиться
          <input type="text" name="minSupported" class="mono" placeholder="Например, 2.40.0"></label></details>
      <div><button class="btn primary" type="submit">Сохранить черновик</button></div>
    </form>

    ${items.length ? html`<ol class="timeline">${items.map((r) => relCard(r, total))}</ol>`
      : html`<p class="empty"><b>Версий пока нет.</b> Соберите установщик командой <span class="mono">npm run dist</span>, загрузите его в GitHub Releases и добавьте версию формой выше.</p>`}`)
  bindHold(view)
}

function relCard(r, total) {
  const [cls, label] = statusInfo[r.status]
  const pct = total ? Math.min(100, Math.round((r.installed / total) * 100)) : 0
  const published = r.status === 'published'
  return html`<li class="rel ${r.status}" data-id="${r.id}">
    <div class="rel-head"><span class="rel-ver">${r.version}</span><span class="st ${cls}">${label}</span>
      <span class="muted">${r.published_at ? stampOf(r.published_at) : `создана ${stampOf(r.created_at)}`}, ${bytes(r.size)}</span></div>
    <div class="rel-text">
      <label class="f">Что нового (это видят пользователи, по пункту в строке)
        <textarea data-role="notes" rows="3" placeholder="Пока пусто. Напишите, что изменилось в этой версии.">${r.notes}</textarea></label>
      <button class="btn sm" type="button" data-act="save-notes" data-id="${r.id}">Сохранить текст</button>
    </div>
    ${r.status !== 'draft' ? html`<div class="adopt"><span class="track"><span class="fill" data-var="--w:${pct}"></span></span>
      <span>У ${num(r.installed)} из ${num(total)} установок (${pct}%)</span></div>` : ''}
    <div class="rel-controls">
      <div class="f"><span>Кому отправить</span><div class="seg" data-role="rollout" role="group" aria-label="Процент раскатки">
        ${[10, 25, 50, 100].map((p) => html`<button type="button" data-p="${p}" aria-pressed="${r.rollout === p || (p === 100 && ![10, 25, 50].includes(r.rollout))}">${p === 100 ? 'Всем' : p + '%'}</button>`)}</div></div>
      <label class="check"><input type="checkbox" data-role="mandatory" ${r.mandatory ? 'checked' : ''}> Обязательное обновление</label>
      ${published ? '' : html`<label class="check"><input type="checkbox" data-role="announce" checked> Добавить в новости</label>`}
    </div>
    <div class="rel-controls">
      ${published
        ? html`<button class="btn danger" data-act="withdraw" data-id="${r.id}">Снять с публикации</button>`
        : html`<button class="hold" type="button" data-hold="${r.id}">Отправить пользователям<small>Удерживайте, чтобы подтвердить</small></button>
               <button class="btn danger" data-act="delete-release" data-id="${r.id}">Удалить</button>`}
    </div></li>`
}

/** Кнопка с подтверждением удержанием: случайный клик не разошлёт обновление всем. */
const HOLD_MS = 1200
function bindHold(root) {
  root.querySelectorAll('.hold').forEach((btn) => {
    let timer = 0, start = 0
    const reset = () => { clearInterval(timer); timer = 0; btn.style.setProperty('--p', '0'); start = 0 }
    const tick = () => {
      const p = Math.min(1, (performance.now() - start) / HOLD_MS)
      btn.style.setProperty('--p', String(p))
      if (p >= 1) { reset(); publishFrom(btn) }
    }
    const begin = () => {
      if (timer || btn.disabled) return
      start = performance.now()
      timer = setInterval(tick, 30)
    }
    btn.addEventListener('pointerdown', (e) => { if (e.button === 0) begin() })
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) btn.addEventListener(ev, reset)
    btn.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); begin() } })
    btn.addEventListener('keyup', reset)
  })
}

async function publishFrom(btn) {
  const card = btn.closest('.rel')
  const id = card.dataset.id
  const rollout = Number($('[data-role=rollout] [aria-pressed=true]', card)?.dataset.p || 100)
  const announce = Boolean($('[data-role=announce]', card)?.checked)
  btn.disabled = true
  try {
    await api(`releases/${id}/publish`, { method: 'POST', body: { rollout, announce } })
    toast(rollout === 100 ? 'Обновление отправлено всем пользователям' : `Обновление отправлено ${rollout}% пользователей`)
    route()
  } catch (e) { fail(e); btn.disabled = false }
}

/* --------------------------------- новости --------------------------------- */
async function pageNews(view, alive) {
  const { items } = await api('news')
  if (!alive()) return
  put(view, html`
    <header class="page-head"><h1>Новости</h1><span class="muted">Лента на главной странице программы. Новые пользователи видят её сразу</span></header>
    <form class="composer" id="news-form">
      <label class="f">Заголовок<input type="text" name="title" maxlength="120" required placeholder="Например: Скидка на PRO до конца месяца"></label>
      <label class="f">Текст (по одной строке на пункт)<textarea name="lines" rows="4" required></textarea></label>
      <label class="check"><input type="checkbox" name="pinned"> Закрепить сверху</label>
      <div><button class="btn primary" type="submit">Опубликовать новость</button></div>
    </form>
    ${items.length ? html`<table class="tbl"><thead><tr><th>Заголовок</th><th>Текст</th><th>Дата</th><th></th></tr></thead><tbody>
      ${items.map((n) => html`<tr><td>${n.pinned ? html`<span class="tag">Закреплено</span> ` : ''}${n.title}</td>
        <td class="note">${n.lines.join(' / ')}</td><td>${dateOf(n.created_at)}</td>
        <td><div class="acts"><button class="btn sm danger" data-act="delete-news" data-id="${n.id}">Удалить</button></div></td></tr>`)}</tbody></table>`
      : html`<p class="empty"><b>Новостей нет.</b> Опубликуйте первую формой выше, или она появится сама при отправке релиза.</p>`}`)
}

/* -------------------------------- установки -------------------------------- */
let installsPage = 0
async function pageInstalls(view, alive) {
  installsPage = 0
  put(view, html`<header class="page-head"><h1>Установки</h1><span class="muted">Идентификаторы устройств хранятся только в виде хэша</span></header>
    <div id="installs"></div><div class="more" id="installs-more"></div>`)
  await loadInstalls(alive)
}
async function loadInstalls(alive = () => true) {
  const { items } = await api(`installs?limit=50&offset=${installsPage * 50}`)
  if (!alive()) return
  const box = $('#installs')
  if (installsPage === 0 && !items.length) {
    put(box, html`<p class="empty"><b>Установок пока нет.</b> Они появятся, когда первое приложение отправит данные на сервер.</p>`)
    return
  }
  if (installsPage === 0) put(box, html`<table class="tbl"><thead><tr><th>Устройство</th><th>Версия</th><th>Система</th><th>Страна</th><th>В сети</th><th>Запусков</th><th>Оптимизаций</th><th></th></tr></thead><tbody id="installs-body"></tbody></table>`)
  $('#installs-body').insertAdjacentHTML('beforeend', html`${items.map((i) => html`<tr>
    <td class="mono">${i.hwid_hash}</td><td class="mono">${i.app_version || '—'}</td><td>${i.os || '—'}</td><td>${i.country || '—'}</td>
    <td>${ago(i.last_seen)}</td><td>${num(i.launches)}</td><td>${num(i.optimizations)}</td><td>${i.pro ? html`<span class="tag">PRO</span>` : ''}</td></tr>`)}`.s)
  put($('#installs-more'), items.length === 50 ? html`<button class="btn" data-act="more-installs">Показать ещё</button>` : html``)
}

/* ------------------------------ обработчики ------------------------------ */
document.addEventListener('submit', async (e) => {
  const form = e.target
  if (form.id === 'login') {
    e.preventDefault()
    const err = $('#login-err')
    err.textContent = ''
    try {
      await api('login', { method: 'POST', body: { password: new FormData(form).get('password') } })
      showShell(); route()
    } catch (ex) { err.textContent = ex.message }
  }

  if (form.id === 'maker') {
    e.preventDefault()
    const f = Object.fromEntries(new FormData(form))
    const d = $('#term [aria-pressed=true]').dataset.days
    try {
      const res = await api('licenses', { method: 'POST', body: { count: Number(f.count), maxDevices: Number(f.maxDevices), note: f.note, durationDays: d === '' ? null : Number(d) } })
      const term = res.durationDays ? days(res.durationDays) : 'бессрочно'
      put($('#made'), html`<div class="made"><div class="made-head">
        <span>Создано ${res.keys.length} ${plural(res.keys.length, ['ключ', 'ключа', 'ключей'])} (${term}, устройств: ${res.maxDevices})</span>
        <span><button class="btn sm" type="button" data-act="copy" data-text="${res.keys.join('\n')}" data-done="Ключи скопированы">Копировать все</button>
        <button class="btn sm" type="button" data-act="download-keys" data-text="${res.keys.join('\n')}">Скачать .txt</button></span></div>
        <pre>${res.keys.join('\n')}</pre></div>`)
      form.elements.note.value = ''
      await loadKeys()
    } catch (ex) { fail(ex) }
  }

  if (form.id === 'composer') {
    e.preventDefault()
    const f = Object.fromEntries(new FormData(form))
    try {
      await api('releases', { method: 'POST', body: { version: f.version, url: f.url, sha512: f.sha512, size: Number(f.size), notes: f.notes, minSupported: f.minSupported } })
      toast('Черновик сохранён. Проверьте его в списке ниже и отправьте пользователям.')
      route()
    } catch (ex) { fail(ex) }
  }

  if (form.id === 'news-form') {
    e.preventDefault()
    const f = Object.fromEntries(new FormData(form))
    try {
      await api('news', { method: 'POST', body: { title: f.title, lines: f.lines, pinned: Boolean(f.pinned) } })
      toast('Новость опубликована')
      route()
    } catch (ex) { fail(ex) }
  }
})

document.addEventListener('input', (e) => {
  if (e.target.id === 'yml') {
    const p = parseLatestYml(e.target.value)
    const form = e.target.form
    for (const k of ['version', 'sha512', 'size', 'url']) if (p[k]) form.elements[k].value = p[k]
  }
  if (e.target.id === 'key-search') {
    clearTimeout(pageKeys.t)
    pageKeys.t = setTimeout(() => { keysUi.q = e.target.value.trim(); loadKeys().catch(fail) }, 250)
  }
})

document.addEventListener('change', async (e) => {
  if (e.target.dataset.role === 'mandatory') {
    const id = e.target.closest('.rel').dataset.id
    try {
      await api(`releases/${id}`, { method: 'PATCH', body: { mandatory: e.target.checked } })
      toast(e.target.checked ? 'Обновление станет обязательным' : 'Обновление необязательное')
    } catch (ex) { fail(ex); e.target.checked = !e.target.checked }
  }
})

document.addEventListener('click', async (e) => {
  const seg = e.target.closest('.seg button')
  if (seg) {
    const group = seg.parentElement
    if (group.id === 'state-tabs') {
      keysUi.state = seg.dataset.state
      group.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === seg)))
      loadKeys().catch(fail)
      return
    }
    group.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === seg)))
    if (group.dataset.role === 'rollout') {
      const card = group.closest('.rel')
      if (card.classList.contains('published')) {
        try {
          await api(`releases/${card.dataset.id}`, { method: 'PATCH', body: { rollout: Number(seg.dataset.p) } })
          toast(`Раскатка: ${seg.dataset.p === '100' ? 'все пользователи' : seg.dataset.p + '%'}`)
        } catch (ex) { fail(ex) }
      }
    }
    return
  }

  const el = e.target.closest('[data-act]')
  if (!el) return
  const { act, id, aid, text } = el.dataset
  try {
    switch (act) {
      case 'logout':
        await api('logout', { method: 'POST' }).catch(() => {})
        showLogin(); break
      case 'copy': await copy(text, el.dataset.done); break
      case 'download-keys': {
        const url = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain' }))
        const a = Object.assign(document.createElement('a'), { href: url, download: `cult-cleaner-keys-${Date.now()}.txt` })
        a.click(); URL.revokeObjectURL(url); break
      }
      case 'devices':
        keysUi.open.has(id) ? keysUi.open.delete(id) : keysUi.open.add(id)
        await loadKeys(); break
      case 'revoke':
        if (await confirmDialog('Отозвать ключ?', 'Программа у владельца потеряет PRO при ближайшей проверке, в течение 30 минут после подключения к интернету. Позже ключ можно вернуть.', 'Отозвать')) {
          await api(`licenses/${id}/revoke`, { method: 'POST', body: {} }); toast('Ключ отозван'); await loadKeys()
        } break
      case 'restore':
        await api(`licenses/${id}/restore`, { method: 'POST', body: {} }); toast('Ключ снова действует'); await loadKeys(); break
      case 'extend': {
        const r = await dialog({ title: 'Продлить ключ', ok: 'Продлить', body: html`<label class="f">На сколько дней<input type="number" name="days" min="1" max="3650" value="30" required autofocus></label>` })
        if (r) { await api(`licenses/${id}/extend`, { method: 'POST', body: { days: Number(r.days) } }); toast('Срок продлён'); await loadKeys() }
        break
      }
      case 'edit': {
        const l = keysUi.items.find((x) => x.id === id)
        const r = await dialog({ title: 'Изменить ключ', ok: 'Сохранить', body: html`
          <label class="f">Заметка<input type="text" name="note" maxlength="200" value="${l.note}"></label>
          <label class="f">Сколько устройств может использовать ключ<input type="number" name="maxDevices" min="1" max="50" value="${l.max_devices}" required></label>` })
        if (r) { await api(`licenses/${id}`, { method: 'PATCH', body: { note: r.note, maxDevices: Number(r.maxDevices) } }); toast('Сохранено'); await loadKeys() }
        break
      }
      case 'delete-key':
        if (await confirmDialog('Удалить ключ?', 'Ключ и все его привязки исчезнут без возможности восстановления. Если нужно просто закрыть доступ, лучше отозвать ключ.', 'Удалить')) {
          await api(`licenses/${id}`, { method: 'DELETE' }); keysUi.open.delete(id); toast('Ключ удалён'); await loadKeys()
        } break
      case 'unbind':
        if (await confirmDialog('Отвязать устройство?', 'Ключ освободится для другого компьютера. На этом устройстве PRO отключится при ближайшей проверке.', 'Отвязать')) {
          await api(`licenses/${id}/activations/${aid}`, { method: 'DELETE' }); toast('Устройство отвязано'); await loadKeys()
        } break
      case 'save-notes': {
        const notes = $('[data-role=notes]', el.closest('.rel')).value
        await api(`releases/${id}`, { method: 'PATCH', body: { notes } })
        toast('Текст сохранён')
        break
      }
      case 'withdraw':
        if (await confirmDialog('Снять версию с публикации?', 'Пользователи перестанут получать это обновление. Те, кто уже обновился, останутся на ней.', 'Снять с публикации')) {
          await api(`releases/${id}/withdraw`, { method: 'POST', body: {} }); toast('Версия снята с публикации'); route()
        } break
      case 'delete-release':
        if (await confirmDialog('Удалить черновик?', 'Черновик исчезнет без возможности восстановления.', 'Удалить')) {
          await api(`releases/${id}`, { method: 'DELETE' }); toast('Черновик удалён'); route()
        } break
      case 'delete-news':
        await api(`news/${id}`, { method: 'DELETE' }); toast('Новость удалена'); route(); break
      case 'more-installs':
        installsPage++; await loadInstalls(); break
    }
  } catch (ex) { fail(ex) }
})

window.addEventListener('hashchange', () => { if ($('#view')) route() })

/* ----------------------------------- старт ----------------------------------- */
api('me').then(() => { showShell(); route() }).catch(() => showLogin())
