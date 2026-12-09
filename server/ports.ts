import type { Expense, Member, Trip } from '../src/lib/types.js'
import type { SessionKind } from './auth.js'
import type { Scanner } from './scan.js'

/** 저장되는 지출 (서명 URL 없음) */
export type StoredExpense = Omit<Expense, 'receiptUrl'>

export interface TripSummary {
  id: string
  name: string
  memberCount: number
}

/** 초대 링크 상태. none: 링크가 없음 (관리자 본인 멤버) */
export type InviteState = 'pending' | 'used' | 'expired' | 'none'

export interface MemberStatus extends Member {
  isAdmin: boolean
  inviteState: InviteState
  /** 아직 안 쓴, 만료 전 초대가 있으면 그 만료 시각 */
  inviteExpiresAt: string | null
  /** 살아 있는 세션 수 (입장했는지) */
  activeSessions: number
}

export interface SessionRecord {
  id: string
  kind: SessionKind
  memberId: string | null
  tripId: string | null
  memberName: string | null
  expiresAt: Date
  revokedAt: Date | null
}

/**
 * DB 접근. 지출·멤버 메서드는 tripId를 받아 그 방 안에서만 동작해야 한다.
 */
export interface Repo {
  /** 여행방이 이미 있으면(전체 1개 제한) 'exists' */
  insertTrip(trip: Omit<Trip, 'members' | 'adminMemberId'>): Promise<void | 'exists'>
  listTrips(): Promise<TripSummary[]>
  /** 멤버는 position 순서 */
  getTrip(tripId: string): Promise<Trip | null>
  /** 이 방에서 가장 최근에 저장된 엔화 지출의 환율 */
  lastRate(tripId: string): Promise<number | null>

  /** 이름이 겹치면 'duplicate'. position은 마지막 + 1. isAdmin이면 관리자 본인 멤버 */
  insertMember(tripId: string, member: Member, isAdmin?: boolean): Promise<Member | 'duplicate'>
  deleteMember(tripId: string, memberId: string): Promise<boolean>
  memberStatuses(tripId: string, now: Date): Promise<MemberStatus[]>

  /** 그 멤버의 기존 초대를 모두 지우고 새 초대를 넣는다 */
  replaceInvite(memberId: string, tokenHash: string, expiresAt: Date): Promise<void>
  /** 안 쓴·만료 전 초대면 사용 처리하고 멤버를 돌려준다 (한 번의 조건부 UPDATE로 원자적으로) */
  consumeInvite(tokenHash: string, now: Date): Promise<{ memberId: string; tripId: string } | null>

  insertSession(s: { id: string; kind: SessionKind; memberId: string | null; expiresAt: Date }): Promise<void>
  getSession(id: string): Promise<SessionRecord | null>
  revokeSession(id: string, now: Date): Promise<void>
  revokeMemberSessions(memberId: string, now: Date): Promise<void>

  /** 최근 시도부터 limit개 */
  recentLoginAttempts(limit: number): Promise<{ ok: boolean; at: Date }[]>
  recordLoginAttempt(ok: boolean, at: Date): Promise<void>

  listExpenses(tripId: string): Promise<StoredExpense[]>
  getExpense(tripId: string, expenseId: string): Promise<StoredExpense | null>
  /** 이 방의 지출이 있으면 고치고 반환, 없으면 null */
  updateExpense(tripId: string, e: StoredExpense): Promise<StoredExpense | null>
  /** 새로 만든다. 같은 id가 (다른 방에라도) 이미 있으면 'conflict' */
  insertExpense(tripId: string, e: StoredExpense): Promise<StoredExpense | 'conflict'>
  /** 지운 지출을 반환, 이 방에 없으면 null */
  deleteExpense(tripId: string, expenseId: string): Promise<StoredExpense | null>
}

export interface ReceiptStore {
  upload(path: string, jpeg: Uint8Array): Promise<void>
  /** path → 서명 URL */
  signedUrls(paths: string[], expiresInSec: number): Promise<Record<string, string>>
  remove(paths: string[]): Promise<void>
  /** 없으면 null */
  download(path: string): Promise<Uint8Array | null>
}

export interface Config {
  adminPassword: string
  sessionSecret: string
}

export interface Deps {
  repo: Repo
  receipts: ReceiptStore
  config: Config
  newId: () => string
  newToken: () => string
  now: () => Date
  /** 영수증 인식. GEMINI_API_KEY가 없으면 null */
  scanner: Scanner | null
  /** 환율 API (실패하면 null) */
  fetchRate: () => Promise<{ krwPerJpyE4: number; date: string } | null>
}
