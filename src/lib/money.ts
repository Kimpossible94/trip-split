import type { Currency } from './types'

export function assertInt(n: number, label = 'amount'): void {
  if (!Number.isSafeInteger(n)) throw new Error(`${label} must be a safe integer: ${n}`)
}

/**
 * total을 weights 비율로 정수 배분한다 (최대 나머지 방식).
 * - 결과의 합은 항상 total
 * - 나머지는 소수부가 큰 순서, 같으면 앞 인덱스부터 1씩
 * - total이 음수(할인)여도 동작한다
 */
export function allocate(total: number, weights: number[]): number[] {
  assertInt(total, 'total')
  if (weights.length === 0) throw new Error('weights must not be empty')
  for (const w of weights) {
    assertInt(w, 'weight')
    if (w < 0) throw new Error('weight must be >= 0')
  }
  const wSum = weights.reduce((a, b) => a + b, 0)
  if (wSum === 0) throw new Error('sum of weights must be > 0')

  const sign = total < 0 ? -1 : 1
  const abs = Math.abs(total)
  assertInt(abs * wSum, 'total * weights')

  const base = weights.map((w) => Math.floor((abs * w) / wSum))
  const rem = weights.map((w) => (abs * w) % wSum)
  let left = abs - base.reduce((a, b) => a + b, 0)

  const order = weights.map((_, i) => i).sort((a, b) => rem[b] - rem[a] || a - b)
  for (const i of order) {
    if (left === 0) break
    base[i] += 1
    left -= 1
  }
  return base.map((v) => v * sign + 0)
}

/** N빵: 나머지는 ids 순서대로 1씩 */
export function splitEvenly(total: number, ids: string[]): Record<string, number> {
  if (ids.length === 0) throw new Error('participants must not be empty')
  if (new Set(ids).size !== ids.length) throw new Error('duplicate participant')
  const parts = allocate(total, ids.map(() => 1))
  return Object.fromEntries(ids.map((id, i) => [id, parts[i]]))
}

/** "9.12" → 91200. 소수점 4자리까지, 부동소수점 없이 문자열로 파싱 */
export function parseRate(input: string): number | null {
  const m = /^\s*(\d{1,6})(?:\.(\d{1,4}))?\s*$/.exec(input)
  if (!m) return null
  const v = Number(m[1]) * 10000 + Number((m[2] ?? '').padEnd(4, '0'))
  return v > 0 ? v : null
}

export function formatRate(e4: number): string {
  const int = Math.floor(e4 / 10000)
  const frac = String(e4 % 10000).padStart(4, '0').replace(/0+$/, '')
  return frac ? `${int}.${frac}` : String(int)
}

/** 반올림 정수 나눗셈 (n >= 0, d > 0, 0.5는 올림) */
function divRound(n: number, d: number): number {
  return Math.floor((2 * n + d) / (2 * d))
}

/** 지출 금액을 원화 정수로. 엔화는 환율 적용 후 반올림 */
export function toKrw(amount: number, currency: Currency, krwPerJpyE4: number): number {
  assertInt(amount)
  if (currency === 'KRW') return amount
  assertInt(krwPerJpyE4, 'rate')
  if (krwPerJpyE4 <= 0) throw new Error('rate must be > 0')
  const sign = amount < 0 ? -1 : 1
  const v = Math.abs(amount) * krwPerJpyE4
  assertInt(v, 'amount * rate')
  return sign * divRound(v, 10000) + 0
}

/** 표시용: 원화를 엔화로 대략 환산 */
export function krwToJpyApprox(krw: number, krwPerJpyE4: number): number {
  const sign = krw < 0 ? -1 : 1
  return sign * divRound(Math.abs(krw) * 10000, krwPerJpyE4) + 0
}

export function formatMoney(amount: number, currency: Currency): string {
  const s = amount.toLocaleString('ko-KR')
  return currency === 'JPY' ? `¥${s}` : `${s}원`
}
