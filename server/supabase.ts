import { createClient, type SupabaseClient, type SupabaseClientOptions } from '@supabase/supabase-js'
import ws from 'ws'
import type { Member, Trip } from '../src/lib/types.js'
import { inviteStatus, newToken } from './auth.js'
import { readServerConfig } from './config.js'
import type { Deps, MemberStatus, ReceiptStore, Repo, SessionRecord, StoredExpense, TripSummary } from './ports.js'
import { fetchJpyKrwRate } from './rate.js'
import { geminiScanner } from './scan.js'
import { GoogleGenAI } from '@google/genai'

const BUCKET = 'receipts'

interface ExpenseRow {
  id: string
  trip_id: string
  payer_id: string
  store: string
  date: string
  amount: number
  currency: StoredExpense['currency']
  krw_per_jpy_e4: number | null
  participant_ids: string[]
  split: StoredExpense['split']
  receipt_path: string | null
  created_at: string
}

const toExpense = (r: ExpenseRow): StoredExpense => ({
  id: r.id,
  payerId: r.payer_id,
  store: r.store,
  date: r.date,
  amount: r.amount,
  currency: r.currency,
  ...(r.krw_per_jpy_e4 ? { krwPerJpyE4: r.krw_per_jpy_e4 } : {}),
  participantIds: r.participant_ids,
  split: r.split,
  ...(r.receipt_path ? { receiptPath: r.receipt_path } : {}),
  createdAt: r.created_at,
})

/** 수정 가능한 컬럼 */
const expensePatch = (e: StoredExpense) => ({
  payer_id: e.payerId,
  store: e.store,
  date: e.date,
  amount: e.amount,
  currency: e.currency,
  krw_per_jpy_e4: e.currency === 'JPY' ? (e.krwPerJpyE4 ?? null) : null,
  participant_ids: e.participantIds,
  split: e.split,
  receipt_path: e.receiptPath ?? null,
})

const EXP_COLS =
  'id,trip_id,payer_id,store,date,amount,currency,krw_per_jpy_e4,participant_ids,split,receipt_path,created_at'

type PgError = { message: string; code?: string } | null
function check<T>(r: { data: T; error: PgError }): T {
  if (r.error) throw new Error(`supabase: ${r.error.code ?? ''} ${r.error.message}`)
  return r.data
}

export function supabaseRepo(db: SupabaseClient): Repo {
  return {
    async insertTrip(trip) {
      const r = await db.from('trips').insert({ id: trip.id, name: trip.name })
      // trips_single unique index: 동시에 두 번 만들어도 하나만 남는다
      if (r.error?.code === '23505') return 'exists'
      check(r)
    },
    async listTrips() {
      const rows = check(
        await db
          .from('trips')
          .select('id,name,created_at,members(count)')
          .order('created_at', { ascending: false })
          .returns<{ id: string; name: string; members: { count: number }[] }[]>(),
      )
      return (rows ?? []).map((r): TripSummary => ({ id: r.id, name: r.name, memberCount: r.members[0]?.count ?? 0 }))
    },
    async getTrip(tripId) {
      const row = check(
        await db
          .from('trips')
          .select('id,name,members(id,name,position,is_admin)')
          .eq('id', tripId)
          .maybeSingle<{ id: string; name: string; members: (Member & { position: number; is_admin: boolean })[] }>(),
      )
      if (!row) return null
      const sorted = [...row.members].sort((a, b) => a.position - b.position)
      return {
        id: row.id,
        name: row.name,
        members: sorted.map(({ id, name }) => ({ id, name })),
        adminMemberId: sorted.find((m) => m.is_admin)?.id ?? null,
      } satisfies Trip
    },
    async lastRate(tripId) {
      const row = check(
        await db
          .from('expenses')
          .select('krw_per_jpy_e4')
          .eq('trip_id', tripId)
          .eq('currency', 'JPY')
          .not('krw_per_jpy_e4', 'is', null)
          .order('updated_at', { ascending: false })
          .limit(1)
          .maybeSingle<{ krw_per_jpy_e4: number }>(),
      )
      return row?.krw_per_jpy_e4 ?? null
    },

    async insertMember(tripId, member, isAdmin = false) {
      const last = check(
        await db
          .from('members')
          .select('position')
          .eq('trip_id', tripId)
          .order('position', { ascending: false })
          .limit(1)
          .maybeSingle<{ position: number }>(),
      )
      const r = await db
        .from('members')
        .insert({
          id: member.id,
          trip_id: tripId,
          name: member.name,
          position: (last?.position ?? -1) + 1,
          is_admin: isAdmin,
        })
      if (r.error?.code === '23505') return 'duplicate'
      check(r)
      return member
    },
    async deleteMember(tripId, memberId) {
      const rows = check(await db.from('members').delete().eq('trip_id', tripId).eq('id', memberId).select('id'))
      return (rows ?? []).length > 0
    },
    async memberStatuses(tripId, now) {
      const members = check(
        await db
          .from('members')
          .select('id,name,position,is_admin')
          .eq('trip_id', tripId)
          .order('position')
          .returns<(Member & { position: number; is_admin: boolean })[]>(),
      )
      const ids = (members ?? []).map((m) => m.id)
      if (ids.length === 0) return []
      const nowIso = now.toISOString()
      const invites = check(
        await db
          .from('invites')
          .select('member_id,expires_at,used_at')
          .in('member_id', ids)
          .returns<{ member_id: string; expires_at: string; used_at: string | null }[]>(),
      )
      const sessions = check(
        await db
          .from('sessions')
          .select('member_id')
          .in('member_id', ids)
          .is('revoked_at', null)
          .gt('expires_at', nowIso)
          .returns<{ member_id: string }[]>(),
      )
      // 재발급하면 이전 링크는 지워지므로 멤버마다 링크는 많아야 하나
      const inviteOf = (memberId: string) => {
        const i = (invites ?? []).find((x) => x.member_id === memberId)
        return inviteStatus(i && { expiresAt: new Date(i.expires_at), usedAt: i.used_at ? new Date(i.used_at) : null }, now)
      }
      return (members ?? []).map(
        (m): MemberStatus => ({
          id: m.id,
          name: m.name,
          isAdmin: m.is_admin,
          ...inviteOf(m.id),
          activeSessions: (sessions ?? []).filter((s) => s.member_id === m.id).length,
        }),
      )
    },

    async replaceInvite(memberId, tokenHash, expiresAt) {
      check(await db.from('invites').delete().eq('member_id', memberId))
      check(
        await db
          .from('invites')
          .insert({ token_hash: tokenHash, member_id: memberId, expires_at: expiresAt.toISOString() }),
      )
    },
    async consumeInvite(tokenHash, now) {
      // 조건부 UPDATE 한 번 → 동시에 두 번 열어도 한쪽만 성공
      const row = check(
        await db
          .from('invites')
          .update({ used_at: now.toISOString() })
          .eq('token_hash', tokenHash)
          .is('used_at', null)
          .gt('expires_at', now.toISOString())
          .select('member_id, members(trip_id)')
          .maybeSingle<{ member_id: string; members: { trip_id: string } }>(),
      )
      return row ? { memberId: row.member_id, tripId: row.members.trip_id } : null
    },

    async insertSession(s) {
      check(
        await db
          .from('sessions')
          .insert({ id: s.id, kind: s.kind, member_id: s.memberId, expires_at: s.expiresAt.toISOString() }),
      )
    },
    async getSession(id) {
      const row = check(
        await db
          .from('sessions')
          .select('id,kind,member_id,expires_at,revoked_at,members(name,trip_id)')
          .eq('id', id)
          .maybeSingle<{
            id: string
            kind: SessionRecord['kind']
            member_id: string | null
            expires_at: string
            revoked_at: string | null
            members: { name: string; trip_id: string } | null
          }>(),
      )
      if (!row) return null
      return {
        id: row.id,
        kind: row.kind,
        memberId: row.member_id,
        tripId: row.members?.trip_id ?? null,
        memberName: row.members?.name ?? null,
        expiresAt: new Date(row.expires_at),
        revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
      }
    },
    async revokeSession(id, now) {
      check(await db.from('sessions').update({ revoked_at: now.toISOString() }).eq('id', id).is('revoked_at', null))
    },
    async revokeMemberSessions(memberId, now) {
      check(
        await db
          .from('sessions')
          .update({ revoked_at: now.toISOString() })
          .eq('member_id', memberId)
          .is('revoked_at', null),
      )
    },

    async recentLoginAttempts(limit) {
      const rows = check(
        await db
          .from('login_attempts')
          .select('ok,at')
          .order('at', { ascending: false })
          .limit(limit)
          .returns<{ ok: boolean; at: string }[]>(),
      )
      return (rows ?? []).map((r) => ({ ok: r.ok, at: new Date(r.at) }))
    },
    async recordLoginAttempt(ok, at) {
      check(await db.from('login_attempts').insert({ ok, at: at.toISOString() }))
    },

    async listExpenses(tripId) {
      const rows = check(
        await db
          .from('expenses')
          .select(EXP_COLS)
          .eq('trip_id', tripId)
          .order('date')
          .order('created_at')
          .returns<ExpenseRow[]>(),
      )
      return (rows ?? []).map(toExpense)
    },
    async getExpense(tripId, id) {
      const row = check(
        await db.from('expenses').select(EXP_COLS).eq('trip_id', tripId).eq('id', id).maybeSingle<ExpenseRow>(),
      )
      return row ? toExpense(row) : null
    },
    async updateExpense(tripId, e) {
      const row = check(
        await db
          .from('expenses')
          .update({ ...expensePatch(e), updated_at: new Date().toISOString() })
          .eq('trip_id', tripId)
          .eq('id', e.id)
          .select(EXP_COLS)
          .maybeSingle<ExpenseRow>(),
      )
      return row ? toExpense(row) : null
    },
    async insertExpense(tripId, e) {
      const r = await db
        .from('expenses')
        .insert({ id: e.id, trip_id: tripId, ...expensePatch(e) })
        .select(EXP_COLS)
        .single<ExpenseRow>()
      if (r.error?.code === '23505') return 'conflict'
      const row = check(r)
      if (!row) throw new Error('supabase: insert returned no row')
      return toExpense(row)
    },
    async deleteExpense(tripId, id) {
      const row = check(
        await db.from('expenses').delete().eq('trip_id', tripId).eq('id', id).select(EXP_COLS).maybeSingle<ExpenseRow>(),
      )
      return row ? toExpense(row) : null
    },
  }
}

export function supabaseReceipts(db: SupabaseClient): ReceiptStore {
  const bucket = () => db.storage.from(BUCKET)
  return {
    async upload(path, jpeg) {
      check(await bucket().upload(path, jpeg, { contentType: 'image/jpeg', upsert: false }))
    },
    async signedUrls(paths, expiresIn) {
      const data = check(await bucket().createSignedUrls(paths, expiresIn))
      const out: Record<string, string> = {}
      for (const d of data ?? []) if (d.path && d.signedUrl && !d.error) out[d.path] = d.signedUrl
      return out
    },
    async remove(paths) {
      check(await bucket().remove(paths))
    },
    async download(path) {
      const r = await bucket().download(path)
      if (r.error) {
        // 없는 파일은 null, 그 밖의 오류는 던진다
        if (/not found|does not exist/i.test(r.error.message)) return null
        throw new Error(`supabase storage: ${r.error.message}`)
      }
      return new Uint8Array(await r.data.arrayBuffer())
    },
  }
}

type RealtimeTransport = NonNullable<NonNullable<SupabaseClientOptions<'public'>['realtime']>['transport']>

let cached: Deps | null = null

/** 환경변수에서 의존성을 만든다. 빠진 값이 있으면 이름만 담아 에러 (값은 로그에 남기지 않는다) */
export function supabaseDeps(): Deps {
  if (cached) return cached
  const cfg = readServerConfig(process.env)
  // 새 방식 secret 키(sb_secret_...)와 legacy service_role JWT 둘 다 그대로 넣으면 된다
  const db = createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    // realtime은 쓰지 않지만 Node 22 미만(로컬 Node 20 등)은 WebSocket이 없어 createClient가 실패하므로 ws를 넘긴다
    ...(typeof globalThis.WebSocket === 'undefined' ? { realtime: { transport: ws as unknown as RealtimeTransport } } : {}),
  })
  cached = {
    repo: supabaseRepo(db),
    receipts: supabaseReceipts(db),
    config: { adminPassword: cfg.adminPassword, sessionSecret: cfg.sessionSecret },
    newId: () => crypto.randomUUID(),
    newToken,
    now: () => new Date(),
    fetchRate: () => fetchJpyKrwRate(),
    scanner: cfg.geminiApiKey ? geminiScanner(new GoogleGenAI({ apiKey: cfg.geminiApiKey })) : null,
  }
  return cached
}
