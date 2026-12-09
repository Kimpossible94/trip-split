import { parseRate } from '../src/lib/money.js'
import type { Deps } from './ports.js'

export interface FetchedRate {
  krwPerJpyE4: number
  /** 환율 기준일 (YYYY-MM-DD) */
  date: string
}

/** Frankfurter v2 (ECB 등 기준, 키 불필요). https://frankfurter.dev/docs/ */
export const FRANKFURTER_URL = 'https://api.frankfurter.dev/v2/rate/jpy/krw'

/**
 * date(YYYY-MM-DD)를 주면 그 날짜의 환율. 그날 공표가 없으면(주말·휴일) 14일 안의 가장 최근 값과 그 공표일을 준다.
 * 실패하면 null (호출자가 마지막 환율 → 직접 입력 순으로 대체)
 */
export async function fetchJpyKrwRate(fetchImpl: typeof fetch = fetch, date?: string): Promise<FetchedRate | null> {
  try {
    const url = date ? `${FRANKFURTER_URL}?date=${date}` : FRANKFURTER_URL
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(3000) })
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

export interface RateInfo {
  krwPerJpyE4: number | null
  /** api·cache: 그 날짜의 환율, last: 이 방에서 마지막으로 쓴 환율, null: 없음(직접 입력) */
  source: 'api' | 'cache' | 'last' | null
  /** 실제 환율 공표일 */
  date: string | null
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * 지출 날짜의 환율: (지난 날짜면) DB 캐시 → 환율 API(그 날짜) → 이 방의 마지막 환율 → 없음(직접 입력).
 * 오늘·미래 날짜는 아직 바뀔 수 있어 캐시하지 않는다. 미래 날짜는 최신 환율을 쓴다
 */
export async function rateForDate(
  deps: Pick<Deps, 'fetchRate' | 'repo' | 'now'>,
  tripId: string,
  date: string | null | undefined,
): Promise<RateInfo> {
  const today = deps.now().toISOString().slice(0, 10)
  const day = date && DAY_RE.test(date) ? date : today
  const past = day < today
  if (past) {
    const cached = await deps.repo.getFxRate(day).catch(() => null)
    if (cached) return { krwPerJpyE4: cached.krwPerJpyE4, source: 'cache', date: cached.rateDate }
  }
  const fetched = await deps.fetchRate(day > today ? undefined : day)
  if (fetched) {
    if (past && DAY_RE.test(fetched.date))
      await deps.repo.putFxRate(day, fetched.krwPerJpyE4, fetched.date).catch((e) => console.error(e))
    return { krwPerJpyE4: fetched.krwPerJpyE4, source: 'api', date: fetched.date || null }
  }
  const last = await deps.repo.lastRate(tripId)
  return last ? { krwPerJpyE4: last, source: 'last', date: null } : { krwPerJpyE4: null, source: null, date: null }
}
