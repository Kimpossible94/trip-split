import { useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { api, inviteUrl, type Invite } from '../api'
import { Button, Card, Field, Loading, Page, TopBar, inputCls } from '../components/ui'
import { useLoad } from '../hooks'
import { copyText, shareLink } from '../share'

export default function AdminTrip() {
  const { tripId = '' } = useParams()
  const trip = useLoad(() => api.getTrip(tripId), [tripId])
  const members = useLoad(() => api.memberStatuses(tripId), [tripId])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  /** 방금 만든 링크 (토큰은 다시 볼 수 없으니 이 화면에서만 보여준다) */
  const [fresh, setFresh] = useState<{ name: string } & Invite | null>(null)

  // 관리자가 아니면 (멤버는 여행방을 볼 수 있어도 관리 API는 403) 첫 화면으로 → 멤버는 자기 여행방으로 간다
  if ([401, 403].includes(trip.error?.status ?? 0) || [401, 403].includes(members.error?.status ?? 0))
    return <Navigate to="/" replace />
  if (trip.error) return <p className="p-6 text-center text-slate-600">{trip.error.message}</p>
  if (!trip.data) return <Loading />
  const t = trip.data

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
    const r = await run(() => api.addMember(tripId, name.trim()))
    if (!r) return
    setFresh({ name: r.member.name, token: r.token, expiresAt: r.expiresAt })
    setName('')
    members.reload()
    trip.reload()
  }

  async function reissue(id: string, memberName: string) {
    if (!confirm(`${memberName}의 초대 링크를 새로 만들까요?\n이전 링크와 ${memberName}의 기존 로그인은 모두 끊겨요.`)) return
    const r = await run(() => api.reissueInvite(tripId, id))
    if (!r) return
    setFresh({ name: memberName, ...r })
    members.reload()
  }

  async function remove(id: string, memberName: string) {
    if (!confirm(`${memberName}을(를) 삭제할까요?`)) return
    await run(() => api.deleteMember(tripId, id))
    members.reload()
    trip.reload()
  }

  return (
    <Page>
      <TopBar
        title={t.name}
        left={
          <Link to="/" className="text-sm text-slate-500">
            ‹ 목록
          </Link>
        }
        right={
          <Link to={`/t/${tripId}`} className="text-sm font-semibold text-teal-700">
            여행방
          </Link>
        }
      />
      <main className="space-y-4 p-4">
        {fresh && (
          <Card className="space-y-3 ring-2 ring-teal-600">
            <p className="font-semibold">{fresh.name}의 초대 링크</p>
            <div className="break-all rounded-xl bg-slate-100 p-3 font-mono text-xs">{inviteUrl(fresh.token)}</div>
            <p className="text-xs text-slate-500">
              한 번만 쓸 수 있고 {new Date(fresh.expiresAt).toLocaleDateString('ko-KR')}까지 유효해요. 이 화면을 벗어나면 다시 볼 수
              없어요. 본인에게만 보내 주세요.
            </p>
            <div className="flex gap-2">
              <Button
                className="flex-1"
                onClick={() => shareLink(inviteUrl(fresh.token), t.name, `${fresh.name}님, ${t.name} 정산방 초대 링크예요`)}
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
          <p className="mb-2 text-sm font-medium text-slate-600">멤버 (초대한 순서)</p>
          {!members.data ? (
            <p className="py-2 text-sm text-slate-500">불러오는 중…</p>
          ) : members.data.length === 0 ? (
            <p className="py-2 text-sm text-slate-500">아직 멤버가 없어요.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {members.data.map((m) => (
                <li key={m.id} className="flex items-center gap-2 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">
                      {m.name}
                      {m.isAdmin && <span className="ml-1 text-xs font-normal text-teal-700">나 (관리자)</span>}
                    </p>
                    <p className="text-xs text-slate-500">
                      {m.isAdmin
                        ? '관리자 로그인으로 참여'
                        : m.activeSessions > 0
                        ? `입장함 (기기 ${m.activeSessions}대)`
                        : m.inviteExpiresAt
                          ? `초대 대기 · ${new Date(m.inviteExpiresAt).toLocaleDateString('ko-KR')}까지`
                          : '링크 만료·사용됨 (재발급 필요)'}
                    </p>
                  </div>
                  {!m.isAdmin && (
                    <button className="px-2 text-sm text-teal-700" disabled={busy} onClick={() => reissue(m.id, m.name)}>
                      재발급
                    </button>
                  )}
                  <button className="px-2 text-sm text-slate-400" disabled={busy} onClick={() => remove(m.id, m.name)}>
                    삭제
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </main>
    </Page>
  )
}
