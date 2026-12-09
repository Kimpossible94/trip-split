import { describe, expect, it } from 'vitest'
import { computeBalances, expenseKrw, expenseSharesKrw, minTransfers, referenceRate, settlementOrder } from './settle'
import type { CountedExpense, Expense, Trip } from './types'

const trip: Trip = {
  id: 't',
  name: '도쿄',
  adminMemberId: null,
  members: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id.toUpperCase() })),
}
let n = 0
const order = trip.members.map((m) => m.id)
const exp = (p: Partial<CountedExpense>): CountedExpense => ({
  id: `e${n++}`,
  payerId: 'a',
  store: '',
  date: '2026-12-18',
  amount: 0,
  currency: 'JPY',
  krwPerJpyE4: 91234, // 1엔 = 9.1234원
  participantIds: ['a', 'b', 'c', 'd'],
  split: { kind: 'equal' },
  scanStatus: 'none',
  createdAt: '',
  ...p,
})
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const bal = (o: Record<string, number>) => Object.entries(o).map(([memberId, balanceKrw]) => ({ memberId, balanceKrw }))

/** 송금을 적용하면 모두 0이 되는지 */
function applyTransfers(o: Record<string, number>, ts: ReturnType<typeof minTransfers>) {
  const r = { ...o }
  for (const t of ts) {
    expect(t.amountKrw).toBeGreaterThan(0)
    r[t.from] += t.amountKrw
    r[t.to] -= t.amountKrw
  }
  return r
}

describe('expenseSharesKrw', () => {
  it('엔화: 원화 총액을 먼저 구하고 몫의 합 = 원화 총액', () => {
    const e = exp({ amount: 1001 })
    const s = expenseSharesKrw(e, order)
    expect(sum(Object.values(s))).toBe(9133) // 1001 * 9.1234 = 9132.52 → 9133
  })
  it('원화 지출은 그대로', () => {
    expect(expenseSharesKrw(exp({ amount: 10001, currency: 'KRW', krwPerJpyE4: undefined }), order)).toEqual({ a: 2501, b: 2500, c: 2500, d: 2500 })
  })
})

describe('지출별 환율', () => {
  it('지출마다 자기 환율로 환산한다', () => {
    expect(expenseKrw(exp({ amount: 1000, krwPerJpyE4: 82016 }))).toBe(8202) // 8201.6
    expect(expenseKrw(exp({ amount: 1000, krwPerJpyE4: 95000 }))).toBe(9500)
  })
  it('엔화 지출에 환율이 없으면 거부, 원화는 환율 없이 그대로', () => {
    expect(() => expenseKrw(exp({ amount: 1000, krwPerJpyE4: undefined }))).toThrow()
    expect(expenseKrw(exp({ amount: 1000, currency: 'KRW', krwPerJpyE4: undefined }))).toBe(1000)
  })
  it('환율이 다른 엔화 지출이 섞여도 차액 합 = 0', () => {
    const b = computeBalances(trip, [
      exp({ payerId: 'a', amount: 10000, krwPerJpyE4: 90000 }),
      exp({ payerId: 'b', amount: 10000, krwPerJpyE4: 82016 }),
      exp({ payerId: 'c', amount: 777, krwPerJpyE4: 91234, participantIds: ['a', 'd'] }),
    ])
    expect(sum(b.map((x) => x.balanceKrw))).toBe(0)
    expect(b.map((x) => x.paidKrw)).toEqual([90000, 82016, 7089, 0]) // 777 * 9.1234 = 7088.88
  })
  it('referenceRate: 가장 최근 엔화 지출의 환율', () => {
    expect(referenceRate([])).toBeNull()
    expect(
      referenceRate([
        exp({ date: '2026-12-19', createdAt: '2', krwPerJpyE4: 80000 }),
        exp({ date: '2026-12-19', createdAt: '1', krwPerJpyE4: 70000 }),
        exp({ date: '2026-12-20', currency: 'KRW', krwPerJpyE4: undefined }),
        exp({ date: '2026-12-18', krwPerJpyE4: 90000 }),
      ]),
    ).toBe(80000)
  })
})

describe('금액이 없는 지출(분석 중·확인 필요)', () => {
  it('정산에서 빠지고, 나머지로만 계산한다', () => {
    const done = exp({ payerId: 'a', amount: 4000 })
    const pending: Expense = { ...exp({ payerId: 'b' }), amount: null, scanStatus: 'pending' }
    const review: Expense = { ...exp({ payerId: 'c' }), amount: null, scanStatus: 'needs_review' }
    expect(computeBalances(trip, [done, pending, review])).toEqual(computeBalances(trip, [done]))
  })
  it('사람이 금액을 넣었으면 분석 중이어도 정산에 들어간다', () => {
    const manual = exp({ payerId: 'b', amount: 4000, scanStatus: 'scanning' })
    expect(computeBalances(trip, [manual]).find((b) => b.memberId === 'b')!.paidKrw).toBe(expenseKrw(manual))
  })
})

describe('computeBalances', () => {
  it('엔·원 혼합 지출: 차액 합 = 0, 낸 돈 합 = 쓴 돈 합', () => {
    const expenses = [
      exp({ payerId: 'a', amount: 12345 }),
      exp({ payerId: 'b', amount: 98765, currency: 'KRW', krwPerJpyE4: undefined, participantIds: ['a', 'b', 'c'] }),
      exp({ payerId: 'c', amount: 3333, participantIds: ['d'] }),
      exp({
        payerId: 'd',
        amount: 3542,
        split: {
          kind: 'items',
          items: [
            { id: '1', name: 'A', quantity: 1, amount: 980, memberIds: ['a'] },
            { id: '2', name: 'B', quantity: 1, amount: 1480, memberIds: ['b'] },
            { id: '3', name: 'C', quantity: 1, amount: 760, memberIds: ['c', 'd'] },
          ],
        },
      }),
      exp({ payerId: 'a', amount: 0 }),
    ]
    const b = computeBalances(trip, expenses)
    expect(sum(b.map((x) => x.balanceKrw))).toBe(0)
    expect(sum(b.map((x) => x.paidKrw))).toBe(sum(b.map((x) => x.owedKrw)))
    // 낸 돈: a 12345엔, b 98765원, c 3333엔, d 3542엔
    expect(b.find((x) => x.memberId === 'b')!.paidKrw).toBe(98765)
    expect(b.find((x) => x.memberId === 'a')!.paidKrw).toBe(112628) // 12345 * 9.1234 = 112628.37
    expect(b.find((x) => x.memberId === 'c')!.paidKrw).toBe(30408)
    // d만 참여한 3333엔은 d의 몫이 전액
    const ts = minTransfers(b)
    const after = applyTransfers(Object.fromEntries(b.map((x) => [x.memberId, x.balanceKrw])), ts)
    expect(Object.values(after).every((v) => v === 0)).toBe(true)
    expect(ts.length).toBeLessThanOrEqual(3)
  })

  it('지출이 없으면 모두 0, 송금 없음', () => {
    const b = computeBalances(trip, [])
    expect(b.every((x) => x.balanceKrw === 0)).toBe(true)
    expect(minTransfers(b)).toEqual([])
  })

  it('1명만 참여한 본인 결제는 정산할 것이 없다', () => {
    const b = computeBalances(trip, [exp({ payerId: 'c', amount: 5000, participantIds: ['c'] })])
    expect(minTransfers(b)).toEqual([])
  })
})

describe('minTransfers (최소 송금)', () => {
  it('한 명이 모두 낸 경우: n-1번', () => {
    const ts = minTransfers(bal({ a: 30000, b: -10000, c: -10000, d: -10000 }))
    expect(ts).toEqual([
      { from: 'b', to: 'a', amountKrw: 10000 },
      { from: 'c', to: 'a', amountKrw: 10000 },
      { from: 'd', to: 'a', amountKrw: 10000 },
    ])
  })

  it('합이 0인 쌍이 있으면 그 쌍끼리 해결해 2번 (탐욕법은 3번)', () => {
    // 탐욕(큰 금액끼리)으로는 a→? 식으로 3번이 되는 배치
    const input = { a: 6000, b: 5000, c: -5500, d: -5500 }
    // 이 경우는 쌍이 없어 3번이 최소
    expect(minTransfers(bal(input))).toHaveLength(3)
    const pairs = { a: 7000, b: 3000, c: -3000, d: -7000 }
    const ts = minTransfers(bal(pairs))
    expect(ts).toHaveLength(2)
    expect(ts).toContainEqual({ from: 'd', to: 'a', amountKrw: 7000 })
    expect(ts).toContainEqual({ from: 'c', to: 'b', amountKrw: 3000 })
  })

  it('탐욕법이 놓치는 그룹도 찾는다', () => {
    // 큰 것끼리 짝지으면 6→... 로 꼬이지만 {a,c,e}, {b,d,f} 두 그룹이 가능
    const input = { a: 5, b: 4, c: -3, d: -4, e: -2, f: 0 }
    const ts = minTransfers(bal(input))
    expect(ts).toHaveLength(3) // 5명 중 그룹 2개 → 3번
    const after = applyTransfers(input, ts)
    expect(Object.values(after).every((v) => v === 0)).toBe(true)
  })

  it('결정적: 같은 입력 → 같은 결과', () => {
    const input = bal({ a: 1234, b: -4321, c: 5000, d: -1913 })
    expect(minTransfers(input)).toEqual(minTransfers(input))
  })

  it('합이 0이 아니면 거부', () => {
    expect(() => minTransfers(bal({ a: 1, b: 0 }))).toThrow()
  })

  it('무작위: 항상 모두 0으로 만들고 횟수 <= 0 아닌 사람 수 - 1', () => {
    let seed = 3
    const rnd = (k: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % k
    for (let t = 0; t < 300; t++) {
      const vals = Array.from({ length: 3 }, () => rnd(20000) - 10000)
      vals.push(-sum(vals))
      const input = Object.fromEntries(vals.map((v, i) => ['abcd'[i], v]))
      const ts = minTransfers(bal(input))
      const after = applyTransfers(input, ts)
      expect(Object.values(after).every((v) => v === 0)).toBe(true)
      const nz = vals.filter((v) => v !== 0).length
      expect(ts.length).toBeLessThanOrEqual(Math.max(0, nz - 1))
    }
  })
})

describe('멤버 목록에 없는 id가 지출에 남은 경우 (멤버 삭제와 저장이 엇갈림)', () => {
  const ghost = 'zzz-deleted'
  const expenses = [
    exp({ payerId: 'a', amount: 1000, participantIds: ['a', 'b', ghost] }),
    exp({ payerId: ghost, amount: 2001, participantIds: ['c', 'd'] }),
  ]
  it('정산이 깨지지 않고, 그 id도 끝에 넣어 합이 맞는다', () => {
    expect(settlementOrder(trip, expenses)).toEqual([...order, ghost])
    const bs = computeBalances(trip, expenses)
    expect(bs.map((b) => b.memberId)).toEqual([...order, ghost])
    expect(sum(bs.map((b) => b.balanceKrw))).toBe(0)
    expect(sum(bs.map((b) => b.paidKrw))).toBe(sum(bs.map((b) => b.owedKrw)))
    const ts = minTransfers(bs)
    expect(Object.values(applyTransfers(Object.fromEntries(bs.map((b) => [b.memberId, b.balanceKrw])), ts)).every((v) => v === 0)).toBe(true)
  })
  it('평소에는 멤버만 (몫이 0인 멤버도 포함)', () => {
    expect(computeBalances(trip, [exp({ payerId: 'a', amount: 100, participantIds: ['a'] })]).map((b) => b.memberId)).toEqual(order)
  })
})
