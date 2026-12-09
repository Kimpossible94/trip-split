import { describe, expect, it } from 'vitest'
import { expenseShares, splitByItems } from './split'
import type { CountedExpense, ExpenseItem } from './types'

const order = ['a', 'b', 'c', 'd']
const sum = (o: Record<string, number>) => Object.values(o).reduce((x, y) => x + y, 0)
const item = (name: string, amount: number, memberIds: string[]): ExpenseItem => ({
  id: name,
  name,
  quantity: 1,
  amount,
  memberIds,
})

describe('splitByItems (품목별)', () => {
  it('품목 합 = 합계면 품목대로', () => {
    const r = splitByItems(3000, [item('라멘', 1000, ['a']), item('교자', 2000, ['b', 'c'])], order)
    expect(r).toEqual({ a: 1000, b: 1000, c: 1000 })
  })

  it('소비세 차액은 품목 금액 비율로', () => {
    // 품목 합 3000, 합계 3300 (10%) → 각자 10%씩
    const r = splitByItems(3300, [item('라멘', 1000, ['a']), item('스시', 2000, ['b'])], order)
    expect(r).toEqual({ a: 1100, b: 2200 })
  })

  it('나눠지지 않는 세금도 합계 유지', () => {
    const items = [item('A', 980, ['a']), item('B', 1480, ['b']), item('C', 760, ['c', 'd'])]
    const r = splitByItems(3542, items, order) // 품목 3220 + 322
    expect(sum(r)).toBe(3542)
    expect(r).toEqual({ a: 1078, b: 1628, c: 418, d: 418 })
  })

  it('할인(음수 차액)도 비율로 빠지고 합계 유지', () => {
    const r = splitByItems(2700, [item('A', 1000, ['a']), item('B', 2000, ['b'])], order)
    expect(r).toEqual({ a: 900, b: 1800 })
  })

  it('공유 품목의 나머지는 멤버 순서대로 (선택 순서와 무관)', () => {
    const r1 = splitByItems(1000, [item('피자', 1000, ['c', 'a', 'b'])], order)
    expect(r1).toEqual({ a: 334, b: 333, c: 333 })
  })

  it('1명이 모든 품목', () => {
    expect(splitByItems(1650, [item('A', 500, ['d']), item('B', 1000, ['d'])], order)).toEqual({ d: 1650 })
  })

  it('0원 영수증', () => {
    expect(splitByItems(0, [item('물', 0, ['a', 'b'])], order)).toEqual({})
  })

  it('품목이 모두 0원인데 차액이 있으면 fallback 참여자끼리 N빵', () => {
    expect(splitByItems(301, [item('서비스', 0, ['a'])], order, ['a', 'b', 'c'])).toEqual({ a: 101, b: 100, c: 100 })
  })

  it('품목에 먹은 사람이 없으면 거부', () => {
    expect(() => splitByItems(100, [item('A', 100, [])], order)).toThrow()
  })

  it('불변식: 무작위 품목에서 합 = 합계', () => {
    let seed = 7
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n
    for (let t = 0; t < 300; t++) {
      const items = Array.from({ length: 1 + rnd(6) }, (_, i) => {
        const members = order.filter(() => rnd(2) === 1)
        return item(`i${i}`, rnd(5000), members.length ? members : ['a'])
      })
      const itemSum = items.reduce((x, it) => x + it.amount, 0)
      const total = Math.max(0, itemSum + rnd(1000) - 300)
      const r = splitByItems(total, items, order)
      expect(sum(r)).toBe(total)
    }
  })
})

describe('expenseShares', () => {
  const base: CountedExpense = {
    id: 'e1',
    payerId: 'a',
    store: '편의점',
    date: '2026-12-18',
    amount: 1000,
    currency: 'JPY',
    participantIds: ['d', 'b', 'a'],
    split: { kind: 'equal' },
    scanStatus: 'none',
    createdAt: '',
  }
  it('N빵: 참여자를 멤버 순서로 정렬해 나머지 배분', () => {
    expect(expenseShares(base, order)).toEqual({ a: 334, b: 333, d: 333 })
  })
  it('품목별 모드', () => {
    const e: CountedExpense = { ...base, amount: 1100, split: { kind: 'items', items: [item('A', 1000, ['b'])] } }
    expect(expenseShares(e, order)).toEqual({ b: 1100 })
  })
  it('모르는 멤버는 거부', () => {
    expect(() => expenseShares({ ...base, participantIds: ['x'] }, order)).toThrow()
  })
})
