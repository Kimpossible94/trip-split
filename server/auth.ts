import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const ADMIN_COOKIE = 'ts_admin'
export const MEMBER_COOKIE = 'ts_member'

const MIN = 60_000
const DAY = 24 * 60 * MIN
const HOUR = 60 * MIN
// 여행(12/18~) 중에 관리자 로그인이 풀리지 않게 넉넉히
export const ADMIN_SESSION_MS = 30 * DAY
export const MEMBER_SESSION_MS = 60 * DAY
export const INVITE_MS = 24 * HOUR
/** 로그인 실패를 세는 창. IP별 5회, 전체 50회 */
export const LOCK_MS = 15 * MIN
export const MAX_FAILS = 5
export const MAX_GLOBAL_FAILS = 50

export type SessionKind = 'admin' | 'member'

const hmac = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('base64url')

export function sha256hex(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** 내부(cron) 엔드포인트의 공유 비밀 확인. 길이를 숨기려고 해시끼리 비교한다 */
export function cronSecretMatches(given: string | null, expected: string): boolean {
  return given !== null && safeEqual(sha256hex(given), sha256hex(expected))
}

/** 쿠키 값: <sessionId>.<HMAC(kind:sessionId)> */
export function signSession(secret: string, kind: SessionKind, id: string): string {
  return `${id}.${hmac(secret, `${kind}:${id}`)}`
}

export function verifySession(secret: string, kind: SessionKind, value: string | undefined): string | null {
  if (!value) return null
  const i = value.lastIndexOf('.')
  if (i <= 0) return null
  const id = value.slice(0, i)
  return safeEqual(value.slice(i + 1), hmac(secret, `${kind}:${id}`)) ? id : null
}

/** 길이가 달라도 시간이 새지 않도록 해시끼리 상수 시간 비교 */
export function passwordMatches(input: string, expected: string): boolean {
  const a = createHash('sha256').update(input).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

/** 초대 토큰 원문 (256bit). DB에는 sha256hex만 저장 */
export function newToken(): string {
  return randomBytes(32).toString('base64url')
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    const k = part.slice(0, i).trim()
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}

/** maxAgeMs = 0 이면 지운다 */
/** 초대 링크 상태 (관리 화면 표시용). 대기 중일 때만 만료 시각을 준다 */
export function inviteStatus(
  invite: { expiresAt: Date; usedAt: Date | null } | null | undefined,
  now: Date,
): { inviteState: 'pending' | 'used' | 'expired' | 'none'; inviteExpiresAt: string | null } {
  if (!invite) return { inviteState: 'none', inviteExpiresAt: null }
  if (invite.usedAt) return { inviteState: 'used', inviteExpiresAt: null }
  if (invite.expiresAt <= now) return { inviteState: 'expired', inviteExpiresAt: null }
  return { inviteState: 'pending', inviteExpiresAt: invite.expiresAt.toISOString() }
}

export function setCookie(name: string, value: string, maxAgeMs: number): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}`
}

export interface LoginAttempt {
  ip: string
  ok: boolean
  at: Date
}

/**
 * 관리자 로그인 잠금 (DB 함수 admin_login_begin과 같은 규칙).
 * 마지막 성공 뒤, 최근 15분 안의 실패가 IP별 5회 또는 전체 50회 이상이면 잠김.
 * 풀리는 시각은 한도째 최근 실패가 15분 창 밖으로 나갈 때. 잠겨 있지 않으면 null
 */
export function loginLockedUntil(attempts: LoginAttempt[], ip: string, now: Date): Date | null {
  const until = (list: LoginAttempt[], max: number): number => {
    const lastOk = Math.max(-Infinity, ...list.filter((a) => a.ok).map((a) => a.at.getTime()))
    const fails = list
      .filter((a) => !a.ok && a.at.getTime() > now.getTime() - LOCK_MS && a.at.getTime() > lastOk)
      .map((a) => a.at.getTime())
      .sort((a, b) => b - a)
    return fails.length >= max ? fails[max - 1] + LOCK_MS : -Infinity
  }
  const t = Math.max(until(attempts.filter((a) => a.ip === ip), MAX_FAILS), until(attempts, MAX_GLOBAL_FAILS))
  return t > now.getTime() ? new Date(t) : null
}

/**
 * 요청한 사람의 IP. Vercel은 x-forwarded-for를 실제 클라이언트 IP로 덮어써 위조를 막고, x-real-ip도 같은 값이다
 * (https://vercel.com/docs/headers/request-headers). 없으면(로컬 등) 'unknown' 하나로 묶인다
 */
export function clientIp(headers: Headers): string {
  const first = (v: string | null) => v?.split(',')[0]?.trim() || null
  const ip =
    first(headers.get('x-real-ip')) ?? first(headers.get('x-vercel-forwarded-for')) ?? first(headers.get('x-forwarded-for'))
  return (ip ?? 'unknown').slice(0, 64)
}
