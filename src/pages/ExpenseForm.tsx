import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, type RateInfo } from '../api'
import { Amount, Button, Card, Chip, Field, Segmented, SectionTitle, TopBar, inputCls } from '../components/ui'
import { newId } from '../lib/id'
import { resizeToJpeg } from '../lib/image'
import { formatMoney, formatRate, parseRate, toKrw } from '../lib/money'
import { SCAN_FAIL_MESSAGE, scanToDraft } from '../lib/receipt'
import { expenseShares } from '../lib/split'
import { isCounted, type Currency, type Expense, type ExpenseItem, type Shares } from '../lib/types'
import { useTrip } from './tripCtx'

const today = () => new Date().toLocaleDateString('sv-SE')
const digits = (s: string) => s.replace(/[^\d]/g, '')
const toInt = (s: string) => (s === '' ? NaN : Number(s))
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`

export default function ExpenseFormRoute() {
  const { expenseId } = useParams()
  const { expenses } = useTrip()
  const existing = expenseId ? expenses.find((e) => e.id === expenseId) : undefined
  if (expenseId && !existing) return <p className="p-6 text-center text-slate-500">지출을 찾을 수 없어요.</p>
  return <ExpenseForm key={expenseId ?? 'new'} initial={existing} />
}

type ItemDraft = Omit<ExpenseItem, 'amount'> & { amount: string }
type Photo = { path: string; url: string }
/** 새 지출에서 한 번에 올릴 수 있는 사진 수 (2장 이상이면 사진마다 지출 하나) */
const MAX_PHOTOS = 5
const toDraft = (items: ExpenseItem[]): ItemDraft[] => items.map((i) => ({ ...i, amount: String(i.amount) }))

/** 자동 환율 안내 문구 */
function rateNoteOf(r: RateInfo, date: string): string {
  if (!r.krwPerJpyE4) return '환율을 가져오지 못했어요. 직접 입력해 주세요'
  if (r.source === 'last') return '그날 환율을 가져오지 못해 이 여행방에서 마지막으로 쓴 환율을 넣었어요'
  if (r.date && r.date !== date) return `${md(date)}은 공표 환율이 없어 ${md(r.date)} 환율이에요 (Frankfurter)`
  return `${md(date)} 환율이에요 (Frankfurter)`
}

function ExpenseForm({ initial }: { initial?: Expense }) {
  const { trip, me, reload } = useTrip()
  const nav = useNavigate()
  const allIds = trip.members.map((m) => m.id)
  const nameOf = (id: string) => trip.members.find((m) => m.id === id)?.name ?? '삭제된 멤버'

  const [payerId, setPayerId] = useState(initial?.payerId ?? me ?? allIds[0] ?? '')
  const [store, setStore] = useState(initial?.store ?? '')
  const [date, setDate] = useState(initial?.date ?? today())
  const [amount, setAmount] = useState(initial?.amount != null ? String(initial.amount) : '')
  const [currency, setCurrency] = useState<Currency>(initial?.currency ?? 'JPY')
  const [rate, setRate] = useState(initial?.krwPerJpyE4 ? formatRate(initial.krwPerJpyE4) : '')
  /** 사람이 환율을 직접 고쳤는지 (고쳤으면 날짜가 바뀌어도 자동 환율로 바꾸지 않는다) */
  const [rateManual, setRateManual] = useState(!!initial?.rateManual)
  const [rateNote, setRateNote] = useState(
    initial?.krwPerJpyE4 ? (initial.rateManual ? '직접 입력한 환율' : `${md(initial.date)} 환율`) : '',
  )
  /** '자동 환율로' 누를 때마다 바뀌어 다시 불러오게 한다 */
  const [rateKey, setRateKey] = useState(0)
  const rateReq = useRef(0)
  const [participants, setParticipants] = useState<string[]>(initial?.participantIds ?? allIds)
  const [mode, setMode] = useState<'equal' | 'items'>(initial?.split.kind ?? 'equal')
  // 분석이 끝난 지출이면 영수증 품목을 바로 보여 준다 (N빵인 동안은 모두 참여자 전원)
  const [items, setItems] = useState<ItemDraft[]>(() =>
    initial?.split.kind === 'items'
      ? toDraft(initial.split.items)
      : initial?.scanResult
        ? toDraft(scanToDraft(initial.scanResult, initial.participantIds, newId).items)
        : [],
  )
  /** 새 지출이면 최대 5장, 수정이면 1장 (새 사진을 고르면 바꾼다) */
  const [photos, setPhotos] = useState<Photo[]>(() =>
    initial?.receiptPath ? [{ path: initial.receiptPath, url: initial.receiptUrl ?? '' }] : [],
  )
  const receiptPath = photos[0]?.path
  const receiptUrl = photos[0]?.url
  /** 사진 여러 장: 결제자·함께한 사람만 고르고 사진마다 지출을 만든다 (금액·가게명·날짜는 자동 분석) */
  const batch = !initial && photos.length > 1
  const [upload, setUpload] = useState<'idle' | 'uploading' | 'done' | 'failed'>('idle')
  const [uploadMsg, setUploadMsg] = useState('')
  /** 연타 방지: state 반영 전 두 번째 탭도 막는다 */
  const busy = useRef(false)
  const [rescanning, setRescanning] = useState(false)
  const [saving, setSaving] = useState(false)
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)

  /** 사진은 줄여서 올리기만 한다. 금액·가게명·품목은 저장한 뒤 서버가 자동으로 읽는다 */
  async function onFiles(list: FileList | null) {
    const picked = [...(list ?? [])]
    if (!picked.length || busy.current) return
    // 수정: 한 장만 (바꾸기). 새 지출: 남은 자리만큼
    const room = initial ? 1 : MAX_PHOTOS - photos.length
    const files = picked.slice(0, Math.max(room, 0))
    if (!files.length) return
    busy.current = true
    setUpload('uploading')
    setUploadMsg('')
    const added: Photo[] = []
    let failed = ''
    try {
      for (let i = 0; i < files.length; i++) {
        setUploadMsg(files.length > 1 ? `사진을 올리는 중… ${i + 1}/${files.length}` : '')
        try {
          const jpeg = await resizeToJpeg(files[i]).catch(() => {
            throw new Error('사진을 열지 못했어요. 다른 사진을 골라 주세요.')
          })
          const r = await api.uploadReceipt(trip.id, jpeg)
          added.push({ path: r.path, url: r.url })
          setPhotos((cur) => (initial ? [{ path: r.path, url: r.url }] : [...cur, { path: r.path, url: r.url }]))
        } catch (e) {
          failed = (e as Error).message
        }
      }
    } finally {
      busy.current = false
    }
    const cut =
      picked.length > files.length ? ` 한 번에 ${MAX_PHOTOS}장까지라 ${picked.length - files.length}장은 빠졌어요.` : ''
    if (failed && !added.length) {
      setUpload('failed')
      setUploadMsg(`사진을 올리지 못했어요: ${failed}${cut}`)
      return
    }
    setUpload(failed ? 'failed' : 'done')
    const total = initial ? 1 : photos.length + added.length
    setUploadMsg(
      (failed ? `${files.length - added.length}장은 올리지 못했어요 (${failed}). ` : '') +
        (total > 1
          ? `사진 ${total}장을 올렸어요. 저장하면 사진마다 지출이 하나씩 생기고, 금액·가게명·날짜를 자동으로 읽어요.`
          : '사진을 올렸어요. 저장하면 금액·가게명·품목을 자동으로 읽어요. 금액을 알면 직접 넣어도 돼요.') +
        cut,
    )
  }

  function removePhoto(path: string) {
    setPhotos((cur) => cur.filter((p) => p.path !== path))
    setUploadMsg('')
    setUpload('idle')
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

  // 엔화면 지출 날짜의 환율을 서버에 물어 채운다 (날짜를 바꾸면 다시). 직접 고친 환율은 건드리지 않는다
  useEffect(() => {
    if (currency !== 'JPY' || rateManual) return
    // 저장된 지출을 처음 열었을 때는 저장된 환율 그대로
    if (rateKey === 0 && initial?.krwPerJpyE4 && initial.currency === 'JPY' && date === initial.date) return
    const my = ++rateReq.current
    api
      .getRate(trip.id, date)
      .then((r) => {
        if (my !== rateReq.current) return
        if (r.krwPerJpyE4) setRate(formatRate(r.krwPerJpyE4))
        setRateNote(rateNoteOf(r, date))
      })
      .catch(() => my === rateReq.current && setRateNote('환율을 가져오지 못했어요. 직접 입력해 주세요'))
  }, [currency, rateManual, date, rateKey, trip.id, initial])

  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : allIds.filter((x) => x === id || list.includes(x))

  /** N빵인 동안 품목의 먹은 사람은 참여자 전원으로 보인다 */
  const membersOf = (it: ItemDraft) => (mode === 'equal' ? participants : it.memberIds)

  /** 품목의 멤버 칩을 탭: N빵이었으면 지금 참여자로 품목을 채우고 품목별로 바꾼 뒤 그 사람만 켜고 끈다 */
  function toggleItemMember(itemId: string, memberId: string) {
    const base = mode === 'equal' ? items.map((it) => ({ ...it, memberIds: [...participants] })) : items
    setItems(base.map((it) => (it.id === itemId ? { ...it, memberIds: toggle(it.memberIds, memberId) } : it)))
    setMode('items')
  }

  function changeMode(m: 'equal' | 'items') {
    if (m === 'items' && mode === 'equal') setItems(items.map((it) => ({ ...it, memberIds: [...participants] })))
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
  else if (batch) {
    if (participants.length === 0) error = '참여자를 1명 이상 골라 주세요'
  } else if (Number.isNaN(amountN) && !photoOnly) error = '금액을 입력하거나 영수증 사진을 올려 주세요'
  else if (currency === 'JPY' && !rateE4 && !photoOnly) error = '환율을 입력해 주세요 (예: 9.12)'
  else if (photoOnly && mode === 'items') error = '품목별로 나누려면 금액이 필요해요'
  else if (participants.length === 0) error = '참여자를 1명 이상 골라 주세요'
  else if (mode === 'items') {
    if (items.length === 0) error = '품목을 추가해 주세요'
    else if (itemNs.some(Number.isNaN)) error = '품목 금액을 입력해 주세요'
    else if (items.some((i) => i.memberIds.length === 0)) error = '나눌 사람이 없는 품목이 있어요'
  }

  let draft: Expense | null = null
  let shares: Shares = {}
  if (!error && !batch) {
    draft = {
      id: initial?.id ?? newId(),
      payerId,
      store: store.trim(),
      date,
      amount: photoOnly ? null : amountN,
      currency,
      ...(rateE4 ? { krwPerJpyE4: rateE4 } : {}),
      rateManual: currency === 'JPY' && rateManual,
      participantIds: participants,
      split:
        mode === 'items'
          ? {
              kind: 'items',
              items: items.map((i, k) => ({
                ...i,
                name: i.name.trim(),
                amount: itemNs[k],
              })),
            }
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

  /** 사진 여러 장: 사진마다 '사진만' 지출을 만든다. 중간에 실패하면 저장된 사진은 목록에서 빼고 남은 것만 다시 저장할 수 있게 */
  async function saveBatch() {
    if (error) return
    setSaving(true)
    let left = photos
    try {
      for (const p of photos) {
        await api.saveExpense(trip.id, {
          id: newId(),
          payerId,
          store: '',
          date,
          amount: null,
          currency,
          participantIds: participants,
          split: { kind: 'equal' },
          receiptPath: p.path,
          scanStatus: 'none',
          createdAt: new Date().toISOString(),
        })
        left = left.filter((x) => x.path !== p.path)
      }
      reload()
      nav(`/t/${trip.id}`)
    } catch (e) {
      setPhotos(left)
      reload()
      alert(
        `${photos.length - left.length}건은 저장했고, 나머지 ${left.length}장은 저장하지 못했어요: ${(e as Error).message}`,
      )
    } finally {
      setSaving(false)
    }
  }

  async function save() {
    if (batch) return saveBatch()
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
  /** 새 지출에서 5장을 다 채웠으면 더 못 고른다 (수정은 바꾸기라 항상 가능) */
  const full = !initial && photos.length >= MAX_PHOTOS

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
      <main className="space-y-4 px-4 pt-4 pb-32">
        {/* 영수증 */}
        <Card className="space-y-3">
          <SectionTitle>영수증</SectionTitle>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="flex-1"
              disabled={upload === 'uploading' || full}
              onClick={() => cameraRef.current?.click()}
            >
              📷 촬영
            </Button>
            <Button
              variant="outline"
              className="flex-1"
              disabled={upload === 'uploading' || full}
              onClick={() => galleryRef.current?.click()}
            >
              🖼 갤러리
            </Button>
          </div>
          {!initial && !uploadMsg && (
            <p className="text-xs text-slate-500">
              {full
                ? `한 번에 ${MAX_PHOTOS}장까지예요.`
                : `영수증 여러 장은 갤러리에서 ${MAX_PHOTOS}장까지 한 번에 골라요. 사진마다 지출이 하나씩 생겨요.`}
            </p>
          )}
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              onFiles(e.target.files)
              e.target.value = '' // 같은 사진을 다시 골라도 onChange가 오게
            }}
          />
          <input
            ref={galleryRef}
            type="file"
            accept="image/*"
            multiple={!initial}
            hidden
            onChange={(e) => {
              onFiles(e.target.files)
              e.target.value = ''
            }}
          />
          {photos.length > 1 ? (
            <ul className="grid grid-cols-3 gap-2">
              {photos.map((p, i) => (
                <li key={p.path} className="relative">
                  <img
                    src={p.url}
                    alt={`영수증 ${i + 1}`}
                    className="aspect-[3/4] w-full rounded-xl bg-slate-100 object-cover"
                  />
                  <span className="absolute left-1.5 top-1.5 rounded-full bg-black/55 px-1.5 text-xs font-semibold text-white">
                    {i + 1}
                  </span>
                  <button
                    type="button"
                    aria-label={`${i + 1}번 사진 빼기`}
                    className="absolute right-1 top-1 h-7 w-7 rounded-full bg-black/55 text-sm text-white"
                    onClick={() => removePhoto(p.path)}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            receiptUrl && (
              <div className="relative">
                <a href={receiptUrl} target="_blank" rel="noreferrer" className="block">
                  <img
                    src={receiptUrl}
                    alt="영수증"
                    className="max-h-56 w-full rounded-2xl bg-slate-100 object-contain"
                  />
                </a>
                {!initial && (
                  <button
                    type="button"
                    aria-label="사진 빼기"
                    className="absolute right-2 top-2 h-8 w-8 rounded-full bg-black/55 text-sm text-white"
                    onClick={() => removePhoto(receiptPath!)}
                  >
                    ✕
                  </button>
                )}
              </div>
            )
          )}
          {upload === 'uploading' && !uploadMsg && <p className="text-sm text-slate-600">사진을 올리는 중…</p>}
          {uploadMsg && (
            <p
              className={`rounded-2xl p-3.5 text-sm ${
                upload === 'failed'
                  ? 'bg-amber-50 text-amber-800'
                  : upload === 'uploading'
                    ? 'bg-slate-100 text-slate-700'
                    : 'bg-teal-50 text-teal-800'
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
          <p className="text-xs leading-relaxed text-slate-400">
            영수증 인식은 Google Gemini 무료 버전을 써요. 사진이 Google 서비스 개선에 쓰일 수 있어요.
          </p>
        </Card>

        {/* 금액 */}
        {!batch && (
          <Card className="space-y-4">
            <SectionTitle>금액 (영수증 합계)</SectionTitle>
            <div className="flex items-center gap-3">
              <input
                className="min-w-0 flex-1 border-b-2 border-slate-200 bg-transparent pb-1 text-3xl font-bold tracking-tight tabular-nums outline-none placeholder:text-slate-300 focus:border-teal-600"
                inputMode="numeric"
                aria-label="금액"
                value={amount ? Number(amount).toLocaleString('ko-KR') : ''}
                onChange={(e) => setAmount(digits(e.target.value))}
                placeholder={photoOnly ? '자동 분석' : '0'}
              />
              <div className="w-28 shrink-0">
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
            {currency === 'JPY' && (
              <div className="rounded-2xl bg-slate-50 p-3.5">
                <div className="flex items-center gap-2">
                  <span className="shrink-0 text-sm text-slate-500">1엔 =</span>
                  <input
                    className="w-24 rounded-xl border border-slate-200 bg-white px-3 py-2 text-base tabular-nums outline-none focus:border-teal-600"
                    inputMode="decimal"
                    aria-label="환율"
                    value={rate}
                    placeholder="9.12"
                    onChange={(e) => {
                      setRate(e.target.value.replace(/[^\d.]/g, ''))
                      setRateManual(true)
                      setRateNote('직접 입력한 환율 (날짜를 바꿔도 그대로)')
                    }}
                  />
                  <span className="shrink-0 text-sm text-slate-500">원</span>
                  {rateE4 && !Number.isNaN(amountN) && (
                    <span className="ml-auto text-sm font-semibold tabular-nums text-slate-700">
                      ≈ {formatMoney(toKrw(amountN, 'JPY', rateE4), 'KRW')}
                    </span>
                  )}
                </div>
                <p className="mt-2 text-xs text-slate-500">
                  {rateNote}
                  {rateManual ? (
                    <button
                      type="button"
                      className="ml-2 font-semibold text-teal-700"
                      onClick={() => {
                        setRateManual(false)
                        setRateKey((k) => k + 1)
                      }}
                    >
                      날짜 환율로
                    </button>
                  ) : (
                    <> · 카드 명세서 환율과 다르면 고쳐 주세요</>
                  )}
                </p>
              </div>
            )}
          </Card>
        )}

        {/* 기본 정보 */}
        <Card className="space-y-5">
          <Field label="결제한 사람">
            <div className="flex flex-wrap gap-2">
              {trip.members.map((m) => (
                <Chip key={m.id} active={payerId === m.id} onClick={() => setPayerId(m.id)}>
                  {m.name}
                </Chip>
              ))}
            </div>
          </Field>
          {!batch && (
            <>
              <Field label="가게명">
                <input
                  className={inputCls}
                  value={store}
                  onChange={(e) => setStore(e.target.value)}
                  placeholder="一蘭 渋谷店"
                />
              </Field>
              <Field label="날짜">
                <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
              </Field>
            </>
          )}
        </Card>

        {/* 나누기 */}
        <Card className="space-y-5">
          <Field label="함께한 사람">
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
          {batch ? (
            <p className="text-xs text-slate-500">
              사진마다 함께한 사람끼리 N빵으로 저장돼요. 품목별로 나누려면 분석이 끝난 뒤 지출을 열어 바꿔 주세요.
            </p>
          ) : (
            <Segmented
              value={mode}
              onChange={changeMode}
              options={[
                { value: 'equal', label: 'N빵' },
                { value: 'items', label: '품목별' },
              ]}
            />
          )}
          {!batch && (mode === 'items' || items.length > 0) && (
            <div className="space-y-3">
              <p className="text-xs text-slate-500">
                {mode === 'equal'
                  ? '지금은 함께한 사람끼리 똑같이 나눠요. 품목에서 이름을 눌러 빼면 품목별로 바뀌어요.'
                  : '품목마다 나눌 사람을 눌러 켜고 끄세요. 여러 명이면 그 품목을 똑같이 나눠요.'}
              </p>
              <ul className="space-y-2.5">
                {items.map((it) => {
                  const ms = membersOf(it)
                  const n = toInt(it.amount)
                  return (
                    <li key={it.id} className="rounded-2xl border border-slate-200 p-3.5">
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <input
                            className="w-full bg-transparent font-medium outline-none placeholder:text-slate-300"
                            value={it.name}
                            placeholder="품목 이름"
                            onChange={(e) => updateItem(it.id, { name: e.target.value })}
                          />
                          {(it.nameKo || it.quantity > 1) && (
                            <p className="text-xs text-slate-500">
                              {it.nameKo}
                              {it.quantity > 1 && ` × ${it.quantity}`}
                            </p>
                          )}
                        </div>
                        <input
                          className="w-24 shrink-0 rounded-lg bg-slate-50 px-2 py-1 text-right font-semibold tabular-nums outline-none focus:ring-2 focus:ring-teal-600/20"
                          inputMode="numeric"
                          aria-label="품목 금액"
                          value={it.amount}
                          placeholder="0"
                          onChange={(e) =>
                            updateItem(it.id, {
                              amount: digits(e.target.value),
                            })
                          }
                        />
                      </div>
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        {trip.members.map((m) => (
                          <Chip
                            key={m.id}
                            size="sm"
                            active={ms.includes(m.id)}
                            onClick={() => toggleItemMember(it.id, m.id)}
                          >
                            {m.name}
                          </Chip>
                        ))}
                        {mode === 'items' && (
                          <button
                            type="button"
                            className="ml-auto px-1 text-xs text-slate-400"
                            onClick={() => setItems(items.filter((x) => x.id !== it.id))}
                          >
                            삭제
                          </button>
                        )}
                      </div>
                      {ms.length > 1 && !Number.isNaN(n) && n > 0 && (
                        <p className="mt-1.5 text-xs text-slate-500">
                          {ms.length}명이 나눠요 · 1인 약 {formatMoney(Math.floor(n / ms.length), currency)}
                        </p>
                      )}
                    </li>
                  )
                })}
              </ul>
              {mode === 'items' && (
                <>
                  <Button
                    variant="ghost"
                    className="w-full"
                    onClick={() =>
                      setItems([
                        ...items,
                        {
                          id: newId(),
                          name: '',
                          quantity: 1,
                          amount: '',
                          memberIds: [...participants],
                        },
                      ])
                    }
                  >
                    + 품목 추가
                  </Button>
                  <dl className="space-y-1.5 rounded-2xl bg-slate-50 p-3.5 text-sm">
                    <div className="flex justify-between">
                      <dt className="text-slate-500">품목 합</dt>
                      <dd className="tabular-nums">{formatMoney(itemSum, currency)}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">영수증 합계</dt>
                      <dd className="tabular-nums">{Number.isNaN(amountN) ? '-' : formatMoney(amountN, currency)}</dd>
                    </div>
                    {diff !== 0 && (
                      <div className="flex justify-between font-medium">
                        <dt className="text-slate-600">차액 (세금·할인 등)</dt>
                        <dd className={`tabular-nums ${diff > 0 ? 'text-slate-800' : 'text-teal-700'}`}>
                          {diff > 0 ? '+' : ''}
                          {formatMoney(diff, currency)}
                        </dd>
                      </div>
                    )}
                    {diff !== 0 && <p className="pt-1 text-xs text-slate-500">차액은 각자 품목 금액 비율로 나눠요.</p>}
                  </dl>
                </>
              )}
            </div>
          )}
        </Card>

        {/* 미리보기 */}
        {batch ? (
          error && <p className="px-1 text-sm text-amber-700">{error}</p>
        ) : (
          <Card>
            <SectionTitle>사람별 몫</SectionTitle>
            {error ? (
              <p className="text-sm text-amber-700">{error}</p>
            ) : photoOnly ? (
              <p className="text-sm text-slate-500">
                금액은 영수증 분석이 끝나면 정해져요. 그 전에는 정산에 들어가지 않아요.
              </p>
            ) : (
              <ul className="space-y-2">
                {trip.members
                  .filter((m) => shares[m.id])
                  .map((m) => (
                    <li key={m.id} className="flex items-baseline justify-between">
                      <span className={m.id === me ? 'font-semibold text-teal-800' : 'text-slate-700'}>
                        {nameOf(m.id)}
                        {m.id === me && ' (나)'}
                      </span>
                      <Amount className="text-base">{formatMoney(shares[m.id], currency)}</Amount>
                    </li>
                  ))}
              </ul>
            )}
          </Card>
        )}

        {initial && (
          <Button variant="danger" className="w-full" onClick={remove}>
            지출 삭제
          </Button>
        )}
      </main>
      <div className="fixed inset-x-0 bottom-0 z-10 mx-auto max-w-md border-t border-slate-200 bg-white/95 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur">
        <Button
          className="w-full"
          disabled={(batch ? !!error : !draft) || saving || upload === 'uploading'}
          onClick={save}
        >
          {saving
            ? '저장 중…'
            : batch
              ? `사진 ${photos.length}장 저장 (지출 ${photos.length}건, 자동 분석)`
              : photoOnly
                ? '사진만 저장 (금액은 자동 분석)'
                : '저장'}
        </Button>
      </div>
    </>
  )
}

/** 저장된 지출의 자동 분석 상태 */
function ScanBanner({ e }: { e: Expense }) {
  const box = (tone: string, text: string) => <p className={`rounded-2xl p-3.5 text-sm ${tone}`}>{text}</p>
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
      return e.scanResult
        ? box('bg-teal-50 text-teal-800', '영수증에서 자동으로 채웠어요. 금액·가게명과 품목을 확인해 주세요.')
        : null
    default:
      return null
  }
}
