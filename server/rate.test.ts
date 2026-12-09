import { describe, expect, it } from 'vitest'
import { fetchJpyKrwRate } from './rate'

const fake = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

describe('fetchJpyKrwRate', () => {
  it('Frankfurter 응답을 10^4 정수로', async () => {
    const r = await fetchJpyKrwRate(fake(200, { date: '2026-12-09', base: 'JPY', quote: 'KRW', rate: 8.2016 }))
    expect(r).toEqual({ krwPerJpyE4: 82016, date: '2026-12-09' })
  })
  it('소수점 4자리 넘으면 반올림', async () => {
    const r = await fetchJpyKrwRate(fake(200, { date: 'd', base: 'JPY', quote: 'KRW', rate: 9.12345678 }))
    expect(r?.krwPerJpyE4).toBe(91235)
  })
  it('에러·이상한 응답·네트워크 실패는 null', async () => {
    expect(await fetchJpyKrwRate(fake(500, {}))).toBeNull()
    expect(await fetchJpyKrwRate(fake(200, { base: 'JPY', quote: 'USD', rate: 0.0064 }))).toBeNull()
    expect(await fetchJpyKrwRate(fake(200, { base: 'JPY', quote: 'KRW', rate: -1 }))).toBeNull()
    const boom = (async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    expect(await fetchJpyKrwRate(boom)).toBeNull()
  })
})
