export type Currency = 'JPY' | 'KRW'

export interface Member {
  id: string
  name: string
}

export interface Trip {
  id: string
  name: string
  members: Member[]
  /** 1엔 = ?원, 10^4 배 정수 (9.1234원 → 91234) */
  krwPerJpyE4: number
}

export interface ExpenseItem {
  id: string
  name: string
  /** 번역 (일본어 영수증일 때) */
  nameKo?: string
  quantity: number
  /** 정수, 지출 통화 단위 */
  amount: number
  memberIds: string[]
}

export type SplitMode = { kind: 'equal' } | { kind: 'items'; items: ExpenseItem[] }

export interface Expense {
  id: string
  payerId: string
  store: string
  /** YYYY-MM-DD */
  date: string
  /** 정수 엔 또는 정수 원 */
  amount: number
  currency: Currency
  participantIds: string[]
  split: SplitMode
  receiptUrl?: string
  createdAt: string
}

/** 멤버 ID → 금액 */
export type Shares = Record<string, number>
