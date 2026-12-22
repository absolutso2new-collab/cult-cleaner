export type Verdict = 'ok' | 'free' | 'silent'

export const GENERIC_FAIL = 'Не удалось выполнить действие. Повторите позже.'

/** Open-source build: all features are unlocked locally without subscriptions. */
export function isSuspended(): boolean {
  return false
}

export async function gate(_feature: string, _claimedPro: boolean): Promise<Verdict> {
  return 'ok'
}

export function resetGateForTests(): void {}
