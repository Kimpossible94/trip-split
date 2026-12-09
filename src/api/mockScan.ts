import type { ScanResult } from '../lib/receipt'

/**
 * 영수증 인식 목 (④ 단계에서 /api 호출로 바꾼다).
 * 파일 이름에 "fail"이 들어 있으면 한도 초과(429) 흐름을 흉내 낸다.
 */
export async function mockScanReceipt(file: Blob): Promise<ScanResult> {
  await new Promise((r) => setTimeout(r, 1200))
  if (file instanceof File && /fail/i.test(file.name)) return { ok: false, reason: 'rate_limit' }
  return {
    ok: true,
    scan: {
      store: 'ローソン 新宿店',
      date: '2026-12-19',
      currency: 'JPY',
      items: [
        { name: 'おにぎり 鮭', nameKo: '연어 주먹밥', quantity: 2, amount: 300 },
        { name: 'からあげクン', nameKo: '가라아게', quantity: 1, amount: 260 },
        { name: 'お茶 500ml', nameKo: '녹차', quantity: 2, amount: 296 },
      ],
      adjustments: [{ label: '消費税(8%)', labelKo: '소비세', kind: 'tax', amount: 68 }],
      total: 924,
    },
  }
}
