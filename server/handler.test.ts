import { beforeEach, describe, expect, it } from 'vitest'
import type { ReceiptScan } from '../src/lib/receipt'
import type { Expense, Trip } from '../src/lib/types'
import { LOCK_MS, MAX_GLOBAL_FAILS } from './auth'
import { ORPHAN_RECEIPT_MS } from './cleanup'
import { handle } from './handler'
import { TEST_CRON_SECRET, TEST_PASSWORD, memoryDeps } from './memory'
import { DAILY_SCAN_CAP, LEASE_MS, MAX_ATTEMPTS, backoffMs } from './scanJobs'

let env: ReturnType<typeof memoryDeps>

/** 쿠키를 들고 다니는 브라우저 한 대 */
function browser() {
  const jar = new Map<string, string>()
  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h = new Headers(headers)
    if (jar.size) h.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '))
    let payload: BodyInit | undefined
    if (body instanceof Uint8Array) payload = body as BodyInit
    else if (body !== undefined) {
      payload = JSON.stringify(body)
      h.set('content-type', 'application/json')
    }
    const res = await handle(new Request(`https://app.test${path}`, { method, headers: h, body: payload }), env.deps)
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split('; ')
      const [k, v] = pair.split('=')
      if (attrs.includes('Max-Age=0')) jar.delete(k)
      else jar.set(k, v)
    }
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : null, setCookie: res.headers.getSetCookie() }
  }
  return { call, jar }
}
type Browser = ReturnType<typeof browser>

async function loginAdmin() {
  const b = browser()
  expect((await b.call('POST', '/api/admin/login', { password: TEST_PASSWORD })).status).toBe(200)
  return b
}
async function makeTrip(admin: Browser, name = '도쿄', names = ['가', '나', '다', '라']) {
  const trip = (await admin.call('POST', '/api/trips', { name })).body as Trip
  const tokens: string[] = []
  for (const n of names) tokens.push((await admin.call('POST', `/api/trips/${trip.id}/members`, { name: n })).body.token)
  const full = (await admin.call('GET', `/api/trips/${trip.id}`)).body as Trip
  return { trip: full, tokens }
}
/** 여행방은 1개만 만들 수 있어서, 다른 방 격리 확인용 두 번째 방은 저장소에 직접 넣는다 */
async function makeOtherTrip(admin: Browser, name = 'B', names = ['가', '나']) {
  const id = crypto.randomUUID()
  await env.deps.repo.insertTrip({ id, name })
  const tokens: string[] = []
  for (const n of names) tokens.push((await admin.call('POST', `/api/trips/${id}/members`, { name: n })).body.token)
  const trip = (await admin.call('GET', `/api/trips/${id}`)).body as Trip
  return { trip, tokens }
}
async function join(token: string, b = browser()) {
  const r = await b.call('POST', '/api/invites/redeem', { token })
  return { b, r }
}
const expense = (trip: Trip, p: Partial<Expense> = {}): Expense => ({
  id: crypto.randomUUID(),
  payerId: trip.members[0].id,
  store: '라멘',
  date: '2026-12-18',
  amount: 3000,
  currency: 'JPY',
  participantIds: trip.members.map((m) => m.id),
  split: { kind: 'equal' },
  scanStatus: 'none',
  createdAt: '',
  ...p,
})
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const jpegHeaders = { 'content-type': 'image/jpeg' }

beforeEach(() => {
  env = memoryDeps()
})

describe('세션 없이는 아무것도 못 본다', () => {
  it('모든 데이터 API가 401', async () => {
    const admin = await loginAdmin()
    const { trip } = await makeTrip(admin)
    const anon = browser()
    for (const [m, p] of [
      ['GET', '/api/trips'],
      ['POST', '/api/trips'],
      ['GET', `/api/trips/${trip.id}`],
      ['GET', `/api/trips/${trip.id}/expenses`],
      ['GET', `/api/trips/${trip.id}/rate`],
      ['POST', `/api/trips/${trip.id}/receipts`],
      ['GET', `/api/trips/${trip.id}/members`],
    ]) {
      expect((await anon.call(m, p)).status, `${m} ${p}`).toBe(401)
    }
    expect((await anon.call('GET', '/api/session')).body).toEqual({ admin: false, members: [] })
  })
  it('서명이 틀린 쿠키는 무시', async () => {
    const admin = await loginAdmin()
    const forged = browser()
    const [id] = admin.jar.get('ts_admin')!.split('.')
    forged.jar.set('ts_admin', `${id}.AAAA`)
    expect((await forged.call('GET', '/api/trips')).status).toBe(401)
  })
})

describe('관리자 로그인', () => {
  it('쿠키는 HttpOnly·Secure·SameSite=Lax', async () => {
    const r = await browser().call('POST', '/api/admin/login', { password: TEST_PASSWORD })
    expect(r.setCookie[0]).toMatch(/^ts_admin=.+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=\d+$/)
  })
  it('틀리면 401, 5번 연속 틀리면 맞는 비밀번호도 15분 잠금', async () => {
    const b = browser()
    for (let i = 0; i < 5; i++) expect((await b.call('POST', '/api/admin/login', { password: 'nope' })).status).toBe(401)
    const locked = await b.call('POST', '/api/admin/login', { password: TEST_PASSWORD })
    expect(locked.status).toBe(429)
    expect(locked.body.retryAfterMinutes).toBe(15)
    env.advance(LOCK_MS - 1000)
    expect((await b.call('POST', '/api/admin/login', { password: TEST_PASSWORD })).status).toBe(429)
    env.advance(2000)
    expect((await b.call('POST', '/api/admin/login', { password: TEST_PASSWORD })).status).toBe(200)
  })
  it('중간에 성공하면 실패 횟수가 이어지지 않는다', async () => {
    const b = browser()
    for (let i = 0; i < 4; i++) await b.call('POST', '/api/admin/login', { password: 'nope' })
    await b.call('POST', '/api/admin/login', { password: TEST_PASSWORD })
    for (let i = 0; i < 4; i++) await b.call('POST', '/api/admin/login', { password: 'nope' })
    expect((await b.call('POST', '/api/admin/login', { password: TEST_PASSWORD })).status).toBe(200)
  })
  it('동시에 10번 틀려도 정확히 5번만 비밀번호를 확인하고 나머지는 잠금', async () => {
    const b = browser()
    const rs = await Promise.all(
      Array.from({ length: 10 }, () => b.call('POST', '/api/admin/login', { password: 'nope' })),
    )
    expect(rs.filter((r) => r.status === 401)).toHaveLength(5)
    expect(rs.filter((r) => r.status === 429)).toHaveLength(5)
    expect(env.attempts).toHaveLength(5)
  })
  it('잠금은 IP별: 한 IP가 5번 틀려도 다른 IP의 관리자는 로그인된다', async () => {
    const attacker = { 'x-real-ip': '203.0.113.9' }
    for (let i = 0; i < 5; i++) await browser().call('POST', '/api/admin/login', { password: 'nope' }, attacker)
    expect((await browser().call('POST', '/api/admin/login', { password: TEST_PASSWORD }, attacker)).status).toBe(429)
    // x-forwarded-for는 첫 값(클라이언트)만 본다
    const me = { 'x-forwarded-for': '198.51.100.7, 10.0.0.1' }
    expect((await browser().call('POST', '/api/admin/login', { password: TEST_PASSWORD }, me)).status).toBe(200)
    expect(env.attempts.map((a) => a.ip)).toContain('198.51.100.7')
  })
  it('전체 실패가 50회면 모든 IP가 잠긴다 (분산 시도 방어)', async () => {
    for (let i = 0; i < MAX_GLOBAL_FAILS; i++)
      await browser().call('POST', '/api/admin/login', { password: 'nope' }, { 'x-real-ip': `203.0.113.${i % 20}` })
    const fresh = { 'x-real-ip': '198.51.100.7' }
    expect((await browser().call('POST', '/api/admin/login', { password: TEST_PASSWORD }, fresh)).status).toBe(429)
    env.advance(LOCK_MS + 1000)
    expect((await browser().call('POST', '/api/admin/login', { password: TEST_PASSWORD }, fresh)).status).toBe(200)
  })
  it('관리자 세션은 30일 (여행 중에 풀리지 않게)', async () => {
    const r = await browser().call('POST', '/api/admin/login', { password: TEST_PASSWORD })
    expect(r.setCookie[0]).toContain(`Max-Age=${30 * 24 * 3600}`)
  })
  it('로그아웃하면 세션이 끊긴다', async () => {
    const admin = await loginAdmin()
    const cookie = admin.jar.get('ts_admin')!
    await admin.call('POST', '/api/logout')
    const replay = browser()
    replay.jar.set('ts_admin', cookie)
    expect((await replay.call('GET', '/api/trips')).status).toBe(401)
  })
})

describe('초대 링크', () => {
  it('열면 그 이름의 멤버로 세션 발급, 이름 선택 없음', async () => {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const { b, r } = await join(tokens[1])
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ tripId: trip.id, memberId: trip.members[1].id })
    expect((await b.call('GET', '/api/session')).body).toEqual({
      admin: false,
      members: [{ tripId: trip.id, memberId: trip.members[1].id, name: '나' }],
    })
    expect((await b.call('GET', `/api/trips/${trip.id}`)).status).toBe(200)
  })
  it('1회용: 두 번째는 410', async () => {
    const admin = await loginAdmin()
    const { tokens } = await makeTrip(admin)
    expect((await join(tokens[0])).r.status).toBe(200)
    expect((await join(tokens[0])).r.status).toBe(410)
  })
  it('24시간 지나면 만료 (직전까지는 사용 가능)', async () => {
    const admin = await loginAdmin()
    const { tokens } = await makeTrip(admin)
    env.advance(24 * 3600_000 - 1000)
    expect((await join(tokens[0])).r.status).toBe(200)
    env.advance(2000)
    expect((await join(tokens[1])).r.status).toBe(410)
  })
  it('관리 화면 초대 현황: 대기 중 / 사용됨 / 만료됨, 만료되면 재발급으로 다시 대기 중', async () => {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin, '도쿄', ['가', '나', '다'])
    await join(tokens[0])
    const states = async () =>
      ((await admin.call('GET', `/api/trips/${trip.id}/members`)).body as { name: string; inviteState: string }[]).map(
        (m) => [m.name, m.inviteState],
      )
    expect(await states()).toEqual([
      ['가', 'used'],
      ['나', 'pending'],
      ['다', 'pending'],
    ])
    env.advance(24 * 3600_000 + 1)
    expect(await states()).toEqual([
      ['가', 'used'],
      ['나', 'expired'],
      ['다', 'expired'],
    ])
    const r = await admin.call('POST', `/api/trips/${trip.id}/members/${trip.members[1].id}/invite`)
    expect(new Date(r.body.expiresAt).getTime() - env.deps.now().getTime()).toBe(24 * 3600_000)
    expect((await states())[1]).toEqual(['나', 'pending'])
    expect((await join(r.body.token)).r.status).toBe(200)
  })
  it('관리자 쿠키가 있는 브라우저로 입장하면 관리자 세션은 끊기고 친구 세션만 남는다', async () => {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const { r } = await join(tokens[1], admin)
    expect(r.status).toBe(200)
    expect(r.setCookie.some((c) => c.startsWith('ts_admin=;') && c.includes('Max-Age=0'))).toBe(true)
    expect((await admin.call('GET', '/api/session')).body).toEqual({
      admin: false,
      members: [{ tripId: trip.id, memberId: trip.members[1].id, name: '나' }],
    })
    expect((await admin.call('GET', `/api/trips/${trip.id}/members`)).status).toBe(403)
    // 쿠키를 지우지 않고 버텨도(옛 쿠키를 다시 보내도) DB에서 끊겨 있다
    const stale = browser()
    const old = (await loginAdmin()).jar
    stale.jar.set('ts_admin', old.get('ts_admin')!)
    await join(tokens[2], stale)
    stale.jar.set('ts_admin', old.get('ts_admin')!)
    expect((await stale.call('GET', '/api/session')).body.admin).toBe(false)
  })
  it('형식이 틀린·없는 토큰은 410', async () => {
    expect((await join('x')).r.status).toBe(410)
    expect((await join('A'.repeat(43))).r.status).toBe(410)
  })
  it('재발급하면 이전 토큰과 기존 세션이 모두 끊긴다', async () => {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const { b: phone } = await join(tokens[0])
    expect((await phone.call('GET', `/api/trips/${trip.id}`)).status).toBe(200)

    // 아직 안 쓴 다른 멤버 토큰도 재발급하면 무효
    const again = await admin.call('POST', `/api/trips/${trip.id}/members/${trip.members[0].id}/invite`)
    const again2 = await admin.call('POST', `/api/trips/${trip.id}/members/${trip.members[1].id}/invite`)
    expect(again.status).toBe(201)
    expect((await phone.call('GET', `/api/trips/${trip.id}`)).status).toBe(401)
    expect((await join(tokens[1])).r.status).toBe(410)
    expect((await join(again2.body.token)).r.status).toBe(200)
    expect((await join(again.body.token, phone)).r.status).toBe(200)
    expect((await phone.call('GET', `/api/trips/${trip.id}`)).status).toBe(200)
  })
  it('재발급 경합: 재발급 도중 이전 토큰으로 입장해도 그 세션은 끊긴다', async () => {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const repo = env.deps.repo
    const replace = repo.replaceInvite.bind(repo)
    let racer: Browser | null = null
    // 초대를 바꾸기 직전에 이전 토큰으로 입장하는 요청이 끼어든다
    repo.replaceInvite = async (...args) => {
      if (!racer) {
        const j = await join(tokens[0])
        expect(j.r.status).toBe(200)
        racer = j.b
      }
      return replace(...args)
    }
    const again = await admin.call('POST', `/api/trips/${trip.id}/members/${trip.members[0].id}/invite`)
    expect(again.status).toBe(201)
    expect((await racer!.call('GET', `/api/trips/${trip.id}`)).status).toBe(401)
    expect((await join(tokens[0])).r.status).toBe(410)
    expect((await join(again.body.token)).r.status).toBe(200)
  })
  it('카카오톡·라인·인스타 인앱 브라우저에서는 초대를 쓰지 않고, 일반 브라우저에서는 그대로 쓸 수 있다', async () => {
    const admin = await loginAdmin()
    const { tokens } = await makeTrip(admin)
    const uas = {
      kakaotalk: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 KAKAOTALK 10.9.0',
      line: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari Line/14.19.0',
      instagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 357.0',
    }
    for (const [kind, ua] of Object.entries(uas)) {
      const r = await browser().call('POST', '/api/invites/redeem', { token: tokens[0] }, { 'user-agent': ua })
      expect(r.status).toBe(409)
      expect(r.body.inApp).toBe(kind)
    }
    const safari =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
    const ok = await browser().call('POST', '/api/invites/redeem', { token: tokens[0] }, { 'user-agent': safari })
    expect(ok.status).toBe(200)
  })
  it('멤버 상태: 초대 대기 / 입장함', async () => {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin, '도쿄', ['가', '나'])
    await join(tokens[0])
    const st = (await admin.call('GET', `/api/trips/${trip.id}/members`)).body
    expect(st.map((s: { name: string; activeSessions: number; inviteExpiresAt: string | null }) => [s.name, s.activeSessions, !!s.inviteExpiresAt])).toEqual([
      ['가', 1, false],
      ['나', 0, true],
    ])
  })
})

describe('관리자도 멤버로', () => {
  it('방을 만들 때 내 이름을 넣으면 첫 번째 멤버로 등록되고 adminMemberId가 그 멤버', async () => {
    const admin = await loginAdmin()
    const trip = (await admin.call('POST', '/api/trips', { name: '도쿄', adminName: '영범' })).body as Trip
    expect(trip.members.map((m) => m.name)).toEqual(['영범'])
    expect(trip.adminMemberId).toBe(trip.members[0].id)
    await admin.call('POST', `/api/trips/${trip.id}/members`, { name: '지훈' })
    const full = (await admin.call('GET', `/api/trips/${trip.id}`)).body as Trip
    expect(full.members.map((m) => m.name)).toEqual(['영범', '지훈']) // 관리자가 나머지 배분 순서상 첫 번째
    expect(full.adminMemberId).toBe(trip.members[0].id)
  })
  it('이름을 안 넣으면 멤버 없이 만들어지고 adminMemberId는 null', async () => {
    const admin = await loginAdmin()
    const trip = (await admin.call('POST', '/api/trips', { name: '도쿄' })).body as Trip
    expect(trip.members).toEqual([])
    expect(trip.adminMemberId).toBeNull()
  })
  it('관리자 세션으로 자기 멤버를 결제자로 지출 등록·정산 조회', async () => {
    const admin = await loginAdmin()
    const trip = (await admin.call('POST', '/api/trips', { name: '도쿄', adminName: '영범' })).body as Trip
    const { token } = (await admin.call('POST', `/api/trips/${trip.id}/members`, { name: '지훈' })).body
    const full = (await admin.call('GET', `/api/trips/${trip.id}`)).body as Trip
    const e = expense(full, { payerId: full.adminMemberId! })
    expect((await admin.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)).status).toBe(200)
    // 친구도 같은 지출을 본다
    const { b } = await join(token)
    const list = (await b.call('GET', `/api/trips/${trip.id}/expenses`)).body as Expense[]
    expect(list[0].payerId).toBe(full.adminMemberId)
    // 친구에게도 adminMemberId가 보인다 (누가 관리자인지 표시용)
    expect((await b.call('GET', `/api/trips/${trip.id}`)).body.adminMemberId).toBe(full.adminMemberId)
  })
  it('관리자는 여행방을 여러 개 만들 수 있고, 방마다 관리자 본인 멤버가 생긴다', async () => {
    const admin = await loginAdmin()
    const a = (await admin.call('POST', '/api/trips', { name: 'A', adminName: '영범' })).body as Trip
    const b = (await admin.call('POST', '/api/trips', { name: 'B', adminName: '영범' })).body as Trip
    expect(a.adminMemberId && b.adminMemberId && a.adminMemberId !== b.adminMemberId).toBe(true)
    expect(((await admin.call('GET', '/api/trips')).body as Trip[]).map((t) => t.name).sort()).toEqual(['A', 'B'])
  })
  it('다른 방의 관리자 멤버를 결제자로 쓸 수 없다', async () => {
    const admin = await loginAdmin()
    const t1 = (await admin.call('POST', '/api/trips', { name: 'A', adminName: '영범' })).body as Trip
    const t2 = (await makeOtherTrip(admin)).trip
    const e = expense(t2, { payerId: t1.adminMemberId! })
    expect((await admin.call('PUT', `/api/trips/${t2.id}/expenses/${e.id}`, e)).status).toBe(400)
  })
  it('관리자 본인 멤버에는 초대 링크를 만들지 않는다', async () => {
    const admin = await loginAdmin()
    const trip = (await admin.call('POST', '/api/trips', { name: '도쿄', adminName: '영범' })).body as Trip
    expect((await admin.call('POST', `/api/trips/${trip.id}/members/${trip.adminMemberId}/invite`)).status).toBe(400)
    const st = (await admin.call('GET', `/api/trips/${trip.id}/members`)).body
    expect(st[0]).toMatchObject({ name: '영범', isAdmin: true, inviteState: 'none', inviteExpiresAt: null })
  })
  it('관리자 이름이 20자를 넘으면 400', async () => {
    const admin = await loginAdmin()
    expect((await admin.call('POST', '/api/trips', { name: '도쿄', adminName: 'x'.repeat(21) })).status).toBe(400)
  })
})

describe('권한', () => {
  it('멤버는 관리자 기능을 못 쓴다', async () => {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const { b } = await join(tokens[0])
    expect((await b.call('POST', '/api/trips', { name: 'x' })).status).toBe(403)
    expect((await b.call('POST', `/api/trips/${trip.id}/members`, { name: '마' })).status).toBe(403)
    expect((await b.call('POST', `/api/trips/${trip.id}/members/${trip.members[1].id}/invite`)).status).toBe(403)
    expect((await b.call('DELETE', `/api/trips/${trip.id}/members/${trip.members[1].id}`)).status).toBe(403)
  })
  it('멤버는 다른 여행방을 못 본다 (존재 여부도 404로 숨김)', async () => {
    const admin = await loginAdmin()
    const a = await makeTrip(admin, 'A')
    const other = await makeOtherTrip(admin)
    const { b } = await join(a.tokens[0])
    const e = expense(other.trip)
    await admin.call('PUT', `/api/trips/${other.trip.id}/expenses/${e.id}`, e)
    for (const [m, p] of [
      ['GET', `/api/trips/${other.trip.id}`],
      ['GET', `/api/trips/${other.trip.id}/expenses`],
      ['DELETE', `/api/trips/${other.trip.id}/expenses/${e.id}`],
      ['GET', `/api/trips/${crypto.randomUUID()}`],
    ]) {
      expect((await b.call(m, p)).status, `${m} ${p}`).toBe(404)
    }
    expect((await b.call('POST', `/api/trips/${other.trip.id}/receipts`, JPEG, jpegHeaders)).status).toBe(404)
    expect((await admin.call('GET', `/api/trips/${other.trip.id}/expenses`)).body).toHaveLength(1)
  })
  it('멤버 이름 중복·인원 제한', async () => {
    const admin = await loginAdmin()
    const { trip } = await makeTrip(admin, 'A', ['가'])
    expect((await admin.call('POST', `/api/trips/${trip.id}/members`, { name: '가' })).status).toBe(409)
    expect((await admin.call('POST', `/api/trips/${trip.id}/members`, { name: '' })).status).toBe(400)
  })
  it('지출에 들어 있는 멤버는 삭제 불가, 아니면 삭제되고 세션도 끊긴다', async () => {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const e = expense(trip, { participantIds: [trip.members[0].id, trip.members[1].id] })
    await admin.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)
    expect((await admin.call('DELETE', `/api/trips/${trip.id}/members/${trip.members[1].id}`)).status).toBe(409)
    const { b } = await join(tokens[3])
    expect((await admin.call('DELETE', `/api/trips/${trip.id}/members/${trip.members[3].id}`)).status).toBe(204)
    expect((await b.call('GET', `/api/trips/${trip.id}`)).status).toBe(401)
    expect((await admin.call('GET', `/api/trips/${trip.id}`)).body.members).toHaveLength(3)
  })
})

describe('지출 CRUD (멤버)', () => {
  async function setup() {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const { b } = await join(tokens[0])
    return { admin, trip, b }
  }
  it('만들기·목록·수정·삭제', async () => {
    const { trip, b } = await setup()
    const e = expense(trip)
    const put = await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)
    expect(put.status).toBe(200)
    await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, { ...e, amount: 4000 })
    const list = (await b.call('GET', `/api/trips/${trip.id}/expenses`)).body as Expense[]
    expect(list).toHaveLength(1)
    expect(list[0].amount).toBe(4000)
    expect((await b.call('DELETE', `/api/trips/${trip.id}/expenses/${e.id}`)).status).toBe(204)
    expect((await b.call('GET', `/api/trips/${trip.id}/expenses`)).body).toEqual([])
  })
  it('잘못된 입력은 400', async () => {
    const { admin, trip, b } = await setup()
    const other = (await makeOtherTrip(admin)).trip
    const bad = [
      expense(trip, { payerId: other.members[0].id }),
      expense(trip, { participantIds: [] }),
      expense(trip, { participantIds: [trip.members[0].id, trip.members[0].id] }),
      expense(trip, { amount: 10.5 }),
      expense(trip, { amount: -1 }),
      expense(trip, { krwPerJpyE4: 0 }),
      expense(trip, { krwPerJpyE4: 9.12 }),
      expense(trip, { split: { kind: 'items', items: [{ id: 'i', name: 'x', quantity: 1, amount: 1, memberIds: [] }] } }),
      expense(trip, {
        split: { kind: 'items', items: [{ id: 'i', name: 'x', quantity: 1, amount: 1, memberIds: [other.members[0].id] }] },
      }),
    ]
    for (const e of bad) expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)).status).toBe(400)
    const e = expense(trip)
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${crypto.randomUUID()}`, e)).status).toBe(400)
  })
  it('같은 지출 ID로 다른 방 지출을 덮어쓸 수 없다', async () => {
    const admin = await loginAdmin()
    const a = await makeTrip(admin, 'A')
    const bTrip = await makeOtherTrip(admin)
    const e = expense(a.trip)
    await admin.call('PUT', `/api/trips/${a.trip.id}/expenses/${e.id}`, e)
    const { b } = await join(bTrip.tokens[0])
    const hijack = { ...e, payerId: bTrip.trip.members[0].id, participantIds: bTrip.trip.members.map((m) => m.id) }
    expect((await b.call('PUT', `/api/trips/${bTrip.trip.id}/expenses/${e.id}`, hijack)).status).toBe(404)
    expect((await b.call('DELETE', `/api/trips/${bTrip.trip.id}/expenses/${e.id}`)).status).toBe(404)
    const stillA = (await admin.call('GET', `/api/trips/${a.trip.id}/expenses`)).body as Expense[]
    expect(stillA[0].payerId).toBe(a.trip.members[0].id)
  })
})

describe('지출별 환율', () => {
  async function setup() {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const { b } = await join(tokens[0])
    return { trip, b }
  }
  it('보낸 환율이 없으면 환율 API 값을 기록', async () => {
    const { trip, b } = await setup()
    const e = expense(trip)
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)).body.krwPerJpyE4).toBe(82016)
  })
  it('화면에서 고친 환율(rateManual)은 그대로 기록', async () => {
    const { trip, b } = await setup()
    const e = expense(trip, { krwPerJpyE4: 91234, rateManual: true })
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)).body).toMatchObject({
      krwPerJpyE4: 91234,
      rateManual: true,
    })
  })
  it('환율 API 실패 → 이 방의 마지막 환율 → 없으면 직접 입력 요구', async () => {
    const { trip, b } = await setup()
    env.state.rate = null
    expect((await b.call('GET', `/api/trips/${trip.id}/rate`)).body).toEqual({ krwPerJpyE4: null, source: null, date: null })
    const first = expense(trip)
    const r = await b.call('PUT', `/api/trips/${trip.id}/expenses/${first.id}`, first)
    expect(r.status).toBe(400)
    expect(r.body.needRate).toBe(true)

    await b.call('PUT', `/api/trips/${trip.id}/expenses/${first.id}`, { ...first, krwPerJpyE4: 90000 })
    expect((await b.call('GET', `/api/trips/${trip.id}/rate`)).body).toEqual({ krwPerJpyE4: 90000, source: 'last', date: null })
    const second = expense(trip)
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${second.id}`, second)).body.krwPerJpyE4).toBe(90000)
  })
  it('GET rate: 환율 API 값', async () => {
    const { trip, b } = await setup()
    expect((await b.call('GET', `/api/trips/${trip.id}/rate`)).body).toEqual({
      krwPerJpyE4: 82016,
      source: 'api',
      date: '2026-12-09',
    })
  })
  it('원화 지출에는 환율을 저장하지 않는다', async () => {
    const { trip, b } = await setup()
    const e = expense(trip, { currency: 'KRW', krwPerJpyE4: 91234 })
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)).body.krwPerJpyE4).toBeUndefined()
  })
})

describe('영수증 사진', () => {
  async function setup() {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const { b } = await join(tokens[0])
    return { admin, trip, b }
  }
  it('업로드 → 지출에 첨부 → 목록에서 서명 URL', async () => {
    const { trip, b } = await setup()
    const up = await b.call('POST', `/api/trips/${trip.id}/receipts`, JPEG, jpegHeaders)
    expect(up.status).toBe(201)
    expect(up.body.path.startsWith(`${trip.id}/`)).toBe(true)
    const e = expense(trip, { receiptPath: up.body.path, receiptUrl: 'https://evil.test/x' })
    await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)
    const [got] = (await b.call('GET', `/api/trips/${trip.id}/expenses`)).body as Expense[]
    expect(got.receiptUrl).toBe(`https://signed.test/${up.body.path}?token=x`)
  })
  it('다른 방의 사진 경로는 붙일 수 없다', async () => {
    const { admin, trip, b } = await setup()
    const other = (await makeOtherTrip(admin)).trip
    const up = await admin.call('POST', `/api/trips/${other.id}/receipts`, JPEG, jpegHeaders)
    for (const receiptPath of [up.body.path, `${trip.id}/../${up.body.path}`, `${trip.id}/x.jpg`]) {
      const e = expense(trip, { receiptPath })
      expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)).status).toBe(400)
    }
  })
  it('JPEG가 아니면 거부', async () => {
    const { trip, b } = await setup()
    expect((await b.call('POST', `/api/trips/${trip.id}/receipts`, new Uint8Array([1, 2, 3]), jpegHeaders)).status).toBe(415)
    expect((await b.call('POST', `/api/trips/${trip.id}/receipts`, JPEG, { 'content-type': 'image/png' })).status).toBe(415)
  })
  it('지출을 지우면 사진도 지운다', async () => {
    const { trip, b } = await setup()
    const up = await b.call('POST', `/api/trips/${trip.id}/receipts`, JPEG, jpegHeaders)
    const e = expense(trip, { receiptPath: up.body.path })
    await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)
    await b.call('DELETE', `/api/trips/${trip.id}/expenses/${e.id}`)
    expect(env.files.has(up.body.path)).toBe(false)
  })
})

describe('영수증 비동기 분석', () => {
  const scan: ReceiptScan = {
    store: '居酒屋 とりまる',
    date: '2026-12-19',
    currency: 'JPY',
    items: [{ name: '生ビール', nameKo: '생맥주', quantity: 3, amount: 1650 }],
    adjustments: [{ label: '外税', labelKo: '소비세', kind: 'tax', amount: 165 }],
    total: 1815,
  }
  async function setup() {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const { b } = await join(tokens[0])
    return { admin, trip, b }
  }
  /** 사진만 올리고 금액 없이 저장 (올리는 사람은 여기서 끝) */
  async function photoOnly(trip: Trip, b: Browser, p: Partial<Expense> = {}) {
    const up = await b.call('POST', `/api/trips/${trip.id}/receipts`, JPEG, jpegHeaders)
    const e = expense(trip, { amount: null, store: '', receiptPath: up.body.path, ...p })
    const r = await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)
    return { e, r }
  }
  const get = async (b: Browser, trip: Trip, id: string) =>
    ((await b.call('GET', `/api/trips/${trip.id}/expenses`)).body as Expense[]).find((x) => x.id === id)!
  const cron = (secret: string | null = TEST_CRON_SECRET) =>
    browser().call('POST', '/api/internal/scan-due', {}, secret ? { 'x-cron-secret': secret } : {})

  it('사진만 저장 → 즉시 분석 → 완료: 가게명·금액·통화·날짜 채움', async () => {
    const { trip, b } = await setup()
    env.state.scanQueue.push({ ok: true, scan })
    const { e, r } = await photoOnly(trip, b)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ amount: null, scanStatus: 'pending' })
    expect(r.body.amountManual).toBeUndefined() // 내부 값은 응답에 없다
    await env.flush()
    expect(await get(b, trip, e.id)).toMatchObject({
      amount: 1815,
      currency: 'JPY',
      store: '居酒屋 とりまる',
      date: '2026-12-19',
      krwPerJpyE4: 82016,
      scanStatus: 'done',
      scanResult: scan,
    })
  })

  it('금액 없이는 사진이 있어야 저장된다, 정해진 금액은 지울 수 없다', async () => {
    const { trip, b } = await setup()
    const noPhoto = expense(trip, { amount: null })
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${noPhoto.id}`, noPhoto)).status).toBe(400)
    const e = expense(trip)
    await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, { ...e, amount: null })).status).toBe(400)
  })

  it('사람이 넣은 금액은 덮어쓰지 않는다 (가게명은 비어 있으면 채움)', async () => {
    const { trip, b } = await setup()
    env.state.scanQueue.push({ ok: true, scan })
    const { e } = await photoOnly(trip, b, { amount: 2000, currency: 'JPY', date: '2026-12-18' })
    await env.flush()
    expect(await get(b, trip, e.id)).toMatchObject({
      amount: 2000,
      date: '2026-12-18',
      store: '居酒屋 とりまる',
      scanStatus: 'done',
    })
  })

  it('분석 중에 사람이 금액을 고치면 그 금액이 남는다 (버전이 바뀌어 다시 읽고 반영)', async () => {
    const { trip, b } = await setup()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    env.deps.scanner = async () => {
      await gate
      return { ok: true, scan }
    }
    const { e } = await photoOnly(trip, b)
    const cur = await get(b, trip, e.id)
    await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, { ...cur, amount: 3000 })
    release()
    await env.flush()
    expect(await get(b, trip, e.id)).toMatchObject({ amount: 3000, store: '居酒屋 とりまる', scanStatus: 'done' })
  })

  it('한도 초과(429)는 지수 백오프로 다시 시도하고, 최대 횟수면 확인 필요', async () => {
    const { trip, b } = await setup()
    env.state.scanResult = { ok: false, reason: 'rate_limit' }
    const { e } = await photoOnly(trip, b)
    await env.flush()
    expect(await get(b, trip, e.id)).toMatchObject({ scanStatus: 'pending', scanError: 'rate_limit' })
    expect(env.expenseRow(e.id)!.scanNextAt!.getTime() - env.deps.now().getTime()).toBe(backoffMs(1))

    // 차례가 되기 전에는 cron이 가져가지 않는다
    expect((await cron()).body).toEqual({ claimed: 0 })
    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
      env.advance(backoffMs(attempt - 1))
      expect((await cron()).body).toEqual({ claimed: 1 })
      await env.flush()
    }
    expect(env.state.scanned).toHaveLength(MAX_ATTEMPTS)
    expect(await get(b, trip, e.id)).toMatchObject({ scanStatus: 'needs_review', scanError: 'rate_limit', amount: null })
    env.advance(60 * 60_000)
    expect((await cron()).body).toEqual({ claimed: 0 })
  })

  it('읽지 못함은 2번까지만, 그다음 확인 필요 → 사람이 금액을 넣으면 완료', async () => {
    const { trip, b } = await setup()
    env.state.scanResult = { ok: false, reason: 'unreadable' }
    const { e } = await photoOnly(trip, b)
    await env.flush()
    env.advance(backoffMs(1))
    await cron()
    await env.flush()
    const cur = await get(b, trip, e.id)
    expect(cur).toMatchObject({ scanStatus: 'needs_review', scanError: 'unreadable' })
    const fixed = await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, { ...cur, amount: 1200 })
    expect(fixed.body).toMatchObject({ amount: 1200, scanStatus: 'done' })
  })

  it('확인 필요에서 다시 인식: 같은 사진으로 바로 다시 분석 (분석 중이면 409)', async () => {
    const { trip, b } = await setup()
    env.state.scanResult = { ok: false, reason: 'unavailable' }
    const { e } = await photoOnly(trip, b)
    await env.flush()
    expect((await get(b, trip, e.id)).scanStatus).toBe('needs_review')
    env.state.scanResult = { ok: true, scan }
    expect((await b.call('POST', `/api/trips/${trip.id}/expenses/${e.id}/rescan`)).status).toBe(202)
    expect((await b.call('POST', `/api/trips/${trip.id}/expenses/${e.id}/rescan`)).status).toBe(409)
    await env.flush()
    expect(await get(b, trip, e.id)).toMatchObject({ scanStatus: 'done', amount: 1815 })
  })

  it('같은 지출을 동시에 두 번 분석하지 않고, 죽은 분석은 잠금이 풀린 뒤 다시 가져간다', async () => {
    const { trip, b } = await setup()
    env.deps.scanner = () => new Promise(() => {}) // 끝나지 않는 분석 (함수가 중간에 죽은 경우)
    await photoOnly(trip, b)
    expect((await cron()).body).toEqual({ claimed: 0 }) // 이미 분석 중
    env.advance(LEASE_MS + 1)
    expect((await cron()).body).toEqual({ claimed: 1 })
  })

  it('오래 걸린 첫 분석이 잠금이 풀린 뒤에 끝나면, 다시 가져간 분석의 결과만 남는다 (늦은 결과는 버림)', async () => {
    const { trip, b } = await setup()
    let releaseSlow!: () => void
    const slowGate = new Promise<void>((r) => (releaseSlow = r))
    let calls = 0
    env.deps.scanner = async () => {
      calls++
      if (calls === 1) {
        await slowGate // 첫 분석: 아주 오래 걸림
        return { ok: true, scan: { ...scan, store: '늦은 결과', total: 9999 } }
      }
      return { ok: true, scan }
    }
    const { e } = await photoOnly(trip, b)
    expect((await cron()).body).toEqual({ claimed: 0 }) // 첫 분석이 아직 잡고 있음
    env.advance(LEASE_MS + 1)
    expect((await cron()).body).toEqual({ claimed: 1 }) // 잠금이 풀려 다시 가져감
    releaseSlow()
    await env.flush()
    expect(calls).toBe(2)
    expect(await get(b, trip, e.id)).toMatchObject({ store: scan.store, amount: scan.total, scanStatus: 'done' })
  })

  it('cron 엔드포인트: 비밀 헤더가 맞아야 하고, 한 번에 3건까지', async () => {
    const { trip, b } = await setup()
    env.deps.scanner = null
    for (let i = 0; i < 5; i++) await photoOnly(trip, b)
    env.deps.scanner = async () => ({ ok: true, scan })
    expect((await cron(null)).status).toBe(401)
    expect((await cron('x'.repeat(40))).status).toBe(401)
    // 키가 없을 때 저장한 지출은 확인 필요 → cron 대상이 아니다
    expect((await cron()).body).toEqual({ claimed: 0 })
    for (const x of (await b.call('GET', `/api/trips/${trip.id}/expenses`)).body as Expense[])
      await b.call('POST', `/api/trips/${trip.id}/expenses/${x.id}/rescan`)
    await env.flush()
    expect(((await b.call('GET', `/api/trips/${trip.id}/expenses`)).body as Expense[]).every((x) => x.scanStatus === 'done')).toBe(true)
  })

  it('CRON_SECRET이 없으면 내부 엔드포인트는 없는 경로', async () => {
    env.deps.config.cronSecret = null
    expect((await cron()).status).toBe(404)
  })

  it('앱을 열 때 깨우기: 그 방의 밀린 분석만 2건까지', async () => {
    const { admin, trip, b } = await setup()
    env.state.scanResult = { ok: false, reason: 'network' }
    for (let i = 0; i < 3; i++) await photoOnly(trip, b)
    await env.flush()
    const other = await makeOtherTrip(admin)
    const ob = (await join(other.tokens[0])).b
    await photoOnly(other.trip, ob)
    await env.flush()
    env.advance(backoffMs(1))
    expect((await b.call('POST', `/api/trips/${trip.id}/scans/kick`)).body).toEqual({ claimed: 2 })
    expect((await b.call('POST', `/api/trips/${other.trip.id}/scans/kick`)).status).toBe(404) // 다른 방
    expect((await browser().call('POST', `/api/trips/${trip.id}/scans/kick`)).status).toBe(401)
  })

  it('새 사진으로 바꾸면 다시 대기부터', async () => {
    const { trip, b } = await setup()
    env.state.scanQueue.push({ ok: true, scan })
    const { e } = await photoOnly(trip, b)
    await env.flush()
    const up = await b.call('POST', `/api/trips/${trip.id}/receipts`, JPEG, jpegHeaders)
    const cur = await get(b, trip, e.id)
    const r = await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, { ...cur, receiptPath: up.body.path })
    expect(r.body.scanStatus).toBe('pending')
    expect(r.body.scanResult).toBeUndefined()
  })
})

describe('라우팅', () => {
  it('vercel rewrite 형식(?__path=)도 같은 라우팅', async () => {
    const admin = await loginAdmin()
    const { trip } = await makeTrip(admin)
    expect((await admin.call('GET', `/api?__path=trips/${trip.id}`)).body.id).toBe(trip.id)
  })
})

describe('보안 리뷰 (사진 경로·상한·정리·멤버 삭제 경합)', () => {
  async function setup() {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const { b } = await join(tokens[0])
    return { admin, trip, b }
  }
  const upload = async (b: Browser, trip: Trip) =>
    (await b.call('POST', `/api/trips/${trip.id}/receipts`, JPEG, jpegHeaders)).body.path as string

  it('다른 지출에 붙은 사진 경로는 쓸 수 없다 (그 지출을 지워 사진이 사라지는 것 방지)', async () => {
    const { trip, b } = await setup()
    const path = await upload(b, trip)
    const a = expense(trip, { receiptPath: path })
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${a.id}`, a)).status).toBe(200)
    const other = expense(trip, { receiptPath: path })
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${other.id}`, other)).status).toBe(409)
    // 이미 있는 지출을 고쳐서 가리키는 것도
    const c = expense(trip)
    await b.call('PUT', `/api/trips/${trip.id}/expenses/${c.id}`, c)
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${c.id}`, { ...c, receiptPath: path })).status).toBe(409)
    // 같은 지출을 다시 저장하는 것은 괜찮다
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${a.id}`, { ...a, store: '바꿈' })).status).toBe(200)
  })

  it('방마다 하루 분석 시도 상한에 닿으면 더 가져가지 않고 대기로 남긴다 (다음 날 이어서)', async () => {
    const { trip, b } = await setup()
    env.scanUsage.set(`${trip.id}:2026-12-18`, DAILY_SCAN_CAP)
    const e = expense(trip, { amount: null, store: '', receiptPath: await upload(b, trip) })
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)).status).toBe(200)
    await env.flush()
    expect(env.state.scanned).toHaveLength(0)
    expect(env.expenseRow(e.id)!.scanStatus).toBe('pending')
    env.advance(24 * 3600_000)
    expect((await b.call('POST', `/api/trips/${trip.id}/scans/kick`)).body.claimed).toBe(1)
    await env.flush()
    expect(env.state.scanned).toHaveLength(1)
    expect(env.scanUsage.get(`${trip.id}:2026-12-19`)).toBe(1)
  })

  it('지출에 붙지 않은 사진은 24시간 뒤 cron 호출 때 지운다 (붙은 사진은 남긴다)', async () => {
    const { trip, b } = await setup()
    const kept = await upload(b, trip)
    const orphan = await upload(b, trip)
    const e = expense(trip, { receiptPath: kept })
    await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)
    const cron = () => browser().call('POST', '/api/internal/scan-due', undefined, { 'x-cron-secret': TEST_CRON_SECRET })

    await cron()
    await env.flush()
    expect(env.files.has(orphan)).toBe(true) // 아직 24시간 전

    env.advance(ORPHAN_RECEIPT_MS + 60_000) // 정각 + 1분 (정리하는 분)
    await cron()
    await env.flush()
    expect(env.files.has(orphan)).toBe(false)
    expect(env.files.has(kept)).toBe(true)
  })

  it('멤버 삭제와 지출 저장이 엇갈려도(검사 뒤 저장) 결제자는 지워지지 않는다: 409', async () => {
    const { admin, trip, b } = await setup()
    const target = trip.members[2]
    const repo = env.deps.repo
    const list = repo.listExpenses.bind(repo)
    // 삭제 전 검사가 끝난 직후에 그 멤버가 결제한 지출이 저장되는 경우
    repo.listExpenses = async (tripId) => {
      const before = await list(tripId)
      const e = expense(trip, { payerId: target.id })
      await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)
      return before
    }
    expect((await admin.call('DELETE', `/api/trips/${trip.id}/members/${target.id}`)).status).toBe(409)
    repo.listExpenses = list
    expect((await admin.call('GET', `/api/trips/${trip.id}`)).body.members.map((m: { id: string }) => m.id)).toContain(target.id)
  })
})

describe('일자별 환율', () => {
  async function setup() {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const { b } = await join(tokens[0])
    return { trip, b }
  }
  const put = (b: Browser, trip: Trip, e: Expense) => b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)
  const scan: ReceiptScan = { store: '松屋', date: '2026-12-16', currency: 'JPY', items: [], adjustments: [], total: 890 }

  it('지출 날짜의 환율을 쓰고, 지난 날짜는 DB에 캐시한다 (같은 날짜는 다시 부르지 않음)', async () => {
    const { trip, b } = await setup()
    env.state.ratesByDate['2026-12-15'] = { krwPerJpyE4: 80000, date: '2026-12-15' }
    const a = expense(trip, { date: '2026-12-15', krwPerJpyE4: 99999 }) // 자동 환율(화면 값)은 날짜 환율로 바뀐다
    expect((await put(b, trip, a)).body.krwPerJpyE4).toBe(80000)
    expect(env.state.rateCalls).toEqual(['2026-12-15'])
    const c = expense(trip, { date: '2026-12-15' })
    expect((await put(b, trip, c)).body.krwPerJpyE4).toBe(80000)
    expect((await b.call('GET', `/api/trips/${trip.id}/rate?date=2026-12-15`)).body).toEqual({
      krwPerJpyE4: 80000,
      source: 'cache',
      date: '2026-12-15',
    })
    expect(env.state.rateCalls).toEqual(['2026-12-15'])
  })

  it('주말이면 환율 API가 준 직전 공표일을 함께 기록한다', async () => {
    const { trip, b } = await setup()
    env.state.ratesByDate['2026-12-13'] = { krwPerJpyE4: 81111, date: '2026-12-11' } // 일요일 → 금요일 값
    expect((await b.call('GET', `/api/trips/${trip.id}/rate?date=2026-12-13`)).body).toEqual({
      krwPerJpyE4: 81111,
      source: 'api',
      date: '2026-12-11',
    })
    expect((await b.call('GET', `/api/trips/${trip.id}/rate?date=2026-12-13`)).body.source).toBe('cache')
  })

  it('오늘 날짜는 캐시하지 않고, 미래 날짜는 최신 환율을 쓴다', async () => {
    const { trip, b } = await setup()
    await put(b, trip, expense(trip, { date: '2026-12-18' }))
    await put(b, trip, expense(trip, { date: '2026-12-18' }))
    await put(b, trip, expense(trip, { date: '2026-12-25' }))
    expect(env.state.rateCalls).toEqual(['2026-12-18', '2026-12-18', undefined])
  })

  it('날짜를 고치면 환율도 그 날짜로, 사람이 고친 환율은 날짜를 바꿔도 그대로', async () => {
    const { trip, b } = await setup()
    env.state.ratesByDate['2026-12-16'] = { krwPerJpyE4: 79000, date: '2026-12-16' }
    const e = expense(trip, { date: '2026-12-15' })
    await put(b, trip, e)
    expect((await put(b, trip, { ...e, date: '2026-12-16' })).body.krwPerJpyE4).toBe(79000)
    const m = expense(trip, { date: '2026-12-15', krwPerJpyE4: 91234, rateManual: true })
    await put(b, trip, m)
    expect((await put(b, trip, { ...m, date: '2026-12-16' })).body.krwPerJpyE4).toBe(91234)
    // 자동으로 되돌리면 다시 날짜 환율
    expect((await put(b, trip, { ...m, date: '2026-12-16', rateManual: false })).body).toMatchObject({ krwPerJpyE4: 79000 })
  })

  it('분석으로 날짜가 바뀌면 환율도 영수증 날짜로 갱신, 사람이 고친 환율은 그대로', async () => {
    const { trip, b } = await setup()
    env.state.ratesByDate['2026-12-16'] = { krwPerJpyE4: 79000, date: '2026-12-16' }
    env.state.scanResult = { ok: true, scan }
    const up = async () => (await b.call('POST', `/api/trips/${trip.id}/receipts`, JPEG, jpegHeaders)).body.path as string

    const auto = expense(trip, { amount: null, store: '', date: '2026-12-18', receiptPath: await up() })
    await put(b, trip, auto)
    const manual = expense(trip, { amount: null, store: '', date: '2026-12-18', krwPerJpyE4: 91234, rateManual: true, receiptPath: await up() })
    await put(b, trip, manual)
    await env.flush()

    const list = (await b.call('GET', `/api/trips/${trip.id}/expenses`)).body as Expense[]
    expect(list.find((x) => x.id === auto.id)).toMatchObject({ date: '2026-12-16', amount: 890, krwPerJpyE4: 79000, scanStatus: 'done' })
    expect(list.find((x) => x.id === manual.id)).toMatchObject({ date: '2026-12-16', amount: 890, krwPerJpyE4: 91234 })
  })
})

describe('송금 완료 체크', () => {
  /** 가(members[0])가 40000원을 냄 → 나·다·라가 가에게 10000원씩 */
  async function setup() {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const phones = []
    for (const t of tokens) phones.push((await join(t)).b)
    const [ga] = phones
    const e = expense(trip, { amount: 40000, currency: 'KRW', krwPerJpyE4: undefined })
    expect((await ga.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)).status).toBe(200)
    const [A, B, C] = trip.members.map((m) => m.id)
    return { admin, trip, phones, e, A, B, C }
  }
  const sent = (b: Browser, trip: Trip, fromId: string, toId: string, amountKrw: number) =>
    b.call('POST', `/api/trips/${trip.id}/payments`, { fromId, toId, amountKrw })

  it('보낸 사람이 보냈어요 → 받는 사람이 받았어요 → 완료', async () => {
    const { trip, phones, A, B } = await setup()
    const r = await sent(phones[1], trip, B, A, 10000)
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ fromId: B, toId: A, amountKrw: 10000, status: 'sent' })
    // 보낸 사람은 '받았어요'를 할 수 없다
    expect((await phones[1].call('POST', `/api/trips/${trip.id}/payments/${r.body.id}/receive`)).status).toBe(403)
    expect((await phones[0].call('POST', `/api/trips/${trip.id}/payments/${r.body.id}/receive`)).status).toBe(204)
    const list = (await phones[2].call('GET', `/api/trips/${trip.id}/payments`)).body
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ status: 'received' })
    expect(list[0].receivedAt).toBeTruthy()
  })

  it('남은 송금과 금액이 다르거나, 다른 사람 송금을 보냈다고 하면 거절', async () => {
    const { trip, phones, A, B, C } = await setup()
    expect((await sent(phones[1], trip, B, A, 9999)).status).toBe(409)
    expect((await sent(phones[1], trip, A, B, 10000)).status).toBe(403)
    expect((await sent(phones[2], trip, B, A, 10000)).status).toBe(403)
    expect((await sent(phones[1], trip, B, C, 10000)).status).toBe(409)
  })

  it('보냈어요를 동시에 두 번 눌러도 한 번만 기록된다', async () => {
    const { trip, phones, A, B } = await setup()
    const rs = await Promise.all([sent(phones[1], trip, B, A, 10000), sent(phones[1], trip, B, A, 10000)])
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409])
    expect((await phones[1].call('GET', `/api/trips/${trip.id}/payments`)).body).toHaveLength(1)
  })

  it('취소: 받기 전에는 보낸 사람이, 받은 뒤에는 받는 사람이 먼저 받음 취소', async () => {
    const { trip, phones, A, B } = await setup()
    const id = (await sent(phones[1], trip, B, A, 10000)).body.id
    expect((await phones[0].call('DELETE', `/api/trips/${trip.id}/payments/${id}`)).status).toBe(403)
    expect((await phones[1].call('DELETE', `/api/trips/${trip.id}/payments/${id}`)).status).toBe(204)

    const id2 = (await sent(phones[1], trip, B, A, 10000)).body.id
    await phones[0].call('POST', `/api/trips/${trip.id}/payments/${id2}/receive`)
    expect((await phones[1].call('DELETE', `/api/trips/${trip.id}/payments/${id2}`)).status).toBe(409)
    expect((await phones[0].call('POST', `/api/trips/${trip.id}/payments/${id2}/unreceive`)).status).toBe(204)
    expect((await phones[1].call('DELETE', `/api/trips/${trip.id}/payments/${id2}`)).status).toBe(204)
    expect((await phones[1].call('GET', `/api/trips/${trip.id}/payments`)).body).toEqual([])
  })

  it('관리자는 누구 송금이든 처리할 수 있다', async () => {
    const { admin, trip, A, B } = await setup()
    const id = (await sent(admin, trip, B, A, 10000)).body.id
    expect((await admin.call('POST', `/api/trips/${trip.id}/payments/${id}/receive`)).status).toBe(204)
    expect((await admin.call('DELETE', `/api/trips/${trip.id}/payments/${id}`)).status).toBe(204)
  })

  it('송금 뒤 지출이 바뀌어도 기록 금액은 그대로이고, 늘어난 차액만 새로 보낼 수 있다', async () => {
    const { trip, phones, e, A, B } = await setup()
    await sent(phones[1], trip, B, A, 10000)
    // 지출이 40000 → 44000: 나는 1000원을 더 보내야 한다
    await phones[0].call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, { ...e, amount: 44000 })
    expect((await sent(phones[1], trip, B, A, 11000)).status).toBe(409)
    expect((await sent(phones[1], trip, B, A, 1000)).status).toBe(201)
    const amounts = ((await phones[1].call('GET', `/api/trips/${trip.id}/payments`)).body as { amountKrw: number }[]).map(
      (p) => p.amountKrw,
    )
    expect(amounts).toEqual([10000, 1000])
  })

  it('송금 기록이 있는 멤버는 지울 수 없다', async () => {
    const { admin, trip, phones, A, B } = await setup()
    await sent(phones[1], trip, B, A, 10000)
    // 지출에서 빼더라도 송금 기록이 남아 있으면 409
    const repo = env.deps.repo
    repo.listExpenses = async () => []
    expect((await admin.call('DELETE', `/api/trips/${trip.id}/members/${B}`)).status).toBe(409)
  })
})

describe('정산 마무리·초기화 (관리자 비밀번호)', () => {
  async function setup() {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const phones = []
    for (const t of tokens) phones.push((await join(t)).b)
    const [A, B] = trip.members.map((m) => m.id)
    const path = (await phones[0].call('POST', `/api/trips/${trip.id}/receipts`, JPEG, jpegHeaders)).body.path as string
    const e = expense(trip, { amount: 40000, currency: 'KRW', krwPerJpyE4: undefined, receiptPath: path })
    await phones[0].call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)
    await phones[1].call('POST', `/api/trips/${trip.id}/payments`, { fromId: B, toId: A, amountKrw: 10000 })
    return { admin, trip, phones, e, path }
  }
  const post = (b: Browser, trip: Trip, what: 'close' | 'reset', password?: string) =>
    b.call('POST', `/api/trips/${trip.id}/${what}`, password === undefined ? undefined : { password })

  it('친구는 비밀번호를 알아도 할 수 없고, 관리자도 비밀번호가 틀리면 거절', async () => {
    const { admin, trip, phones } = await setup()
    for (const what of ['close', 'reset'] as const) {
      expect((await post(phones[1], trip, what, TEST_PASSWORD)).status).toBe(403)
      expect((await post(admin, trip, what, 'wrong')).status).toBe(403)
      expect((await post(admin, trip, what)).status).toBe(403)
    }
    expect((await admin.call('GET', `/api/trips/${trip.id}/expenses`)).body).toHaveLength(1)
    expect((await admin.call('GET', `/api/trips/${trip.id}/archives`)).body).toEqual([])
  })

  it('틀린 비밀번호는 로그인과 같은 잠금에 걸린다', async () => {
    const { admin, trip } = await setup()
    env.advance(1000) // 로그인 성공 뒤의 실패만 센다
    for (let i = 0; i < 5; i++) expect((await post(admin, trip, 'reset', 'wrong')).status).toBe(403)
    expect((await post(admin, trip, 'reset', TEST_PASSWORD)).status).toBe(429)
    expect((await admin.call('GET', `/api/trips/${trip.id}/expenses`)).body).toHaveLength(1)
  })

  it('마무리: 그 시점의 멤버·지출·송금 기록을 저장하고 모두 볼 수 있다 (사진 경로는 넣지 않는다)', async () => {
    const { admin, trip, phones, e } = await setup()
    const r = await post(admin, trip, 'close', TEST_PASSWORD)
    expect(r.status).toBe(201)
    const list = (await phones[2].call('GET', `/api/trips/${trip.id}/archives`)).body
    expect(list).toHaveLength(1)
    expect(list[0].trip.members).toHaveLength(4)
    expect(list[0].expenses).toEqual([expect.objectContaining({ id: e.id, amount: 40000 })])
    expect(list[0].expenses[0].receiptPath).toBeUndefined()
    expect(list[0].payments).toEqual([expect.objectContaining({ amountKrw: 10000, status: 'sent' })])
    // 마무리해도 지금 정산은 그대로
    expect((await admin.call('GET', `/api/trips/${trip.id}/expenses`)).body).toHaveLength(1)
  })

  it('정산할 지출이 없으면 마무리하지 않는다', async () => {
    const admin = await loginAdmin()
    const { trip } = await makeTrip(admin)
    expect((await post(admin, trip, 'close', TEST_PASSWORD)).status).toBe(400)
  })

  it('초기화: 지출·송금 기록·사진을 지우고 방·멤버·마무리한 정산은 남긴다', async () => {
    const { admin, trip, phones, path } = await setup()
    await post(admin, trip, 'close', TEST_PASSWORD)
    expect((await post(admin, trip, 'reset', TEST_PASSWORD)).status).toBe(200)
    expect((await phones[1].call('GET', `/api/trips/${trip.id}/expenses`)).body).toEqual([])
    expect((await phones[1].call('GET', `/api/trips/${trip.id}/payments`)).body).toEqual([])
    expect(env.files.has(path)).toBe(false)
    expect((await phones[1].call('GET', `/api/trips/${trip.id}`)).body.members).toHaveLength(4)
    expect((await phones[1].call('GET', `/api/trips/${trip.id}/archives`)).body).toHaveLength(1)
    // 친구 로그인도 그대로라 바로 다시 쓸 수 있다
    const e2 = expense(trip, { amount: 1000, currency: 'KRW', krwPerJpyE4: undefined })
    expect((await phones[1].call('PUT', `/api/trips/${trip.id}/expenses/${e2.id}`, e2)).status).toBe(200)
  })

  it('다른 방의 데이터는 건드리지 않는다', async () => {
    const { admin, trip } = await setup()
    const other = await makeOtherTrip(admin)
    const o = expense(other.trip, { amount: 500, currency: 'KRW', krwPerJpyE4: undefined })
    await admin.call('PUT', `/api/trips/${other.trip.id}/expenses/${o.id}`, o)
    await post(admin, trip, 'reset', TEST_PASSWORD)
    expect((await admin.call('GET', `/api/trips/${other.trip.id}/expenses`)).body).toHaveLength(1)
  })
})

describe('여행방 여러 개', () => {
  it('친구는 초대받은 방만 목록에 보이고, 두 방에 초대받으면 한 브라우저에서 둘 다 들어간다', async () => {
    const admin = await loginAdmin()
    const a = await makeTrip(admin, 'A', ['가', '나'])
    const b = (await admin.call('POST', '/api/trips', { name: 'B' })).body as Trip
    const c = (await admin.call('POST', '/api/trips', { name: 'C' })).body as Trip
    const tokB = (await admin.call('POST', `/api/trips/${b.id}/members`, { name: '나' })).body.token
    void c

    const phone = (await join(a.tokens[1])).b
    expect(((await phone.call('GET', '/api/trips')).body as Trip[]).map((t) => t.name)).toEqual(['A'])
    await join(tokB, phone)
    expect(((await phone.call('GET', '/api/trips')).body as Trip[]).map((t) => t.name).sort()).toEqual(['A', 'B'])
    expect((await phone.call('GET', `/api/trips/${a.trip.id}`)).status).toBe(200)
    expect((await phone.call('GET', `/api/trips/${b.id}`)).status).toBe(200)
    expect((await phone.call('GET', `/api/trips/${c.id}`)).status).toBe(404)
    const session = (await phone.call('GET', '/api/session')).body
    expect(session.members.map((x: { tripId: string }) => x.tripId).sort()).toEqual([a.trip.id, b.id].sort())
  })

  it('방마다 그 방의 멤버로 동작한다 (다른 방 멤버 이름으로 송금 처리 불가)', async () => {
    const admin = await loginAdmin()
    const a = await makeTrip(admin, 'A', ['가', '나'])
    const b = await makeOtherTrip(admin, 'B', ['가', '나'])
    const phone = (await join(a.tokens[1])).b
    await join(b.tokens[0], phone)
    const e = expense(b.trip, { amount: 2000, currency: 'KRW', krwPerJpyE4: undefined, participantIds: b.trip.members.map((m) => m.id) })
    await admin.call('PUT', `/api/trips/${b.trip.id}/expenses/${e.id}`, e)
    // B에서 이 폰은 '가'(결제자, 받는 쪽)라 '나'의 송금을 보냈다고 할 수 없다
    const [ga, na] = b.trip.members.map((m) => m.id)
    expect((await phone.call('POST', `/api/trips/${b.trip.id}/payments`, { fromId: na, toId: ga, amountKrw: 1000 })).status).toBe(403)
  })

  it('같은 방 링크를 다시 쓰면(재발급) 그 방 세션만 바뀌고 다른 방 세션은 남는다', async () => {
    const admin = await loginAdmin()
    const a = await makeTrip(admin, 'A', ['가', '나'])
    const b = await makeOtherTrip(admin, 'B', ['가'])
    const phone = (await join(a.tokens[1])).b
    await join(b.tokens[0], phone)
    const again = (await admin.call('POST', `/api/trips/${a.trip.id}/members/${a.trip.members[1].id}/invite`)).body.token
    expect((await phone.call('GET', `/api/trips/${a.trip.id}`)).status).toBe(404) // 재발급으로 끊김
    expect((await phone.call('GET', `/api/trips/${b.trip.id}`)).status).toBe(200)
    await join(again, phone)
    expect((await phone.call('GET', `/api/trips/${a.trip.id}`)).status).toBe(200)
    expect((await phone.call('GET', '/api/session')).body.members).toHaveLength(2)
  })

  it('로그아웃하면 모든 방 세션이 끊긴다', async () => {
    const admin = await loginAdmin()
    const a = await makeTrip(admin, 'A', ['가'])
    const b = await makeOtherTrip(admin, 'B', ['가'])
    const phone = (await join(a.tokens[0])).b
    await join(b.tokens[0], phone)
    await phone.call('POST', '/api/logout')
    expect((await phone.call('GET', '/api/session')).body).toEqual({ admin: false, members: [] })
  })
})

describe('여행방 삭제 (관리자 비밀번호)', () => {
  async function setup() {
    const admin = await loginAdmin()
    const { trip, tokens } = await makeTrip(admin)
    const phones = []
    for (const t of tokens) phones.push((await join(t)).b)
    const [A, B] = trip.members.map((m) => m.id)
    const kept = (await phones[0].call('POST', `/api/trips/${trip.id}/receipts`, JPEG, jpegHeaders)).body.path as string
    const orphan = (await phones[0].call('POST', `/api/trips/${trip.id}/receipts`, JPEG, jpegHeaders)).body.path as string
    const e = expense(trip, { amount: 40000, currency: 'KRW', krwPerJpyE4: undefined, receiptPath: kept })
    await phones[0].call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)
    await phones[1].call('POST', `/api/trips/${trip.id}/payments`, { fromId: B, toId: A, amountKrw: 10000 })
    await admin.call('POST', `/api/trips/${trip.id}/close`, { password: TEST_PASSWORD })
    return { admin, trip, phones, kept, orphan }
  }
  const del = (b: Browser, trip: Trip, password?: string) =>
    b.call('DELETE', `/api/trips/${trip.id}`, password === undefined ? undefined : { password })

  it('친구는 못 하고, 관리자도 비밀번호가 틀리면 거절', async () => {
    const { admin, trip, phones } = await setup()
    expect((await del(phones[0], trip, TEST_PASSWORD)).status).toBe(403)
    expect((await del(admin, trip, 'wrong')).status).toBe(403)
    expect((await del(admin, trip)).status).toBe(403)
    expect((await admin.call('GET', `/api/trips/${trip.id}`)).status).toBe(200)
  })

  it('방·지출·송금 기록·마무리한 정산·사진(지출에 안 붙은 것까지)을 모두 지우고 친구는 더 못 들어간다', async () => {
    const { admin, trip, phones, kept, orphan } = await setup()
    expect((await del(admin, trip, TEST_PASSWORD)).status).toBe(204)
    expect((await admin.call('GET', '/api/trips')).body).toEqual([])
    expect((await admin.call('GET', `/api/trips/${trip.id}`)).status).toBe(404)
    expect(env.files.has(kept)).toBe(false)
    expect(env.files.has(orphan)).toBe(false)
    expect((await phones[1].call('GET', `/api/trips/${trip.id}/expenses`)).status).toBe(401)
    expect((await phones[1].call('GET', '/api/session')).body).toEqual({ admin: false, members: [] })
    expect((await del(admin, trip, TEST_PASSWORD)).status).toBe(404)
  })

  it('다른 방은 그대로', async () => {
    const { admin, trip } = await setup()
    const other = await makeOtherTrip(admin)
    const o = expense(other.trip, { amount: 500, currency: 'KRW', krwPerJpyE4: undefined })
    await admin.call('PUT', `/api/trips/${other.trip.id}/expenses/${o.id}`, o)
    await del(admin, trip, TEST_PASSWORD)
    expect((await admin.call('GET', `/api/trips/${other.trip.id}/expenses`)).body).toHaveLength(1)
    expect((await admin.call('GET', '/api/trips')).body).toHaveLength(1)
  })
})
