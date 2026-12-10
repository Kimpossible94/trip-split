import type { ReceiptScan, ScanFailReason } from './receipt'

export type Currency = 'JPY' | 'KRW'

/**
 * 영수증 자동 분석 상태.
 * none: 분석 안 함(직접 입력) · pending: 대기 · scanning: 분석 중 · done: 완료 · needs_review: 확인 필요(재시도 소진)
 */
export type ScanStatus = 'none' | 'pending' | 'scanning' | 'done' | 'needs_review'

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
  /** 정수 엔 또는 정수 원. null: 사진만 올리고 아직 금액이 없음 (정산에서 제외) */
  amount: number | null
  currency: Currency
  /** 이 지출의 환율: 1엔 = ?원의 10^4 배 정수 (9.1234원 → 91234). 엔화 지출에는 필수 */
  krwPerJpyE4?: number
  /** 사람이 직접 고친 환율이면 true (날짜별 자동 환율로 덮어쓰지 않는다) */
  rateManual?: boolean
  participantIds: string[]
  split: SplitMode
  /** receipts 버킷 안의 경로 (<tripId>/<uuid>.jpg) */
  receiptPath?: string
  /** 응답에만 들어가는 짧은 서명 URL. 저장하지 않는다 */
  receiptUrl?: string
  /** 영수증 자동 분석 (서버가 관리, 화면에서 보내도 무시) */
  scanStatus: ScanStatus
  /** 마지막 분석 실패 사유 (확인 필요일 때 보여준다). need_rate: 엔화인데 환율이 없음 */
  scanError?: ScanFailReason | 'need_rate'
  /** 분석 결과 (품목별로 나눌 때 품목을 채우는 데 쓴다) */
  scanResult?: ReceiptScan
  createdAt: string
}

/** 금액이 정해져 정산에 들어가는 지출 */
export type CountedExpense = Expense & { amount: number }
export const isCounted = (e: Expense): e is CountedExpense => e.amount !== null

/** 멤버 ID → 금액 */
export type Shares = Record<string, number>

/**
 * 송금 기록. 보낸 사람이 '보냈어요'(sent) → 받는 사람이 '받았어요'(received).
 * 금액은 기록할 때의 스냅샷이다. 이후 지출이 바뀌면 남은 송금은 (정산 차액 − 기록된 송금)으로 다시 계산한다
 */
export interface Payment {
  id: string
  fromId: string
  toId: string
  amountKrw: number
  status: 'sent' | 'received'
  createdAt: string
  receivedAt: string | null
}

/**
 * 마무리한 정산 (관리자가 '정산 마무리'를 누른 시점의 스냅샷).
 * 원본(멤버·지출·송금 기록)을 그대로 두고 화면에서 같은 정산 함수로 다시 계산한다. 영수증 사진·분석 결과는 넣지 않는다
 */
export interface SettlementArchive {
  id: string
  closedAt: string
  trip: Trip
  expenses: Expense[]
  payments: Payment[]
}
