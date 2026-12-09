import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../api'
import { Button, Card, Loading, Page, TopBar } from '../components/ui'
import { isIosSafariBrowser } from '../hooks'

// StrictMode에서 effect가 두 번 돌아도 1회용 토큰을 한 번만 쓰도록
const pending = new Map<string, Promise<{ tripId: string }>>()
function redeemOnce(token: string) {
  if (!pending.has(token)) pending.set(token, api.redeemInvite(token))
  return pending.get(token)!
}

/**
 * /join#<token>
 * 토큰은 fragment라 서버 로그·링크 미리보기에 남지 않고, 소비는 이 화면의 POST로만 한다
 * (카카오톡·iMessage 미리보기 봇이 링크를 열어도 토큰이 쓰이지 않는다).
 */
export default function Join() {
  const nav = useNavigate()
  const [token] = useState(() => location.hash.slice(1))
  const [state, setState] = useState<
    { kind: 'loading' } | { kind: 'ios'; tripId: string } | { kind: 'error'; message: string; tripId?: string }
  >(() => (token ? { kind: 'loading' } : { kind: 'error', message: '초대 링크가 올바르지 않아요' }))

  useEffect(() => {
    // 주소창·방문 기록에서 토큰을 지운다
    history.replaceState(null, '', '/join')
    if (!token) return
    redeemOnce(token)
      .then(({ tripId }) => {
        // iOS Safari: 지금 세션 쿠키가 생겼으니, 이 상태에서 홈 화면에 추가해야 앱으로 쿠키가 복사된다 (iOS 17.2+)
        if (isIosSafariBrowser()) setState({ kind: 'ios', tripId })
        else nav(`/t/${tripId}`, { replace: true })
      })
      .catch(async (e: Error) => {
        // 이미 이 브라우저에서 입장했다면 그대로 보내 준다
        const s = await api.session().catch(() => null)
        setState({ kind: 'error', message: e.message, tripId: s?.member?.tripId })
      })
  }, [token, nav])

  if (state.kind === 'loading') return <Loading />

  if (state.kind === 'ios') {
    return (
      <Page>
        <TopBar title="입장했어요 🎉" />
        <main className="space-y-4 p-4">
          <Card className="space-y-3">
            <p className="font-semibold">먼저 홈 화면에 추가해 주세요</p>
            <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">
              <li>
                아래쪽 <b>공유 버튼</b>(네모에 화살표 ↑)을 누르고
              </li>
              <li>
                <b>홈 화면에 추가</b>를 누르세요
              </li>
              <li>이후에는 홈 화면의 아이콘으로 열면 돼요</li>
            </ol>
            <p className="text-xs text-slate-500">
              지금 추가해야 홈 화면 앱에서도 로그인이 유지돼요. 앱이 로그인 화면으로 열리면 관리자에게 링크를 다시 받아 앱의
              &ldquo;초대 링크 붙여넣기&rdquo;에 넣어 주세요.
            </p>
          </Card>
          <Button variant="outline" className="w-full" onClick={() => nav(`/t/${state.tripId}`, { replace: true })}>
            Safari에서 계속하기
          </Button>
        </main>
      </Page>
    )
  }

  return (
    <Page>
      <TopBar title="초대 링크" />
      <main className="space-y-4 p-6 text-center text-slate-600">
        <p>{state.message}</p>
        {state.tripId ? (
          <Link to={`/t/${state.tripId}`} className="inline-block font-semibold text-teal-700 underline">
            이미 입장한 여행방으로 가기
          </Link>
        ) : (
          <Link to="/" className="inline-block text-teal-700 underline">
            처음 화면으로
          </Link>
        )}
      </main>
    </Page>
  )
}
