import { allocate, toKrw } from './money.js'
import { expenseShares } from './split.js'
import { isCounted, type CountedExpense, type Expense, type Payment, type Shares, type Trip } from './types.js'

/** 지출 총액의 원화 금액 (지출에 저장된 환율로) */
export function expenseKrw(e: CountedExpense): number {
  if (e.currency === 'KRW') return e.amount
  if (!e.krwPerJpyE4) throw new Error(`expense ${e.id} has no exchange rate`)
  return toKrw(e.amount, e.currency, e.krwPerJpyE4)
}

/** 엔화 병기용 기준 환율: 가장 최근(날짜·등록순) 엔화 지출의 환율 */
export function referenceRate(expenses: Expense[]): number | null {
  let best: Expense | null = null
  for (const e of expenses) {
    if (e.currency !== 'JPY' || !e.krwPerJpyE4) continue
    if (!best || e.date > best.date || (e.date === best.date && e.createdAt > best.createdAt)) best = e
  }
  return best?.krwPerJpyE4 ?? null
}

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
export function expenseSharesKrw(expense: CountedExpense, memberOrder: string[]): Shares {
  const shares = expenseShares(expense, memberOrder)
  if (expense.currency === 'KRW') return shares
  const totalKrw = expenseKrw(expense)
  const ids = Object.keys(shares)
  if (ids.length === 0) return {}
  const weights = ids.map((id) => shares[id])
  if (weights.some((w) => w < 0) || weights.every((w) => w === 0)) {
    // 음수 몫이 생기는 특수한 경우: 사람별로 따로 환산하고 차이는 첫 사람에게
    const out: Shares = {}
    ids.forEach((id) => (out[id] = toKrw(shares[id], expense.currency, expense.krwPerJpyE4!)))
    const gap = totalKrw - Object.values(out).reduce((a, b) => a + b, 0)
    out[ids[0]] += gap
    return out
  }
  const parts = allocate(totalKrw, weights)
  return Object.fromEntries(ids.map((id, i) => [id, parts[i]]))
}

/**
 * 나머지 배분 순서: 멤버 순서 뒤에, 지출에는 남아 있지만 멤버 목록에 없는 id(멤버 삭제와 지출 저장이 엇갈린 경우)를
 * id 순으로 붙인다. 이렇게 하면 정산이 깨지지 않고, 그 사람 몫은 '삭제된 멤버'로 드러난다
 */
export function settlementOrder(trip: Pick<Trip, 'members'>, expenses: Expense[]): string[] {
  const order = trip.members.map((m) => m.id)
  const known = new Set(order)
  const extra = new Set<string>()
  for (const e of expenses) {
    const ids = [e.payerId, ...e.participantIds, ...(e.split.kind === 'items' ? e.split.items.flatMap((i) => i.memberIds) : [])]
    for (const id of ids) if (!known.has(id)) extra.add(id)
  }
  return [...order, ...[...extra].sort()]
}

/** 사람별 낸 돈·쓸 돈. 멤버 목록에 없는 id가 지출에 있으면 그 id도 끝에 넣는다 (settlementOrder) */
export function computeBalances(trip: Pick<Trip, 'members'>, expenses: Expense[]): Balance[] {
  const order = settlementOrder(trip, expenses)
  const paid: Shares = {}
  const owed: Shares = {}
  for (const id of order) {
    paid[id] = 0
    owed[id] = 0
  }
  // 금액이 아직 없는 지출(사진만 올리고 분석 전·확인 필요)은 정산에서 뺀다
  for (const e of expenses.filter(isCounted)) {
    paid[e.payerId] += expenseKrw(e)
    for (const [id, v] of Object.entries(expenseSharesKrw(e, order))) owed[id] += v
  }
  return order
    .filter((id, i) => i < trip.members.length || paid[id] !== 0 || owed[id] !== 0)
    .map((id) => ({ memberId: id, paidKrw: paid[id], owedKrw: owed[id], balanceKrw: paid[id] - owed[id] }))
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

/**
 * 기록된 송금(보냄·받음 모두)을 반영한 남은 차액. 보낸 사람은 +, 받은 사람은 − 만큼 줄어든다.
 * 송금 기록에만 있는 id(삭제된 멤버 등)도 끝에 넣어 합 0을 지킨다
 */
export function applyPayments<B extends { memberId: string; balanceKrw: number }>(
  balances: B[],
  payments: Pick<Payment, 'fromId' | 'toId' | 'amountKrw'>[],
): { memberId: string; balanceKrw: number }[] {
  const out = new Map(balances.map((b) => [b.memberId, b.balanceKrw]))
  for (const p of payments) {
    out.set(p.fromId, (out.get(p.fromId) ?? 0) + p.amountKrw)
    out.set(p.toId, (out.get(p.toId) ?? 0) - p.amountKrw)
  }
  return [...out].map(([memberId, balanceKrw]) => ({ memberId, balanceKrw }))
}

/** 정산 전체: 원래 차액, 송금 기록을 뺀 남은 차액, 남은 최소 송금 */
export function settlementState(trip: Pick<Trip, 'members'>, expenses: Expense[], payments: Payment[]) {
  const balances = computeBalances(trip, expenses)
  const remaining = applyPayments(balances, payments)
  return { balances, remaining, transfers: minTransfers(remaining) }
}

export interface LedgerRow {
  expense: CountedExpense
  /** 이 사람이 낸 돈 (결제자면 원화 총액) */
  paidKrw: number
  /** 이 사람 몫 */
  shareKrw: number
  /** paid − share */
  netKrw: number
}

/** 한 사람의 차액을 만든 지출 건별 내역 (관련 없는 지출은 뺀다). netKrw 합 = 그 사람의 차액 */
export function memberLedger(trip: Pick<Trip, 'members'>, expenses: Expense[], memberId: string): LedgerRow[] {
  const order = settlementOrder(trip, expenses)
  const rows: LedgerRow[] = []
  for (const e of expenses.filter(isCounted)) {
    const paidKrw = e.payerId === memberId ? expenseKrw(e) : 0
    const shareKrw = expenseSharesKrw(e, order)[memberId] ?? 0
    if (paidKrw === 0 && shareKrw === 0) continue
    rows.push({ expense: e, paidKrw, shareKrw, netKrw: paidKrw - shareKrw })
  }
  return rows.sort((a, b) => a.expense.date.localeCompare(b.expense.date) || a.expense.createdAt.localeCompare(b.expense.createdAt))
}

/** 날짜별 합계 (원화). 금액이 아직 없는 지출은 뺀다 */
export function dayTotals(trip: Pick<Trip, 'members'>, expenses: Expense[], me: string | null) {
  const order = settlementOrder(trip, expenses)
  const out = new Map<string, { totalKrw: number; mineKrw: number }>()
  for (const e of expenses.filter(isCounted)) {
    const t = out.get(e.date) ?? { totalKrw: 0, mineKrw: 0 }
    t.totalKrw += expenseKrw(e)
    if (me) t.mineKrw += expenseSharesKrw(e, order)[me] ?? 0
    out.set(e.date, t)
  }
  return out
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`

/**
 * 카톡에 붙여 넣을 정산 결과:
 * 여행 정산 (12/18~12/22)
 * 민수 → 영범 12,300원
 */
export function settlementText(
  expenses: Expense[],
  transfers: Transfer[],
  nameOf: (id: string) => string,
  done: Pick<Payment, 'fromId' | 'toId' | 'amountKrw' | 'status'>[] = [],
): string {
  const dates = expenses.map((e) => e.date).sort()
  const range = dates.length === 0 ? '' : dates[0] === dates.at(-1) ? md(dates[0]) : `${md(dates[0])}~${md(dates.at(-1)!)}`
  const won = (n: number) => `${n.toLocaleString('ko-KR')}원`
  const lines = [`여행 정산${range ? ` (${range})` : ''}`]
  if (transfers.length === 0) lines.push(done.length ? '남은 송금 없음' : '보낼 돈이 없어요')
  for (const t of transfers) lines.push(`${nameOf(t.from)} → ${nameOf(t.to)} ${won(t.amountKrw)}`)
  if (done.length) {
    lines.push('', '송금 기록')
    for (const p of done)
      lines.push(`${nameOf(p.fromId)} → ${nameOf(p.toId)} ${won(p.amountKrw)} (${p.status === 'received' ? '완료' : '보냄'})`)
  }
  const pending = expenses.filter((e) => !isCounted(e)).length
  if (pending) lines.push('', `※ 금액이 정해지지 않은 지출 ${pending}건은 빠져 있어요`)
  return lines.join('\n')
}
