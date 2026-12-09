import { useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'
import { Button, Card, Chip, Field, Segmented, TopBar, inputCls } from '../components/ui'
import { newId } from '../lib/id'
import { formatMoney } from '../lib/money'
import { SCAN_FAIL_MESSAGE, scanToDraft } from '../lib/receipt'
import { expenseShares } from '../lib/split'
import type { Currency, Expense, ExpenseItem, Shares } from '../lib/types'
import { useTrip } from './tripCtx'

const today = () => new Date().toLocaleDateString('sv-SE')
const digits = (s: string) => s.replace(/[^\d]/g, '')
const toInt = (s: string) => (s === '' ? NaN : Number(s))

export default function ExpenseFormRoute() {
  const { expenseId } = useParams()
  const { expenses } = useTrip()
  const existing = expenseId ? expenses.find((e) => e.id === expenseId) : undefined
  if (expenseId && !existing) return <p className="p-6 text-center text-slate-500">지출을 찾을 수 없어요.</p>
  return <ExpenseForm key={expenseId ?? 'new'} initial={existing} />
}

type ItemDraft = Omit<ExpenseItem, 'amount'> & { amount: string }

function ExpenseForm({ initial }: { initial?: Expense }) {
  const { trip, me, reload } = useTrip()
  const nav = useNavigate()
  const allIds = trip.members.map((m) => m.id)
  const nameOf = (id: string) => trip.members.find((m) => m.id === id)?.name ?? '?'

  const [payerId, setPayerId] = useState(initial?.payerId ?? me)
  const [store, setStore] = useState(initial?.store ?? '')
  const [date, setDate] = useState(initial?.date ?? today())
  const [amount, setAmount] = useState(initial ? String(initial.amount) : '')
  const [currency, setCurrency] = useState<Currency>(initial?.currency ?? 'JPY')
  const [participants, setParticipants] = useState<string[]>(initial?.participantIds ?? allIds)
  const [mode, setMode] = useState<'equal' | 'items'>(initial?.split.kind ?? 'equal')
  const [items, setItems] = useState<ItemDraft[]>(
    initial?.split.kind === 'items' ? initial.split.items.map((i) => ({ ...i, amount: String(i.amount) })) : [],
  )
  const [receiptUrl, setReceiptUrl] = useState(initial?.receiptUrl)
  const [scanState, setScanState] = useState<'idle' | 'scanning' | 'done' | 'failed'>('idle')
  const [scanMsg, setScanMsg] = useState('')
  const [saving, setSaving] = useState(false)
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)

  async function onFile(file: File | undefined) {
    if (!file) return
    setScanState('scanning')
    setScanMsg('')
    const [url, result] = await Promise.all([
      api.uploadReceipt(trip.id, file),
      api.scanReceipt(trip.id, file).catch(() => ({ ok: false as const, reason: 'network' as const })),
    ])
    setReceiptUrl(url)
    if (!result.ok) {
      setScanState('failed')
      setScanMsg(SCAN_FAIL_MESSAGE[result.reason])
      return
    }
    const d = scanToDraft(result.scan, participants.length ? participants : allIds, newId)
    if (d.store) setStore(d.store)
    if (d.date) setDate(d.date)
    if (d.currency) setCurrency(d.currency)
    if (d.amount !== undefined) setAmount(String(d.amount))
    if (d.items.length) setItems(d.items.map((i) => ({ ...i, amount: String(i.amount) })))
    setScanState('done')
    setScanMsg(
      d.items.length
        ? `품목 ${d.items.length}개를 읽었어요. 금액을 확인하고, 필요하면 "품목별"로 바꿔 먹은 사람을 골라 주세요.`
        : '읽은 내용을 확인해 주세요.',
    )
  }

  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : allIds.filter((x) => x === id || list.includes(x))

  const updateItem = (id: string, patch: Partial<ItemDraft>) =>
    setItems(items.map((it) => (it.id === id ? { ...it, ...patch } : it)))

  // ---- 검증 + 미리보기 (순수 함수 그대로 사용)
  const amountN = toInt(amount)
  const itemNs = items.map((i) => toInt(i.amount))
  const itemSum = itemNs.reduce((a, b) => a + (Number.isNaN(b) ? 0 : b), 0)
  let error: string | null = null
  if (Number.isNaN(amountN)) error = '금액을 입력해 주세요'
  else if (participants.length === 0) error = '참여자를 1명 이상 골라 주세요'
  else if (mode === 'items') {
    if (items.length === 0) error = '품목을 추가해 주세요'
    else if (itemNs.some(Number.isNaN)) error = '품목 금액을 입력해 주세요'
    else if (items.some((i) => i.memberIds.length === 0)) error = '먹은 사람이 없는 품목이 있어요'
  }

  let draft: Expense | null = null
  let shares: Shares = {}
  if (!error) {
    draft = {
      id: initial?.id ?? newId(),
      payerId,
      store: store.trim(),
      date,
      amount: amountN,
      currency,
      participantIds: participants,
      split:
        mode === 'items'
          ? { kind: 'items', items: items.map((i, k) => ({ ...i, name: i.name.trim(), amount: itemNs[k] })) }
          : { kind: 'equal' },
      receiptUrl,
      createdAt: initial?.createdAt ?? new Date().toISOString(),
    }
    try {
      shares = expenseShares(draft, allIds)
    } catch (e) {
      error = (e as Error).message
      draft = null
    }
  }

  async function save() {
    if (!draft) return
    setSaving(true)
    try {
      await api.saveExpense(trip.id, draft)
      reload()
      nav(`/t/${trip.id}`)
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (!initial || !confirm('이 지출을 삭제할까요?')) return
    await api.deleteExpense(trip.id, initial.id)
    reload()
    nav(`/t/${trip.id}`)
  }

  const diff = Number.isNaN(amountN) ? 0 : amountN - itemSum

  return (
    <>
      <TopBar
        title={initial ? '지출 수정' : '지출 등록'}
        left={
          <button className="text-sm text-slate-500" onClick={() => nav(-1)}>
            취소
          </button>
        }
      />
      <main className="space-y-4 p-4 pb-28">
        {/* 영수증 */}
        <Card className="space-y-3">
          <div className="flex gap-2">
            <Button variant="outline" className="flex-1" onClick={() => cameraRef.current?.click()}>
              📷 영수증 촬영
            </Button>
            <Button variant="outline" className="flex-1" onClick={() => galleryRef.current?.click()}>
              🖼 갤러리
            </Button>
          </div>
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => onFile(e.target.files?.[0])}
          />
          <input ref={galleryRef} type="file" accept="image/*" hidden onChange={(e) => onFile(e.target.files?.[0])} />
          {receiptUrl && (
            <a href={receiptUrl} target="_blank" rel="noreferrer" className="block">
              <img src={receiptUrl} alt="영수증" className="max-h-48 w-full rounded-xl bg-slate-100 object-contain" />
            </a>
          )}
          {scanState === 'scanning' && <p className="text-sm text-slate-600">영수증을 읽는 중…</p>}
          {scanMsg && (
            <p
              className={`rounded-xl p-3 text-sm ${
                scanState === 'failed' ? 'bg-amber-50 text-amber-800' : 'bg-teal-50 text-teal-800'
              }`}
            >
              {scanMsg}
            </p>
          )}
          <p className="text-xs text-slate-400">
            영수증 인식은 Google Gemini 무료 버전을 써요. 사진이 Google 서비스 개선에 쓰일 수 있어요.
          </p>
        </Card>

        {/* 기본 정보 */}
        <Card className="space-y-4">
          <Field label="결제한 사람">
            <div className="flex flex-wrap gap-2">
              {trip.members.map((m) => (
                <Chip key={m.id} active={payerId === m.id} onClick={() => setPayerId(m.id)}>
                  {m.name}
                </Chip>
              ))}
            </div>
          </Field>
          <Field label="가게명">
            <input className={inputCls} value={store} onChange={(e) => setStore(e.target.value)} placeholder="一蘭 渋谷店" />
          </Field>
          <Field label="날짜">
            <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="금액 (영수증 합계)">
            <div className="flex gap-2">
              <input
                className={inputCls}
                inputMode="numeric"
                value={amount}
                onChange={(e) => setAmount(digits(e.target.value))}
                placeholder="0"
              />
              <div className="w-36 shrink-0">
                <Segmented
                  value={currency}
                  onChange={setCurrency}
                  options={[
                    { value: 'JPY', label: '엔' },
                    { value: 'KRW', label: '원' },
                  ]}
                />
              </div>
            </div>
          </Field>
          <Field label="참여자">
            <div className="flex flex-wrap gap-2">
              {trip.members.map((m) => (
                <Chip
                  key={m.id}
                  active={participants.includes(m.id)}
                  onClick={() => setParticipants(toggle(participants, m.id))}
                >
                  {m.name}
                </Chip>
              ))}
            </div>
          </Field>
        </Card>

        {/* 나누는 방식 */}
        <Card className="space-y-4">
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: 'equal', label: 'N빵' },
              { value: 'items', label: '품목별' },
            ]}
          />
          {mode === 'items' && (
            <div className="space-y-3">
              {items.map((it) => (
                <div key={it.id} className="space-y-2 rounded-xl border border-slate-200 p-3">
                  <div className="flex gap-2">
                    <div className="min-w-0 flex-1">
                      <input
                        className={inputCls}
                        value={it.name}
                        placeholder="품목"
                        onChange={(e) => updateItem(it.id, { name: e.target.value })}
                      />
                    </div>
                    <div className="w-28 shrink-0">
                      <input
                        className={`${inputCls} text-right`}
                        inputMode="numeric"
                        value={it.amount}
                        placeholder="0"
                        onChange={(e) => updateItem(it.id, { amount: digits(e.target.value) })}
                      />
                    </div>
                  </div>
                  {(it.nameKo || it.quantity > 1) && (
                    <p className="px-1 text-xs text-slate-500">
                      {it.nameKo}
                      {it.quantity > 1 && ` × ${it.quantity}`}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {trip.members.map((m) => (
                      <Chip
                        key={m.id}
                        active={it.memberIds.includes(m.id)}
                        onClick={() => updateItem(it.id, { memberIds: toggle(it.memberIds, m.id) })}
                      >
                        {m.name}
                      </Chip>
                    ))}
                    <button
                      type="button"
                      className="ml-auto px-2 text-sm text-slate-400"
                      onClick={() => setItems(items.filter((x) => x.id !== it.id))}
                    >
                      삭제
                    </button>
                  </div>
                </div>
              ))}
              <Button
                variant="ghost"
                className="w-full"
                onClick={() =>
                  setItems([...items, { id: newId(), name: '', quantity: 1, amount: '', memberIds: [...participants] }])
                }
              >
                + 품목 추가
              </Button>
              <dl className="space-y-1 rounded-xl bg-slate-50 p-3 text-sm">
                <div className="flex justify-between">
                  <dt className="text-slate-500">품목 합</dt>
                  <dd>{formatMoney(itemSum, currency)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">영수증 합계</dt>
                  <dd>{Number.isNaN(amountN) ? '-' : formatMoney(amountN, currency)}</dd>
                </div>
                {diff !== 0 && (
                  <div className="flex justify-between font-medium">
                    <dt className="text-slate-600">차액 (세금·할인 등)</dt>
                    <dd className={diff > 0 ? 'text-slate-800' : 'text-teal-700'}>
                      {diff > 0 ? '+' : ''}
                      {formatMoney(diff, currency)}
                    </dd>
                  </div>
                )}
                {diff !== 0 && <p className="pt-1 text-xs text-slate-500">차액은 각자 품목 금액 비율로 나눠요.</p>}
              </dl>
            </div>
          )}
        </Card>

        {/* 미리보기 */}
        <Card>
          <p className="mb-2 text-sm font-medium text-slate-600">사람별 몫</p>
          {error ? (
            <p className="text-sm text-amber-700">{error}</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {trip.members
                .filter((m) => shares[m.id])
                .map((m) => (
                  <li key={m.id} className="flex justify-between">
                    <span className={m.id === me ? 'font-semibold' : ''}>{nameOf(m.id)}</span>
                    <span>{formatMoney(shares[m.id], currency)}</span>
                  </li>
                ))}
            </ul>
          )}
        </Card>

        {initial && (
          <Button variant="danger" className="w-full" onClick={remove}>
            삭제
          </Button>
        )}
      </main>
      <div className="fixed inset-x-0 bottom-0 z-10 mx-auto max-w-md border-t border-slate-200 bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <Button className="w-full" disabled={!draft || saving || scanState === 'scanning'} onClick={save}>
          {saving ? '저장 중…' : '저장'}
        </Button>
      </div>
    </>
  )
}
