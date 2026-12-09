import { describe, expect, it } from 'vitest'
import type { ReceiptScan } from '../src/lib/receipt'
import { LEASE_MS } from './scanJobs'
import { FALLBACK, PRIMARY, SCAN_PROMPT, geminiScanner, receiptJsonSchema, type GeminiLike } from './scan'

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const good: ReceiptScan = {
  store: 'ローソン 新宿店',
  date: '2026-12-19',
  currency: 'JPY',
  items: [{ name: 'おにぎり', nameKo: '주먹밥', quantity: 2, amount: 300 }],
  adjustments: [{ label: '外税', labelKo: '소비세', kind: 'tax', amount: 24 }],
  total: 324,
}

/** generateContent 목: 받은 요청을 기록하고 정해진 응답을 돌려준다 */
function mock(respond: () => unknown) {
  const calls: Record<string, unknown>[] = []
  const client = {
    models: {
      generateContent: async (req: Record<string, unknown>) => {
        calls.push(req)
        return respond()
      },
    },
  } as unknown as GeminiLike
  return { client, calls }
}
const reply = (text: string | undefined, extra: Record<string, unknown> = {}) => ({
  text,
  candidates: [{ finishReason: 'STOP' }],
  ...extra,
})
const apiError = (status: number) => Object.assign(new Error(`got status: ${status}`), { status })

describe('geminiScanner', () => {
  it('정상 응답 → 스키마 검증 후 ok', async () => {
    const { client, calls } = mock(() => reply(JSON.stringify(good)))
    expect(await geminiScanner(client)(JPEG)).toEqual({ ok: true, scan: good })

    // 요청 모양: 모델, base64 JPEG, 구조화 출력, 낮은 thinking
    const req = calls[0] as {
      model: string
      contents: { parts: { inlineData?: { mimeType: string; data: string }; text?: string }[] }[]
      config: Record<string, unknown>
    }
    expect(req.model).toBe(PRIMARY.model)
    expect(req.contents[0].parts[0].inlineData).toEqual({
      mimeType: 'image/jpeg',
      data: Buffer.from(JPEG).toString('base64'),
    })
    expect(req.contents[0].parts[1].text).toContain('内税')
    expect(req.config.responseMimeType).toBe('application/json')
    expect(req.config.responseJsonSchema).toBe(receiptJsonSchema)
    expect(req.config.thinkingConfig).toEqual({ thinkingLevel: 'LOW' })
    expect(req.config.abortSignal).toBeInstanceOf(AbortSignal)
  })

  it('429(무료 한도 초과) → rate_limit', async () => {
    const { client } = mock(() => {
      throw apiError(429)
    })
    expect(await geminiScanner(client)(JPEG)).toEqual({ ok: false, reason: 'rate_limit' })
  })

  it('503·타임아웃이면 다른 모델로 한 번만 다시 시도', async () => {
    let n = 0
    const { client, calls } = mock(() => {
      if (n++ === 0) throw apiError(503)
      return reply(JSON.stringify(good))
    })
    expect(await geminiScanner(client)(JPEG)).toEqual({ ok: true, scan: good })
    expect(calls.map((c) => c.model)).toEqual([PRIMARY.model, FALLBACK.model])
    // 폴백은 thinking 최소로 빨리 끝낸다
    expect((calls[1].config as Record<string, unknown>).thinkingConfig).toEqual({ thinkingLevel: 'MINIMAL' })

    // 429는 다시 시도하지 않는다 (한도를 더 쓰지 않게)
    const limited = mock(() => {
      throw apiError(429)
    })
    await geminiScanner(limited.client)(JPEG)
    expect(limited.calls).toHaveLength(1)
  })

  it('기본 + 폴백 타임아웃은 분석 잠금과 함수 최대 시간(60초)보다 짧다', () => {
    expect(PRIMARY.timeoutMs + FALLBACK.timeoutMs).toBeLessThan(Math.min(LEASE_MS, 60_000))
  })

  it('프롬프트: 결제·거래 구분 줄(売上 등)은 품목에서 뺀다', () => {
    for (const w of ['売上', '支払区分', '承認番号', 'items는 빈 배열']) expect(SCAN_PROMPT).toContain(w)
  })

  it('품목 없이 합계만 있는 카드 전표는 ok (합계만 채움)', async () => {
    const slip = { ...good, store: null, items: [], adjustments: [], total: 1710 }
    expect(await geminiScanner(mock(() => reply(JSON.stringify(slip))).client)(JPEG)).toEqual({ ok: true, scan: slip })
  })

  it('400(이미지 문제) → unreadable, 그 밖의 오류·타임아웃 → network', async () => {
    expect(await geminiScanner(mock(() => { throw apiError(400) }).client)(JPEG)).toEqual({ ok: false, reason: 'unreadable' })
    expect(await geminiScanner(mock(() => { throw apiError(503) }).client)(JPEG)).toEqual({ ok: false, reason: 'network' })
    const timeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' })
    expect(await geminiScanner(mock(() => { throw timeout }).client)(JPEG)).toEqual({ ok: false, reason: 'network' })
  })

  it('차단·중단·빈 응답 → unreadable', async () => {
    const cases = [
      reply(undefined, { promptFeedback: { blockReason: 'SAFETY' }, candidates: [] }),
      reply(JSON.stringify(good), { candidates: [{ finishReason: 'SAFETY' }] }),
      reply(JSON.stringify(good), { candidates: [{ finishReason: 'MAX_TOKENS' }] }),
      reply(undefined),
      reply(JSON.stringify({ ...good, items: [], adjustments: [], total: null })),
    ]
    for (const c of cases) expect(await geminiScanner(mock(() => c).client)(JPEG)).toEqual({ ok: false, reason: 'unreadable' })
  })

  it('JSON이 아니거나 스키마와 다르면 → invalid (서버 zod 재검증)', async () => {
    const bad = [
      'not json',
      JSON.stringify({ ...good, total: 324.5 }),
      JSON.stringify({ ...good, items: [{ name: 'x', nameKo: null, quantity: 1, amount: -1 }] }),
      JSON.stringify({ ...good, date: '12/19' }),
      JSON.stringify({ ...good, currency: 'USD' }),
      JSON.stringify({ store: 'x' }),
    ]
    for (const t of bad) expect(await geminiScanner(mock(() => reply(t)).client)(JPEG)).toEqual({ ok: false, reason: 'invalid' })
  })

  it('JSON 스키마: 필드와 필수 목록이 Gemini에 넘어간다', () => {
    const s = receiptJsonSchema as { type: string; required: string[]; properties: Record<string, unknown> }
    expect(s.type).toBe('object')
    expect(s.required).toEqual(['store', 'date', 'currency', 'items', 'adjustments', 'total'])
  })
})
