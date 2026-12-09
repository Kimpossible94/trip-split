import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { api, tokenFromInput, type ApiError } from '../api'
import { Button, Card, Field, Loading, Page, TopBar, inputCls } from '../components/ui'
import { useLoad, useSession } from '../hooks'

/** 첫 화면: 관리자·멤버는 여행방으로 바로, 아니면 로그인 */
export default function Home() {
  const { data: session, error, reload } = useSession()
  if (error) return <ErrorScreen message={error.message} onRetry={reload} />
  if (!session) return <Loading />
  if (session.admin) return <AdminHome />
  if (session.member) return <Navigate to={`/t/${session.member.tripId}`} replace />
  return <Login onDone={reload} />
}

function ErrorScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Page>
      <TopBar title="trip-split" />
      <main className="space-y-4 p-6 text-center text-slate-600">
        <p>{message}</p>
        <Button variant="outline" onClick={onRetry}>
          다시 시도
        </Button>
      </main>
    </Page>
  )
}

function Login({ onDone }: { onDone: () => void }) {
  const nav = useNavigate()
  const [password, setPassword] = useState('')
  const [link, setLink] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  async function login() {
    setBusy(true)
    setMsg('')
    try {
      await api.adminLogin(password)
      onDone()
    } catch (e) {
      setMsg((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function redeem() {
    const token = tokenFromInput(link)
    if (!token) {
      setMsg('초대 링크 전체를 붙여 넣어 주세요')
      return
    }
    setBusy(true)
    setMsg('')
    try {
      const r = await api.redeemInvite(token)
      nav(`/t/${r.tripId}`, { replace: true })
    } catch (e) {
      setMsg((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Page>
      <TopBar title="trip-split" />
      <main className="space-y-4 p-4">
        <Card className="space-y-3">
          <p className="font-semibold">친구라면</p>
          <p className="text-sm text-slate-600">관리자에게 받은 초대 링크를 열면 바로 들어와요.</p>
          <Field label="홈 화면 앱이라 링크를 열 수 없다면, 여기에 붙여 넣기">
            <input
              className={inputCls}
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="https://…/join#…"
              autoCapitalize="off"
              autoCorrect="off"
            />
          </Field>
          <Button variant="outline" className="w-full" disabled={!link || busy} onClick={redeem}>
            초대 링크로 입장
          </Button>
        </Card>
        <Card className="space-y-3">
          <p className="font-semibold">관리자</p>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              login()
            }}
            className="space-y-3"
          >
            <input
              type="password"
              className={inputCls}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="비밀번호"
              autoComplete="current-password"
            />
            <Button type="submit" className="w-full" disabled={!password || busy}>
              로그인
            </Button>
          </form>
        </Card>
        {msg && <p className="text-center text-sm text-amber-700">{msg}</p>}
      </main>
    </Page>
  )
}

/** 관리자: 여행방(전체 1개)이 있으면 바로 그 방으로, 없으면 만들기 */
function AdminHome() {
  const { data: trips, error, reload } = useLoad(() => api.listTrips(), [])
  if (error) return <ErrorScreen message={error.message} onRetry={reload} />
  if (!trips) return <Loading />
  if (trips[0]) return <Navigate to={`/t/${trips[0].id}`} replace />
  return <CreateTrip />
}

function CreateTrip() {
  const nav = useNavigate()
  const [name, setName] = useState('')
  const [myName, setMyName] = useState('')
  const [busy, setBusy] = useState(false)

  async function create() {
    setBusy(true)
    try {
      const trip = await api.createTrip(name.trim(), myName.trim())
      // 다음 할 일은 친구 초대
      nav(`/t/${trip.id}/manage`, { replace: true })
    } catch (e) {
      alert((e as Error).message)
      // 이미 방이 있으면(409) 그 방으로
      if ((e as ApiError).status === 409) location.replace('/')
    } finally {
      setBusy(false)
    }
  }

  async function logout() {
    await api.logout().catch(() => {})
    location.replace('/')
  }

  return (
    <Page>
      <TopBar
        title="여행방 만들기"
        right={
          <button className="text-sm text-slate-500" onClick={logout}>
            로그아웃
          </button>
        }
      />
      <main className="space-y-4 p-4">
        <Card className="space-y-3">
          <Field label="여행 이름">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="도쿄 3박 4일" />
          </Field>
          <Field label="내 이름" hint="이 이름으로 멤버가 돼서 지출 등록·정산에 같이 참여해요">
            <input className={inputCls} value={myName} onChange={(e) => setMyName(e.target.value)} placeholder="영범" />
          </Field>
          <Button className="w-full" disabled={!name.trim() || !myName.trim() || busy} onClick={create}>
            만들기
          </Button>
          <p className="text-xs text-slate-500">여행방은 하나만 만들 수 있어요.</p>
        </Card>
      </main>
    </Page>
  )
}
