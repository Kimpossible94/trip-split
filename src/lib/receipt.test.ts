import { describe, expect, it } from 'vitest'
import { scanAmount, scanToDraft, type ReceiptScan } from './receipt'

let n = 0
const id = () => `i${n++}`
const scan: ReceiptScan = {
  store: ' 一蘭 渋谷店 ',
  date: '2026-12-19',
  currency: 'JPY',
  items: [
    { name: 'ラーメン', nameKo: '라멘', quantity: 2, amount: 1960 },
    { name: '替玉', nameKo: null, quantity: 1, amount: 210 },
  ],
  adjustments: [{ label: '消費税', labelKo: '소비세', kind: 'tax', amount: 217 }],
  total: 2387,
}

describe('scanToDraft', () => {
  it('인식 결과를 폼 값으로', () => {
    const d = scanToDraft(scan, ['a', 'b'], id)
    expect(d.store).toBe('一蘭 渋谷店')
    expect(d.date).toBe('2026-12-19')
    expect(d.currency).toBe('JPY')
    expect(d.amount).toBe(2387)
    expect(d.items.map((i) => [i.name, i.nameKo, i.amount, i.memberIds])).toEqual([
      ['ラーメン', '라멘', 1960, ['a', 'b']],
      ['替玉', undefined, 210, ['a', 'b']],
    ])
  })
  it('합계가 없으면 품목 + 조정 줄의 합', () => {
    expect(scanToDraft({ ...scan, total: null }, ['a'], id).amount).toBe(2387)
  })
  it('정수가 아닌 금액·이상한 날짜는 버린다', () => {
    const d = scanToDraft(
      { ...scan, date: '12/19', total: 10.5, items: [{ name: 'x', nameKo: null, quantity: 0, amount: 1.5 }] },
      ['a'],
      id,
    )
    expect(d.date).toBeUndefined()
    expect(d.items).toEqual([])
    expect(d.amount).toBeUndefined()
  })
  it('빈 결과', () => {
    const d = scanToDraft({ store: null, date: null, currency: null, items: [], adjustments: [], total: null }, ['a'], id)
    expect(d).toEqual({ store: undefined, date: undefined, currency: undefined, amount: undefined, items: [] })
  })
})

describe('scanAmount', () => {
  const base = { store: null, date: null, currency: 'JPY' as const, items: [], adjustments: [], total: null }
  it('합계가 있으면 합계', () => {
    expect(scanAmount({ ...base, total: 861 })).toBe(861)
  })
  it('합계가 없으면 품목 + 조정 줄', () => {
    const items = [{ name: 'a', nameKo: null, quantity: 1, amount: 1000 }]
    const adjustments = [{ label: '値引', labelKo: null, kind: 'discount' as const, amount: -100 }]
    expect(scanAmount({ ...base, items, adjustments })).toBe(900)
  })
  it('정할 수 없으면 null', () => {
    expect(scanAmount(base)).toBeNull()
  })
})
