import { useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { api, tokenFromInput, type Session } from '../api'
import { Button, Card, Field, Loading, Page, TopBar, inputCls } from '../components/ui'
import { useLoad, useSession } from '../hooks'

/** 첫 화면: 관리자는 여행방 목록, 친구는 방이 하나면 그 방으로 바로(여러 개면 목록), 아니면 로그인 */
export default function Home() {
  const { data: session, error, reload } = useSession()
  if (error) return <ErrorScreen message={error.message} onRetry={reload} />
  if (!session) return <Loading />
  if (!session.admin && session.members.length === 1) return <Navigate to={`/t/${session.members[0].tripId}`} replace />
  if (session.admin || session.members.length > 1) return <TripList session={session} />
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

/** 여행방 목록. 관리자는 모든 방 + 새 방 만들기, 친구는 초대받은 방만 */
function TripList({ session }: { session: Session }) {
  const { data: trips, error, reload } = useLoad(() => api.listTrips(), [])
  const [creating, setCreating] = useState(false)
  const nameIn = (tripId: string) => session.members.find((x) => x.tripId === tripId)?.name

  async function logout() {
    await api.logout().catch(() => {})
    location.replace('/')
  }

  if (error) return <ErrorScreen message={error.message} onRetry={reload} />
  if (!trips) return <Loading />
  // 관리자인데 방이 하나도 없으면 바로 만들기
  const showCreate = session.admin && (creating || trips.length === 0)

  return (
    <Page>
      <TopBar
        title="여행방"
        right={
          <button className="text-sm text-slate-500" onClick={logout}>
            로그아웃
          </button>
        }
      />
      <main className="space-y-4 p-4">
        {trips.length > 0 && (
          <ul className="space-y-2.5">
            {trips.map((t) => (
              <li key={t.id}>
                <Link
                  to={`/t/${t.id}`}
                  className="flex items-center gap-3 rounded-3xl bg-white px-5 py-4 shadow-sm ring-1 ring-slate-900/5 active:bg-slate-50"
                >
                  <span aria-hidden className="text-2xl">
                    ✈️
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{t.name}</p>
                    <p className="text-xs text-slate-500">
                      멤버 {t.memberCount}명{nameIn(t.id) ? ` · ${nameIn(t.id)}(으)로 참여` : ''}
                    </p>
                  </div>
                  <span className="text-xl text-slate-300">›</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {showCreate ? (
          <CreateTrip onCancel={trips.length ? () => setCreating(false) : undefined} />
        ) : (
          session.admin && (
            <Button variant="outline" className="w-full" onClick={() => setCreating(true)}>
              ＋ 새 여행방 만들기
            </Button>
          )
        )}
      </main>
    </Page>
  )
}

function CreateTrip({ onCancel }: { onCancel?: () => void }) {
  const nav = useNavigate()
  const [name, setName] = useState('')
  const [myName, setMyName] = useState(() => localStorage.getItem('ts_admin_name') ?? '')
  const [busy, setBusy] = useState(false)

  async function create() {
    setBusy(true)
    try {
      const trip = await api.createTrip(name.trim(), myName.trim())
      localStorage.setItem('ts_admin_name', myName.trim())
      // 다음 할 일은 친구 초대
      nav(`/t/${trip.id}/manage`, { replace: true })
    } catch (e) {
      alert((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="space-y-3">
      <p className="font-semibold">새 여행방</p>
      <Field label="여행 이름">
        <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="도쿄 3박 4일" />
      </Field>
      <Field label="내 이름" hint="이 이름으로 멤버가 돼서 지출 등록·정산에 같이 참여해요">
        <input className={inputCls} value={myName} onChange={(e) => setMyName(e.target.value)} placeholder="영범" />
      </Field>
      <div className="flex gap-2">
        {onCancel && (
          <Button variant="outline" className="flex-1" onClick={onCancel}>
            취소
          </Button>
        )}
        <Button className="flex-1" disabled={!name.trim() || !myName.trim() || busy} onClick={create}>
          만들기
        </Button>
      </div>
      <p className="text-xs text-slate-500">친구는 초대받은 방만 볼 수 있어요.</p>
    </Card>
  )
}
