/**
 * 홈 화면 설치 (Android Chrome 등의 beforeinstallprompt). 이벤트는 앱이 뜨자마자 오므로 main.tsx에서 가장 먼저 불러 잡아 둔다.
 * iOS Safari에는 이 이벤트가 없어서 공유 → 홈 화면에 추가 안내만 한다.
 */
type InstallPromptEvent = Event & { prompt: () => Promise<void> }

let deferred: InstallPromptEvent | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((f) => f())

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  deferred = e as InstallPromptEvent
  notify()
})
window.addEventListener('appinstalled', () => {
  deferred = null
  notify()
})

export const canPromptInstall = () => deferred !== null

export async function promptInstall(): Promise<void> {
  const e = deferred
  if (!e) return
  deferred = null
  notify()
  await e.prompt()
}

export function subscribeInstall(f: () => void): () => void {
  listeners.add(f)
  return () => listeners.delete(f)
}
