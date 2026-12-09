import { Link, NavLink, Navigate, Outlet, useLocation, useParams } from 'react-router-dom'
import { Button, Loading, Page, TopBar } from '../components/ui'
import { useTripData } from '../hooks'
import type { TripCtx } from './tripCtx'

export default function TripLayout() {
  const { tripId = '' } = useParams()
  const { data, error, reload } = useTripData(tripId)
  const { pathname } = useLocation()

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
    session.member?.tripId === trip.id ? session.member.memberId : session.admin ? trip.adminMemberId : null
  const showTabs = !/\/(new|e\/)/.test(pathname)
  const ctx: TripCtx = { trip, expenses, session, me, reload }

  return (
    <Page>
      <div className={showTabs ? 'flex-1 pb-20' : 'flex-1'}>
        <Outlet context={ctx} />
      </div>
      {showTabs && (
        <nav className="fixed inset-x-0 bottom-0 z-10 mx-auto flex max-w-md border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)]">
          {[
            { to: `/t/${trip.id}`, label: '지출', end: true },
            { to: `/t/${trip.id}/settle`, label: '정산', end: false },
          ].map((t) => (
            <NavLink
              key={t.to}
              to={t.to}
              end={t.end}
              className={({ isActive }) =>
                `flex-1 py-3.5 text-center text-sm font-semibold ${isActive ? 'text-teal-700' : 'text-slate-400'}`
              }
            >
              {t.label}
            </NavLink>
          ))}
        </nav>
      )}
    </Page>
  )
}
