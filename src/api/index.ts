/**
 * 화면이 쓰는 데이터 계층. 지금은 목(localStorage) 구현이고,
 * ③ 단계에서 같은 시그니처로 /api 호출로 바꾼다.
 */
import type { ScanResult } from '../lib/receipt'
import type { Expense, Trip } from '../lib/types'
import * as mock from './mock'

export interface NewTrip {
  name: string
  memberNames: string[]
  krwPerJpyE4: number
}

export interface Api {
  createTrip(input: NewTrip): Promise<Trip>
  getTrip(tripId: string): Promise<Trip | null>
  updateRate(tripId: string, krwPerJpyE4: number): Promise<Trip>
  listExpenses(tripId: string): Promise<Expense[]>
  saveExpense(tripId: string, expense: Expense): Promise<Expense>
  deleteExpense(tripId: string, expenseId: string): Promise<void>
  /** 영수증 사진을 올리고 첨부 URL을 받는다 */
  uploadReceipt(tripId: string, file: Blob): Promise<string>
  scanReceipt(tripId: string, file: Blob): Promise<ScanResult>
}

export const api: Api = mock
