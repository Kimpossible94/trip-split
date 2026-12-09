/**
 * 메신저·SNS 앱 안의 웹뷰(인앱 브라우저) 감지.
 * 인앱 브라우저는 쿠키가 그 앱 안에만 남아서, 거기서 초대 링크를 쓰면(1회용) 정작 Safari·Chrome이나
 * 홈 화면 앱에서는 로그인이 안 된다. 그래서 인앱에서는 초대를 쓰지 않고 외부 브라우저로 보낸다.
 */
export type InAppKind = 'kakaotalk' | 'line' | 'instagram' | 'facebook' | 'naver' | 'other'

const RULES: [InAppKind, RegExp][] = [
  ['kakaotalk', /KAKAOTALK/i],
  ['line', /\bLine\//i],
  ['instagram', /Instagram/i],
  ['facebook', /FBAN|FBAV|FB_IAB/i],
  ['naver', /NAVER\(inapp/i],
  ['other', /DaumApps|everytimeApp|Whale\/.*inapp|; wv\)/i],
]

export function detectInApp(ua: string | null | undefined): InAppKind | null {
  if (!ua) return null
  for (const [kind, re] of RULES) if (re.test(ua)) return kind
  return null
}

export const IN_APP_LABEL: Record<InAppKind, string> = {
  kakaotalk: '카카오톡',
  line: '라인',
  instagram: '인스타그램',
  facebook: '페이스북',
  naver: '네이버 앱',
  other: '앱',
}

/**
 * 이 앱에서 외부 브라우저로 바로 여는 주소. 지원하지 않으면 null (안내 + 링크 복사로)
 * - 카카오톡: kakaotalk://web/openExternal?url=...
 * - 라인: 주소에 openExternalBrowser=1 을 붙이면 외부 브라우저로 연다
 */
export function externalOpenUrl(kind: InAppKind, href: string): string | null {
  if (kind === 'kakaotalk') return `kakaotalk://web/openExternal?url=${encodeURIComponent(href)}`
  if (kind === 'line') {
    const u = new URL(href)
    if (u.searchParams.get('openExternalBrowser') === '1') return null
    u.searchParams.set('openExternalBrowser', '1')
    return u.toString()
  }
  return null
}

export function isIos(ua: string): boolean {
  return /iPhone|iPad|iPod/.test(ua)
}
