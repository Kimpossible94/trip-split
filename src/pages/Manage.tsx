import { useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { api, inviteUrl, type Invite, type MemberStatus } from '../api'
import { Button, Card, Field, inputCls } from '../components/ui'
import { useLoad } from '../hooks'
import { copyText, shareLink } from '../share'
import { useTrip } from './tripCtx'

const fmt = (iso: string) =>
  new Date(iso).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })

function statusText(m: MemberStatus): { text: string; tone: string } {
  if (m.isAdmin) return { text: '관리자 로그인으로 참여', tone: 'text-slate-500' }
  switch (m.inviteState) {
    case 'pending':
      return { text: `대기 중 · ${fmt(m.inviteExpiresAt!)}까지`, tone: 'text-slate-500' }
    case 'used':
      return {
        text: m.activeSessions > 0 ? `사용됨 · 입장한 기기 ${m.activeSessions}대` : '사용됨 · 로그인 끊김',
        tone: 'text-teal-700',
      }
    case 'expired':
      return { text: '만료됨 · 재발급해야 들어올 수 있어요', tone: 'text-amber-700' }
    default:
      return { text: '초대 링크 없음', tone: 'text-amber-700' }
  }
}

/** 관리자 전용: 친구 초대·재발급·삭제, 초대 현황. 친구에게는 이 화면도 탭도 렌더링하지 않는다 */
export default function Manage() {
  const { trip, session, reload } = useTrip()
  if (!session.admin) return <Navigate to={`/t/${trip.id}`} replace />
  return <ManageAdmin key={trip.id} reloadTrip={reload} />
}

function ManageAdmin({ reloadTrip }: { reloadTrip: () => void }) {
  const { trip } = useTrip()
  const members = useLoad(() => api.memberStatuses(trip.id), [trip.id])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  /** 방금 만든 링크 (토큰은 다시 볼 수 없으니 이 화면에서만 보여준다) */
  const [fresh, setFresh] = useState<({ name: string } & Invite) | null>(null)

  async function run<T>(f: () => Promise<T>): Promise<T | undefined> {
    setBusy(true)
    try {
      return await f()
    } catch (e) {
      alert((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function add() {
    const r = await run(() => api.addMember(trip.id, name.trim()))
    if (!r) return
    setFresh({ name: r.member.name, token: r.token, expiresAt: r.expiresAt })
    setName('')
    members.reload()
    reloadTrip()
  }

  async function reissue(m: MemberStatus) {
    const warn = m.inviteState === 'expired' ? '' : `\n이전 링크와 ${m.name}의 기존 로그인은 모두 끊겨요.`
    if (!confirm(`${m.name}의 초대 링크를 새로 만들까요?${warn}`)) return
    const r = await run(() => api.reissueInvite(trip.id, m.id))
    if (!r) return
    setFresh({ name: m.name, ...r })
    members.reload()
  }

  async function remove(m: MemberStatus) {
    if (!confirm(`${m.name}을(를) 삭제할까요?`)) return
    await run(() => api.deleteMember(trip.id, m.id))
    members.reload()
    reloadTrip()
  }

  async function logout() {
    await api.logout().catch(() => {})
    location.replace('/')
  }

  return (
    <main className="space-y-4 p-4">
      {fresh && (
        <Card className="space-y-3 ring-2 ring-teal-600">
          <p className="font-semibold">{fresh.name}의 초대 링크</p>
          <div className="break-all rounded-xl bg-slate-100 p-3 font-mono text-xs">{inviteUrl(fresh.token)}</div>
          <p className="text-xs text-slate-500">
            한 번만 쓸 수 있고 {fmt(fresh.expiresAt)}까지(24시간) 유효해요. 이 화면을 벗어나면 다시 볼 수 없어요. 본인에게만
            보내 주세요.
          </p>
          <div className="flex gap-2">
            <Button
              className="flex-1"
              onClick={() =>
                shareLink(inviteUrl(fresh.token), trip.name, `${fresh.name}님, ${trip.name} 정산방 초대 링크예요`)
              }
            >
              공유
            </Button>
            <Button variant="outline" className="flex-1" onClick={() => copyText(inviteUrl(fresh.token))}>
              복사
            </Button>
          </div>
        </Card>
      )}

      <Card className="space-y-3">
        <Field label="친구 초대" hint="이 이름으로 멤버가 등록돼요. 들어온 사람이 이름을 바꿀 수 없어요.">
          <div className="flex gap-2">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="이름" />
            <Button className="shrink-0" disabled={!name.trim() || busy} onClick={add}>
              초대
            </Button>
          </div>
        </Field>
      </Card>

      <Card>
        <p className="mb-2 text-sm font-medium text-slate-600">초대 현황 (초대한 순서)</p>
        {members.error ? (
          <p className="py-2 text-sm text-amber-700">{members.error.message}</p>
        ) : !members.data ? (
          <p className="py-2 text-sm text-slate-500">불러오는 중…</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {members.data.map((m) => {
              const st = statusText(m)
              const needsReissue = !m.isAdmin && (m.inviteState === 'expired' || m.inviteState === 'none')
              return (
                <li key={m.id} className="flex items-center gap-2 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">
                      {m.name}
                      {m.isAdmin && <span className="ml-1 text-xs font-normal text-teal-700">나 (관리자)</span>}
                    </p>
                    <p className={`text-xs ${st.tone}`}>{st.text}</p>
                  </div>
                  {needsReissue ? (
                    <Button className="shrink-0 px-3 py-2 text-sm" disabled={busy} onClick={() => reissue(m)}>
                      재발급
                    </Button>
                  ) : (
                    !m.isAdmin && (
                      // 대기 중·사용됨이어도 링크를 잃어버렸거나 폰을 바꿨을 때를 위해 남겨 둔다
                      <button className="px-2 text-sm text-teal-700" disabled={busy} onClick={() => reissue(m)}>
                        재발급
                      </button>
                    )
                  )}
                  {!m.isAdmin && (
                    <button className="px-2 text-sm text-slate-400" disabled={busy} onClick={() => remove(m)}>
                      삭제
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Card>

      <SettlementAdmin reloadTrip={reloadTrip} />

      <button className="w-full py-3 text-sm text-slate-500" onClick={logout}>
        관리자 로그아웃
      </button>
    </main>
  )
}

type SettleAction = 'close' | 'reset' | 'delete'

const ACTION_TEXT: Record<SettleAction, { title: string; desc: string; button: string }> = {
  close: {
    title: '✅ 정산 마무리',
    desc: '지금 정산(멤버·지출·송금 기록)을 그대로 저장해요. 저장한 정산은 정산 탭 맨 아래에서 누구나 볼 수 있고, 지금 정산은 그대로 남아요.',
    button: '저장하기',
  },
  reset: {
    title: '🧹 정산 초기화',
    desc: '지출·송금 기록·영수증 사진을 모두 지워요. 되돌릴 수 없어요. 여행방·멤버·친구 로그인과 마무리한 정산은 남아요.',
    button: '모두 지우기',
  },
  delete: {
    title: '🗑️ 여행방 삭제',
    desc: '이 여행방을 통째로 지워요. 지출·송금 기록·마무리한 정산·영수증 사진·멤버가 모두 사라지고, 친구들도 더 이상 들어올 수 없어요. 되돌릴 수 없어요.',
    button: '방 삭제',
  },
}

/** 관리자 전용: 정산 마무리(저장)·정산 초기화. 둘 다 관리자 비밀번호를 다시 입력해야 한다 */
function SettlementAdmin({ reloadTrip }: { reloadTrip: () => void }) {
  const { trip, expenses } = useTrip()
  const [action, setAction] = useState<SettleAction | null>(null)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<SettleAction | null>(null)

  function choose(a: SettleAction | null) {
    setAction(a)
    setPassword('')
    setError('')
    setDone(null)
  }

  async function submit() {
    if (!action || !password || busy) return
    setBusy(true)
    setError('')
    try {
      if (action === 'delete') {
        await api.deleteTrip(trip.id, password)
        location.replace('/') // 방 목록으로
        return
      }
      if (action === 'close') await api.closeSettlement(trip.id, password)
      else await api.resetSettlement(trip.id, password)
      setDone(action)
      setAction(null)
      setPassword('')
      reloadTrip()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const text = action ? ACTION_TEXT[action] : null
  return (
    <Card className="space-y-3">
      <p className="text-sm font-medium text-slate-600">정산·여행방 관리</p>
      <div className="flex gap-2">
        <Button
          variant={action === 'close' ? 'primary' : 'outline'}
          className="flex-1 px-3 text-sm"
          onClick={() => choose(action === 'close' ? null : 'close')}
        >
          ✅ 정산 마무리
        </Button>
        <Button
          variant={action === 'reset' ? 'dangerSolid' : 'danger'}
          className="flex-1 px-3 text-sm"
          onClick={() => choose(action === 'reset' ? null : 'reset')}
        >
          🧹 정산 초기화
        </Button>
      </div>
      <button
        type="button"
        className={`w-full rounded-xl py-2.5 text-sm font-medium ${
          action === 'delete' ? 'bg-red-50 text-red-700' : 'text-red-500 active:bg-red-50'
        }`}
        onClick={() => choose(action === 'delete' ? null : 'delete')}
      >
        🗑️ 여행방 삭제
      </button>

      {done && (
        <p className="rounded-xl bg-teal-50 p-3 text-sm text-teal-800">
          {done === 'close' ? (
            <>
              정산을 저장했어요.{' '}
              <Link to={`/t/${trip.id}/settle`} className="font-semibold underline">
                정산 탭
              </Link>
              에서 볼 수 있어요.
            </>
          ) : (
            '정산을 초기화했어요. 새 지출부터 다시 시작해요.'
          )}
        </p>
      )}

      {action && text && (
        <form
          className="space-y-3 rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <p className="font-semibold">{text.title}</p>
          <p className="text-sm leading-relaxed text-slate-600">{text.desc}</p>
          {action === 'delete' && (
            <p className="text-sm font-medium text-red-600">‘{trip.name}’ 방이 삭제돼요.</p>
          )}
          {action === 'reset' && expenses.length > 0 && (
            <p className="text-sm font-medium text-red-600">지출 {expenses.length}건이 지워져요. 필요하면 먼저 마무리해 저장하세요.</p>
          )}
          <Field label="관리자 비밀번호">
            <input
              className={inputCls}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <Button variant="outline" className="flex-1" onClick={() => choose(null)}>
              취소
            </Button>
            <Button
              type="submit"
              variant={action === 'close' ? 'primary' : 'dangerSolid'}
              className="flex-1"
              disabled={!password || busy}
            >
              {busy ? '처리 중…' : text.button}
            </Button>
          </div>
        </form>
      )}
    </Card>
  )
}
