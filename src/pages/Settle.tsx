import { useState } from 'react'
import { api } from '../api'
import { Button, Card, TopBar, inputCls } from '../components/ui'
import { formatMoney, formatRate, krwToJpyApprox, parseRate } from '../lib/money'
import { computeBalances, minTransfers } from '../lib/settle'
import { useTrip } from './tripCtx'

export default function Settle() {
  const { trip, expenses, me, setTrip } = useTrip()
  const [rate, setRate] = useState(formatRate(trip.krwPerJpyE4))
  const [saving, setSaving] = useState(false)
  const nameOf = (id: string) => trip.members.find((m) => m.id === id)?.name ?? '?'
  const jpy = (krw: number) => `≈ ${formatMoney(krwToJpyApprox(krw, trip.krwPerJpyE4), 'JPY')}`

  const balances = computeBalances(trip, expenses)
  const transfers = minTransfers(balances)
  const rateE4 = parseRate(rate)
  const rateChanged = rateE4 !== null && rateE4 !== trip.krwPerJpyE4

  async function saveRate() {
    if (!rateE4) return
    setSaving(true)
    try {
      setTrip(await api.updateRate(trip.id, rateE4))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <TopBar title="정산" />
      <main className="space-y-4 p-4">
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

        <Card className="space-y-2">
          <p className="text-sm font-medium text-slate-600">환율</p>
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-slate-600">1엔 =</span>
            <input className={inputCls} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
            <span className="shrink-0 text-slate-600">원</span>
            <Button className="shrink-0 px-3 py-2.5 text-sm" disabled={!rateChanged || saving} onClick={saveRate}>
              저장
            </Button>
          </div>
          {rateE4 === null && <p className="text-xs text-amber-700">숫자로 입력해 주세요 (소수점 4자리까지)</p>}
          <p className="text-xs text-slate-400">엔화 지출은 이 환율로 원화로 바꿔 정산해요. 바꾸면 모든 멤버에게 적용돼요.</p>
        </Card>
      </main>
    </>
  )
}
