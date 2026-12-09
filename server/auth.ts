import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const ADMIN_COOKIE = 'ts_admin'
export const MEMBER_COOKIE = 'ts_member'

const MIN = 60_000
const DAY = 24 * 60 * MIN
const HOUR = 60 * MIN
export const ADMIN_SESSION_MS = 7 * DAY
export const MEMBER_SESSION_MS = 60 * DAY
export const INVITE_MS = 24 * HOUR
export const LOCK_MS = 15 * MIN
export const MAX_FAILS = 5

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

/**
 * 관리자 로그인 잠금. recent는 최근 시도부터 최대 MAX_FAILS개.
 * 가장 최근 5번이 모두 실패이고 마지막 실패가 15분 안이면 잠김 (성공하면 풀린다).
 */
export function lockState(recent: { ok: boolean; at: Date }[], now: Date): { locked: false } | { locked: true; until: Date } {
  if (recent.length < MAX_FAILS || recent.slice(0, MAX_FAILS).some((a) => a.ok)) return { locked: false }
  const until = new Date(recent[0].at.getTime() + LOCK_MS)
  return until > now ? { locked: true, until } : { locked: false }
}
