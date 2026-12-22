const STRICT_DELETE_KEY = 'cc.strictDelete'

export function isStrictDelete(): boolean {
  return window.localStorage.getItem(STRICT_DELETE_KEY) === 'on'
}

export function setStrictDelete(enabled: boolean): void {
  window.localStorage.setItem(STRICT_DELETE_KEY, enabled ? 'on' : 'off')
}
