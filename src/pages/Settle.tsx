import { Card } from '../components/ui'
import { formatMoney, formatRate, krwToJpyApprox } from '../lib/money'
import { computeBalances, minTransfers, referenceRate } from '../lib/settle'
import { isCounted } from '../lib/types'
import { useTrip } from './tripCtx'

export default function Settle() {
  const { trip, expenses, me } = useTrip()
  const nameOf = (id: string) => trip.members.find((m) => m.id === id)?.name ?? '삭제된 멤버'
  // 엔화 병기용: 가장 최근 엔화 지출의 환율 (정산 자체는 지출마다 저장된 환율로 이미 원화 환산됨)
  const refRate = referenceRate(expenses)
  const jpy = (krw: number) => (refRate ? `≈ ${formatMoney(krwToJpyApprox(krw, refRate), 'JPY')}` : '')

  const balances = computeBalances(trip, expenses)
  const transfers = minTransfers(balances)
  // 금액이 아직 없는 지출(분석 중·확인 필요)은 정산에서 빠진다
  const pending = expenses.filter((e) => !isCounted(e))
  const reviewing = pending.filter((e) => e.scanStatus === 'needs_review').length

  return (
    <>
      <main className="space-y-4 p-4">
        {pending.length > 0 && (
          <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
            {pending.length - reviewing > 0 && `분석 중 ${pending.length - reviewing}건`}
            {pending.length - reviewing > 0 && reviewing > 0 && ', '}
            {reviewing > 0 && `확인 필요 ${reviewing}건`}은 아직 정산에 반영되지 않았어요.
          </p>
        )}
        <Card>
          <p className="mb-3 text-sm font-medium text-slate-600">송금할 돈</p>
          {transfers.length === 0 ? (
            <p className="py-2 text-center text-slate-500">보낼 돈이 없어요 🎉</p>
          ) : (
            <ul className="space-y-2">
              {transfers.map((t, i) => {
                const mine = t.from === me || t.to === me
                return (
                  <li
                    key={i}
                    className={`flex items-center justify-between rounded-xl px-3 py-3 ${
                      mine ? 'bg-teal-50 ring-1 ring-teal-200' : 'bg-slate-50'
                    }`}
                  >
                    <span className="font-medium">
                      {nameOf(t.from)} <span className="text-slate-400">→</span> {nameOf(t.to)}
                    </span>
                    <span className="text-right">
                      <span className="block font-bold">{formatMoney(t.amountKrw, 'KRW')}</span>
                      <span className="block text-xs text-slate-500">{jpy(t.amountKrw)}</span>
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
          <p className="mt-3 text-xs text-slate-400">송금 횟수가 가장 적게 되도록 계산했어요.</p>
        </Card>

        <Card>
          <p className="mb-3 text-sm font-medium text-slate-600">사람별</p>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-slate-500">
                <th className="pb-2 text-left font-normal">이름</th>
                <th className="pb-2 text-right font-normal">낸 돈</th>
                <th className="pb-2 text-right font-normal">쓴 돈</th>
                <th className="pb-2 text-right font-normal">차액</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {balances.map((b) => (
                <tr key={b.memberId} className={b.memberId === me ? 'font-semibold' : ''}>
                  <td className="py-2">{nameOf(b.memberId)}</td>
                  <td className="py-2 text-right">{b.paidKrw.toLocaleString('ko-KR')}</td>
                  <td className="py-2 text-right">{b.owedKrw.toLocaleString('ko-KR')}</td>
                  <td
                    className={`py-2 text-right ${
                      b.balanceKrw > 0 ? 'text-teal-700' : b.balanceKrw < 0 ? 'text-red-600' : ''
                    }`}
                  >
                    {b.balanceKrw > 0 ? '+' : ''}
                    {b.balanceKrw.toLocaleString('ko-KR')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-slate-400">단위: 원. 차액 +는 받을 돈, −는 보낼 돈.</p>
        </Card>

        <p className="px-1 text-xs text-slate-400">
          엔화 지출은 지출마다 저장된 환율로 원화로 바꿔 정산해요.
          {refRate && ` 엔화 표시(≈)는 최근 환율 1엔 = ${formatRate(refRate)}원 기준 참고값이에요.`}
        </p>
      </main>
    </>
  )
}
