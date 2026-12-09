import { allocate, toKrw } from './money'
import { expenseShares } from './split'
import type { Expense, Shares, Trip } from './types'

export interface Balance {
  memberId: string
  paidKrw: number
  owedKrw: number
  /** paid - owed. 양수면 받을 돈 */
  balanceKrw: number
}

export interface Transfer {
  from: string
  to: string
  amountKrw: number
}

/**
 * 지출 한 건의 원화 몫. 총액을 먼저 원화로 바꾸고(반올림 1회),
 * 그 원화 총액을 원래 통화 몫의 비율로 다시 나눈다 → 합 = 원화 총액
 */
export function expenseSharesKrw(expense: Expense, trip: Trip): Shares {
  const order = trip.members.map((m) => m.id)
  const shares = expenseShares(expense, order)
  if (expense.currency === 'KRW') return shares
  const totalKrw = toKrw(expense.amount, expense.currency, trip.krwPerJpyE4)
  const ids = Object.keys(shares)
  if (ids.length === 0) return {}
  const weights = ids.map((id) => shares[id])
  if (weights.some((w) => w < 0) || weights.every((w) => w === 0)) {
    // 음수 몫이 생기는 특수한 경우: 사람별로 따로 환산하고 차이는 첫 사람에게
    const out: Shares = {}
    ids.forEach((id) => (out[id] = toKrw(shares[id], expense.currency, trip.krwPerJpyE4)))
    const gap = totalKrw - Object.values(out).reduce((a, b) => a + b, 0)
    out[ids[0]] += gap
    return out
  }
  const parts = allocate(totalKrw, weights)
  return Object.fromEntries(ids.map((id, i) => [id, parts[i]]))
}

export function computeBalances(trip: Trip, expenses: Expense[]): Balance[] {
  const paid: Shares = {}
  const owed: Shares = {}
  for (const m of trip.members) {
    paid[m.id] = 0
    owed[m.id] = 0
  }
  for (const e of expenses) {
    if (!(e.payerId in paid)) throw new Error(`unknown payer: ${e.payerId}`)
    paid[e.payerId] += toKrw(e.amount, e.currency, trip.krwPerJpyE4)
    for (const [id, v] of Object.entries(expenseSharesKrw(e, trip))) owed[id] += v
  }
  return trip.members.map((m) => ({
    memberId: m.id,
    paidKrw: paid[m.id],
    owedKrw: owed[m.id],
    balanceKrw: paid[m.id] - owed[m.id],
  }))
}

const MAX_EXACT = 16

/**
 * 송금 횟수가 최소가 되는 송금 목록.
 * 최소 횟수 = (0이 아닌 사람 수) - (합이 0인 서로소 그룹의 최대 개수).
 * 비트마스크 DP로 그룹을 찾고, 그룹 안에서는 큰 금액끼리 짝지어 보낸다.
 * 입력 순서(멤버 순서)에만 의존하므로 결과는 결정적이다.
 */
export function minTransfers(balances: { memberId: string; balanceKrw: number }[]): Transfer[] {
  const total = balances.reduce((a, b) => a + b.balanceKrw, 0)
  if (total !== 0) throw new Error(`balances must sum to 0 (got ${total})`)
  const nz = balances.filter((b) => b.balanceKrw !== 0)
  if (nz.length === 0) return []

  const groups = nz.length <= MAX_EXACT ? zeroSumGroups(nz.map((b) => b.balanceKrw)) : [nz.map((_, i) => i)]
  const out: Transfer[] = []
  for (const g of groups) out.push(...settleGroup(g.map((i) => ({ ...nz[i] }))))
  return out
}

function zeroSumGroups(vals: number[]): number[][] {
  const n = vals.length
  const full = (1 << n) - 1
  const sum = new Array<number>(full + 1).fill(0)
  const dp = new Array<number>(full + 1).fill(0)
  const pick = new Array<number>(full + 1).fill(-1)
  for (let mask = 1; mask <= full; mask++) {
    const low = Math.log2(mask & -mask) | 0
    sum[mask] = sum[mask & (mask - 1)] + vals[low]
    let best = -1
    for (let i = 0; i < n; i++) {
      if (!(mask & (1 << i))) continue
      const v = dp[mask ^ (1 << i)]
      if (v > best) {
        best = v
        pick[mask] = i
      }
    }
    dp[mask] = best + (sum[mask] === 0 ? 1 : 0)
  }
  // 제거 순서를 뒤집으면 추가 순서. 누적합이 0이 되는 지점마다 그룹을 끊는다
  const removed: number[] = []
  for (let mask = full; mask; mask ^= 1 << pick[mask]) removed.push(pick[mask])
  removed.reverse()
  const groups: number[][] = []
  let cur: number[] = []
  let acc = 0
  for (const i of removed) {
    cur.push(i)
    acc += vals[i]
    if (acc === 0) {
      groups.push(cur.sort((a, b) => a - b))
      cur = []
    }
  }
  return groups
}

function settleGroup(group: { memberId: string; balanceKrw: number }[]): Transfer[] {
  const out: Transfer[] = []
  const pickMax = (sign: 1 | -1) => {
    let best: (typeof group)[number] | null = null
    for (const b of group) {
      if (sign * b.balanceKrw <= 0) continue
      if (!best || sign * b.balanceKrw > sign * best.balanceKrw) best = b
    }
    return best
  }
  for (;;) {
    const creditor = pickMax(1)
    const debtor = pickMax(-1)
    if (!creditor || !debtor) break
    const amt = Math.min(creditor.balanceKrw, -debtor.balanceKrw)
    out.push({ from: debtor.memberId, to: creditor.memberId, amountKrw: amt })
    creditor.balanceKrw -= amt
    debtor.balanceKrw += amt
  }
  return out
}
