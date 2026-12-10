import { useRef, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from '../api'
import { Amount, Card, SectionTitle } from '../components/ui'
import { useLoad } from '../hooks'
import { formatMoney, formatRate, krwToJpyApprox } from '../lib/money'
import { memberLedger, referenceRate, settlementState, settlementText, type Transfer } from '../lib/settle'
import { isCounted, type Expense, type Payment, type SettlementArchive, type Trip } from '../lib/types'
import { useTrip } from './tripCtx'

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`
const won = (n: number) => formatMoney(n, 'KRW')
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${won(Math.abs(n))}`
const tone = (n: number) => (n > 0 ? 'text-teal-700' : n < 0 ? 'text-rose-600' : 'text-slate-400')
const closedLabel = (iso: string) =>
  new Date(iso).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** 지금 정산 (송금 체크 가능) + 마무리한 정산 목록 */
export default function Settle() {
  const { trip, expenses, me, session, reload } = useTrip()
  const isAdmin = !!session.admin

  // 지출이 바뀌면(새로고침) 송금 기록도 다시 불러온다
  const pays = useLoad(() => api.listPayments(trip.id), [trip.id, expenses])
  const archives = useLoad(() => api.listArchives(trip.id), [trip.id])
  const busy = useRef(false)
  const [working, setWorking] = useState(false)

  /** 송금 처리 공통: 연타 방지, 끝나면 다시 불러오기. 실패하면(정산이 바뀐 경우 등) 지출도 다시 */
  async function act(fn: () => Promise<unknown>) {
    if (busy.current) return
    busy.current = true
    setWorking(true)
    try {
      await fn()
    } catch (e) {
      alert((e as Error).message)
      reload()
    } finally {
      busy.current = false
      setWorking(false)
      pays.reload()
    }
  }

  return (
    <main className="space-y-5 px-4 pt-4 pb-6">
      <SettlementBody
        trip={trip}
        expenses={expenses}
        payments={pays.data ?? []}
        me={me}
        actions={{
          // 본인 송금만 (관리자는 모두)
          may: (memberId) => isAdmin || me === memberId,
          disabled: working || !pays.data,
          act,
        }}
      />

      {!!archives.data?.length && (
        <section>
          <h2 className="mb-2 px-1 text-sm font-semibold text-slate-500">🗂️ 마무리한 정산</h2>
          <ul className="space-y-2">
            {archives.data.map((a) => {
              const { transfers } = settlementState(a.trip, a.expenses, a.payments)
              return (
                <li key={a.id}>
                  <Link
                    to={`archive/${a.id}`}
                    className="flex items-center gap-3 rounded-2xl bg-white px-4 py-3.5 shadow-sm ring-1 ring-slate-900/5 active:bg-slate-50"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{closedLabel(a.closedAt)} 마무리</p>
                      <p className="text-xs text-slate-500">
                        지출 {a.expenses.length}건 · {transfers.length ? `남은 송금 ${transfers.length}건` : '송금 끝'}
                      </p>
                    </div>
                    <span className="text-xl text-slate-300">›</span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </main>
  )
}

/** 마무리한 정산 하나 (보기만) */
export function SettleArchive() {
  const { trip, me } = useTrip()
  const { archiveId = '' } = useParams()
  const archives = useLoad(() => api.listArchives(trip.id), [trip.id])
  const a: SettlementArchive | undefined = archives.data?.find((x) => x.id === archiveId)

  return (
    <main className="space-y-5 px-4 pt-4 pb-6">
      <Link to={`/t/${trip.id}/settle`} className="inline-block text-sm font-medium text-teal-700">
        ‹ 정산으로
      </Link>
      {archives.error ? (
        <p className="text-sm text-amber-700">{archives.error.message}</p>
      ) : !archives.data ? (
        <p className="text-sm text-slate-500">불러오는 중…</p>
      ) : !a ? (
        <p className="text-sm text-slate-500">마무리한 정산을 찾을 수 없어요.</p>
      ) : (
        <>
          <p className="rounded-2xl bg-slate-100 p-3.5 text-sm text-slate-600">
            🗂️ {closedLabel(a.closedAt)}에 마무리한 정산이에요. 그때 기록 그대로 보여주고, 바꿀 수 없어요.
          </p>
          <SettlementBody trip={a.trip} expenses={a.expenses} payments={a.payments} me={me} />
        </>
      )}
    </main>
  )
}

interface Actions {
  may: (memberId: string) => boolean
  disabled: boolean
  act: (fn: () => Promise<unknown>) => void
}

/** 정산 결과 화면 본문. actions가 없으면(마무리한 정산) 버튼 없이 보기만 */
function SettlementBody({
  trip,
  expenses,
  payments,
  me,
  actions,
}: {
  trip: Trip
  expenses: Expense[]
  payments: Payment[]
  me: string | null
  actions?: Actions
}) {
  const nameOf = (id: string) => trip.members.find((m) => m.id === id)?.name ?? '삭제된 멤버'
  // 엔화 병기용: 가장 최근 엔화 지출의 환율 (정산 자체는 지출마다 저장된 환율로 이미 원화 환산됨)
  const refRate = referenceRate(expenses)
  const jpy = (krw: number) => (refRate ? `≈ ${formatMoney(krwToJpyApprox(Math.abs(krw), refRate), 'JPY')}` : '')

  const { balances, remaining, transfers } = settlementState(trip, expenses, payments)
  const inTrip = !!me && trip.members.some((m) => m.id === me)
  const myLeft = inTrip ? (remaining.find((b) => b.memberId === me)?.balanceKrw ?? 0) : null
  const myTransfers = transfers.filter((t) => t.from === me || t.to === me)
  const myPayments = payments.filter((p) => p.fromId === me || p.toId === me)

  // 금액이 아직 없는 지출(분석 중·확인 필요)은 정산에서 빠진다
  const pending = expenses.filter((e) => !isCounted(e))
  const reviewing = pending.filter((e) => e.scanStatus === 'needs_review').length

  const [open, setOpen] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  async function copy() {
    const text = settlementText(expenses, transfers, nameOf, payments)
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      prompt('아래 내용을 복사해 주세요', text)
    }
  }

  const transferRow = (t: Transfer, i: number) => {
    const mine = t.from === me || t.to === me
    return (
      <li
        key={`${t.from}-${t.to}-${i}`}
        className={`rounded-2xl px-4 py-3.5 ${mine ? 'bg-teal-50 ring-1 ring-teal-200' : 'bg-slate-50'}`}
      >
        <div className="flex items-center justify-between gap-3">
          <span className="font-medium">
            {nameOf(t.from)} <span className="text-slate-400">→</span> {nameOf(t.to)}
          </span>
          <span className="text-right">
            <Amount className="block text-lg">{won(t.amountKrw)}</Amount>
            {refRate && <span className="block text-xs text-slate-500">{jpy(t.amountKrw)}</span>}
          </span>
        </div>
        {actions?.may(t.from) && (
          <button
            type="button"
            disabled={actions.disabled}
            className="mt-3 w-full rounded-xl bg-teal-700 py-2.5 text-sm font-semibold text-white active:bg-teal-800 disabled:bg-slate-300"
            onClick={() => actions.act(() => api.sendPayment(trip.id, { fromId: t.from, toId: t.to, amountKrw: t.amountKrw }))}
          >
            {t.from === me ? '보냈어요' : `${nameOf(t.from)} 님이 보냈어요`}
          </button>
        )}
      </li>
    )
  }

  const paymentRow = (p: Payment) => {
    const received = p.status === 'received'
    return (
      <li key={p.id} className="rounded-2xl border border-slate-200 px-4 py-3.5">
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm">
            {nameOf(p.fromId)} <span className="text-slate-400">→</span> {nameOf(p.toId)}
          </span>
          <Amount className="text-base">{won(p.amountKrw)}</Amount>
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <span
            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
              received ? 'bg-teal-100 text-teal-800' : 'bg-amber-100 text-amber-800'
            }`}
          >
            {received ? `받음 ✓${p.receivedAt ? ` ${md(p.receivedAt.slice(0, 10))}` : ''}` : '보냄 · 확인 전'}
          </span>
          <span className="ml-auto flex gap-1.5">
            {!received && actions?.may(p.toId) && (
              <SmallButton primary disabled={actions.disabled} onClick={() => actions.act(() => api.receivePayment(trip.id, p.id))}>
                받았어요
              </SmallButton>
            )}
            {!received && actions?.may(p.fromId) && (
              <SmallButton disabled={actions.disabled} onClick={() => actions.act(() => api.cancelPayment(trip.id, p.id))}>
                보냄 취소
              </SmallButton>
            )}
            {received && actions?.may(p.toId) && (
              <SmallButton disabled={actions.disabled} onClick={() => actions.act(() => api.unreceivePayment(trip.id, p.id))}>
                받음 취소
              </SmallButton>
            )}
          </span>
        </div>
      </li>
    )
  }

  return (
    <>
      {pending.length > 0 && (
        <p className="rounded-2xl bg-amber-50 p-3.5 text-sm text-amber-800">
          {pending.length - reviewing > 0 && `분석 중 ${pending.length - reviewing}건`}
          {pending.length - reviewing > 0 && reviewing > 0 && ', '}
          {reviewing > 0 && `확인 필요 ${reviewing}건`}은 {actions ? '아직 ' : ''}정산에 반영되지 않았어요.
        </p>
      )}

      {/* 내 기준 */}
      {me && myLeft !== null && (
        <section className="rounded-3xl bg-teal-700 p-5 text-white shadow-sm">
          <p className="text-sm text-teal-100">{nameOf(me)} 님 기준</p>
          {myLeft === 0 ? (
            <p className="mt-2 text-2xl font-bold">주고받을 돈이 없어요 🎉</p>
          ) : (
            <>
              <p className="mt-3 text-sm font-medium text-teal-100">{myLeft > 0 ? '받을 돈' : '보낼 돈'}</p>
              <Amount className="block text-4xl">{won(Math.abs(myLeft))}</Amount>
              {refRate && <p className="mt-1 text-sm text-teal-100">{jpy(myLeft)}</p>}
            </>
          )}
          {myTransfers.length > 0 && (
            <ul className="mt-4 space-y-1.5 border-t border-white/20 pt-3 text-sm">
              {myTransfers.map((t, i) => (
                <li key={i} className="flex justify-between">
                  <span>{t.from === me ? `${nameOf(t.to)}에게 보내기` : `${nameOf(t.from)}에게 받기`}</span>
                  <span className="font-semibold tabular-nums">{won(t.amountKrw)}</span>
                </li>
              ))}
            </ul>
          )}
          {myPayments.length > 0 && (
            <p className="mt-3 text-xs text-teal-100">송금 기록 {myPayments.length}건을 뺀 금액이에요.</p>
          )}
        </section>
      )}

      {/* 남은 송금 */}
      <Card>
        <SectionTitle
          right={
            <button
              type="button"
              onClick={copy}
              className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 active:bg-slate-200"
            >
              {copied ? '복사했어요 ✓' : '결과 복사'}
            </button>
          }
        >
          송금할 돈
        </SectionTitle>
        {transfers.length === 0 ? (
          <p className="py-3 text-center text-slate-500">
            {payments.length ? '남은 송금이 없어요 🎉' : '보낼 돈이 없어요 🎉'}
          </p>
        ) : (
          <ul className="space-y-2.5">{transfers.map(transferRow)}</ul>
        )}
        <p className="mt-3 text-xs leading-relaxed text-slate-400">
          송금 횟수가 가장 적게 되도록 계산했어요.
          {actions && ' 보낸 사람이 ‘보냈어요’를 누르고, 받는 사람이 ‘받았어요’로 확인해요.'}
        </p>
      </Card>

      {/* 송금 기록 */}
      {payments.length > 0 && (
        <Card>
          <SectionTitle>송금 기록</SectionTitle>
          <ul className="space-y-2.5">{payments.map(paymentRow)}</ul>
          <p className="mt-3 text-xs leading-relaxed text-slate-400">
            기록한 금액은 그대로 두고, 이후 지출이 바뀌면 남은 차액만 위에 다시 계산해요.
          </p>
        </Card>
      )}

      {/* 사람별 */}
      <section>
        <h2 className="mb-2 px-1 text-sm font-semibold text-slate-500">사람별 (지출 기준)</h2>
        <ul className="space-y-2.5">
          {balances.map((b) => {
            const isOpen = open === b.memberId
            const rows = isOpen ? memberLedger(trip, expenses, b.memberId) : []
            return (
              <li key={b.memberId} className="overflow-hidden rounded-3xl bg-white shadow-sm ring-1 ring-slate-900/5">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  className="flex w-full items-center gap-3 px-5 py-4 text-left active:bg-slate-50"
                  onClick={() => setOpen(isOpen ? null : b.memberId)}
                >
                  <div className="min-w-0 flex-1">
                    <p className={`font-semibold ${b.memberId === me ? 'text-teal-800' : ''}`}>
                      {nameOf(b.memberId)}
                      {b.memberId === me && ' (나)'}
                    </p>
                    <p className="mt-0.5 text-xs tabular-nums text-slate-500">
                      낸 돈 {won(b.paidKrw)} · 쓸 돈 {won(b.owedKrw)}
                    </p>
                  </div>
                  <div className="text-right">
                    <Amount className={`block text-lg ${tone(b.balanceKrw)}`}>{signed(b.balanceKrw)}</Amount>
                    <span className="text-xs text-slate-400">
                      {b.balanceKrw > 0 ? '받을 돈' : b.balanceKrw < 0 ? '보낼 돈' : '없음'}
                    </span>
                  </div>
                  <span className={`text-xl text-slate-300 transition ${isOpen ? 'rotate-90' : ''}`}>›</span>
                </button>
                {isOpen && (
                  <div className="border-t border-slate-100 bg-slate-50/70 px-5 py-3">
                    {rows.length === 0 ? (
                      <p className="py-2 text-sm text-slate-500">관련된 지출이 없어요.</p>
                    ) : (
                      <ul className="divide-y divide-slate-100 text-sm">
                        {rows.map((r) => (
                          <li key={r.expense.id} className="flex items-center gap-3 py-2.5">
                            <span className="w-10 shrink-0 text-xs text-slate-400">{md(r.expense.date)}</span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate">{r.expense.store || '(가게명 없음)'}</p>
                              <p className="text-xs tabular-nums text-slate-500">
                                {r.paidKrw > 0 && `냄 ${won(r.paidKrw)} · `}몫 {won(r.shareKrw)}
                              </p>
                            </div>
                            <span className={`font-semibold tabular-nums ${tone(r.netKrw)}`}>{signed(r.netKrw)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="mt-2 flex justify-between border-t border-slate-200 pt-2 text-sm font-semibold">
                      <span>합계</span>
                      <span className={`tabular-nums ${tone(b.balanceKrw)}`}>{signed(b.balanceKrw)}</span>
                    </p>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
        <p className="mt-2 px-1 text-xs text-slate-400">
          누르면 그 금액을 만든 지출이 건별로 나와요. 여기 금액은 송금 기록을 빼기 전이에요.
        </p>
      </section>

      <p className="px-1 text-xs leading-relaxed text-slate-400">
        엔화 지출은 지출 날짜의 환율로 원화로 바꿔 정산해요.
        {refRate && ` 엔화 표시(≈)는 최근 환율 1엔 = ${formatRate(refRate)}원 기준 참고값이에요.`}
      </p>
    </>
  )
}

function SmallButton({
  primary,
  disabled,
  onClick,
  children,
}: {
  primary?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${
        primary ? 'bg-teal-700 text-white active:bg-teal-800' : 'bg-white text-slate-600 ring-1 ring-slate-200 active:bg-slate-100'
      }`}
    >
      {children}
    </button>
  )
}
