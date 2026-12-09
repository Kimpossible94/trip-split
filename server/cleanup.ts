import type { Deps } from './ports.js'

/** 지출에 붙지 않은 사진은 이만큼 지나면 지운다 (등록 화면에서 올리고 저장하지 않은 것) */
export const ORPHAN_RECEIPT_MS = 24 * 60 * 60 * 1000

/** cron은 2분마다 오지만 정리는 한 시간에 한 번이면 된다 (매시 0~1분에 온 호출에서만) */
export const isCleanupMinute = (now: Date) => now.getUTCMinutes() < 2

/** 각 여행방 폴더에서 어떤 지출에도 붙지 않은 오래된 사진을 지운다. 지운 개수 */
export async function cleanupOrphanReceipts(deps: Pick<Deps, 'repo' | 'receipts' | 'now'>): Promise<number> {
  const cutoff = deps.now().getTime() - ORPHAN_RECEIPT_MS
  let removed = 0
  for (const trip of await deps.repo.listTrips()) {
    const files = await deps.receipts.list(trip.id)
    const old = files.filter((f) => f.createdAt.getTime() < cutoff)
    if (!old.length) continue
    const used = new Set((await deps.repo.listExpenses(trip.id)).map((e) => e.receiptPath).filter(Boolean))
    const orphans = old.map((f) => f.path).filter((p) => !used.has(p))
    if (orphans.length) {
      await deps.receipts.remove(orphans)
      removed += orphans.length
    }
  }
  return removed
}
