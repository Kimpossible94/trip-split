import { scanAmount, type ScanFailReason, type ScanResult } from '../src/lib/receipt.js'
import type { Deps, ScanError, ScanFinish, ScanJob, StoredExpense } from './ports.js'
import { rateForDate } from './rate.js'

/**
 * 영수증 비동기 분석.
 * - 지출을 저장하면 바로(waitUntil) 한 번 시도하고, 실패하면 지수 백오프로 대기시킨다
 * - Supabase pg_cron이 몇 분마다 /api/internal/scan-due 를 불러 차례가 된 것을 몇 건씩 처리한다
 * - 앱을 열면 그 방에서 밀린 것 1~2건을 깨운다
 * - 같은 지출을 동시에 두 번 분석하지 않도록 claim(잠금 + 만료)으로 가져간다
 */

/** 무료 티어 한도를 생각해 보수적으로 */
export const MAX_ATTEMPTS = 5
/** 읽지 못함·형식 오류는 다시 해도 같을 가능성이 커서 2번까지만 */
export const MAX_UNREADABLE_ATTEMPTS = 2
/** 잠금 유지 시간. 인식 타임아웃(기본 + 폴백)보다 길어야 한다 */
export const LEASE_MS = 120_000
/** cron 한 번에 처리할 개수 */
export const CRON_BATCH = 3
/** 앱을 열 때 깨울 개수 */
export const KICK_BATCH = 2
/** 방마다 하루(일본 날짜) 분석 시도 상한 (무료 티어 보호) */
export const DAILY_SCAN_CAP = 200

/** n번째 시도가 실패한 뒤 기다릴 시간: 1, 2, 4, 8분 … 최대 30분 */
export function backoffMs(attempts: number): number {
  return Math.min(2 ** Math.max(0, attempts - 1), 30) * 60_000
}

/**
 * 인식 결과를 이 지출에 어떻게 반영할지 정한다 (순수 함수).
 * - 사람이 넣은 금액(amountManual)은 금액·통화·날짜를 덮어쓰지 않는다. 가게명은 비어 있을 때만 채운다
 * - 환율은 최종 날짜(영수증 날짜 또는 입력 날짜)의 환율(rate)로 바꾼다. 사람이 고친 환율(rateManual)은 그대로
 * - 금액을 정할 수 없으면 확인 필요, 엔화인데 환율이 없으면 확인 필요(need_rate)
 * - 실패: 한도 초과·연결 문제는 MAX_ATTEMPTS까지, 읽지 못함·형식 오류는 MAX_UNREADABLE_ATTEMPTS까지 백오프 후 재시도
 */
export function decideScan(
  e: StoredExpense,
  attempts: number,
  result: ScanResult,
  rate: number | null,
  now: Date,
): ScanFinish {
  if (!result.ok) return failure(result.reason, attempts, now)
  const scan = result.scan
  const f: ScanFinish = { status: 'done', error: null, nextAt: null, result: scan }
  const store = scan.store?.trim().slice(0, 100)
  if (!e.store && store) f.store = store

  const target = scanTarget(e, result)
  let amount = e.amount
  const currency = target.currency
  if (!e.amountManual) {
    amount = scanAmount(scan) ?? e.amount
    f.amount = amount
    f.currency = currency
    if (target.date !== e.date) f.date = target.date
  }
  let hasRate = !!e.krwPerJpyE4
  if (currency === 'JPY' && !keepsRate(e) && rate) {
    if (rate !== e.krwPerJpyE4) f.krwPerJpyE4 = rate
    hasRate = true
  }
  if (amount === null) return { ...f, status: 'needs_review', error: 'unreadable' }
  if (currency === 'JPY' && !hasRate) return { ...f, status: 'needs_review', error: 'need_rate' }
  return f
}

/** 분석을 반영한 뒤의 통화·날짜 (사람이 넣은 금액이면 통화·날짜도 사람 것) */
export function scanTarget(e: StoredExpense, result: ScanResult): { currency: StoredExpense['currency']; date: string } {
  if (!result.ok || e.amountManual) return { currency: e.currency, date: e.date }
  const d = result.scan.date
  return { currency: result.scan.currency ?? e.currency, date: d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : e.date }
}

/** 사람이 고친 환율은 그대로 둔다 */
const keepsRate = (e: StoredExpense) => !!e.rateManual && !!e.krwPerJpyE4

function failure(reason: ScanFailReason, attempts: number, now: Date): ScanFinish {
  const max =
    reason === 'rate_limit' || reason === 'network'
      ? MAX_ATTEMPTS
      : reason === 'unreadable' || reason === 'invalid'
        ? MAX_UNREADABLE_ATTEMPTS
        : 0
  if (attempts < max) return { status: 'pending', error: reason, nextAt: new Date(now.getTime() + backoffMs(attempts)) }
  return { status: 'needs_review', error: reason, nextAt: null }
}

/** 잠근 지출 하나를 분석하고 결과를 쓴다. 그사이 사람이 고쳤으면(버전 변경) 다시 읽어 한 번 더 반영한다 */
async function runJob(deps: Deps, job: ScanJob): Promise<void> {
  const jpeg = await deps.receipts.download(job.receiptPath)
  const result: ScanResult = !jpeg
    ? { ok: false, reason: 'unreadable' }
    : deps.scanner
      ? await deps.scanner(jpeg)
      : { ok: false, reason: 'unavailable' }

  for (let i = 0; i < 3; i++) {
    const row = await deps.repo.getScanRow(job.expenseId)
    // 지워졌거나, 잠금이 넘어갔으면(새 사진으로 다시 대기 등) 손대지 않는다
    if (!row || row.lock !== job.lock) return
    const e = row.expense
    // 최종 날짜의 환율 (사람이 고친 환율이면 구하지 않는다)
    const target = scanTarget(e, result)
    const needsRate = result.ok && target.currency === 'JPY' && !keepsRate(e)
    const rate = needsRate ? (await rateForDate(deps, job.tripId, target.date)).krwPerJpyE4 : null
    const f = decideScan(e, job.attempts, result, rate, deps.now())
    if (await deps.repo.finishScan(job.expenseId, job.lock, row.version, f, deps.now())) return
  }
  console.error('scan finish lost the race 3 times', job.expenseId)
}

/** 차례가 된 지출을 잠가 가져온다. 실제 분석은 runScans로 */
export function claim(
  deps: Deps,
  opts: { limit: number; tripId?: string; expenseId?: string },
): Promise<ScanJob[]> {
  return deps.repo.claimScans({ now: deps.now(), leaseMs: LEASE_MS, maxAttempts: MAX_ATTEMPTS, dailyCap: DAILY_SCAN_CAP, ...opts })
}

/** 가져온 지출들을 분석한다. 하나가 실패해도 나머지는 계속 (실패한 것은 잠금이 풀리면 다시 가져간다) */
export async function runScans(deps: Deps, jobs: ScanJob[]): Promise<void> {
  await Promise.all(
    jobs.map((j) =>
      runJob(deps, j).catch((err) => console.error('scan job failed', j.expenseId, (err as Error)?.message)),
    ),
  )
}

/** 잠그고 응답 뒤에 분석 (요청을 기다리게 하지 않는다). 가져간 개수를 돌려준다 */
export async function claimAndRunInBackground(
  deps: Deps,
  opts: { limit: number; tripId?: string; expenseId?: string },
): Promise<number> {
  const jobs = await claim(deps, opts)
  if (jobs.length) deps.background(runScans(deps, jobs))
  return jobs.length
}

export type { ScanError }
