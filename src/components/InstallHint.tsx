import { useState, useSyncExternalStore } from 'react'
import { isIosSafariBrowser, isStandalone } from '../hooks'
import { canPromptInstall, promptInstall, subscribeInstall } from '../install'

const DISMISS_KEY = 'ts-install-hint-dismissed'

/** 브라우저로 열었을 때만: 홈 화면에 추가하면 앱처럼 열린다 (주소창 없이, 아이콘으로) */
export default function InstallHint() {
  const canPrompt = useSyncExternalStore(subscribeInstall, canPromptInstall)
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === '1')
  if (dismissed || isStandalone()) return null

  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || isIosSafariBrowser()
  const close = () => {
    localStorage.setItem(DISMISS_KEY, '1')
    setDismissed(true)
  }

  return (
    <div className="flex items-start gap-3 rounded-2xl bg-teal-50 p-3 text-sm text-teal-900">
      <img src="/icon-192.png" alt="" className="h-10 w-10 shrink-0 rounded-xl" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-semibold">홈 화면에 추가해 두세요</p>
        {canPrompt ? (
          <p>아이콘으로 바로 열려요.</p>
        ) : ios ? (
          <p>
            Safari 아래쪽 <b>공유</b> 버튼 → <b>홈 화면에 추가</b>. 아이콘으로 열면 앱처럼 쓰고 로그인도 유지돼요.
          </p>
        ) : (
          <p>
            브라우저 메뉴(⋮) → <b>홈 화면에 추가</b> 또는 <b>앱 설치</b>.
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        {canPrompt && (
          <button className="rounded-lg bg-teal-700 px-3 py-1.5 font-semibold text-white" onClick={() => promptInstall()}>
            설치
          </button>
        )}
        <button className="px-1 text-xs text-teal-700" onClick={close}>
          닫기
        </button>
      </div>
    </div>
  )
}
