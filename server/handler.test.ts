import { beforeEach, describe, expect, it } from 'vitest'
import type { Expense, Trip } from '../src/lib/types'
import { LOCK_MS } from './auth'
import { handle } from './handler'
import { TEST_PASSWORD, memoryDeps } from './memory'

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
    expect((await anon.call('GET', '/api/session')).body).toEqual({ admin: false, member: null })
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
      member: { tripId: trip.id, memberId: trip.members[1].id, name: '나' },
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
      member: { tripId: trip.id, memberId: trip.members[1].id, name: '나' },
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
  it('여행방은 하나만: 이미 있으면 409 (관리자도)', async () => {
    const admin = await loginAdmin()
    expect((await admin.call('POST', '/api/trips', { name: 'A', adminName: '영범' })).status).toBe(201)
    expect((await admin.call('POST', '/api/trips', { name: 'B', adminName: '영범' })).status).toBe(409)
    expect((await admin.call('GET', '/api/trips')).body).toHaveLength(1)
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
    expect((await b.call('GET', '/api/trips')).status).toBe(403)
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
  it('화면에서 고친 환율은 그대로 기록', async () => {
    const { trip, b } = await setup()
    const e = expense(trip, { krwPerJpyE4: 91234 })
    expect((await b.call('PUT', `/api/trips/${trip.id}/expenses/${e.id}`, e)).body.krwPerJpyE4).toBe(91234)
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
  it('인식: 이 방에 올린 사진만 읽고, 결과(성공·실패)를 그대로 돌려준다', async () => {
    const { admin, trip, b } = await setup()
    const up = await b.call('POST', `/api/trips/${trip.id}/receipts`, JPEG, jpegHeaders)
    env.state.scanResult = { ok: false, reason: 'rate_limit' }
    expect((await b.call('POST', `/api/trips/${trip.id}/receipts/scan`, { path: up.body.path })).body).toEqual({
      ok: false,
      reason: 'rate_limit',
    })
    expect(env.state.scanned).toEqual([JPEG.length])

    // 다른 방 사진 경로 → 400, 다른 방 URL → 404, 없는 사진 → 404
    const other = (await makeOtherTrip(admin)).trip
    const otherUp = await admin.call('POST', `/api/trips/${other.id}/receipts`, JPEG, jpegHeaders)
    expect((await b.call('POST', `/api/trips/${trip.id}/receipts/scan`, { path: otherUp.body.path })).status).toBe(400)
    expect((await b.call('POST', `/api/trips/${other.id}/receipts/scan`, { path: otherUp.body.path })).status).toBe(404)
    const missing = `${trip.id}/${crypto.randomUUID()}.jpg`
    expect((await b.call('POST', `/api/trips/${trip.id}/receipts/scan`, { path: missing })).status).toBe(404)
    expect(env.state.scanned).toHaveLength(1)
  })
  it('인식: GEMINI_API_KEY가 없으면 unavailable (직접 입력으로)', async () => {
    const { trip, b } = await setup()
    const up = await b.call('POST', `/api/trips/${trip.id}/receipts`, JPEG, jpegHeaders)
    env.deps.scanner = null
    expect((await b.call('POST', `/api/trips/${trip.id}/receipts/scan`, { path: up.body.path })).body).toEqual({
      ok: false,
      reason: 'unavailable',
    })
  })
  it('인식: 세션 없으면 401', async () => {
    const { trip } = await setup()
    expect((await browser().call('POST', `/api/trips/${trip.id}/receipts/scan`, { path: 'x' })).status).toBe(401)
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

describe('라우팅', () => {
  it('vercel rewrite 형식(?__path=)도 같은 라우팅', async () => {
    const admin = await loginAdmin()
    const { trip } = await makeTrip(admin)
    expect((await admin.call('GET', `/api?__path=trips/${trip.id}`)).body.id).toBe(trip.id)
  })
})
