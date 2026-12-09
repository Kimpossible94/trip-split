import { parseRate } from '../src/lib/money.js'
import type { Deps } from './ports.js'

export interface FetchedRate {
  krwPerJpyE4: number
  /** 환율 기준일 (YYYY-MM-DD) */
  date: string
}

/** Frankfurter v2 (ECB 등 기준, 키 불필요). https://frankfurter.dev/docs/ */
export const FRANKFURTER_URL = 'https://api.frankfurter.dev/v2/rate/jpy/krw'

/** 실패하면 null (호출자가 마지막 환율 → 직접 입력 순으로 대체) */
export async function fetchJpyKrwRate(fetchImpl: typeof fetch = fetch): Promise<FetchedRate | null> {
  try {
    const res = await fetchImpl(FRANKFURTER_URL, { signal: AbortSignal.timeout(3000) })
    if (!res.ok) return null
    const body = (await res.json()) as { base?: string; quote?: string; rate?: unknown; date?: unknown }
    if (body.base !== 'JPY' || body.quote !== 'KRW' || typeof body.rate !== 'number' || !(body.rate > 0)) return null
    // 환율(소수)을 소수점 4자리 문자열로 만든 뒤 정수로 파싱 → 이후 돈 계산은 정수만
    const e4 = parseRate(body.rate.toFixed(4))
    if (!e4) return null
    return { krwPerJpyE4: e4, date: typeof body.date === 'string' ? body.date : '' }
  } catch {
    return null
  }
}

/** 지금 쓸 환율: 환율 API → 이 방의 마지막 환율 → 없음(직접 입력) */
export async function currentRate(
  deps: Pick<Deps, 'fetchRate' | 'repo'>,
  tripId: string,
): Promise<{ krwPerJpyE4: number | null; source: 'api' | 'last' | null; date: string | null }> {
  const fetched = await deps.fetchRate()
  if (fetched) return { krwPerJpyE4: fetched.krwPerJpyE4, source: 'api', date: fetched.date }
  const last = await deps.repo.lastRate(tripId)
  return last ? { krwPerJpyE4: last, source: 'last', date: null } : { krwPerJpyE4: null, source: null, date: null }
}
