import type { NewTrip } from '.'
import type { ScanResult } from '../lib/receipt'
import { newId } from '../lib/id'
import type { Expense, Trip } from '../lib/types'

const KEY = 'trip-split:mock'

interface Db {
  trips: Record<string, Trip>
  expenses: Record<string, Expense[]>
}

export const DEMO_TRIP_ID = 'demo'

function seed(): Db {
  const members = [
    { id: 'm1', name: '영범' },
    { id: 'm2', name: '지훈' },
    { id: 'm3', name: '수진' },
    { id: 'm4', name: '민아' },
  ]
  const all = members.map((m) => m.id)
  const e = (p: Partial<Expense> & Pick<Expense, 'id' | 'payerId' | 'store' | 'date' | 'amount'>): Expense => ({
    currency: 'JPY',
    participantIds: all,
    split: { kind: 'equal' },
    createdAt: `${p.date}T12:00:00Z`,
    ...p,
  })
  return {
    trips: { [DEMO_TRIP_ID]: { id: DEMO_TRIP_ID, name: '도쿄 3박 4일', members, krwPerJpyE4: 91200 } },
    expenses: {
      [DEMO_TRIP_ID]: [
        e({ id: 'x1', payerId: 'm1', store: 'Skyliner 승차권', date: '2026-12-18', amount: 10280 }),
        e({ id: 'x2', payerId: 'm2', store: '인천공항 카페', date: '2026-12-18', amount: 23500, currency: 'KRW' }),
        e({
          id: 'x3',
          payerId: 'm3',
          store: '一蘭 渋谷店',
          date: '2026-12-18',
          amount: 5390,
          split: {
            kind: 'items',
            items: [
              { id: 'i1', name: 'ラーメン', nameKo: '라멘', quantity: 3, amount: 2940, memberIds: ['m1', 'm2', 'm3'] },
              { id: 'i2', name: '替玉', nameKo: '면 추가', quantity: 2, amount: 420, memberIds: ['m1', 'm2'] },
              { id: 'i3', name: '生ビール', nameKo: '생맥주', quantity: 2, amount: 1540, memberIds: ['m2', 'm4'] },
            ],
          },
        }),
        e({ id: 'x4', payerId: 'm4', store: '세븐일레븐', date: '2026-12-19', amount: 1863, participantIds: ['m3', 'm4'] }),
        e({ id: 'x5', payerId: 'm1', store: '숙소 (2박)', date: '2026-12-19', amount: 64000 }),
      ],
    },
  }
}

function load(): Db {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return JSON.parse(raw) as Db
  } catch {
    /* 깨진 데이터면 새로 시작 */
  }
  const db = seed()
  save(db)
  return db
}

function save(db: Db) {
  localStorage.setItem(KEY, JSON.stringify(db))
}

const delay = <T>(v: T, ms = 150) => new Promise<T>((r) => setTimeout(() => r(v), ms))
const clone = <T>(v: T): T => structuredClone(v)

export async function createTrip(input: NewTrip): Promise<Trip> {
  const db = load()
  const trip: Trip = {
    id: newId(),
    name: input.name,
    krwPerJpyE4: input.krwPerJpyE4,
    members: input.memberNames.map((name) => ({ id: newId(), name })),
  }
  db.trips[trip.id] = trip
  db.expenses[trip.id] = []
  save(db)
  return delay(clone(trip))
}

export async function getTrip(tripId: string): Promise<Trip | null> {
  return delay(clone(load().trips[tripId] ?? null))
}

export async function updateRate(tripId: string, krwPerJpyE4: number): Promise<Trip> {
  const db = load()
  const trip = db.trips[tripId]
  if (!trip) throw new Error('여행방을 찾을 수 없어요')
  trip.krwPerJpyE4 = krwPerJpyE4
  save(db)
  return delay(clone(trip))
}

export async function listExpenses(tripId: string): Promise<Expense[]> {
  return delay(clone(load().expenses[tripId] ?? []))
}

export async function saveExpense(tripId: string, expense: Expense): Promise<Expense> {
  const db = load()
  const list = (db.expenses[tripId] ??= [])
  const i = list.findIndex((x) => x.id === expense.id)
  if (i >= 0) list[i] = expense
  else list.push(expense)
  save(db)
  return delay(clone(expense))
}

export async function deleteExpense(tripId: string, expenseId: string): Promise<void> {
  const db = load()
  db.expenses[tripId] = (db.expenses[tripId] ?? []).filter((x) => x.id !== expenseId)
  save(db)
  return delay(undefined)
}

/** 목: 새로고침하면 사라지는 object URL */
export async function uploadReceipt(_tripId: string, file: Blob): Promise<string> {
  return delay(URL.createObjectURL(file))
}

/**
 * 목 인식. 파일 이름에 "fail"이 들어 있으면 한도 초과(429) 흐름을 흉내 낸다.
 */
export async function scanReceipt(_tripId: string, file: Blob): Promise<ScanResult> {
  await delay(null, 1200)
  if (file instanceof File && /fail/i.test(file.name)) return { ok: false, reason: 'rate_limit' }
  return {
    ok: true,
    scan: {
      store: 'ローソン 新宿店',
      date: '2026-12-19',
      currency: 'JPY',
      items: [
        { name: 'おにぎり 鮭', nameKo: '연어 주먹밥', quantity: 2, amount: 300 },
        { name: 'からあげクン', nameKo: '가라아게', quantity: 1, amount: 260 },
        { name: 'お茶 500ml', nameKo: '녹차', quantity: 2, amount: 296 },
      ],
      adjustments: [{ label: '消費税(8%)', labelKo: '소비세', kind: 'tax', amount: 68 }],
      total: 924,
    },
  }
}
