// 테스트용 메모리 구현. Supabase 구현과 같은 규칙(지출·멤버 접근은 tripId 범위)을 따른다.
import type { ScanResult } from '../src/lib/receipt.js'
import type { Member } from '../src/lib/types.js'
import { inviteStatus, type SessionKind } from './auth.js'
import type { Deps, ReceiptStore, Repo, StoredExpense } from './ports.js'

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
type ExpenseRow = StoredExpense & { tripId: string; updatedAt: number }

export const TEST_SECRET = 'test-secret-test-secret-test-secret-1234'
export const TEST_PASSWORD = 'correct horse battery staple'

export function memoryDeps() {
  const trips = new Map<string, { id: string; name: string; createdAt: number }>()
  const members = new Map<string, MemberRow>()
  const invites = new Map<string, InviteRow>()
  const sessions = new Map<string, SessionRow>()
  const attempts: { ok: boolean; at: Date }[] = []
  const expenses = new Map<string, ExpenseRow>()
  const files = new Map<string, Uint8Array>()
  let seq = 0
  let clock = new Date('2026-12-18T00:00:00.000Z').getTime()
  const state = {
    rate: { krwPerJpyE4: 82016, date: '2026-12-09' } as { krwPerJpyE4: number; date: string } | null,
    scanResult: { ok: false, reason: 'unreadable' } as ScanResult,
    scanned: [] as number[],
  }

  const clone = <T>(v: T): T => structuredClone(v)
  const strip = (e: ExpenseRow): StoredExpense => {
    const out: Partial<ExpenseRow> = clone(e)
    delete out.tripId
    delete out.updatedAt
    return out as StoredExpense
  }
  const tripMembers = (tripId: string) =>
    [...members.values()].filter((m) => m.tripId === tripId).sort((a, b) => a.position - b.position)

  const repo: Repo = {
    // 전체 1개 제한은 핸들러(listTrips)가 검사한다. 테스트에서 다른 방 격리를 확인하려고 여기서는 막지 않는다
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

    async recentLoginAttempts(limit) {
      return [...attempts].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit)
    },
    async recordLoginAttempt(ok, at) {
      attempts.push({ ok, at })
    },

    async listExpenses(tripId) {
      return [...expenses.values()].filter((e) => e.tripId === tripId).map(strip)
    },
    async getExpense(tripId, id) {
      const e = expenses.get(id)
      return e && e.tripId === tripId ? strip(e) : null
    },
    async updateExpense(tripId, e) {
      const cur = expenses.get(e.id)
      if (!cur || cur.tripId !== tripId) return null
      const next: ExpenseRow = { ...clone(e), createdAt: cur.createdAt, tripId, updatedAt: ++seq }
      expenses.set(e.id, next)
      return strip(next)
    },
    async insertExpense(tripId, e) {
      if (expenses.has(e.id)) return 'conflict'
      expenses.set(e.id, { ...clone(e), tripId, updatedAt: ++seq })
      return strip(expenses.get(e.id)!)
    },
    async deleteExpense(tripId, id) {
      const e = expenses.get(id)
      if (!e || e.tripId !== tripId) return null
      expenses.delete(id)
      return strip(e)
    },
  }

  const receipts: ReceiptStore = {
    async upload(path, bytes) {
      files.set(path, bytes)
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
  }

  let tokenSeq = 0
  const deps: Deps = {
    repo,
    receipts,
    config: { adminPassword: TEST_PASSWORD, sessionSecret: TEST_SECRET },
    newId: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
    newToken: () => `tok${String(++tokenSeq).padStart(40, '0')}`,
    now: () => new Date(clock),
    fetchRate: async () => state.rate,
    scanner: async (jpeg) => {
      state.scanned.push(jpeg.length)
      return state.scanResult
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
  }
}
