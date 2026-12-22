import { randomBytes } from 'node:crypto'

/**
 * Memory Masking: вместо обычной строки секрет в памяти процесса хранится как две раздельные доли
 * одинаковой длины (classic XOR split): shareA — случайный шум, shareB — исходные байты, перекрытые
 * этим шумом. По отдельности ни одна доля ничего не говорит о значении. Собираются обратно только на
 * микросекунды чтения и сразу затираются нулями через Buffer.fill(0) — строку JS затереть нельзя
 * (она неизменяема), а Buffer можно, поэтому секрет хранится именно в них, а не в обычной string.
 *
 * Честно: сам возвращаемый revealSecret() результат — обычная строка (так её ждут вызовы API), и
 * жить она будет до сборки мусора V8. Маскирование не исключает секрет из памяти навсегда — оно
 * убирает его из состояния покоя (там, где он лежит почти всё время работы программы) и оставляет
 * открытым только на момент непосредственного использования.
 */
export interface MaskedSecret {
  shareA: Buffer
  shareB: Buffer
}

export function maskSecret(value: string): MaskedSecret {
  const data = Buffer.from(value, 'utf-8')
  const shareA = randomBytes(data.length)
  const shareB = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i++) shareB[i] = data[i] ^ shareA[i]
  data.fill(0)
  return { shareA, shareB }
}

export function revealSecret(mask: MaskedSecret | null): string {
  if (!mask) return ''
  const out = Buffer.alloc(mask.shareA.length)
  for (let i = 0; i < out.length; i++) out[i] = mask.shareA[i] ^ mask.shareB[i]
  const text = out.toString('utf-8')
  out.fill(0)
  return text
}

export function wipeSecret(mask: MaskedSecret | null): void {
  if (!mask) return
  mask.shareA.fill(0)
  mask.shareB.fill(0)
}
