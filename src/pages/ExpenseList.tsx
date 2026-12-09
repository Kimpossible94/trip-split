import { Link } from 'react-router-dom'
import InstallHint from '../components/InstallHint'
import { Card } from '../components/ui'
import { formatMoney } from '../lib/money'
import { expenseSharesKrw, settlementOrder } from '../lib/settle'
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

  let myTotalKrw = 0
  let totalKrw = 0
  for (const e of expenses.filter(isCounted)) {
    const s = expenseSharesKrw(e, order)
    for (const v of Object.values(s)) totalKrw += v
    if (me) myTotalKrw += s[me] ?? 0
  }

  return (
    <>
      <main className="space-y-4 p-4 pb-24">
        <InstallHint />
        <Card className="flex items-center justify-between">
          <div>
            <p className="text-xs text-slate-500">{me ? '내가 쓴 돈' : '전체 지출'} (원화 환산)</p>
            <p className="text-xl font-bold">{formatMoney(me ? myTotalKrw : totalKrw, 'KRW')}</p>
          </div>
          <p className="text-xs text-slate-500">지출 {expenses.length}건</p>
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
            <h2 className="mb-2 px-1 text-sm font-semibold text-slate-500">{dateLabel(date)}</h2>
            <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl bg-white shadow-sm">
              {list.map((e) => {
                const mine = me && isCounted(e) ? (expenseShares(e, order)[me] ?? 0) : null
                return (
                  <li key={e.id}>
                    <Link to={`e/${e.id}`} className="flex items-center gap-3 px-4 py-3 active:bg-slate-50">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">
                          {e.store || '(가게명 없음)'}
                          {e.receiptUrl && <span className="ml-1 text-xs text-slate-400">🧾</span>}
                          <StatusBadge e={e} />
                        </p>
                        <p className="text-xs text-slate-500">
                          {nameOf(e.payerId)} 결제 ·{' '}
                          {e.split.kind === 'items' ? '품목별' : `${e.participantIds.length}명 N빵`}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className={`font-semibold ${e.amount === null ? 'text-sm text-slate-400' : ''}`}>
                          {e.amount === null
                            ? e.scanStatus === 'needs_review'
                              ? '금액 입력 필요'
                              : '금액 분석 중'
                            : formatMoney(e.amount, e.currency)}
                        </p>
                        {mine !== null && (
                          <p className={`text-xs ${mine ? 'text-teal-700' : 'text-slate-400'}`}>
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
        className="fixed bottom-[calc(1.5rem+env(safe-area-inset-bottom))] right-[max(1rem,calc(50vw-14rem+1rem))] z-20 rounded-full bg-teal-700 px-5 py-3.5 font-semibold text-white shadow-lg active:bg-teal-800"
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
