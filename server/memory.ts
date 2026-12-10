// 테스트용 메모리 구현. Supabase 구현과 같은 규칙(지출·멤버 접근은 tripId 범위)을 따른다.
import type { ReceiptScan, ScanResult } from '../src/lib/receipt.js'
import type { Member, Payment, SettlementArchive } from '../src/lib/types.js'
import { paymentIdsHash } from './payments.js'
import { inviteStatus, loginLockedUntil, type LoginAttempt, type SessionKind } from './auth.js'
import type { Deps, ReceiptStore, Repo, ScanError, ScanWrite, StoredExpense } from './ports.js'

interface MemberRow extends Member {
  tripId: string
  position: number
  isAdmin: boolean
}
interface InviteRow {
  tokenHash: string
  memberId: string
  expiresAt: Date
  usedAt: Date | null
}
interface SessionRow {
  id: string
  kind: SessionKind
  memberId: string | null
  expiresAt: Date
  revokedAt: Date | null
}
type ExpenseRow = StoredExpense & {
  tripId: string
  updatedAt: number
  scanAttempts: number
  scanNextAt: Date | null
  scanLock: string | null
  scanLockedUntil: Date | null
}

export const TEST_SECRET = 'test-secret-test-secret-test-secret-1234'
export const TEST_PASSWORD = 'correct horse battery staple'
export const TEST_CRON_SECRET = 'cron-secret-cron-secret-cron-secret-123'

export function memoryDeps() {
  const trips = new Map<string, { id: string; name: string; createdAt: number }>()
  const members = new Map<string, MemberRow>()
  const invites = new Map<string, InviteRow>()
  const sessions = new Map<string, SessionRow>()
  const attempts: (LoginAttempt & { id: string })[] = []
  /** 방·일본 날짜별 분석 시도 수 */
  const scanUsage = new Map<string, number>()
  const fileTimes = new Map<string, Date>()
  const fxRates = new Map<string, { krwPerJpyE4: number; rateDate: string }>()
  const payments: (Payment & { tripId: string })[] = []
  const archives: (SettlementArchive & { tripId: string })[] = []
  const expenses = new Map<string, ExpenseRow>()
  const files = new Map<string, Uint8Array>()
  let seq = 0
  let clock = new Date('2026-12-18T00:00:00.000Z').getTime()
  const state = {
    rate: { krwPerJpyE4: 82016, date: '2026-12-09' } as { krwPerJpyE4: number; date: string } | null,
    /** 인식 결과: 앞에서부터 하나씩 쓰고, 다 쓰면 scanResult */
    scanQueue: [] as ScanResult[],
    scanResult: { ok: false, reason: 'unreadable' } as ScanResult,
    scanned: [] as number[],
    /** 날짜별 환율 (없으면 rate) */
    ratesByDate: {} as Record<string, { krwPerJpyE4: number; date: string }>,
    /** fetchRate에 넘어온 날짜 (캐시 확인용) */
    rateCalls: [] as (string | undefined)[],
  }
  /** 응답 뒤에 돌린 작업 (waitUntil 대신). flush()로 기다린다 */
  const background: Promise<unknown>[] = []

  const clone = <T>(v: T): T => structuredClone(v)
  /** 사진 경로는 지출 하나에만 (DB의 unique index) */
  const pathTaken = (e: StoredExpense) =>
    !!e.receiptPath && [...expenses.values()].some((x) => x.id !== e.id && x.receiptPath === e.receiptPath)
  const strip = (e: ExpenseRow): StoredExpense => {
    const out: Partial<ExpenseRow> = clone(e)
    for (const k of ['tripId', 'updatedAt', 'scanAttempts', 'scanNextAt', 'scanLock', 'scanLockedUntil'] as const) delete out[k]
    if (!out.scanError) delete out.scanError
    if (!out.scanResult) delete out.scanResult
    return out as StoredExpense
  }
  /** 저장할 때 분석 컬럼: scan이 없으면 이전 값 그대로 */
  const applyScanWrite = (
    cur: ExpenseRow | undefined,
    scan: ScanWrite | undefined,
  ): Pick<ExpenseRow, 'scanStatus' | 'scanError' | 'scanResult' | 'scanAttempts' | 'scanNextAt' | 'scanLock' | 'scanLockedUntil'> => {
    const keep = {
      scanStatus: cur?.scanStatus ?? 'none',
      scanError: cur?.scanError,
      scanResult: cur?.scanResult,
      scanAttempts: cur?.scanAttempts ?? 0,
      scanNextAt: cur?.scanNextAt ?? null,
      scanLock: cur?.scanLock ?? null,
      scanLockedUntil: cur?.scanLockedUntil ?? null,
    }
    if (!scan) return keep
    if (scan.kind === 'resolve') return { ...keep, scanStatus: 'done', scanError: undefined }
    return {
      scanStatus: scan.status,
      scanError: scan.error ?? undefined,
      scanResult: undefined,
      scanAttempts: 0,
      scanNextAt: scan.nextAt,
      scanLock: null,
      scanLockedUntil: null,
    }
  }
  const tripMembers = (tripId: string) =>
    [...members.values()].filter((m) => m.tripId === tripId).sort((a, b) => a.position - b.position)

  const repo: Repo = {
    async insertTrip(t) {
      trips.set(t.id, { id: t.id, name: t.name, createdAt: ++seq })
    },
    async listTrips() {
      return [...trips.values()]
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((t) => ({ id: t.id, name: t.name, memberCount: tripMembers(t.id).length }))
    },
    async getTrip(id) {
      const t = trips.get(id)
      if (!t) return null
      const list = tripMembers(id)
      return {
        id: t.id,
        name: t.name,
        members: list.map(({ id, name }) => ({ id, name })),
        adminMemberId: list.find((m) => m.isAdmin)?.id ?? null,
      }
    },
    async getFxRate(day) {
      return fxRates.get(day) ?? null
    },
    async putFxRate(day, krwPerJpyE4, rateDate) {
      fxRates.set(day, { krwPerJpyE4, rateDate })
    },
    async listPayments(tripId) {
      return payments.filter((p) => p.tripId === tripId).map(({ tripId: _t, ...p }) => (void _t, clone(p)))
    },
    // 비교와 넣기 사이에 await가 없으므로 원자적이다 (DB는 advisory lock)
    async insertPayment(tripId, p, expected) {
      if (paymentIdsHash(payments.filter((x) => x.tripId === tripId).map((x) => x.id)) !== expected) return false
      payments.push({ ...p, tripId, status: 'sent', createdAt: new Date(clock).toISOString(), receivedAt: null })
      return true
    },
    async setPaymentStatus(tripId, id, from, to, now) {
      const p = payments.find((x) => x.id === id && x.tripId === tripId && x.status === from)
      if (!p) return false
      p.status = to
      p.receivedAt = to === 'received' ? now.toISOString() : null
      return true
    },
    async deletePayment(tripId, id, status) {
      const i = payments.findIndex((x) => x.id === id && x.tripId === tripId && x.status === status)
      if (i < 0) return false
      payments.splice(i, 1)
      return true
    },
    async lastRate(tripId) {
      const list = [...expenses.values()]
        .filter((e) => e.tripId === tripId && e.currency === 'JPY' && e.krwPerJpyE4)
        .sort((a, b) => b.updatedAt - a.updatedAt)
      return list[0]?.krwPerJpyE4 ?? null
    },

    async insertMember(tripId, m, isAdmin = false) {
      const list = tripMembers(tripId)
      if (list.some((x) => x.name === m.name)) return 'duplicate'
      if (isAdmin && list.some((x) => x.isAdmin)) throw new Error('duplicate admin member')
      members.set(m.id, { ...m, tripId, position: (list.at(-1)?.position ?? -1) + 1, isAdmin })
      return { ...m }
    },
    async deleteMember(tripId, memberId) {
      const m = members.get(memberId)
      if (!m || m.tripId !== tripId) return false
      if ([...expenses.values()].some((e) => e.payerId === memberId)) return 'in_use'
      if (payments.some((p) => p.fromId === memberId || p.toId === memberId)) return 'in_use'
      members.delete(memberId)
      for (const [k, i] of invites) if (i.memberId === memberId) invites.delete(k)
      for (const [k, s] of sessions) if (s.memberId === memberId) sessions.delete(k)
      return true
    },
    async memberStatuses(tripId, now) {
      const inviteOf = (memberId: string, now: Date) => {
        const i = [...invites.values()].find((x) => x.memberId === memberId)
        return inviteStatus(i && { expiresAt: i.expiresAt, usedAt: i.usedAt }, now)
      }
      return tripMembers(tripId).map((m) => ({
        id: m.id,
        name: m.name,
        isAdmin: m.isAdmin,
        ...inviteOf(m.id, now),
        activeSessions: [...sessions.values()].filter((s) => s.memberId === m.id && !s.revokedAt && s.expiresAt > now)
          .length,
      }))
    },

    async replaceInvite(memberId, tokenHash, expiresAt) {
      for (const [k, i] of invites) if (i.memberId === memberId) invites.delete(k)
      invites.set(tokenHash, { tokenHash, memberId, expiresAt, usedAt: null })
    },
    async consumeInvite(tokenHash, now) {
      const i = invites.get(tokenHash)
      if (!i || i.usedAt || i.expiresAt <= now) return null
      i.usedAt = now
      const m = members.get(i.memberId)!
      return { memberId: m.id, tripId: m.tripId }
    },

    async insertSession(s) {
      sessions.set(s.id, { ...s, revokedAt: null })
    },
    async getSession(id) {
      const s = sessions.get(id)
      if (!s) return null
      const m = s.memberId ? members.get(s.memberId) : undefined
      return { ...s, tripId: m?.tripId ?? null, memberName: m?.name ?? null }
    },
    async revokeSession(id, now) {
      const s = sessions.get(id)
      if (s && !s.revokedAt) s.revokedAt = now
    },
    async revokeMemberSessions(memberId, now) {
      for (const s of sessions.values()) if (s.memberId === memberId && !s.revokedAt) s.revokedAt = now
    },

    // 판정과 기록 사이에 await가 없으므로 동시에 불려도 원자적이다 (DB는 advisory lock)
    async beginLogin(ip, now) {
      const until = loginLockedUntil(attempts, ip, now)
      if (until) return { lockedUntil: until }
      const id = String(++seq)
      attempts.push({ id, ip, ok: false, at: now })
      return { attemptId: id }
    },
    async markLoginOk(attemptId) {
      const a = attempts.find((x) => x.id === attemptId)
      if (a) a.ok = true
    },

    async listExpenses(tripId) {
      return [...expenses.values()].filter((e) => e.tripId === tripId).map(strip)
    },
    async getExpense(tripId, id) {
      const e = expenses.get(id)
      return e && e.tripId === tripId ? strip(e) : null
    },
    async updateExpense(tripId, e, scan) {
      const cur = expenses.get(e.id)
      if (!cur || cur.tripId !== tripId) return null
      if (pathTaken(e)) return 'path_taken'
      const next: ExpenseRow = {
        ...clone(e),
        ...applyScanWrite(cur, scan),
        createdAt: cur.createdAt,
        tripId,
        updatedAt: ++seq,
      }
      expenses.set(e.id, next)
      return strip(next)
    },
    async insertExpense(tripId, e, scan) {
      if (expenses.has(e.id)) return 'conflict'
      if (pathTaken(e)) return 'path_taken'
      expenses.set(e.id, { ...clone(e), ...applyScanWrite(undefined, scan), tripId, updatedAt: ++seq })
      return strip(expenses.get(e.id)!)
    },

    async claimScans({ now, leaseMs, limit, maxAttempts, dailyCap, tripId, expenseId }) {
      const day = (trip: string) => `${trip}:${new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10)}`
      const t = now.getTime()
      // 잠금이 만료됐는데 시도를 다 쓴 것은 확인 필요로
      for (const e of expenses.values())
        if (e.scanStatus === 'scanning' && e.scanLockedUntil!.getTime() < t && e.scanAttempts >= maxAttempts) {
          Object.assign(e, { scanStatus: 'needs_review', scanError: 'network', scanLock: null, scanLockedUntil: null })
        }
      const due = [...expenses.values()]
        .filter(
          (e) =>
            e.receiptPath &&
            ((e.scanStatus === 'pending' && e.scanNextAt!.getTime() <= t) ||
              (e.scanStatus === 'scanning' && e.scanLockedUntil!.getTime() < t)) &&
            (!tripId || e.tripId === tripId) &&
            (!expenseId || e.id === expenseId) &&
            (scanUsage.get(day(e.tripId)) ?? 0) < dailyCap,
        )
        .sort((a, b) => (a.scanNextAt?.getTime() ?? 0) - (b.scanNextAt?.getTime() ?? 0))
        .slice(0, limit)
      return due.map((e) => {
        e.scanStatus = 'scanning'
        e.scanAttempts += 1
        e.scanLock = `lock-${++seq}`
        e.scanLockedUntil = new Date(t + leaseMs)
        scanUsage.set(day(e.tripId), (scanUsage.get(day(e.tripId)) ?? 0) + 1)
        return { expenseId: e.id, tripId: e.tripId, receiptPath: e.receiptPath!, attempts: e.scanAttempts, lock: e.scanLock }
      })
    },
    async getScanRow(id) {
      const e = expenses.get(id)
      return e ? { expense: strip(e), version: String(e.updatedAt), lock: e.scanLock } : null
    },
    async finishScan(id, lock, version, f) {
      const e = expenses.get(id)
      if (!e || e.scanLock !== lock || String(e.updatedAt) !== version) return false
      Object.assign(e, {
        scanStatus: f.status,
        scanError: (f.error ?? undefined) as ScanError | undefined,
        scanNextAt: f.nextAt,
        scanLock: null,
        scanLockedUntil: null,
        ...(f.result ? { scanResult: clone(f.result) as ReceiptScan } : {}),
        ...(f.store !== undefined ? { store: f.store } : {}),
        ...(f.date !== undefined ? { date: f.date } : {}),
        ...(f.amount !== undefined ? { amount: f.amount } : {}),
        ...(f.currency !== undefined ? { currency: f.currency } : {}),
        ...(f.krwPerJpyE4 !== undefined ? { krwPerJpyE4: f.krwPerJpyE4 } : {}),
        updatedAt: ++seq,
      })
      return true
    },
    async requeueScan(tripId, id, now) {
      const e = expenses.get(id)
      if (!e || e.tripId !== tripId || e.scanStatus !== 'needs_review' || !e.receiptPath) return false
      Object.assign(e, { scanStatus: 'pending', scanAttempts: 0, scanNextAt: now, scanError: undefined, updatedAt: ++seq })
      return true
    },
    async deleteExpense(tripId, id) {
      const e = expenses.get(id)
      if (!e || e.tripId !== tripId) return null
      expenses.delete(id)
      return strip(e)
    },
    async resetTrip(tripId) {
      for (let i = payments.length - 1; i >= 0; i--) if (payments[i].tripId === tripId) payments.splice(i, 1)
      const paths: string[] = []
      for (const e of [...expenses.values()]) {
        if (e.tripId !== tripId) continue
        if (e.receiptPath) paths.push(e.receiptPath)
        expenses.delete(e.id)
      }
      return paths
    },
    async deleteTrip(tripId) {
      if (!trips.has(tripId)) return null
      const paths = await repo.resetTrip(tripId)
      for (let i = archives.length - 1; i >= 0; i--) if (archives[i].tripId === tripId) archives.splice(i, 1)
      for (const m of tripMembers(tripId)) {
        for (const [k, v] of invites) if (v.memberId === m.id) invites.delete(k)
        for (const [k, v] of sessions) if (v.memberId === m.id) sessions.delete(k)
        members.delete(m.id)
      }
      for (const k of [...scanUsage.keys()]) if (k.startsWith(tripId)) scanUsage.delete(k)
      trips.delete(tripId)
      return paths
    },
    async insertArchive(tripId, a) {
      archives.push({ ...clone(a), tripId })
    },
    async listArchives(tripId) {
      return archives
        .filter((a) => a.tripId === tripId)
        .map(({ tripId: _t, ...a }) => (void _t, clone(a)))
        .reverse()
    },
  }

  const receipts: ReceiptStore = {
    async upload(path, bytes) {
      files.set(path, bytes)
      fileTimes.set(path, new Date(clock))
    },
    async signedUrls(paths) {
      return Object.fromEntries(paths.filter((p) => files.has(p)).map((p) => [p, `https://signed.test/${p}?token=x`]))
    },
    async remove(paths) {
      for (const p of paths) files.delete(p)
    },
    async download(path) {
      return files.get(path) ?? null
    },
    async list(folder) {
      return [...files.keys()]
        .filter((p) => p.startsWith(`${folder}/`))
        .map((p) => ({ path: p, createdAt: fileTimes.get(p) ?? new Date(clock) }))
    },
  }

  let tokenSeq = 0
  const deps: Deps = {
    repo,
    receipts,
    config: { adminPassword: TEST_PASSWORD, sessionSecret: TEST_SECRET, cronSecret: TEST_CRON_SECRET },
    newId: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
    newToken: () => `tok${String(++tokenSeq).padStart(40, '0')}`,
    now: () => new Date(clock),
    fetchRate: async (date) => {
      state.rateCalls.push(date)
      if (!state.rate) return null
      return (date && state.ratesByDate[date]) || state.rate
    },
    scanner: async (jpeg) => {
      state.scanned.push(jpeg.length)
      return state.scanQueue.shift() ?? state.scanResult
    },
    background: (p) => {
      background.push(p)
    },
  }
  return {
    deps,
    state,
    files,
    sessions,
    advance(ms: number) {
      clock += ms
    },
    /** 응답 뒤 작업(분석)이 끝날 때까지 기다린다 */
    async flush() {
      while (background.length) await Promise.all(background.splice(0))
    },
    attempts,
    scanUsage,
    /** 테스트에서 내부 상태 확인용 */
    expenseRow: (id: string) => expenses.get(id),
  }
}
