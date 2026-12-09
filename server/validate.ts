import { z } from 'zod'
import type { Trip } from '../src/lib/types.js'

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const uuid = z.string().regex(UUID_RE, 'uuid 형식이 아니에요')
const money = z.number().int().min(0).max(100_000_000)
const name = z.string().trim().min(1).max(100)

export const newTripSchema = z.object({
  name,
  /** 관리자 본인 이름. 넣으면 이 방의 멤버로 바로 등록된다 */
  adminName: z.string().trim().min(1).max(20).optional(),
})
const rate = z.number().int().min(1).max(100_000_000)

export const memberNameSchema = z.object({ name: z.string().trim().min(1).max(20) })
export const loginSchema = z.object({ password: z.string().min(1).max(200) })
export const redeemSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })

const itemSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().max(100),
  nameKo: z.string().trim().max(100).optional(),
  quantity: z.number().int().min(1).max(999),
  amount: money,
  memberIds: z.array(z.string()).min(1),
})

export const expenseSchema = z.object({
  id: uuid,
  payerId: z.string(),
  store: z.string().trim().max(100),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** null: 사진만 올리고 금액은 자동 분석에 맡김 (사진이 있어야 한다) */
  amount: money.nullable(),
  currency: z.enum(['JPY', 'KRW']),
  /** rateManual이 아니면 서버가 지출 날짜의 환율로 바꾼다 (실패하면 이 값 → 그 방의 마지막 환율) */
  krwPerJpyE4: rate.optional(),
  /** 사람이 직접 고친 환율이면 true: 그대로 저장하고 자동 환율로 덮어쓰지 않는다 */
  rateManual: z.boolean().optional(),
  participantIds: z.array(z.string()).min(1),
  split: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('equal') }),
    z.object({ kind: z.literal('items'), items: z.array(itemSchema).min(1).max(100) }),
  ]),
  receiptPath: z.string().optional(),
})

export type ExpenseInput = z.infer<typeof expenseSchema>

/** '보냈어요': 화면에 보인 남은 송금 한 줄 (서버가 다시 계산해 같을 때만 기록) */
export const paymentSchema = z.object({
  fromId: z.string().regex(UUID_RE),
  toId: z.string().regex(UUID_RE),
  amountKrw: z.number().int().positive().max(1_000_000_000),
})

export function receiptPathOk(tripId: string, path: string): boolean {
  const [dir, file, ...rest] = path.split('/')
  return rest.length === 0 && dir === tripId.toLowerCase() && /^[0-9a-f-]{36}\.jpg$/.test(file ?? '')
}

/** 스키마 통과 후 여행방 기준 검증. 문제가 있으면 메시지 */
export function checkAgainstTrip(trip: Trip, e: ExpenseInput): string | null {
  const ids = new Set(trip.members.map((m) => m.id))
  const all = (xs: string[]) => xs.every((x) => ids.has(x)) && new Set(xs).size === xs.length
  if (!ids.has(e.payerId)) return '결제한 사람이 이 여행방 멤버가 아니에요'
  if (!all(e.participantIds)) return '참여자가 올바르지 않아요'
  if (e.split.kind === 'items' && !e.split.items.every((it) => all(it.memberIds)))
    return '품목의 먹은 사람이 올바르지 않아요'
  if (e.receiptPath !== undefined && !receiptPathOk(trip.id, e.receiptPath)) return '영수증 경로가 올바르지 않아요'
  if (e.amount === null && !e.receiptPath) return '금액을 입력하거나 영수증 사진을 올려 주세요'
  if (e.amount === null && e.split.kind === 'items') return '품목별로 나누려면 금액이 필요해요'
  return null
}
