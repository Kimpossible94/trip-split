import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../api'
import { DEMO_TRIP_ID } from '../api/mock'
import { Button, Card, Field, Page, TopBar, inputCls } from '../components/ui'
import { formatRate, parseRate } from '../lib/money'
import type { Trip } from '../lib/types'
import { inviteUrl, shareInvite } from '../share'

export default function CreateTrip() {
  const nav = useNavigate()
  const [name, setName] = useState('')
  const [members, setMembers] = useState(['', '', '', ''])
  const [rate, setRate] = useState('9.12')
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<Trip | null>(null)

  const names = members.map((m) => m.trim())
  const rateE4 = parseRate(rate)
  const dup = new Set(names.filter(Boolean)).size !== names.filter(Boolean).length
  const error = !name.trim()
    ? '여행 이름을 입력해 주세요'
    : names.some((n) => !n)
      ? '멤버 4명 이름을 모두 입력해 주세요'
      : dup
        ? '이름이 겹쳐요'
        : !rateE4
          ? '환율을 숫자로 입력해 주세요 (예: 9.12)'
          : null

  async function submit() {
    if (error || !rateE4) return
    setBusy(true)
    try {
      setCreated(await api.createTrip({ name: name.trim(), memberNames: names, krwPerJpyE4: rateE4 }))
    } finally {
      setBusy(false)
    }
  }

  if (created) {
    return (
      <Page>
        <TopBar title="여행방을 만들었어요" />
        <main className="space-y-4 p-4">
          <Card className="space-y-3">
            <p className="text-lg font-semibold">{created.name}</p>
            <p className="text-sm text-slate-600">
              {created.members.map((m) => m.name).join(' · ')} · 1엔 = {formatRate(created.krwPerJpyE4)}원
            </p>
            <div className="break-all rounded-xl bg-slate-100 p-3 font-mono text-xs text-slate-700">
              {inviteUrl(created.id)}
            </div>
            <p className="text-xs text-slate-500">이 링크를 아는 사람만 들어올 수 있어요. 단톡방에만 공유하세요.</p>
            <Button variant="outline" className="w-full" onClick={() => shareInvite(created.id, created.name)}>
              초대 링크 공유
            </Button>
          </Card>
          <Button className="w-full" onClick={() => nav(`/t/${created.id}`)}>
            시작하기
          </Button>
        </main>
      </Page>
    )
  }

  return (
    <Page>
      <TopBar title="새 여행방" />
      <main className="space-y-4 p-4 pb-10">
        <Card className="space-y-4">
          <Field label="여행 이름">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="도쿄 3박 4일" />
          </Field>
          <div>
            <span className="mb-1.5 block text-sm font-medium text-slate-600">멤버 4명</span>
            <div className="grid grid-cols-2 gap-2">
              {members.map((m, i) => (
                <input
                  key={i}
                  className={inputCls}
                  value={m}
                  placeholder={`멤버 ${i + 1}`}
                  onChange={(e) => setMembers(members.map((x, j) => (j === i ? e.target.value : x)))}
                />
              ))}
            </div>
          </div>
          <Field label="환율" hint="나중에 정산 화면에서 바꿀 수 있어요">
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-slate-600">1엔 =</span>
              <input className={inputCls} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
              <span className="shrink-0 text-slate-600">원</span>
            </div>
          </Field>
        </Card>
        {error && <p className="text-center text-sm text-slate-500">{error}</p>}
        <Button className="w-full" disabled={!!error || busy} onClick={submit}>
          {busy ? '만드는 중…' : '여행방 만들기'}
        </Button>
        <p className="text-center text-xs text-slate-400">
          초대 링크를 받았다면 그 링크로 들어오세요 ·{' '}
          <Link className="underline" to={`/t/${DEMO_TRIP_ID}`}>
            데모 여행방 보기
          </Link>
        </p>
      </main>
    </Page>
  )
}
