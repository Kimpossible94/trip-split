import { expenseShares } from '../src/lib/split.js'
import { isCounted, type Expense, type SettlementArchive, type Trip } from '../src/lib/types.js'
import {
  ADMIN_COOKIE,
  ADMIN_SESSION_MS,
  INVITE_MS,
  MEMBER_COOKIE,
  MEMBER_SESSION_MS,
  clientIp,
  parseCookies,
  cronSecretMatches,
  passwordMatches,
  setCookie,
  sha256hex,
  signSession,
  verifySession,
  type SessionKind,
} from './auth.js'
import type { Deps, ScanWrite, SessionRecord, StoredExpense } from './ports.js'
import { rateForDate } from './rate.js'
import { paymentIdsHash } from './payments.js'
import { settlementState } from '../src/lib/settle.js'
import { detectInApp } from '../src/lib/inapp.js'
import { cleanupOrphanReceipts, isCleanupMinute } from './cleanup.js'
import { CRON_BATCH, KICK_BATCH, claimAndRunInBackground } from './scanJobs.js'
import {
  UUID_RE,
  checkAgainstTrip,
  expenseSchema,
  loginSchema,
  memberNameSchema,
  newTripSchema,
  paymentSchema,
  redeemSchema,
} from './validate.js'

export const SIGNED_URL_TTL_SEC = 60 * 60
export const MAX_RECEIPT_BYTES = 4 * 1024 * 1024
export const MAX_MEMBERS = 10

class Res {
  readonly cookies: string[] = []
  json(body: unknown, status = 200): Response {
    const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    for (const c of this.cookies) h.append('set-cookie', c)
    return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: h })
  }
  fail(status: number, message: string, extra: Record<string, unknown> = {}) {
    return this.json({ error: message, ...extra }, status)
  }
}

const NOT_FOUND = '찾을 수 없어요'

async function readJson(req: Request): Promise<unknown> {
  if (!(req.headers.get('content-type') ?? '').startsWith('application/json')) return undefined
  try {
    return await req.json()
  } catch {
    return undefined
  }
}

/** /api/... 경로를 세그먼트로. vercel.json rewrite가 붙이는 ?__path= 도 받는다 */
export function routeOf(req: Request): string[] {
  const url = new URL(req.url)
  let path = url.pathname
  if (!path.startsWith('/api/') && url.searchParams.has('__path')) path = `/api/${url.searchParams.get('__path')}`
  return path.replace(/^\/api\/?/, '').split('/').filter(Boolean)
}

interface Auth {
  admin: SessionRecord | null
  /** 이 브라우저가 초대 링크로 들어간 방마다 하나씩 (방 하나에 하나) */
  members: SessionRecord[]
}

/** 멤버 쿠키에 담는 세션 수 상한 (방 수) */
export const MAX_MEMBER_SESSIONS = 20

/** 멤버 쿠키 값: 서명된 세션을 쉼표로 이은 것 (이전 형식인 하나짜리도 그대로 읽힌다) */
function memberCookieIds(secret: string, value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .slice(0, MAX_MEMBER_SESSIONS)
    .map((v) => verifySession(secret, 'member', v))
    .filter((id): id is string => !!id && UUID_RE.test(id))
}

async function authenticate(req: Request, deps: Deps): Promise<Auth> {
  const cookies = parseCookies(req.headers.get('cookie'))
  const now = deps.now()
  const getSession = async (kind: SessionKind, id: string | null) => {
    if (!id || !UUID_RE.test(id)) return null
    const s = await deps.repo.getSession(id)
    if (!s || s.kind !== kind || s.revokedAt || s.expiresAt <= now) return null
    return s
  }
  const memberIds = memberCookieIds(deps.config.sessionSecret, cookies[MEMBER_COOKIE])
  const [admin, ...members] = await Promise.all([
    getSession('admin', verifySession(deps.config.sessionSecret, 'admin', cookies[ADMIN_COOKIE])),
    ...memberIds.map((id) => getSession('member', id)),
  ])
  return { admin, members: members.filter((x): x is SessionRecord => !!x) }
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  try {
    return await route(req, deps, new Res())
  } catch (e) {
    console.error(e)
    return new Res().fail(500, '서버 오류가 났어요. 잠시 후 다시 시도해 주세요')
  }
}

async function route(req: Request, deps: Deps, res: Res): Promise<Response> {
  const seg = routeOf(req)
  const m = req.method
  const path = seg.join('/')

  // ---- 세션 없이 부를 수 있는 것: 로그인, 초대 사용, 세션 확인
  if (path === 'admin/login' && m === 'POST') return adminLogin(req, deps, res)
  if (path === 'invites/redeem' && m === 'POST') return redeemInvite(req, deps, res)
  // pg_cron이 부르는 내부 엔드포인트: 세션 대신 공유 비밀 헤더로 확인. 비밀이 설정돼 있지 않으면 없는 경로처럼
  if (path === 'internal/scan-due') {
    const secret = deps.config.cronSecret
    if (!secret) return res.fail(404, NOT_FOUND)
    if (!cronSecretMatches(req.headers.get('x-cron-secret'), secret)) return res.fail(401, 'unauthorized')
    if (m !== 'POST') return res.fail(405, 'method not allowed')
    // 한 시간에 한 번: 지출에 붙지 않은 오래된 사진 정리 (응답 뒤에)
    if (isCleanupMinute(deps.now())) deps.background(cleanupOrphanReceipts(deps))
    // 잠가 가져오고 바로 응답한다 (pg_net은 응답을 오래 기다리지 않는다). 분석은 응답 뒤에
    return res.json({ claimed: await claimAndRunInBackground(deps, { limit: CRON_BATCH }) }, 202)
  }

  const auth = await authenticate(req, deps)

  if (path === 'session' && m === 'GET') {
    return res.json({
      admin: !!auth.admin,
      members: auth.members.map((x) => ({ tripId: x.tripId, memberId: x.memberId, name: x.memberName })),
    })
  }
  if (path === 'logout' && m === 'POST') {
    const now = deps.now()
    for (const s of [auth.admin, ...auth.members]) if (s) await deps.repo.revokeSession(s.id, now)
    res.cookies.push(setCookie(ADMIN_COOKIE, '', 0), setCookie(MEMBER_COOKIE, '', 0))
    return res.json(null, 204)
  }

  if (!auth.admin && !auth.members.length) return res.fail(401, '로그인이 필요해요')

  if (seg[0] !== 'trips') return res.fail(404, NOT_FOUND)

  // ---- /api/trips : 관리자는 모든 방, 친구는 초대받아 들어간 방만. 만들기는 관리자만
  if (seg.length === 1) {
    if (m === 'GET') {
      const all = await deps.repo.listTrips()
      if (auth.admin) return res.json(all)
      const mine = new Set(auth.members.map((x) => x.tripId))
      return res.json(all.filter((t) => mine.has(t.id)))
    }
    if (!auth.admin) return res.fail(403, '관리자만 할 수 있어요')
    if (m === 'POST') {
      const p = newTripSchema.safeParse(await readJson(req))
      if (!p.success) return res.fail(400, '여행 이름과 내 이름(20자까지)을 확인해 주세요')
      const trip = { id: deps.newId(), name: p.data.name }
      await deps.repo.insertTrip(trip)
      if (p.data.adminName) await deps.repo.insertMember(trip.id, { id: deps.newId(), name: p.data.adminName }, true)
      return res.json(await deps.repo.getTrip(trip.id), 201)
    }
    return res.fail(405, 'method not allowed')
  }

  // ---- /api/trips/:tripId/... : 관리자이거나 이 방의 멤버여야 한다
  const tripId = seg[1].toLowerCase()
  if (!UUID_RE.test(tripId)) return res.fail(404, NOT_FOUND)
  const memberSession = auth.members.find((x) => x.tripId === tripId) ?? null
  if (!auth.admin && !memberSession) return res.fail(404, NOT_FOUND) // 다른 방은 존재 여부도 알려주지 않는다
  const trip = await deps.repo.getTrip(tripId)
  if (!trip) return res.fail(404, NOT_FOUND)
  const adminOnly = () => (auth.admin ? null : res.fail(403, '관리자만 할 수 있어요'))

  if (seg.length === 2) {
    if (m === 'GET') return res.json(trip)
    // 여행방 삭제: 관리자 + 관리자 비밀번호. 지출·송금 기록·멤버·마무리한 정산·사진까지 모두
    if (m === 'DELETE') {
      const deny = adminOnly() ?? (await confirmAdminPassword(req, deps, res, 403))
      if (deny) return deny
      const paths = await deps.repo.deleteTrip(tripId)
      if (!paths) return res.fail(404, NOT_FOUND)
      // 지출에 붙은 사진 + 아직 지출에 안 붙은 사진까지 이 방 폴더 전부
      const all = new Set(paths)
      try {
        for (const f of await deps.receipts.list(tripId)) all.add(f.path)
        if (all.size) await deps.receipts.remove([...all])
      } catch (e) {
        console.error(e) // 남은 사진은 방이 없어 볼 수 없다. 실패해도 방 삭제는 끝난 것으로
      }
      return res.json(null, 204)
    }
    return res.fail(405, 'method not allowed')
  }

  // ---- GET /api/trips/:tripId/rate?date=YYYY-MM-DD : 등록 화면에 미리 채울 그 날짜의 환율 (캐시 → 환율 API → 마지막 환율 → null)
  if (seg[2] === 'rate' && seg.length === 3) {
    if (m !== 'GET') return res.fail(405, 'method not allowed')
    return res.json(await rateForDate(deps, tripId, new URL(req.url).searchParams.get('date')))
  }

  // ---- 송금 완료 기록
  if (seg[2] === 'payments') return payments(req, deps, res, trip, seg.slice(3), auth.admin ? null : memberSession!.memberId)

  // ---- 마무리한 정산 (관리자 또는 이 방 멤버)
  if (seg[2] === 'archives' && seg.length === 3) {
    if (m !== 'GET') return res.fail(405, 'method not allowed')
    return res.json(await deps.repo.listArchives(tripId))
  }

  // ---- POST /api/trips/:tripId/close · reset : 정산 마무리(저장) · 정산 초기화. 관리자 + 관리자 비밀번호
  if ((seg[2] === 'close' || seg[2] === 'reset') && seg.length === 3) {
    if (m !== 'POST') return res.fail(405, 'method not allowed')
    const deny = adminOnly() ?? (await confirmAdminPassword(req, deps, res, 403))
    if (deny) return deny
    if (seg[2] === 'close') {
      const expenses = await deps.repo.listExpenses(tripId)
      if (!expenses.some(isCounted)) return res.fail(400, '정산할 지출이 없어요')
      const archive: SettlementArchive = {
        id: deps.newId(),
        closedAt: deps.now().toISOString(),
        trip,
        expenses: expenses.map(archivedExpense),
        payments: await deps.repo.listPayments(tripId),
      }
      await deps.repo.insertArchive(tripId, archive)
      return res.json(archive, 201)
    }
    // 초기화: 송금 기록·지출을 지우고(방·멤버·마무리한 정산은 그대로) 그 지출의 사진도 지운다
    const paths = await deps.repo.resetTrip(tripId)
    if (paths.length) await deps.receipts.remove(paths).catch((e) => console.error(e))
    return res.json({ ok: true })
  }

  // ---- POST /api/trips/:tripId/scans/kick : 앱을 열 때 이 방의 밀린 분석 1~2건을 깨운다
  if (seg[2] === 'scans' && seg[3] === 'kick' && seg.length === 4) {
    if (m !== 'POST') return res.fail(405, 'method not allowed')
    return res.json({ claimed: await claimAndRunInBackground(deps, { limit: KICK_BATCH, tripId }) }, 202)
  }

  // ---- 멤버·초대 (관리자)
  if (seg[2] === 'members') {
    const deny = adminOnly()
    if (deny) return deny
    if (seg.length === 3) {
      if (m === 'GET') return res.json(await deps.repo.memberStatuses(tripId, deps.now()))
      if (m === 'POST') {
        const p = memberNameSchema.safeParse(await readJson(req))
        if (!p.success) return res.fail(400, '이름은 1~20자로 입력해 주세요')
        if (trip.members.length >= MAX_MEMBERS) return res.fail(400, `멤버는 ${MAX_MEMBERS}명까지예요`)
        const member = await deps.repo.insertMember(tripId, { id: deps.newId(), name: p.data.name })
        if (member === 'duplicate') return res.fail(409, '같은 이름의 멤버가 있어요')
        return res.json({ member, ...(await issueInvite(deps, member.id)) }, 201)
      }
      return res.fail(405, 'method not allowed')
    }
    const memberId = seg[3].toLowerCase()
    if (!trip.members.some((x) => x.id === memberId)) return res.fail(404, NOT_FOUND)
    if (seg.length === 5 && seg[4] === 'invite' && m === 'POST') {
      if (trip.adminMemberId === memberId) return res.fail(400, '관리자 본인은 초대 링크 없이 관리자 로그인으로 참여해요')
      // 재발급: 초대를 먼저 바꾸고(이전 토큰 무효) 그다음 세션을 끊는다.
      // 반대 순서면 그 사이 이전 토큰으로 입장한 세션이 살아남는다
      const invite = await issueInvite(deps, memberId)
      await deps.repo.revokeMemberSessions(memberId, deps.now())
      return res.json(invite, 201)
    }
    if (seg.length === 4 && m === 'DELETE') {
      const used = (await deps.repo.listExpenses(tripId)).some((e) => expenseMentions(e, memberId))
      if (used) return res.fail(409, '지출에 들어 있는 멤버는 삭제할 수 없어요')
      // 멤버를 먼저 지우면 초대·세션도 함께 지워진다(cascade). 세션은 그다음 한 번 더 끊는다
      const gone = await deps.repo.deleteMember(tripId, memberId)
      if (gone === 'in_use') return res.fail(409, '지출에 들어 있는 멤버는 삭제할 수 없어요')
      await deps.repo.revokeMemberSessions(memberId, deps.now())
      return res.json(null, 204)
    }
    return res.fail(405, 'method not allowed')
  }

  // ---- 지출 (관리자 또는 이 방 멤버)
  if (seg[2] === 'expenses' && seg.length === 3) {
    if (m !== 'GET') return res.fail(405, 'method not allowed')
    return res.json(await withSignedUrls(deps, tripId, await deps.repo.listExpenses(tripId)))
  }

  // ---- POST /api/trips/:tripId/expenses/:eid/rescan : 확인 필요 → 같은 사진으로 다시 분석
  if (seg[2] === 'expenses' && seg[4] === 'rescan' && seg.length === 5) {
    if (m !== 'POST') return res.fail(405, 'method not allowed')
    const expenseId = seg[3].toLowerCase()
    if (!UUID_RE.test(expenseId)) return res.fail(404, NOT_FOUND)
    if (!(await deps.repo.requeueScan(tripId, expenseId, deps.now()))) {
      const e = await deps.repo.getExpense(tripId, expenseId)
      return e ? res.fail(409, '이미 분석 중이거나 다시 분석할 수 없는 지출이에요') : res.fail(404, NOT_FOUND)
    }
    await claimAndRunInBackground(deps, { limit: 1, tripId, expenseId })
    return res.json(null, 202)
  }

  if (seg[2] === 'expenses' && seg.length === 4) {
    const expenseId = seg[3].toLowerCase()
    if (!UUID_RE.test(expenseId)) return res.fail(404, NOT_FOUND)
    if (m === 'PUT') return putExpense(req, deps, res, trip, expenseId)
    if (m === 'DELETE') {
      const gone = await deps.repo.deleteExpense(tripId, expenseId)
      if (!gone) return res.fail(404, NOT_FOUND)
      if (gone.receiptPath) await deps.receipts.remove([gone.receiptPath]).catch((e) => console.error(e))
      return res.json(null, 204)
    }
    return res.fail(405, 'method not allowed')
  }

  // ---- POST /api/trips/:tripId/receipts (본문: JPEG 바이트)
  if (seg[2] === 'receipts' && seg.length === 3) {
    if (m !== 'POST') return res.fail(405, 'method not allowed')
    if (!(req.headers.get('content-type') ?? '').startsWith('image/jpeg')) return res.fail(415, 'JPEG만 올릴 수 있어요')
    const bytes = new Uint8Array(await req.arrayBuffer())
    if (bytes.length === 0 || bytes.length > MAX_RECEIPT_BYTES) return res.fail(413, '사진이 너무 커요')
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return res.fail(415, 'JPEG 파일이 아니에요')
    const path = `${tripId}/${deps.newId()}.jpg`
    await deps.receipts.upload(path, bytes)
    const urls = await deps.receipts.signedUrls([path], SIGNED_URL_TTL_SEC)
    return res.json({ path, url: urls[path] }, 201)
  }

  return res.fail(404, NOT_FOUND)
}

/**
 * 관리자 비밀번호 확인 (로그인, 정산 마무리·초기화). 로그인과 같은 잠금(IP별·전체 실패 횟수)을 쓴다.
 * 맞으면 null, 아니면 보낼 응답
 */
async function confirmAdminPassword(req: Request, deps: Deps, res: Res, failStatus: number): Promise<Response | null> {
  const now = deps.now()
  // 잠금 판정 + 시도 기록(일단 실패로)을 한 번에. 동시에 여러 번 틀려도 한도를 넘지 못한다
  const gate = await deps.repo.beginLogin(clientIp(req.headers), now)
  if ('lockedUntil' in gate) {
    const minutes = Math.ceil((gate.lockedUntil.getTime() - now.getTime()) / 60_000)
    return res.fail(429, `비밀번호를 너무 많이 틀렸어요. ${minutes}분 뒤에 다시 시도해 주세요`, { retryAfterMinutes: minutes })
  }
  const p = loginSchema.safeParse(await readJson(req))
  const ok = p.success && passwordMatches(p.data.password, deps.config.adminPassword)
  if (!ok) return res.fail(failStatus, '비밀번호가 맞지 않아요')
  await deps.repo.markLoginOk(gate.attemptId)
  return null
}

async function adminLogin(req: Request, deps: Deps, res: Res): Promise<Response> {
  const denied = await confirmAdminPassword(req, deps, res, 401)
  if (denied) return denied
  const now = deps.now()
  const id = deps.newId()
  await deps.repo.insertSession({ id, kind: 'admin', memberId: null, expiresAt: new Date(now.getTime() + ADMIN_SESSION_MS) })
  res.cookies.push(setCookie(ADMIN_COOKIE, signSession(deps.config.sessionSecret, 'admin', id), ADMIN_SESSION_MS))
  return res.json({ admin: true })
}

/** 마무리한 정산에 넣는 지출: 사진 경로·분석 결과·내부 값은 빼고 정산에 쓰는 값만 */
function archivedExpense(e: StoredExpense): Expense {
  return {
    id: e.id,
    payerId: e.payerId,
    store: e.store,
    date: e.date,
    amount: e.amount,
    currency: e.currency,
    ...(e.krwPerJpyE4 ? { krwPerJpyE4: e.krwPerJpyE4 } : {}),
    ...(e.rateManual ? { rateManual: true } : {}),
    participantIds: e.participantIds,
    split: e.split,
    scanStatus: e.scanStatus,
    createdAt: e.createdAt,
  }
}

async function redeemInvite(req: Request, deps: Deps, res: Res): Promise<Response> {
  const p = redeemSchema.safeParse(await readJson(req))
  const bad = () => res.fail(410, '이미 사용했거나 만료된 초대 링크예요. 관리자에게 새 링크를 받아 주세요')
  if (!p.success) return bad()
  // 카카오톡 등 인앱 브라우저에서는 쓰지 않는다: 쿠키가 그 앱 안에만 남아 1회용 초대가 헛되이 사라진다
  const inApp = detectInApp(req.headers.get('user-agent'))
  if (inApp) return res.fail(409, '앱 안의 브라우저에서는 입장할 수 없어요. Safari나 Chrome으로 열어 주세요', { inApp })
  const now = deps.now()
  const used = await deps.repo.consumeInvite(sha256hex(p.data.token), now)
  if (!used) return bad()

  // 다른 방의 세션은 그대로 두고(여러 방에 초대받을 수 있다), 같은 방의 이전 세션만 끊는다.
  // 관리자 세션은 끊어서 친구 화면에 관리 기능이 남지 않게 한다
  const cookies = parseCookies(req.headers.get('cookie'))
  const keep: string[] = []
  for (const sid of memberCookieIds(deps.config.sessionSecret, cookies[MEMBER_COOKIE])) {
    const old = await deps.repo.getSession(sid)
    if (!old || old.revokedAt || old.expiresAt <= now) continue
    if (old.tripId === used.tripId) await deps.repo.revokeSession(sid, now)
    else keep.push(sid)
  }
  const prevAdmin = verifySession(deps.config.sessionSecret, 'admin', cookies[ADMIN_COOKIE])
  if (prevAdmin && UUID_RE.test(prevAdmin)) await deps.repo.revokeSession(prevAdmin, now)
  if (cookies[ADMIN_COOKIE] !== undefined) res.cookies.push(setCookie(ADMIN_COOKIE, '', 0))

  const id = deps.newId()
  await deps.repo.insertSession({
    id,
    kind: 'member',
    memberId: used.memberId,
    expiresAt: new Date(now.getTime() + MEMBER_SESSION_MS),
  })
  const value = [id, ...keep]
    .slice(0, MAX_MEMBER_SESSIONS)
    .map((sid) => signSession(deps.config.sessionSecret, 'member', sid))
    .join(',')
  res.cookies.push(setCookie(MEMBER_COOKIE, value, MEMBER_SESSION_MS))
  return res.json({ tripId: used.tripId, memberId: used.memberId })
}

async function issueInvite(deps: Deps, memberId: string) {
  const token = deps.newToken()
  const expiresAt = new Date(deps.now().getTime() + INVITE_MS)
  await deps.repo.replaceInvite(memberId, sha256hex(token), expiresAt)
  // 링크는 클라이언트가 /join#<token> 으로 만든다 (fragment라 서버 로그·Referer에 남지 않는다)
  return { token, expiresAt: expiresAt.toISOString() }
}

function expenseMentions(e: StoredExpense, memberId: string): boolean {
  if (e.payerId === memberId || e.participantIds.includes(memberId)) return true
  return e.split.kind === 'items' && e.split.items.some((it) => it.memberIds.includes(memberId))
}

async function putExpense(req: Request, deps: Deps, res: Res, trip: Trip, expenseId: string): Promise<Response> {
  const p = expenseSchema.safeParse(await readJson(req))
  if (!p.success) {
    const i = p.error.issues[0]
    return res.fail(400, `입력이 올바르지 않아요${i ? ` (${i.path.join('.')})` : ''}`)
  }
  const input = p.data
  if (input.id.toLowerCase() !== expenseId) return res.fail(400, '지출 ID가 맞지 않아요')
  const bad = checkAgainstTrip(trip, input)
  if (bad) return res.fail(400, bad)

  const before = await deps.repo.getExpense(trip.id, expenseId)
  // 금액은 비워 둘 수 있는 건 아직 금액이 없을 때뿐이다 (정해진 금액을 지우지 못하게)
  if (input.amount === null && before && before.amount !== null) return res.fail(400, '금액을 입력해 주세요')

  // 엔화 지출의 환율: 사람이 고친 환율이면 그대로. 아니면 지출 날짜의 환율(캐시 → 환율 API) → 화면에서 보낸 값 →
  // 이 방의 마지막 환율 → 직접 입력 요구. 금액이 아직 없으면(사진만) 환율이 없어도 저장하고, 분석이 끝날 때 그 날짜로 다시 구한다
  let krwPerJpyE4: number | undefined
  const rateManual = input.currency === 'JPY' && !!input.rateManual && !!input.krwPerJpyE4
  if (input.currency === 'JPY') {
    if (rateManual) krwPerJpyE4 = input.krwPerJpyE4
    else {
      const auto = await rateForDate(deps, trip.id, input.date)
      krwPerJpyE4 = (auto.source === 'api' || auto.source === 'cache' ? auto.krwPerJpyE4 : null) ?? input.krwPerJpyE4 ?? auto.krwPerJpyE4 ?? undefined
    }
    if (!krwPerJpyE4 && input.amount !== null)
      return res.fail(400, '환율을 가져오지 못했어요. 환율을 직접 입력해 주세요', { needRate: true })
  }

  // 사람이 넣은 금액인지: 새로 넣었거나 바꿨으면 true, 그대로면 이전 값 유지
  const amountManual =
    input.amount === null ? false : before && input.amount === before.amount ? before.amountManual : true

  // 분석 상태: 새 사진이면 다시 대기, 확인 필요인데 금액을 넣었으면 완료, 그 밖에는 건드리지 않는다
  const newPhoto = !!input.receiptPath && input.receiptPath !== before?.receiptPath
  let scan: ScanWrite | undefined
  if (newPhoto) {
    scan = deps.scanner
      ? { kind: 'reset', status: 'pending', nextAt: deps.now(), error: null }
      : input.amount === null
        ? { kind: 'reset', status: 'needs_review', nextAt: null, error: 'unavailable' }
        : { kind: 'reset', status: 'none', nextAt: null, error: null }
  } else if (!before) {
    scan = { kind: 'reset', status: 'none', nextAt: null, error: null }
  } else if (before.scanStatus === 'needs_review' && input.amount !== null) {
    scan = { kind: 'resolve' }
  }

  const e: StoredExpense = {
    id: expenseId,
    payerId: input.payerId,
    store: input.store,
    date: input.date,
    amount: input.amount,
    currency: input.currency,
    krwPerJpyE4,
    ...(rateManual ? { rateManual: true } : {}),
    participantIds: input.participantIds,
    split: input.split,
    receiptPath: input.receiptPath,
    amountManual,
    // 저장소가 관리하는 값 (scan을 주지 않으면 쓰지 않는다)
    scanStatus: before?.scanStatus ?? 'none',
    createdAt: deps.now().toISOString(),
  }
  if (isCounted(e)) {
    try {
      expenseShares(e, trip.members.map((x) => x.id))
    } catch {
      return res.fail(400, '나누는 방식이 올바르지 않아요')
    }
  }

  const pathTaken = () => res.fail(409, '이 사진은 이미 다른 지출에 붙어 있어요. 사진을 다시 올려 주세요')
  let saved = await deps.repo.updateExpense(trip.id, e, scan)
  if (saved === 'path_taken') return pathTaken()
  if (!saved) {
    const r = await deps.repo.insertExpense(trip.id, e, scan)
    // 다른 방의 지출 ID를 쓰려는 경우: 존재 여부를 드러내지 않고 404
    if (r === 'conflict') return res.fail(404, NOT_FOUND)
    if (r === 'path_taken') return pathTaken()
    saved = r
  }
  if (before?.receiptPath && before.receiptPath !== saved.receiptPath) {
    await deps.receipts.remove([before.receiptPath]).catch((err) => console.error(err))
  }
  // 새 사진이면 응답 뒤에 바로 한 번 분석한다 (실패하면 대기열에 남아 cron이 다시 시도)
  if (saved.scanStatus === 'pending') await claimAndRunInBackground(deps, { limit: 1, tripId: trip.id, expenseId })
  const [out] = await withSignedUrls(deps, trip.id, [saved])
  return res.json(out)
}

async function withSignedUrls(deps: Deps, tripId: string, list: StoredExpense[]): Promise<Expense[]> {
  // 방어적으로: 이 방 폴더의 사진만 서명한다
  const paths = list.map((e) => e.receiptPath).filter((p): p is string => !!p && p.startsWith(`${tripId}/`))
  const urls = paths.length ? await deps.receipts.signedUrls(paths, SIGNED_URL_TTL_SEC) : {}
  return list.map((stored) => {
    // amountManual은 내부 값이라 응답에서 뺀다
    const e: Partial<StoredExpense> = { ...stored }
    delete e.amountManual
    const out = e as Expense
    return out.receiptPath && urls[out.receiptPath] ? { ...out, receiptUrl: urls[out.receiptPath] } : out
  })
}

/**
 * 송금 완료 기록. me: 멤버 세션의 멤버 ID (관리자면 null: 모두 처리 가능)
 *  GET                         기록 목록
 *  POST                        '보냈어요' {fromId,toId,amountKrw} — 보내는 사람만. 지금 남은 송금과 같을 때만 기록
 *  POST   :id/receive          '받았어요' — 받는 사람만
 *  POST   :id/unreceive        받음 취소 — 받는 사람만
 *  DELETE :id                  보냄 취소 — 받기 전, 보낸 사람만
 */
async function payments(req: Request, deps: Deps, res: Res, trip: Trip, rest: string[], me: string | null): Promise<Response> {
  const m = req.method
  const may = (memberId: string) => me === null || me === memberId
  const forbidden = () => res.fail(403, '본인 송금만 처리할 수 있어요')
  const stale = () => res.fail(409, '정산 금액이 바뀌었어요. 새로고침해서 다시 확인해 주세요', { stale: true })

  if (rest.length === 0) {
    if (m === 'GET') return res.json(await deps.repo.listPayments(trip.id))
    if (m !== 'POST') return res.fail(405, 'method not allowed')
    const p = paymentSchema.safeParse(await readJson(req))
    if (!p.success) return res.fail(400, '송금 정보가 올바르지 않아요')
    const fromId = p.data.fromId.toLowerCase()
    const toId = p.data.toId.toLowerCase()
    if (!may(fromId)) return forbidden()
    const [expenses, recorded] = await Promise.all([deps.repo.listExpenses(trip.id), deps.repo.listPayments(trip.id)])
    const { transfers } = settlementState(trip, expenses, recorded)
    const t = transfers.find((x) => x.from === fromId && x.to === toId)
    if (!t || t.amountKrw !== p.data.amountKrw) return stale()
    const id = deps.newId()
    const ok = await deps.repo.insertPayment(
      trip.id,
      { id, fromId, toId, amountKrw: t.amountKrw },
      paymentIdsHash(recorded.map((x) => x.id)),
    )
    if (!ok) return stale()
    return res.json((await deps.repo.listPayments(trip.id)).find((x) => x.id === id), 201)
  }

  const id = rest[0].toLowerCase()
  if (!UUID_RE.test(id) || rest.length > 2) return res.fail(404, NOT_FOUND)
  const cur = (await deps.repo.listPayments(trip.id)).find((x) => x.id === id)
  if (!cur) return res.fail(404, NOT_FOUND)
  const now = deps.now()
  const changed = (ok: boolean) => (ok ? res.json(null, 204) : res.fail(409, '이미 처리됐어요. 새로고침해 주세요'))

  if (rest.length === 2 && m === 'POST' && (rest[1] === 'receive' || rest[1] === 'unreceive')) {
    if (!may(cur.toId)) return forbidden()
    const [from, to] = rest[1] === 'receive' ? (['sent', 'received'] as const) : (['received', 'sent'] as const)
    return changed(await deps.repo.setPaymentStatus(trip.id, id, from, to, now))
  }
  if (rest.length === 1 && m === 'DELETE') {
    if (!may(cur.fromId)) return forbidden()
    // 받는 사람이 확인한 뒤에는 보낸 사람이 지울 수 없다 (받는 사람이 '받음 취소'를 먼저). 관리자는 바로 지울 수 있다
    if (cur.status === 'received' && me !== null) return res.fail(409, '받는 사람이 이미 확인했어요')
    return changed(await deps.repo.deletePayment(trip.id, id, cur.status))
  }
  return res.fail(405, 'method not allowed')
}
