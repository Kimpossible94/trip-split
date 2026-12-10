import type { ReceiptScan, ScanFailReason } from '../src/lib/receipt.js'
import type { Expense, Member, Payment, ScanStatus, SettlementArchive, Trip } from '../src/lib/types.js'
import type { SessionKind } from './auth.js'
import type { Scanner } from './scan.js'

/** 저장되는 지출 (서명 URL 없음). amountManual은 응답에 넣지 않는다 */
export type StoredExpense = Omit<Expense, 'receiptUrl'> & {
  /** 사람이 넣은 금액이면 true → 분석 결과로 금액·통화·날짜를 덮어쓰지 않는다 */
  amountManual: boolean
}

/**
 * 지출 저장 시 분석 상태를 바꿀 때만 준다 (없으면 분석 컬럼은 건드리지 않는다: 분석과 동시에 저장해도 서로 덮어쓰지 않게).
 * reset: 새 사진 → 시도 횟수·결과 초기화
 */
export type ScanWrite =
  | { kind: 'reset'; status: 'pending' | 'none' | 'needs_review'; nextAt: Date | null; error: ScanFailReason | null }
  | { kind: 'resolve' } // 확인 필요 → 사람이 금액을 넣어 완료

export type ScanError = ScanFailReason | 'need_rate'

/** 분석할 차례가 된 지출 (claim으로 잠근 것) */
export interface ScanJob {
  expenseId: string
  tripId: string
  receiptPath: string
  /** 이번 시도를 포함한 시도 횟수 */
  attempts: number
  /** 이 잠금의 토큰. 결과를 쓸 때 같아야 한다 */
  lock: string
}

/** 분석 결과를 쓸 때 기준이 되는 현재 값 + 버전 (그사이 사람이 고쳤으면 버전이 달라진다) */
export interface ScanRow {
  expense: StoredExpense
  version: string
  lock: string | null
}

export interface ScanFinish {
  status: Extract<ScanStatus, 'done' | 'pending' | 'needs_review'>
  error: ScanError | null
  nextAt: Date | null
  result?: ReceiptScan
  /** 채울 값 (done일 때) */
  store?: string
  date?: string
  amount?: number | null
  currency?: Expense['currency']
  krwPerJpyE4?: number
}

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
  insertTrip(trip: Omit<Trip, 'members' | 'adminMemberId'>): Promise<void>
  listTrips(): Promise<TripSummary[]>
  /** 멤버는 position 순서 */
  getTrip(tripId: string): Promise<Trip | null>
  /** 이 방에서 가장 최근에 저장된 엔화 지출의 환율 */
  lastRate(tripId: string): Promise<number | null>
  /** 날짜별 환율 캐시 (지난 날짜만) */
  getFxRate(day: string): Promise<{ krwPerJpyE4: number; rateDate: string } | null>
  putFxRate(day: string, krwPerJpyE4: number, rateDate: string): Promise<void>

  /** 송금 기록 (오래된 순) */
  listPayments(tripId: string): Promise<Payment[]>
  /**
   * '보냈어요' 기록. 지금 송금 기록이 expectedIdsHash(paymentIdsHash)와 같을 때만 넣는다 (계산 뒤 바뀌었으면 false).
   * DB 함수 insert_settlement_payment가 advisory lock으로 직렬화한다
   */
  insertPayment(tripId: string, p: Pick<Payment, 'id' | 'fromId' | 'toId' | 'amountKrw'>, expectedIdsHash: string): Promise<boolean>
  /** 상태가 from일 때만 to로 바꾼다. 바꿨으면 true */
  setPaymentStatus(tripId: string, id: string, from: Payment['status'], to: Payment['status'], now: Date): Promise<boolean>
  /** 상태가 status일 때만 지운다. 지웠으면 true */
  deletePayment(tripId: string, id: string, status: Payment['status']): Promise<boolean>

  /** 이름이 겹치면 'duplicate'. position은 마지막 + 1. isAdmin이면 관리자 본인 멤버 */
  insertMember(tripId: string, member: Member, isAdmin?: boolean): Promise<Member | 'duplicate'>
  /** 지웠으면 true, 없으면 false, 결제자로 남은 지출·송금 기록이 있으면(FK) 'in_use' */
  deleteMember(tripId: string, memberId: string): Promise<boolean | 'in_use'>
  memberStatuses(tripId: string, now: Date): Promise<MemberStatus[]>

  /** 그 멤버의 기존 초대를 모두 지우고 새 초대를 넣는다 */
  replaceInvite(memberId: string, tokenHash: string, expiresAt: Date): Promise<void>
  /** 안 쓴·만료 전 초대면 사용 처리하고 멤버를 돌려준다 (한 번의 조건부 UPDATE로 원자적으로) */
  consumeInvite(tokenHash: string, now: Date): Promise<{ memberId: string; tripId: string } | null>

  insertSession(s: { id: string; kind: SessionKind; memberId: string | null; expiresAt: Date }): Promise<void>
  getSession(id: string): Promise<SessionRecord | null>
  revokeSession(id: string, now: Date): Promise<void>
  revokeMemberSessions(memberId: string, now: Date): Promise<void>

  /**
   * 관리자 로그인 시작: 잠금 판정과 시도 기록을 한 번에 원자적으로 한다 (DB 함수 admin_login_begin).
   * 잠겨 있으면 lockedUntil, 아니면 '실패'로 미리 기록한 시도의 id. 비밀번호가 맞으면 markLoginOk로 바꾼다
   */
  beginLogin(ip: string, now: Date): Promise<{ attemptId: string } | { lockedUntil: Date }>
  markLoginOk(attemptId: string): Promise<void>

  listExpenses(tripId: string): Promise<StoredExpense[]>
  getExpense(tripId: string, expenseId: string): Promise<StoredExpense | null>
  /** 이 방의 지출이 있으면 고치고 반환, 없으면 null. 사진 경로가 다른 지출에 이미 붙어 있으면 'path_taken' */
  updateExpense(tripId: string, e: StoredExpense, scan?: ScanWrite): Promise<StoredExpense | null | 'path_taken'>
  /** 새로 만든다. 같은 id가 (다른 방에라도) 이미 있으면 'conflict', 사진 경로가 이미 쓰이면 'path_taken' */
  insertExpense(tripId: string, e: StoredExpense, scan?: ScanWrite): Promise<StoredExpense | 'conflict' | 'path_taken'>

  /**
   * 분석할 지출을 잠그고 가져온다 (동시에 불러도 같은 지출을 두 번 주지 않는다).
   * 대상: 대기 중이고 차례가 된 것, 또는 분석 중인데 잠금이 만료된 것(중간에 죽은 경우). 시도 횟수 +1.
   * 잠금이 만료됐는데 이미 maxAttempts번 시도했으면 확인 필요로 넘긴다.
   */
  claimScans(opts: {
    now: Date
    leaseMs: number
    limit: number
    maxAttempts: number
    /** 방마다 하루(일본 날짜) 분석 시도 상한. 닿으면 그 방 것은 가져가지 않는다 */
    dailyCap: number
    tripId?: string
    expenseId?: string
  }): Promise<ScanJob[]>
  getScanRow(expenseId: string): Promise<ScanRow | null>
  /** 잠금 토큰과 버전이 그대로일 때만 쓴다. 썼으면 true */
  finishScan(expenseId: string, lock: string, version: string, f: ScanFinish, now: Date): Promise<boolean>
  /** 확인 필요 → 대기로 (수동 다시 인식). 바꿨으면 true */
  requeueScan(tripId: string, expenseId: string, now: Date): Promise<boolean>
  /** 지운 지출을 반환, 이 방에 없으면 null */
  deleteExpense(tripId: string, expenseId: string): Promise<StoredExpense | null>

  /** 정산 초기화: 이 방의 송금 기록과 지출을 모두 지우고(한 트랜잭션), 지운 지출의 사진 경로를 돌려준다. 방·멤버는 그대로 */
  resetTrip(tripId: string): Promise<string[]>
  /**
   * 여행방 삭제: 송금 기록·지출·멤버·초대·세션·마무리한 정산까지 한 트랜잭션에서 (DB 함수 delete_trip).
   * 지운 지출의 사진 경로를 돌려준다. 방이 없으면 null
   */
  deleteTrip(tripId: string): Promise<string[] | null>
  /** 마무리한 정산 저장 */
  insertArchive(tripId: string, a: SettlementArchive): Promise<void>
  /** 마무리한 정산 (최근 것부터) */
  listArchives(tripId: string): Promise<SettlementArchive[]>
}

export interface ReceiptStore {
  upload(path: string, jpeg: Uint8Array): Promise<void>
  /** path → 서명 URL */
  signedUrls(paths: string[], expiresInSec: number): Promise<Record<string, string>>
  remove(paths: string[]): Promise<void>
  /** 없으면 null */
  download(path: string): Promise<Uint8Array | null>
  /** 폴더(<tripId>) 안의 사진과 올린 시각 */
  list(folder: string): Promise<{ path: string; createdAt: Date }[]>
}

export interface Config {
  adminPassword: string
  sessionSecret: string
  /** pg_cron이 부르는 내부 분석 엔드포인트의 공유 비밀. 없으면 그 엔드포인트는 꺼진다 */
  cronSecret: string | null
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
  /** 응답을 보낸 뒤에도 끝까지 실행 (Vercel waitUntil). 테스트에서는 모아 두고 기다린다 */
  background: (p: Promise<unknown>) => void
  /** 환율 API (실패하면 null) */
  /** date를 주면 그 날짜의 환율, 없으면 최신 */
  fetchRate: (date?: string) => Promise<{ krwPerJpyE4: number; date: string } | null>
}
