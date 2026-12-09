import { describe, expect, it } from 'vitest'
import type { ReceiptScan } from '../src/lib/receipt'
import type { StoredExpense } from './ports'
import { MAX_ATTEMPTS, backoffMs, decideScan } from './scanJobs'

const now = new Date('2026-12-19T00:00:00Z')
const base: StoredExpense = {
  id: 'e',
  payerId: 'a',
  store: '',
  date: '2026-12-18',
  amount: null,
  currency: 'JPY',
  participantIds: ['a'],
  split: { kind: 'equal' },
  amountManual: false,
  scanStatus: 'scanning',
  createdAt: '',
}
const scan: ReceiptScan = { store: 'セブン', date: null, currency: 'KRW', items: [], adjustments: [], total: 5000 }

describe('decideScan', () => {
  it('원화 영수증이면 환율 없이 완료', () => {
    expect(decideScan(base, 1, { ok: true, scan }, null, now)).toMatchObject({
      status: 'done',
      amount: 5000,
      currency: 'KRW',
      store: 'セブン',
    })
  })
  it('엔화인데 환율을 못 구하면 확인 필요(need_rate)', () => {
    expect(decideScan(base, 1, { ok: true, scan: { ...scan, currency: 'JPY' } }, null, now)).toMatchObject({
      status: 'needs_review',
      error: 'need_rate',
      amount: 5000,
    })
  })
  it('금액을 정할 수 없으면 확인 필요(unreadable), 가게명은 채운다', () => {
    expect(decideScan(base, 1, { ok: true, scan: { ...scan, total: null } }, 82016, now)).toMatchObject({
      status: 'needs_review',
      error: 'unreadable',
      store: 'セブン',
    })
  })
  it('가게명이 이미 있으면 그대로', () => {
    expect(decideScan({ ...base, store: '편의점' }, 1, { ok: true, scan }, null, now).store).toBeUndefined()
  })
  it('백오프: 1, 2, 4, 8분 … 최대 30분', () => {
    expect([1, 2, 3, 4, 5, 6, 9].map((n) => backoffMs(n) / 60_000)).toEqual([1, 2, 4, 8, 16, 30, 30])
  })
  it('연결 문제: 마지막 시도면 확인 필요', () => {
    expect(decideScan(base, MAX_ATTEMPTS - 1, { ok: false, reason: 'network' }, null, now).status).toBe('pending')
    expect(decideScan(base, MAX_ATTEMPTS, { ok: false, reason: 'network' }, null, now).status).toBe('needs_review')
  })
})
