import { ThinkingLevel, type GoogleGenAI } from '@google/genai'
import { z } from 'zod'
import type { ReceiptScan, ScanResult } from '../src/lib/receipt.js'

/**
 * 영수증 인식 (Gemini API 무료 티어). 모델·옵션은 구현 시점 공식 문서와 SDK 타입으로 확인함:
 * - 모델: 무료 티어, generateContent 지원 (models.get으로 확인). 기본은 빠른 gemini-3.5-flash-lite.
 *   혼잡(503)·타임아웃이면 응답이 빠른 gemini-3.6-flash(thinking 최소)로 한 번만 다시 시도한다.
 *   3.8-flash는 실측 20초 이상이라 폴백에서도 뺐다.
 *   분석은 응답 뒤(비동기)에 하므로 사람이 기다리지 않는다. 타임아웃 합(50초)은 잠금(LEASE_MS)과
 *   함수 최대 시간(vercel.json maxDuration 60초)보다 짧아야 한다
 * - 구조화 출력: responseMimeType 'application/json' + responseJsonSchema (zod 스키마에서 생성)
 */
export interface ModelPlan {
  model: string
  timeoutMs: number
  thinkingLevel: ThinkingLevel
}
export const PRIMARY: ModelPlan = { model: 'gemini-3.5-flash-lite', timeoutMs: 20_000, thinkingLevel: ThinkingLevel.LOW }
/** 기본 모델이 붐비거나(503) 느릴 때 한 번만 다시 시도하는 모델 */
export const FALLBACK: ModelPlan = { model: 'gemini-3.6-flash', timeoutMs: 30_000, thinkingLevel: ThinkingLevel.MINIMAL }

const int = z.number().int()
export const receiptScanSchema = z.object({
  store: z.string().nullable().describe('가게 이름 (영수증에 적힌 그대로). 없으면 null'),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .describe('결제 날짜 YYYY-MM-DD. 令和 등 연호는 서기로 바꾼다. 없으면 null'),
  currency: z.enum(['JPY', 'KRW']).nullable().describe('통화. 일본 영수증이면 JPY'),
  items: z
    .array(
      z.object({
        name: z.string().describe('품목명 원문 그대로'),
        nameKo: z.string().nullable().describe('품목명의 짧은 한국어 번역 (원문이 한국어면 null)'),
        quantity: int.min(1).describe('수량. 없으면 1'),
        amount: int.min(0).describe('그 줄의 금액 합계 (단가 × 수량). 정수'),
      }),
    )
    .describe('구매한 품목 줄. 소계·합계·세금·할인·결제수단·거스름돈 줄은 넣지 않는다'),
  adjustments: z
    .array(
      z.object({
        label: z.string().describe('원문 (예: 消費税, 外税, 値引, サービス料)'),
        labelKo: z.string().nullable().describe('짧은 한국어 번역'),
        kind: z.enum(['tax', 'discount', 'service', 'other']),
        amount: int.describe('합계에 더해지는 금액. 할인은 음수'),
      }),
    )
    .describe(
      '품목 합에 더하거나 빼서 합계가 되는 줄만. 内税(세금 포함 표시)처럼 이미 품목 금액에 들어 있는 세금은 넣지 않는다',
    ),
  total: int.min(0).nullable().describe('실제로 낸 합계 금액 (合計). お預り·お釣り가 아니다. 없으면 null'),
}) satisfies z.ZodType<ReceiptScan>

export const receiptJsonSchema = z.toJSONSchema(receiptScanSchema, {
  target: 'draft-7',
})

export const SCAN_PROMPT = `이 사진은 여행 중 받은 영수증이다 (대부분 일본어). 다음 규칙으로 JSON을 채워라.
- 금액은 모두 영수증 통화의 정수. 쉼표·¥·円 기호는 빼고 숫자만.
- items: 실제로 산 품목 줄만. 각 줄의 amount는 그 줄의 최종 금액(단가×수량)이다.
  - 결제·거래 정보 줄은 품목이 아니다: 売上, 取引内容, 取引区分, 支払区分, 一括, 分割, 承認番号, 伝票番号, 端末番号,
    カード, クレジット, 現金, 電子マネー, ポイント, 小計, 合計, お預り, お釣り 등은 items에 넣지 않는다.
  - 품목이 적혀 있지 않은 카드 전표·결제 영수증이면 items는 빈 배열로 두고 total만 채운다.
- adjustments: 품목 합계에서 실제 결제 합계로 가기 위해 더하거나 빼는 줄만 넣는다.
  - 外税/消費税가 품목 금액에 더해지는 경우 → kind "tax", 양수.
  - 値引/割引/クーポン → kind "discount", 음수.
  - 内税(税込, 세금 포함 표시)·(内消費税等)처럼 이미 포함된 세금은 넣지 않는다.
- total: 合計(실제 결제 금액). お預り(받은 돈)나 お釣り(거스름돈)가 아니다.
- 가능하면 items 금액 합 + adjustments 합 = total 이 되게 읽어라.
- 읽을 수 없는 값은 null. 지어내지 마라.
- nameKo, labelKo: 짧은 한국어 번역 (예: "生ビール" → "생맥주").`

/** Gemini 호출부만 추상화 (테스트에서 목으로 바꾼다) */
export interface GeminiLike {
  models: { generateContent: GoogleGenAI['models']['generateContent'] }
}

export type Scanner = (jpeg: Uint8Array) => Promise<ScanResult>

function statusOf(e: unknown): number | undefined {
  const s = (e as { status?: unknown })?.status
  return typeof s === 'number' ? s : undefined
}

/** 붐빔(503)·타임아웃·연결 오류: 다른 모델로 한 번 더 시도할 만한 오류 */
function retryable(e: unknown): boolean {
  const status = statusOf(e)
  return status === undefined || status >= 500
}

export function geminiScanner(
  client: GeminiLike,
  plan: { primary: ModelPlan; fallback: ModelPlan } = { primary: PRIMARY, fallback: FALLBACK },
): Scanner {
  const call = (jpeg: Uint8Array, { model, timeoutMs, thinkingLevel }: ModelPlan) =>
    client.models.generateContent({
      model,
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: 'image/jpeg',
                data: Buffer.from(jpeg).toString('base64'),
              },
            },
            { text: SCAN_PROMPT },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        responseJsonSchema: receiptJsonSchema,
        thinkingConfig: { thinkingLevel },
        temperature: 0,
        abortSignal: AbortSignal.timeout(timeoutMs),
      },
    })

  return async (jpeg) => {
    let res
    try {
      try {
        res = await call(jpeg, plan.primary)
      } catch (e) {
        if (!retryable(e)) throw e
        console.error('gemini retry with fallback', statusOf(e) ?? '', (e as Error)?.message?.slice(0, 120))
        res = await call(jpeg, plan.fallback)
      }
    } catch (e) {
      const status = statusOf(e)
      console.error('gemini error', status ?? '', (e as Error)?.message?.slice(0, 200))
      if (status === 429) return { ok: false, reason: 'rate_limit' }
      if (status === 400) return { ok: false, reason: 'unreadable' }
      return { ok: false, reason: 'network' }
    }

    const finish = res.candidates?.[0]?.finishReason
    if (res.promptFeedback?.blockReason || (finish && finish !== 'STOP') || !res.text) {
      console.error('gemini no result', res.promptFeedback?.blockReason ?? '', finish ?? '')
      return { ok: false, reason: 'unreadable' }
    }
    let json: unknown
    try {
      json = JSON.parse(res.text)
    } catch {
      return { ok: false, reason: 'invalid' }
    }
    const parsed = receiptScanSchema.safeParse(json)
    if (!parsed.success) {
      console.error('gemini schema mismatch', parsed.error.issues[0]?.path.join('.'))
      return { ok: false, reason: 'invalid' }
    }
    const scan = parsed.data
    if (scan.items.length === 0 && scan.total === null) return { ok: false, reason: 'unreadable' }
    return { ok: true, scan }
  }
}
