import { allocate, assertInt, splitEvenly } from './money.js'
import type { CountedExpense, ExpenseItem, Shares } from './types'

/** ids를 멤버 순서대로 정렬 (나머지 배분을 결정적으로 만들기 위해) */
export function orderBy(ids: string[], memberOrder: string[]): string[] {
  const idx = (id: string) => {
    const i = memberOrder.indexOf(id)
    if (i < 0) throw new Error(`unknown member: ${id}`)
    return i
  }
  const uniq = [...new Set(ids)]
  uniq.forEach(idx)
  return uniq.sort((a, b) => idx(a) - idx(b))
}

/**
 * 품목별 분배.
 * 1) 품목마다 먹은 사람끼리 N빵
 * 2) 영수증 합계 - 품목 합(세금·서비스료·할인)은 각자 품목 금액 비율로 배분
 * 품목 소계가 모두 0인데 차액이 있으면 fallbackIds끼리 N빵한다.
 */
export function splitByItems(
  total: number,
  items: ExpenseItem[],
  memberOrder: string[],
  fallbackIds: string[] = memberOrder,
): Shares {
  assertInt(total, 'total')
  const sub: Shares = {}
  for (const id of memberOrder) sub[id] = 0

  for (const item of items) {
    assertInt(item.amount, `item ${item.name} amount`)
    if (item.amount < 0) throw new Error(`item amount must be >= 0: ${item.name}`)
    if (item.memberIds.length === 0) throw new Error(`item has no members: ${item.name}`)
    const parts = splitEvenly(item.amount, orderBy(item.memberIds, memberOrder))
    for (const [id, v] of Object.entries(parts)) sub[id] += v
  }

  const itemSum = items.reduce((a, it) => a + it.amount, 0)
  const diff = total - itemSum
  if (diff === 0) return pruneZero(sub, memberOrder)

  const holders = memberOrder.filter((id) => sub[id] > 0)
  if (holders.length === 0) {
    const even = splitEvenly(diff, orderBy(fallbackIds, memberOrder))
    for (const [id, v] of Object.entries(even)) sub[id] += v
    return pruneZero(sub, memberOrder)
  }
  const extra = allocate(diff, holders.map((id) => sub[id]))
  holders.forEach((id, i) => (sub[id] += extra[i]))
  return pruneZero(sub, memberOrder)
}

function pruneZero(s: Shares, order: string[]): Shares {
  const out: Shares = {}
  for (const id of order) if (s[id] !== 0) out[id] = s[id]
  return out
}

/** 지출 한 건의 사람별 몫 (지출 통화 기준). 합 = expense.amount */
export function expenseShares(expense: CountedExpense, memberOrder: string[]): Shares {
  if (expense.split.kind === 'items') {
    return splitByItems(expense.amount, expense.split.items, memberOrder, expense.participantIds)
  }
  return splitEvenly(expense.amount, orderBy(expense.participantIds, memberOrder))
}
