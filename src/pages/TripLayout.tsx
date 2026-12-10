import { useEffect, useRef } from 'react'
import { Link, NavLink, Navigate, Outlet, useLocation, useParams } from 'react-router-dom'
import { api } from '../api'
import { Button, Loading, Page, TopBar } from '../components/ui'
import { useTripData } from '../hooks'
import type { TripCtx } from './tripCtx'

export default function TripLayout() {
  const { tripId = '' } = useParams()
  const { data, error, reload } = useTripData(tripId)
  const { pathname } = useLocation()
  const onForm = /\/(new|e\/)/.test(pathname)
  const waiting = !!data?.expenses.some((e) => e.scanStatus === 'pending' || e.scanStatus === 'scanning')

  // 앱을 열 때 밀린 영수증 분석을 한 번 깨운다 (cron을 기다리지 않게)
  const kicked = useRef(false)
  useEffect(() => {
    if (!waiting || kicked.current) return
    kicked.current = true
    api.kickScans(tripId).catch(() => {})
  }, [waiting, tripId])

  // 분석 중인 지출이 있으면 목록·정산 화면에서 15초마다 새로 불러온다 (입력 중인 폼에서는 하지 않는다)
  useEffect(() => {
    if (!waiting || onForm) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') reload()
    }, 15_000)
    return () => clearInterval(timer)
  }, [waiting, onForm, reload])

  // 세션이 없거나 끊겼으면(재발급 등) 첫 화면(로그인)으로
  if (error?.status === 401) return <Navigate to="/" replace />
  if (error) {
    return (
      <Page>
        <TopBar title="trip-split" />
        <main className="space-y-4 p-6 text-center text-slate-600">
          <p>{error.status === 404 ? '여행방을 찾을 수 없어요.' : error.message}</p>
          {error.status === 404 ? (
            <Link to="/" className="inline-block text-teal-700 underline">
              처음 화면으로
            </Link>
          ) : (
            <Button variant="outline" onClick={reload}>
              다시 시도
            </Button>
          )}
        </main>
      </Page>
    )
  }
  if (!data) return <Loading />

  const { session, trip, expenses } = data
  // 초대 링크로 들어온 멤버 → 그 멤버, 관리자 로그인 → 이 방의 관리자 본인 멤버 (없으면 보기만)
  const me =
    session.members.find((x) => x.tripId === trip.id)?.memberId ?? (session.admin ? trip.adminMemberId : null)
  // 방이 여러 개일 수 있는 사람(관리자, 두 방 이상 초대받은 친구)은 방 목록으로 돌아갈 수 있다
  const canSwitch = session.admin || session.members.length > 1
  const showTabs = !onForm
  const ctx: TripCtx = { trip, expenses, session, me, reload }
  const myName = trip.members.find((m) => m.id === me)?.name
  // 관리 탭은 관리자에게만 렌더링한다 (친구 화면에는 관리 메뉴가 아예 없다)
  const tabs = [
    { to: `/t/${trip.id}`, label: '지출', icon: '🧾', end: true },
    { to: `/t/${trip.id}/settle`, label: '정산', icon: '💸', end: false },
    ...(session.admin ? [{ to: `/t/${trip.id}/manage`, label: '관리', icon: '⚙️', end: false }] : []),
  ]

  return (
    <Page>
      {showTabs && (
        <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 pt-[env(safe-area-inset-top)] backdrop-blur">
          <div className="flex h-12 items-center gap-2 px-4">
            {canSwitch && (
              <Link to="/" aria-label="여행방 목록" className="-ml-2 shrink-0 px-2 text-2xl leading-none text-slate-400">
                ‹
              </Link>
            )}
            <h1 className="flex-1 truncate text-base font-semibold">{trip.name}</h1>
            <span className="shrink-0 text-sm text-slate-500">{myName ?? (session.admin ? '관리자' : '')}</span>
          </div>
        </header>
      )}
      {/* 하단 탭바 높이만큼 비워 둔다 */}
      <div className={`flex-1 ${showTabs ? 'pb-[calc(4.5rem+env(safe-area-inset-bottom))]' : ''}`}>
        <Outlet context={ctx} />
      </div>
      {showTabs && (
        // 모바일에서 엄지가 닿는 하단 탭바
        <nav className="fixed inset-x-0 bottom-0 z-20 mx-auto flex max-w-md border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
          {tabs.map((t) => (
            <NavLink
              key={t.to}
              to={t.to}
              end={t.end}
              className={({ isActive }) =>
                `flex h-16 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-semibold transition ${
                  isActive ? 'text-teal-700' : 'text-slate-400'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    aria-hidden
                    className={`flex h-8 w-12 items-center justify-center rounded-full text-xl leading-none transition ${
                      isActive ? 'bg-teal-50' : 'opacity-50 grayscale'
                    }`}
                  >
                    {t.icon}
                  </span>
                  {t.label}
                </>
              )}
            </NavLink>
          ))}
        </nav>
      )}
    </Page>
  )
}
