import { Link, NavLink, Outlet, useLocation, useParams } from 'react-router-dom'
import { Button, Card, Loading, Page, TopBar } from '../components/ui'
import { useMe, useTripData } from '../hooks'
import type { TripCtx } from './tripCtx'

export default function TripLayout() {
  const { tripId = '' } = useParams()
  const { trip, expenses, reload, setTrip } = useTripData(tripId)
  const [me, setMe] = useMe(tripId)
  const { pathname } = useLocation()

  if (trip === undefined) return <Loading />
  if (trip === null) {
    return (
      <Page>
        <TopBar title="trip-split" />
        <main className="p-6 text-center text-slate-600">
          <p>여행방을 찾을 수 없어요. 초대 링크를 다시 확인해 주세요.</p>
          <Link to="/" className="mt-4 inline-block text-teal-700 underline">
            새 여행방 만들기
          </Link>
        </main>
      </Page>
    )
  }

  const meValid = me && trip.members.some((m) => m.id === me)
  if (!meValid) {
    return (
      <Page>
        <TopBar title={trip.name} />
        <main className="space-y-4 p-4">
          <Card>
            <p className="mb-4 text-lg font-semibold">누구세요?</p>
            <div className="grid grid-cols-2 gap-2">
              {trip.members.map((m) => (
                <Button key={m.id} variant="outline" onClick={() => setMe(m.id)}>
                  {m.name}
                </Button>
              ))}
            </div>
            <p className="mt-4 text-xs text-slate-500">이 폰에서는 다음부터 자동으로 이 이름으로 들어와요.</p>
          </Card>
        </main>
      </Page>
    )
  }

  const showTabs = !/\/(new|e\/)/.test(pathname)
  const ctx: TripCtx = { trip, expenses, me, setMe, reload, setTrip }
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
