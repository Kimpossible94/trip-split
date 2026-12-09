export type Currency = 'JPY' | 'KRW'

export interface Member {
  id: string
  name: string
}

export interface Trip {
  id: string
  name: string
  /** 초대 순서. 나머지 배분 순서이기도 하다 */
  members: Member[]
  /** 관리자 본인의 멤버 ID (관리자 로그인이면 이 멤버로 참여). 없으면 null */
  adminMemberId: string | null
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
  /** 이 지출의 환율: 1엔 = ?원의 10^4 배 정수 (9.1234원 → 91234). 엔화 지출에는 필수 */
  krwPerJpyE4?: number
  participantIds: string[]
  split: SplitMode
  /** receipts 버킷 안의 경로 (<tripId>/<uuid>.jpg) */
  receiptPath?: string
  /** 응답에만 들어가는 짧은 서명 URL. 저장하지 않는다 */
  receiptUrl?: string
  createdAt: string
}

/** 멤버 ID → 금액 */
export type Shares = Record<string, number>
