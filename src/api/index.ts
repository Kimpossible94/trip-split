/**
 * 화면이 쓰는 데이터 계층. 모든 읽기·쓰기는 /api를 거친다 (브라우저 → Supabase 직접 접근 없음).
 * 인증은 httpOnly 쿠키라 JS에서 토큰을 다루지 않는다.
 */
import type { Expense, Member, Payment, SettlementArchive, Trip } from '../lib/types'

export class ApiError extends Error {
  readonly status: number
  readonly body: Record<string, unknown> | null
  constructor(status: number, message: string, body: Record<string, unknown> | null = null) {
    super(message)
    this.status = status
    this.body = body
  }
}

async function request<T>(method: string, path: string, body?: unknown, contentType = 'application/json'): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'content-type': contentType },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, '인터넷 연결을 확인해 주세요')
  }
  if (res.status === 204) return undefined as T
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `요청에 실패했어요 (${res.status})`, data)
  return data as T
}

export interface Session {
  admin: boolean
  /** 초대 링크로 들어간 방마다 하나 */
  members: { tripId: string; memberId: string; name: string }[]
}

export interface TripSummary {
  id: string
  name: string
  memberCount: number
}

export interface MemberStatus extends Member {
  isAdmin: boolean
  /** none: 링크 없음 (관리자 본인) */
  inviteState: 'pending' | 'used' | 'expired' | 'none'
  /** 대기 중일 때만 */
  inviteExpiresAt: string | null
  activeSessions: number
}

export interface Invite {
  token: string
  expiresAt: string
}

export interface RateInfo {
  krwPerJpyE4: number | null
  source: 'api' | 'cache' | 'last' | null
  date: string | null
}

const t = (tripId: string) => `/trips/${encodeURIComponent(tripId)}`
const id = encodeURIComponent

export const api = {
  session: () => request<Session>('GET', '/session'),
  adminLogin: (password: string) => request<{ admin: true }>('POST', '/admin/login', { password }),
  logout: () => request<void>('POST', '/logout'),
  redeemInvite: (token: string) => request<{ tripId: string; memberId: string }>('POST', '/invites/redeem', { token }),

  /** 관리자는 모든 방, 친구는 초대받은 방 */
  listTrips: () => request<TripSummary[]>('GET', '/trips'),

  // 관리자
  createTrip: (name: string, adminName?: string) =>
    request<Trip>('POST', '/trips', adminName ? { name, adminName } : { name }),
  memberStatuses: (tripId: string) => request<MemberStatus[]>('GET', `${t(tripId)}/members`),
  addMember: (tripId: string, name: string) =>
    request<{ member: Member } & Invite>('POST', `${t(tripId)}/members`, { name }),
  reissueInvite: (tripId: string, memberId: string) =>
    request<Invite>('POST', `${t(tripId)}/members/${id(memberId)}/invite`),
  deleteMember: (tripId: string, memberId: string) => request<void>('DELETE', `${t(tripId)}/members/${id(memberId)}`),

  // 여행방 (관리자 또는 멤버)
  getTrip: (tripId: string) => request<Trip>('GET', t(tripId)),
  /** 그 날짜의 환율 (지난 날짜는 서버 캐시) */
  getRate: (tripId: string, date: string) => request<RateInfo>('GET', `${t(tripId)}/rate?date=${encodeURIComponent(date)}`),
  listExpenses: (tripId: string) => request<Expense[]>('GET', `${t(tripId)}/expenses`),

  saveExpense(tripId: string, expense: Expense): Promise<Expense> {
    // 화면이 정하는 값만 보낸다 (서명 URL, 분석 상태·결과는 서버가 관리)
    const e = expense
    const body = {
      id: e.id,
      payerId: e.payerId,
      store: e.store,
      date: e.date,
      amount: e.amount,
      currency: e.currency,
      krwPerJpyE4: e.krwPerJpyE4,
      rateManual: !!e.rateManual,
      participantIds: e.participantIds,
      split: e.split,
      receiptPath: e.receiptPath,
    }
    return request<Expense>('PUT', `${t(tripId)}/expenses/${id(expense.id)}`, body)
  },

  deleteExpense: (tripId: string, expenseId: string) => request<void>('DELETE', `${t(tripId)}/expenses/${id(expenseId)}`),

  /** JPEG(이미 줄인 것)를 올리고 저장 경로와 서명 URL을 받는다 */
  uploadReceipt: (tripId: string, jpeg: Blob) =>
    request<{ path: string; url: string }>('POST', `${t(tripId)}/receipts`, jpeg, 'image/jpeg'),

  /** 앱을 열 때 이 방의 밀린 영수증 분석을 깨운다 (기다리지 않는다) */
  kickScans: (tripId: string) => request<{ claimed: number }>('POST', `${t(tripId)}/scans/kick`),

  listPayments: (tripId: string) => request<Payment[]>('GET', `${t(tripId)}/payments`),
  /** '보냈어요': 화면에 보인 남은 송금 그대로. 그사이 정산이 바뀌었으면 409 */
  sendPayment: (tripId: string, p: { fromId: string; toId: string; amountKrw: number }) =>
    request<Payment>('POST', `${t(tripId)}/payments`, p),
  receivePayment: (tripId: string, id: string) => request<void>('POST', `${t(tripId)}/payments/${id}/receive`),
  unreceivePayment: (tripId: string, id: string) => request<void>('POST', `${t(tripId)}/payments/${id}/unreceive`),
  cancelPayment: (tripId: string, id: string) => request<void>('DELETE', `${t(tripId)}/payments/${id}`),

  /** 관리자: 여행방 삭제 (지출·송금 기록·마무리한 정산·사진까지. 관리자 비밀번호 필요) */
  deleteTrip: (tripId: string, password: string) => request<void>('DELETE', t(tripId), { password }),
  /** 마무리한 정산 (최근 것부터) */
  listArchives: (tripId: string) => request<SettlementArchive[]>('GET', `${t(tripId)}/archives`),
  /** 관리자: 지금 정산을 저장 (관리자 비밀번호 필요) */
  closeSettlement: (tripId: string, password: string) =>
    request<SettlementArchive>('POST', `${t(tripId)}/close`, { password }),
  /** 관리자: 지출·송금 기록·사진을 모두 지운다 (관리자 비밀번호 필요) */
  resetSettlement: (tripId: string, password: string) => request<{ ok: true }>('POST', `${t(tripId)}/reset`, { password }),

  /** 확인 필요인 지출을 같은 사진으로 다시 분석 */
  rescanExpense: (tripId: string, expenseId: string) =>
    request<void>('POST', `${t(tripId)}/expenses/${id(expenseId)}/rescan`),
}

export const inviteUrl = (token: string) => `${location.origin}/join#${token}`

/** 붙여넣은 초대 링크(또는 토큰만)에서 토큰을 꺼낸다 */
export function tokenFromInput(input: string): string | null {
  const s = input.trim()
  const m = /#([A-Za-z0-9_-]{43})\s*$/.exec(s) ?? /^([A-Za-z0-9_-]{43})$/.exec(s)
  return m ? m[1] : null
}
