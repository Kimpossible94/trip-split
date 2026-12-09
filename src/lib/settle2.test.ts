import { describe, expect, it } from 'vitest'
import {
  applyPayments,
  computeBalances,
  dayTotals,
  memberLedger,
  settlementState,
  settlementText,
} from './settle'
import type { CountedExpense, Expense, Payment, Trip } from './types'

const trip: Trip = {
  id: 't',
  name: '도쿄',
  adminMemberId: null,
  members: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id.toUpperCase() })),
}
let n = 0
const krw = (p: Partial<CountedExpense>): CountedExpense => ({
  id: `e${n++}`,
  payerId: 'a',
  store: '',
  date: '2026-12-18',
  amount: 0,
  currency: 'KRW',
  participantIds: ['a', 'b', 'c', 'd'],
  split: { kind: 'equal' },
  scanStatus: 'none',
  createdAt: String(n),
  ...p,
})
let pn = 0
const pay = (fromId: string, toId: string, amountKrw: number, status: Payment['status'] = 'sent'): Payment => ({
  id: `p${pn++}`,
  fromId,
  toId,
  amountKrw,
  status,
  createdAt: '',
  receivedAt: null,
})
const name = (id: string) => ({ a: '영범', b: '민수', c: '지훈', d: '서연' })[id] ?? '삭제된 멤버'
const sum = (xs: number[]) => xs.reduce((x, y) => x + y, 0)

describe('송금 기록 반영 (금액 스냅샷 + 남은 차액 재계산)', () => {
  const base = [krw({ payerId: 'a', amount: 40000 })] // a +30000, b·c·d −10000

  it('기록한 송금만큼 남은 송금이 줄고, 다 보내면 남은 송금이 없다', () => {
    const before = settlementState(trip, base, [])
    expect(before.transfers).toHaveLength(3)
    const payments = before.transfers.map((t) => pay(t.from, t.to, t.amountKrw))
    expect(settlementState(trip, base, payments).transfers).toEqual([])
    // 보냄·받음 어느 쪽이든 남은 차액에서 빠진다 (보낸 뒤 확인 전에 또 보내지 않게)
    payments[0].status = 'received'
    expect(settlementState(trip, base, payments).transfers).toEqual([])
  })

  it('송금 뒤 지출이 늘면 기록은 그대로, 늘어난 만큼만 남은 송금으로 나온다', () => {
    const payments = [pay('b', 'a', 10000, 'received'), pay('c', 'a', 10000), pay('d', 'a', 10000)]
    const more = [...base, krw({ payerId: 'a', amount: 4000 })] // 각자 1000 더
    const s = settlementState(trip, more, payments)
    expect(payments.map((p) => p.amountKrw)).toEqual([10000, 10000, 10000])
    expect(s.transfers.map((t) => [t.from, t.to, t.amountKrw]).sort()).toEqual([
      ['b', 'a', 1000],
      ['c', 'a', 1000],
      ['d', 'a', 1000],
    ])
  })

  it('송금 뒤 지출이 줄면(삭제·수정) 더 보낸 만큼 되돌려 받는 송금이 나온다', () => {
    const payments = [pay('b', 'a', 10000), pay('c', 'a', 10000), pay('d', 'a', 10000)]
    const less = [krw({ payerId: 'a', amount: 20000 })] // 각자 5000만 보내면 됐음
    const s = settlementState(trip, less, payments)
    expect(s.transfers.map((t) => [t.from, t.to, t.amountKrw]).sort()).toEqual([
      ['a', 'b', 5000],
      ['a', 'c', 5000],
      ['a', 'd', 5000],
    ])
  })

  it('남은 차액 합은 항상 0 (송금 기록에만 있는 삭제된 멤버 id도)', () => {
    const r = applyPayments(computeBalances(trip, base), [pay('b', 'a', 7000), pay('zz', 'c', 300)])
    expect(sum(r.map((b) => b.balanceKrw))).toBe(0)
    expect(r.map((b) => b.memberId)).toContain('zz')
  })
})

describe('memberLedger (사람별 지출 건별 내역)', () => {
  it('건별 net 합 = 그 사람의 차액, 관련 없는 지출은 빠진다', () => {
    const es: Expense[] = [
      krw({ payerId: 'a', amount: 40001 }),
      krw({ payerId: 'b', amount: 9000, participantIds: ['b', 'c', 'd'] }),
      { ...krw({ payerId: 'c' }), amount: null, scanStatus: 'pending' },
    ]
    const bal = computeBalances(trip, es)
    for (const m of trip.members) {
      const rows = memberLedger(trip, es, m.id)
      expect(sum(rows.map((r) => r.netKrw))).toBe(bal.find((b) => b.memberId === m.id)!.balanceKrw)
    }
    expect(memberLedger(trip, es, 'a')).toHaveLength(1)
    expect(memberLedger(trip, es, 'a')[0]).toMatchObject({ paidKrw: 40001, shareKrw: 10001, netKrw: 30000 })
  })
})

describe('dayTotals', () => {
  it('날짜별 원화 합계와 내 몫, 금액 없는 지출은 제외', () => {
    const es: Expense[] = [
      krw({ date: '2026-12-18', amount: 4000 }),
      krw({ date: '2026-12-18', amount: 3000, participantIds: ['b', 'c', 'd'] }),
      { ...krw({ date: '2026-12-19' }), currency: 'JPY', amount: 1000, krwPerJpyE4: 91234 },
      { ...krw({ date: '2026-12-20' }), amount: null, scanStatus: 'pending' },
    ]
    const t = dayTotals(trip, es, 'a')
    expect(t.get('2026-12-18')).toEqual({ totalKrw: 7000, mineKrw: 1000 })
    expect(t.get('2026-12-19')).toEqual({ totalKrw: 9123, mineKrw: 2281 })
    expect(t.has('2026-12-20')).toBe(false)
  })
})

describe('settlementText (카톡 붙여넣기용)', () => {
  it('제목에 날짜 범위, 줄마다 "보내는 사람 → 받는 사람 금액원"', () => {
    const es = [krw({ date: '2026-12-18' }), krw({ date: '2026-12-22' })]
    const text = settlementText(es, [{ from: 'b', to: 'a', amountKrw: 12300 }, { from: 'c', to: 'a', amountKrw: 5000 }], name)
    expect(text).toBe('여행 정산 (12/18~12/22)\n민수 → 영범 12,300원\n지훈 → 영범 5,000원')
  })
  it('송금 기록과 빠진 지출도 덧붙인다', () => {
    const es: Expense[] = [krw({ date: '2026-12-18' }), { ...krw({}), amount: null, scanStatus: 'pending' }]
    const text = settlementText(es, [], name, [pay('b', 'a', 1000, 'received'), pay('c', 'a', 2000)])
    expect(text).toBe(
      '여행 정산 (12/18)\n남은 송금 없음\n\n송금 기록\n민수 → 영범 1,000원 (완료)\n지훈 → 영범 2,000원 (보냄)\n\n※ 금액이 정해지지 않은 지출 1건은 빠져 있어요',
    )
  })
})
