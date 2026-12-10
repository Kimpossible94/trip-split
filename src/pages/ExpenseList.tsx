import { Link } from 'react-router-dom'
import InstallHint from '../components/InstallHint'
import { Amount, Card } from '../components/ui'
import { formatMoney } from '../lib/money'
import { dayTotals, expenseSharesKrw, settlementOrder } from '../lib/settle'
import { expenseShares } from '../lib/split'
import { isCounted, type Expense } from '../lib/types'
import { useTrip } from './tripCtx'

const DOW = ['일', '월', '화', '수', '목', '금', '토']
function dateLabel(d: string) {
  const [y, m, day] = d.split('-').map(Number)
  return `${m}월 ${day}일 (${DOW[new Date(y, m - 1, day).getDay()]})`
}

export default function ExpenseList() {
  const { trip, expenses, me } = useTrip()
  const order = settlementOrder(trip, expenses)
  const nameOf = (id: string) => trip.members.find((m) => m.id === id)?.name ?? '삭제된 멤버'

  const sorted = [...expenses].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt))
  const byDate = new Map<string, typeof sorted>()
  for (const e of sorted) byDate.set(e.date, [...(byDate.get(e.date) ?? []), e])

  const days = dayTotals(trip, expenses, me)
  let myTotalKrw = 0
  let totalKrw = 0
  for (const e of expenses.filter(isCounted)) {
    const s = expenseSharesKrw(e, order)
    for (const v of Object.values(s)) totalKrw += v
    if (me) myTotalKrw += s[me] ?? 0
  }

  return (
    <>
      <main className="space-y-5 px-4 pt-4 pb-28">
        <InstallHint />
        <Card>
          <p className="text-sm text-slate-500">{me ? '내가 쓴 돈' : '전체 지출'}</p>
          <Amount className="mt-1 block text-3xl">{formatMoney(me ? myTotalKrw : totalKrw, 'KRW')}</Amount>
          <p className="mt-2 text-xs text-slate-400">
            {me && `전체 ${formatMoney(totalKrw, 'KRW')} · `}지출 {expenses.length}건 · 원화 환산
          </p>
        </Card>

        {sorted.length === 0 && (
          <p className="py-10 text-center text-slate-500">
            아직 지출이 없어요.
            <br />
            결제하면 영수증을 찍어 올려 주세요.
          </p>
        )}

        {[...byDate].map(([date, list]) => (
          <section key={date}>
            <div className="mb-2 flex items-baseline justify-between px-1">
              <h2 className="text-sm font-semibold text-slate-700">{dateLabel(date)}</h2>
              {days.get(date) && (
                <p className="text-xs tabular-nums text-slate-500">
                  {formatMoney(days.get(date)!.totalKrw, 'KRW')}
                  {me && (
                    <>
                      {' · '}
                      <span className="font-semibold text-teal-700">내 몫 {formatMoney(days.get(date)!.mineKrw, 'KRW')}</span>
                    </>
                  )}
                </p>
              )}
            </div>
            <ul className="divide-y divide-slate-100 overflow-hidden rounded-3xl bg-white shadow-sm ring-1 ring-slate-900/5">
              {list.map((e) => {
                const mine = me && isCounted(e) ? (expenseShares(e, order)[me] ?? 0) : null
                return (
                  <li key={e.id}>
                    <Link to={`e/${e.id}`} className="flex items-center gap-3 px-5 py-4 active:bg-slate-50">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">
                          {e.store || '(가게명 없음)'}
                          {e.receiptUrl && <span className="ml-1 text-xs text-slate-400">🧾</span>}
                          <StatusBadge e={e} />
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {nameOf(e.payerId)} 결제 ·{' '}
                          {e.split.kind === 'items' ? '품목별' : `${e.participantIds.length}명 N빵`}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className={`font-semibold tabular-nums ${e.amount === null ? 'text-sm text-slate-400' : ''}`}>
                          {e.amount === null
                            ? e.scanStatus === 'needs_review'
                              ? '금액 입력 필요'
                              : '금액 분석 중'
                            : formatMoney(e.amount, e.currency)}
                        </p>
                        {mine !== null && (
                          <p className={`mt-0.5 text-xs tabular-nums ${mine ? 'text-teal-700' : 'text-slate-400'}`}>
                            내 몫 {formatMoney(mine, e.currency)}
                          </p>
                        )}
                      </div>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
      </main>
      <Link
        to="new"
        className="fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] right-[max(1rem,calc(50vw-14rem+1rem))] z-20 rounded-full bg-teal-700 px-5 py-3.5 font-semibold text-white shadow-lg active:bg-teal-800"
      >
        + 지출
      </Link>
    </>
  )
}

function StatusBadge({ e }: { e: Expense }) {
  if (e.scanStatus === 'pending' || e.scanStatus === 'scanning')
    return <span className="ml-1.5 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-normal text-slate-600">분석 중</span>
  if (e.scanStatus === 'needs_review')
    return <span className="ml-1.5 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-normal text-amber-800">확인 필요</span>
  return null
}
