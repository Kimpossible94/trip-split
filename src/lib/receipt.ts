import type { Currency, ExpenseItem } from './types'

/**
 * 영수증 인식 결과 (Gemini 구조화 출력 → 서버 zod 검증을 거친 형태).
 * 금액은 모두 정수 (엔 또는 원).
 */
export interface ReceiptLine {
  /** 원문 (일본어 등) */
  name: string
  /** 짧은 한국어 번역 */
  nameKo: string | null
  quantity: number
  amount: number
}

export interface ReceiptAdjustment {
  /** 예: 消費税, 割引, サービス料 */
  label: string
  labelKo: string | null
  kind: 'tax' | 'discount' | 'service' | 'other'
  /** 할인은 음수 */
  amount: number
}

export interface ReceiptScan {
  store: string | null
  /** YYYY-MM-DD */
  date: string | null
  currency: Currency | null
  items: ReceiptLine[]
  adjustments: ReceiptAdjustment[]
  total: number | null
}

/** 인식 실패 사유. 어느 경우든 "직접 입력"으로 넘어간다 */
export type ScanFailReason = 'rate_limit' | 'unreadable' | 'invalid' | 'network' | 'unavailable'

export type ScanResult = { ok: true; scan: ReceiptScan } | { ok: false; reason: ScanFailReason }

export const SCAN_FAIL_MESSAGE: Record<ScanFailReason, string> = {
  rate_limit: '무료 인식 한도를 넘었어요. 잠시 후 다시 시도하거나 직접 입력해 주세요.',
  unreadable: '영수증을 읽지 못했어요. 직접 입력해 주세요.',
  invalid: '인식 결과가 올바르지 않아요. 직접 입력해 주세요.',
  network: '인식 서버에 연결하지 못했어요. 직접 입력해 주세요.',
  unavailable: '지금은 영수증 인식을 쓸 수 없어요. 직접 입력해 주세요.',
}

export interface ScanDraft {
  store?: string
  date?: string
  currency?: Currency
  amount?: number
  items: ExpenseItem[]
}

const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n)

/** 인식 결과의 지출 금액: 합계, 없으면 품목 + 조정 줄의 합. 정할 수 없으면 null */
export function scanAmount(scan: ReceiptScan): number | null {
  if (isInt(scan.total) && scan.total >= 0) return scan.total
  const items = scan.items.filter((it) => isInt(it.amount) && it.amount >= 0)
  if (!items.length) return null
  const s =
    items.reduce((a, it) => a + it.amount, 0) +
    scan.adjustments.filter((a) => isInt(a.amount)).reduce((a, b) => a + b.amount, 0)
  return s >= 0 ? s : null
}

/**
 * 인식 결과를 폼 초기값으로. 저장 전에 사람이 확인·수정한다.
 * 합계가 없으면 품목 + 조정 줄의 합을 쓴다. 품목 먹은 사람은 기본 전원.
 */
export function scanToDraft(scan: ReceiptScan, memberIds: string[], newId: () => string): ScanDraft {
  const items: ExpenseItem[] = scan.items
    .filter((it) => isInt(it.amount) && it.amount >= 0)
    .map((it) => ({
      id: newId(),
      name: it.name,
      nameKo: it.nameKo ?? undefined,
      quantity: isInt(it.quantity) && it.quantity > 0 ? it.quantity : 1,
      amount: it.amount,
      memberIds: [...memberIds],
    }))
  const amount = scanAmount(scan) ?? undefined
  return {
    store: scan.store?.trim() || undefined,
    date: scan.date && /^\d{4}-\d{2}-\d{2}$/.test(scan.date) ? scan.date : undefined,
    currency: scan.currency ?? undefined,
    amount,
    items,
  }
}
