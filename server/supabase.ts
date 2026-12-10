import { createClient, type SupabaseClient, type SupabaseClientOptions } from '@supabase/supabase-js'
import ws from 'ws'
import { waitUntil } from '@vercel/functions'
import type { ReceiptScan } from '../src/lib/receipt.js'
import type { Member, Payment, ScanStatus, SettlementArchive, Trip } from '../src/lib/types.js'
import { LOCK_MS, MAX_FAILS, MAX_GLOBAL_FAILS, inviteStatus, newToken } from './auth.js'
import { readServerConfig } from './config.js'
import type {
  Deps,
  MemberStatus,
  ReceiptStore,
  Repo,
  ScanError,
  ScanWrite,
  SessionRecord,
  StoredExpense,
  TripSummary,
} from './ports.js'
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
  amount: number | null
  currency: StoredExpense['currency']
  krw_per_jpy_e4: number | null
  participant_ids: string[]
  split: StoredExpense['split']
  receipt_path: string | null
  amount_manual: boolean
  rate_manual: boolean
  scan_status: ScanStatus
  scan_error: ScanError | null
  scan_result: ReceiptScan | null
  scan_lock: string | null
  updated_at: string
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
  amountManual: r.amount_manual,
  ...(r.rate_manual ? { rateManual: true } : {}),
  scanStatus: r.scan_status,
  ...(r.scan_error ? { scanError: r.scan_error } : {}),
  ...(r.scan_result ? { scanResult: r.scan_result } : {}),
  createdAt: r.created_at,
})

/** 지출 저장 시 분석 컬럼 (scan이 없으면 건드리지 않는다) */
const scanColumns = (scan: ScanWrite | undefined) =>
  !scan
    ? {}
    : scan.kind === 'resolve'
      ? { scan_status: 'done', scan_error: null }
      : {
          scan_status: scan.status,
          scan_error: scan.error,
          scan_result: null,
          scan_attempts: 0,
          scan_next_at: scan.nextAt?.toISOString() ?? null,
          scan_lock: null,
          scan_locked_until: null,
        }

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
  amount_manual: e.amountManual,
  rate_manual: e.currency === 'JPY' && !!e.rateManual,
})

const EXP_COLS =
  'id,trip_id,payer_id,store,date,amount,currency,krw_per_jpy_e4,participant_ids,split,receipt_path,' +
  'amount_manual,rate_manual,scan_status,scan_error,scan_result,scan_lock,updated_at,created_at'

type PgError = { message: string; code?: string } | null
/** 사진 경로 unique index(migrations/006) 위반 */
const receiptPathTaken = (e: PgError) => e?.code === '23505' && e.message.includes('expenses_receipt_path_key')
function check<T>(r: { data: T; error: PgError }): T {
  if (r.error) throw new Error(`supabase: ${r.error.code ?? ''} ${r.error.message}`)
  return r.data
}

export function supabaseRepo(db: SupabaseClient): Repo {
  return {
    async insertTrip(trip) {
      check(await db.from('trips').insert({ id: trip.id, name: trip.name }))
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
    async getFxRate(day) {
      const row = check(
        await db
          .from('fx_rates')
          .select('krw_per_jpy_e4,rate_date')
          .eq('day', day)
          .maybeSingle<{ krw_per_jpy_e4: number; rate_date: string }>(),
      )
      return row ? { krwPerJpyE4: row.krw_per_jpy_e4, rateDate: row.rate_date } : null
    },
    async putFxRate(day, krwPerJpyE4, rateDate) {
      check(await db.from('fx_rates').upsert({ day, krw_per_jpy_e4: krwPerJpyE4, rate_date: rateDate }))
    },

    async listPayments(tripId) {
      type Row = {
        id: string
        from_member: string
        to_member: string
        amount_krw: number
        status: Payment['status']
        created_at: string
        received_at: string | null
      }
      const rows = check(
        await db
          .from('settlement_payments')
          .select('id,from_member,to_member,amount_krw,status,created_at,received_at')
          .eq('trip_id', tripId)
          .order('created_at')
          .returns<Row[]>(),
      )
      return (rows ?? []).map((r) => ({
        id: r.id,
        fromId: r.from_member,
        toId: r.to_member,
        amountKrw: r.amount_krw,
        status: r.status,
        createdAt: r.created_at,
        receivedAt: r.received_at,
      }))
    },
    async insertPayment(tripId, p, expected) {
      // 비교 + 넣기를 DB 함수 하나에서 (advisory lock): migrations/007_rates_payments.sql
      const ok = check(
        await db.rpc('insert_settlement_payment', {
          p_id: p.id,
          p_trip: tripId,
          p_from: p.fromId,
          p_to: p.toId,
          p_amount: p.amountKrw,
          p_expected: expected,
        }),
      ) as boolean | null
      return ok === true
    },
    async setPaymentStatus(tripId, id, from, to, now) {
      const rows = check(
        await db
          .from('settlement_payments')
          .update({ status: to, received_at: to === 'received' ? now.toISOString() : null })
          .eq('trip_id', tripId)
          .eq('id', id)
          .eq('status', from)
          .select('id'),
      )
      return (rows ?? []).length > 0
    },
    async deletePayment(tripId, id, status) {
      const rows = check(
        await db.from('settlement_payments').delete().eq('trip_id', tripId).eq('id', id).eq('status', status).select('id'),
      )
      return (rows ?? []).length > 0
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
      const r = await db.from('members').delete().eq('trip_id', tripId).eq('id', memberId).select('id')
      // 그 사이 이 멤버가 결제한 지출이 저장됐으면 FK(on delete restrict)가 막는다
      if (r.error?.code === '23503') return 'in_use'
      return (check(r) ?? []).length > 0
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

    async beginLogin(ip, now) {
      // 판정 + 기록을 DB 함수 하나에서 advisory lock으로: migrations/006_security.sql
      const rows = check(
        await db.rpc('admin_login_begin', {
          p_ip: ip,
          p_now: now.toISOString(),
          p_window_seconds: LOCK_MS / 1000,
          p_max_per_ip: MAX_FAILS,
          p_max_global: MAX_GLOBAL_FAILS,
        }),
      ) as { attempt_id: number | null; locked_until: string | null }[] | null
      const row = rows?.[0]
      if (!row) throw new Error('supabase: admin_login_begin returned no row')
      return row.locked_until ? { lockedUntil: new Date(row.locked_until) } : { attemptId: String(row.attempt_id) }
    },
    async markLoginOk(attemptId) {
      check(await db.from('login_attempts').update({ ok: true }).eq('id', Number(attemptId)))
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
    async updateExpense(tripId, e, scan) {
      const r = await db
        .from('expenses')
        .update({ ...expensePatch(e), ...scanColumns(scan), updated_at: new Date().toISOString() })
        .eq('trip_id', tripId)
        .eq('id', e.id)
        .select(EXP_COLS)
        .maybeSingle<ExpenseRow>()
      if (receiptPathTaken(r.error)) return 'path_taken'
      const row = check(r)
      return row ? toExpense(row) : null
    },
    async insertExpense(tripId, e, scan) {
      const r = await db
        .from('expenses')
        .insert({ id: e.id, trip_id: tripId, ...expensePatch(e), ...scanColumns(scan) })
        .select(EXP_COLS)
        .single<ExpenseRow>()
      if (receiptPathTaken(r.error)) return 'path_taken'
      if (r.error?.code === '23505') return 'conflict'
      const row = check(r)
      if (!row) throw new Error('supabase: insert returned no row')
      return toExpense(row)
    },
    async claimScans({ now, leaseMs, limit, maxAttempts, dailyCap, tripId, expenseId }) {
      // 잠금은 DB 함수에서 한 번에 (for update skip locked): migrations/004, 하루 상한은 006
      type Claimed = { id: string; trip_id: string; receipt_path: string; scan_attempts: number; scan_lock: string }
      const rows = check(
        await db.rpc('claim_receipt_scans', {
          p_now: now.toISOString(),
          p_lease_seconds: Math.ceil(leaseMs / 1000),
          p_limit: limit,
          p_max_attempts: maxAttempts,
          p_daily_cap: dailyCap,
          p_trip: tripId ?? null,
          p_expense: expenseId ?? null,
        }),
      ) as Claimed[] | null
      return (rows ?? []).map((r) => ({
        expenseId: r.id,
        tripId: r.trip_id,
        receiptPath: r.receipt_path,
        attempts: r.scan_attempts,
        lock: r.scan_lock,
      }))
    },
    async getScanRow(id) {
      const row = check(await db.from('expenses').select(EXP_COLS).eq('id', id).maybeSingle<ExpenseRow>())
      return row ? { expense: toExpense(row), version: row.updated_at, lock: row.scan_lock } : null
    },
    async finishScan(id, lock, version, f, now) {
      const rows = check(
        await db
          .from('expenses')
          .update({
            scan_status: f.status,
            scan_error: f.error,
            scan_next_at: f.nextAt?.toISOString() ?? null,
            scan_lock: null,
            scan_locked_until: null,
            ...(f.result ? { scan_result: f.result } : {}),
            ...(f.store !== undefined ? { store: f.store } : {}),
            ...(f.date !== undefined ? { date: f.date } : {}),
            ...(f.amount !== undefined ? { amount: f.amount } : {}),
            ...(f.currency !== undefined ? { currency: f.currency } : {}),
            ...(f.krwPerJpyE4 !== undefined ? { krw_per_jpy_e4: f.krwPerJpyE4 } : {}),
            updated_at: now.toISOString(),
          })
          // 잠금이 그대로이고, 그사이 사람이 고치지 않았을 때만 (아니면 다시 읽어 반영)
          .eq('id', id)
          .eq('scan_lock', lock)
          .eq('updated_at', version)
          .select('id'),
      )
      return (rows ?? []).length === 1
    },
    async requeueScan(tripId, id, now) {
      const rows = check(
        await db
          .from('expenses')
          .update({
            scan_status: 'pending',
            scan_attempts: 0,
            scan_next_at: now.toISOString(),
            scan_error: null,
            updated_at: now.toISOString(),
          })
          .eq('trip_id', tripId)
          .eq('id', id)
          .eq('scan_status', 'needs_review')
          .not('receipt_path', 'is', null)
          .select('id'),
      )
      return (rows ?? []).length === 1
    },
    async deleteExpense(tripId, id) {
      const row = check(
        await db.from('expenses').delete().eq('trip_id', tripId).eq('id', id).select(EXP_COLS).maybeSingle<ExpenseRow>(),
      )
      return row ? toExpense(row) : null
    },
    async resetTrip(tripId) {
      // 송금 기록·지출 삭제를 DB 함수 하나에서 (송금 기록과 같은 advisory lock): migrations/008_settlement_close.sql
      const rows = check(await db.rpc('reset_trip_expenses', { p_trip: tripId })) as string[] | null
      return rows ?? []
    },
    async deleteTrip(tripId) {
      // 송금 기록 → 지출 → 방 순서로 한 트랜잭션에서: migrations/010_delete_trip.sql
      return check(await db.rpc('delete_trip', { p_trip: tripId })) as string[] | null
    },
    async insertArchive(tripId, a) {
      check(await db.from('settlement_archives').insert({ id: a.id, trip_id: tripId, closed_at: a.closedAt, snapshot: a }))
    },
    async listArchives(tripId) {
      const rows = check(
        await db
          .from('settlement_archives')
          .select('snapshot')
          .eq('trip_id', tripId)
          .order('closed_at', { ascending: false })
          .returns<{ snapshot: SettlementArchive }[]>(),
      )
      return (rows ?? []).map((r) => r.snapshot)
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
    async list(folder) {
      const out: { path: string; createdAt: Date }[] = []
      for (let offset = 0; ; offset += 1000) {
        const rows = check(await bucket().list(folder, { limit: 1000, offset, sortBy: { column: 'created_at', order: 'asc' } }))
        for (const f of rows ?? []) if (f.id && f.created_at) out.push({ path: `${folder}/${f.name}`, createdAt: new Date(f.created_at) })
        if (!rows || rows.length < 1000) return out
      }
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
    config: { adminPassword: cfg.adminPassword, sessionSecret: cfg.sessionSecret, cronSecret: cfg.cronSecret },
    newId: () => crypto.randomUUID(),
    newToken,
    now: () => new Date(),
    fetchRate: (date) => fetchJpyKrwRate(fetch, date),
    scanner: cfg.geminiApiKey ? geminiScanner(new GoogleGenAI({ apiKey: cfg.geminiApiKey })) : null,
    // Vercel에서는 응답 뒤에도 함수가 maxDuration까지 기다린다. 그 밖(로컬)에서는 아무 일도 안 하고 promise는 그대로 돈다
    background: (p) => waitUntil(p.catch((err) => console.error('background task failed', err))),
  }
  return cached
}
