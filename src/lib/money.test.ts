import { describe, expect, it } from 'vitest'
import { allocate, formatRate, krwToJpyApprox, parseRate, splitEvenly, toKrw } from './money'

const sum = (o: Record<string, number> | number[]) => Object.values(o).reduce((a, b) => a + b, 0)

describe('splitEvenly (N빵)', () => {
  it('나누어떨어지면 똑같이', () => {
    expect(splitEvenly(1200, ['a', 'b', 'c', 'd'])).toEqual({ a: 300, b: 300, c: 300, d: 300 })
  })
  it('나머지는 참여자 순서대로 1씩', () => {
    expect(splitEvenly(1001, ['a', 'b', 'c'])).toEqual({ a: 334, b: 334, c: 333 })
    expect(splitEvenly(1003, ['a', 'b', 'c', 'd'])).toEqual({ a: 251, b: 251, c: 251, d: 250 })
  })
  it('순서를 바꾸면 나머지 받는 사람도 바뀐다 (결정적)', () => {
    expect(splitEvenly(10, ['c', 'a', 'b'])).toEqual({ c: 4, a: 3, b: 3 })
  })
  it('1명만 참여하면 전액', () => {
    expect(splitEvenly(4321, ['b'])).toEqual({ b: 4321 })
  })
  it('0원', () => {
    expect(splitEvenly(0, ['a', 'b', 'c'])).toEqual({ a: 0, b: 0, c: 0 })
  })
  it('금액보다 사람이 많아도 합은 유지', () => {
    expect(splitEvenly(2, ['a', 'b', 'c', 'd'])).toEqual({ a: 1, b: 1, c: 0, d: 0 })
  })
  it('불변식: 합 = 금액 (여러 금액·인원)', () => {
    for (let amount = 0; amount <= 500; amount += 7) {
      for (let n = 1; n <= 4; n++) {
        const ids = ['a', 'b', 'c', 'd'].slice(0, n)
        const r = splitEvenly(amount, ids)
        expect(sum(r)).toBe(amount)
        const vals = Object.values(r)
        expect(Math.max(...vals) - Math.min(...vals)).toBeLessThanOrEqual(1)
      }
    }
  })
  it('잘못된 입력은 거부', () => {
    expect(() => splitEvenly(100, [])).toThrow()
    expect(() => splitEvenly(10.5, ['a'])).toThrow()
    expect(() => splitEvenly(10, ['a', 'a'])).toThrow()
  })
})

describe('allocate (비율 배분)', () => {
  it('비율대로, 합 유지', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33])
    expect(allocate(100, [2, 1, 1])).toEqual([50, 25, 25])
    expect(allocate(10, [3, 3, 4])).toEqual([3, 3, 4])
  })
  it('소수부가 큰 쪽이 나머지를 받는다', () => {
    // 100 * [1,2] / 3 = 33.33, 66.67 → 66.67 쪽이 +1
    expect(allocate(100, [1, 2])).toEqual([33, 67])
  })
  it('음수(할인)도 합 유지', () => {
    const r = allocate(-100, [1, 2])
    expect(r).toEqual([-33, -67])
    expect(sum(r)).toBe(-100)
  })
  it('가중치 0인 사람은 0', () => {
    expect(allocate(50, [0, 5, 5])).toEqual([0, 25, 25])
  })
  it('불변식: 무작위 입력에서 합 = total', () => {
    let seed = 42
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n
    for (let t = 0; t < 500; t++) {
      const total = rnd(200000) - 50000
      const weights = Array.from({ length: 1 + rnd(4) }, () => rnd(10000))
      if (!weights.some((w) => w > 0)) weights[0] = 1
      expect(sum(allocate(total, weights))).toBe(total)
    }
  })
  it('가중치 합이 0이면 거부', () => {
    expect(() => allocate(10, [0, 0])).toThrow()
  })
})

describe('환율', () => {
  it('parseRate: 문자열을 10^4 정수로', () => {
    expect(parseRate('9.12')).toBe(91200)
    expect(parseRate('9.1234')).toBe(91234)
    expect(parseRate('10')).toBe(100000)
    expect(parseRate('0.1')).toBe(1000)
    expect(parseRate('9.12345')).toBeNull()
    expect(parseRate('abc')).toBeNull()
    expect(parseRate('0')).toBeNull()
    expect(parseRate('-1')).toBeNull()
  })
  it('formatRate', () => {
    expect(formatRate(91200)).toBe('9.12')
    expect(formatRate(100000)).toBe('10')
    expect(formatRate(91234)).toBe('9.1234')
  })
  it('toKrw: 엔 → 원 반올림, 원은 그대로', () => {
    expect(toKrw(1000, 'JPY', 91200)).toBe(9120)
    expect(toKrw(1, 'JPY', 91234)).toBe(9) // 9.1234
    expect(toKrw(1, 'JPY', 95000)).toBe(10) // 9.5 → 올림
    expect(toKrw(3333, 'JPY', 91234)).toBe(30408) // 30408.2922
    expect(toKrw(0, 'JPY', 91200)).toBe(0)
    expect(toKrw(5000, 'KRW', 91200)).toBe(5000)
  })
  it('부동소수점 오차가 없다', () => {
    // 0.1 + 0.2 류의 문제: 1엔=9.11원, 100엔 → 정확히 911
    expect(toKrw(100, 'JPY', parseRate('9.11')!)).toBe(911)
    expect(toKrw(12345678, 'JPY', parseRate('9.1234')!)).toBe(112634559) // 112634558.6652
  })
  it('krwToJpyApprox', () => {
    expect(krwToJpyApprox(9120, 91200)).toBe(1000)
    expect(krwToJpyApprox(-9120, 91200)).toBe(-1000)
  })
})
