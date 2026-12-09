import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'
import { Button, Card, Chip, Field, Segmented, TopBar, inputCls } from '../components/ui'
import { newId } from '../lib/id'
import { resizeToJpeg } from '../lib/image'
import { formatMoney, formatRate, parseRate, toKrw } from '../lib/money'
import { SCAN_FAIL_MESSAGE, scanToDraft } from '../lib/receipt'
import { isCounted } from '../lib/types'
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

  const [payerId, setPayerId] = useState(initial?.payerId ?? me ?? allIds[0] ?? '')
  const [store, setStore] = useState(initial?.store ?? '')
  const [date, setDate] = useState(initial?.date ?? today())
  const [amount, setAmount] = useState(initial?.amount != null ? String(initial.amount) : '')
  const [currency, setCurrency] = useState<Currency>(initial?.currency ?? 'JPY')
  const [rate, setRate] = useState(initial?.krwPerJpyE4 ? formatRate(initial.krwPerJpyE4) : '')
  const [rateNote, setRateNote] = useState(initial?.krwPerJpyE4 ? '이 지출에 저장된 환율' : '')
  const rateRequested = useRef(false)
  const [participants, setParticipants] = useState<string[]>(initial?.participantIds ?? allIds)
  const [mode, setMode] = useState<'equal' | 'items'>(initial?.split.kind ?? 'equal')
  const [items, setItems] = useState<ItemDraft[]>(
    initial?.split.kind === 'items' ? initial.split.items.map((i) => ({ ...i, amount: String(i.amount) })) : [],
  )
  const [receiptPath, setReceiptPath] = useState(initial?.receiptPath)
  const [receiptUrl, setReceiptUrl] = useState(initial?.receiptUrl)
  const [upload, setUpload] = useState<'idle' | 'uploading' | 'done' | 'failed'>('idle')
  const [uploadMsg, setUploadMsg] = useState('')
  /** 연타 방지: state 반영 전 두 번째 탭도 막는다 */
  const busy = useRef(false)
  const [rescanning, setRescanning] = useState(false)
  const [saving, setSaving] = useState(false)
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)

  /** 사진은 줄여서 올리기만 한다. 금액·가게명·품목은 저장한 뒤 서버가 자동으로 읽는다 */
  async function onFile(file: File | undefined) {
    if (!file || busy.current) return
    busy.current = true
    setUpload('uploading')
    setUploadMsg('')
    try {
      const jpeg = await resizeToJpeg(file).catch(() => {
        throw new Error('사진을 열지 못했어요. 다른 사진을 골라 주세요.')
      })
      const r = await api.uploadReceipt(trip.id, jpeg)
      setReceiptPath(r.path)
      setReceiptUrl(r.url)
      setUpload('done')
      setUploadMsg('사진을 올렸어요. 저장하면 금액·가게명·품목을 자동으로 읽어요. 금액을 알면 직접 넣어도 돼요.')
    } catch (e) {
      setUpload('failed')
      setUploadMsg(`사진을 올리지 못했어요: ${(e as Error).message}`)
    } finally {
      busy.current = false
    }
  }

  /** 확인 필요 → 같은 사진으로 다시 분석 (결과는 목록에서) */
  async function rescan() {
    if (!initial || busy.current) return
    busy.current = true
    setRescanning(true)
    try {
      await api.rescanExpense(trip.id, initial.id)
      reload()
      nav(`/t/${trip.id}`)
    } catch (e) {
      alert((e as Error).message)
    } finally {
      busy.current = false
      setRescanning(false)
    }
  }

  // 엔화인데 환율이 비어 있으면 서버에 물어 미리 채운다 (환율 API → 이 방의 마지막 환율). 직접 고칠 수 있다
  useEffect(() => {
    if (currency !== 'JPY' || rate || rateRequested.current) return
    rateRequested.current = true
    api
      .getRate(trip.id)
      .then((r) => {
        if (!r.krwPerJpyE4) {
          setRateNote('환율을 가져오지 못했어요. 직접 입력해 주세요')
          return
        }
        setRate((cur) => cur || formatRate(r.krwPerJpyE4!))
        setRateNote(r.source === 'api' ? `${r.date} 기준 환율 (ECB, Frankfurter)` : '이 여행방에서 마지막으로 쓴 환율')
      })
      .catch(() => setRateNote('환율을 가져오지 못했어요. 직접 입력해 주세요'))
  }, [currency, rate, trip.id])

  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : allIds.filter((x) => x === id || list.includes(x))

  function changeMode(m: 'equal' | 'items') {
    if (m === 'items' && items.length === 0 && initial?.scanResult) {
      const d = scanToDraft(initial.scanResult, participants.length ? participants : allIds, newId)
      setItems(d.items.map((i) => ({ ...i, amount: String(i.amount) })))
    }
    setMode(m)
  }

  const updateItem = (id: string, patch: Partial<ItemDraft>) =>
    setItems(items.map((it) => (it.id === id ? { ...it, ...patch } : it)))

  // ---- 검증 + 미리보기 (순수 함수 그대로 사용)
  const amountN = toInt(amount)
  /** 사진만 저장: 사진이 있고, 금액을 비웠고, 이 지출에 정해진 금액이 아직 없을 때 */
  const photoOnly = Number.isNaN(amountN) && !!receiptPath && (initial?.amount ?? null) === null
  const rateE4 = currency === 'JPY' ? parseRate(rate) : null
  const itemNs = items.map((i) => toInt(i.amount))
  const itemSum = itemNs.reduce((a, b) => a + (Number.isNaN(b) ? 0 : b), 0)
  let error: string | null = null
  if (!payerId) error = '먼저 멤버를 초대해 주세요'
  else if (Number.isNaN(amountN) && !photoOnly) error = '금액을 입력하거나 영수증 사진을 올려 주세요'
  else if (currency === 'JPY' && !rateE4 && !photoOnly) error = '환율을 입력해 주세요 (예: 9.12)'
  else if (photoOnly && mode === 'items') error = '품목별로 나누려면 금액이 필요해요'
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
      amount: photoOnly ? null : amountN,
      currency,
      ...(rateE4 ? { krwPerJpyE4: rateE4 } : {}),
      participantIds: participants,
      split:
        mode === 'items'
          ? { kind: 'items', items: items.map((i, k) => ({ ...i, name: i.name.trim(), amount: itemNs[k] })) }
          : { kind: 'equal' },
      receiptPath,
      scanStatus: initial?.scanStatus ?? 'none',
      createdAt: initial?.createdAt ?? new Date().toISOString(),
    }
    if (isCounted(draft)) {
      try {
        shares = expenseShares(draft, allIds)
      } catch (e) {
        error = (e as Error).message
        draft = null
      }
    }
  }

  async function save() {
    if (!draft) return
    setSaving(true)
    try {
      await api.saveExpense(trip.id, draft)
      reload()
      nav(`/t/${trip.id}`)
    } catch (e) {
      alert((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (!initial || !confirm('이 지출을 삭제할까요?')) return
    try {
      await api.deleteExpense(trip.id, initial.id)
      reload()
      nav(`/t/${trip.id}`)
    } catch (e) {
      alert((e as Error).message)
    }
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
            <Button variant="outline" className="flex-1" disabled={upload === 'uploading'} onClick={() => cameraRef.current?.click()}>
              📷 영수증 촬영
            </Button>
            <Button variant="outline" className="flex-1" disabled={upload === 'uploading'} onClick={() => galleryRef.current?.click()}>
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
          {upload === 'uploading' && <p className="text-sm text-slate-600">사진을 올리는 중…</p>}
          {uploadMsg && (
            <p
              className={`rounded-xl p-3 text-sm ${
                upload === 'failed' ? 'bg-amber-50 text-amber-800' : 'bg-teal-50 text-teal-800'
              }`}
            >
              {uploadMsg}
            </p>
          )}
          {!uploadMsg && initial && <ScanBanner e={initial} />}
          {!uploadMsg && initial?.scanStatus === 'needs_review' && (
            <Button variant="outline" className="w-full" disabled={rescanning} onClick={rescan}>
              {rescanning ? '다시 인식 요청 중…' : '다시 인식'}
            </Button>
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
          {currency === 'JPY' && (
            <Field
              label="환율"
              hint={
                <>
                  {rateNote}
                  {rateE4 && !Number.isNaN(amountN) && ` · 원화 약 ${formatMoney(toKrw(amountN, 'JPY', rateE4), 'KRW')}`}
                  <br />
                  카드 명세서 환율과 다르면 고쳐 주세요.
                </>
              }
            >
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-slate-600">1엔 =</span>
                <input
                  className={inputCls}
                  inputMode="decimal"
                  value={rate}
                  placeholder="9.12"
                  onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))}
                />
                <span className="shrink-0 text-slate-600">원</span>
              </div>
            </Field>
          )}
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
            onChange={changeMode}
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
          ) : photoOnly ? (
            <p className="text-sm text-slate-500">금액은 영수증 분석이 끝나면 정해져요. 그 전에는 정산에 들어가지 않아요.</p>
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
        <Button className="w-full" disabled={!draft || saving || upload === 'uploading'} onClick={save}>
          {saving ? '저장 중…' : photoOnly ? '사진만 저장 (금액은 자동 분석)' : '저장'}
        </Button>
      </div>
    </>
  )
}

/** 저장된 지출의 자동 분석 상태 */
function ScanBanner({ e }: { e: Expense }) {
  const box = (tone: string, text: string) => <p className={`rounded-xl p-3 text-sm ${tone}`}>{text}</p>
  switch (e.scanStatus) {
    case 'pending':
    case 'scanning':
      return box(
        'bg-slate-100 text-slate-700',
        e.amount === null
          ? '영수증을 분석하는 중이에요. 끝나면 금액·가게명이 채워져요. 금액을 알면 직접 넣어도 돼요.'
          : '영수증을 분석하는 중이에요. 넣은 금액은 그대로 두고 가게명·품목만 채워요.',
      )
    case 'needs_review':
      return box(
        'bg-amber-50 text-amber-800',
        e.scanError === 'need_rate'
          ? '환율을 몰라 금액을 확정하지 못했어요. 환율을 확인하고 저장해 주세요.'
          : `${e.scanError ? SCAN_FAIL_MESSAGE[e.scanError] : '영수증을 읽지 못했어요.'} 금액을 넣고 저장하면 정산에 들어가요.`,
      )
    case 'done':
      return e.scanResult ? box('bg-teal-50 text-teal-800', '영수증에서 자동으로 채웠어요. 금액·가게명을 확인해 주세요.') : null
    default:
      return null
  }
}
