import { describe, expect, it } from 'vitest'
import { detectInApp, externalOpenUrl } from './inapp'

const UA = {
  kakaoIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.9.0',
  kakaoAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S921N Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36;KAKAOTALK 2410900',
  line: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.19.0',
  instagram:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.0',
  androidWebView:
    'Mozilla/5.0 (Linux; Android 14; SM-S921N; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36',
  safari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chrome:
    'Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  samsung:
    'Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
}

describe('detectInApp', () => {
  it('카카오톡·라인·인스타 인앱을 알아본다', () => {
    expect(detectInApp(UA.kakaoIos)).toBe('kakaotalk')
    expect(detectInApp(UA.kakaoAndroid)).toBe('kakaotalk')
    expect(detectInApp(UA.line)).toBe('line')
    expect(detectInApp(UA.instagram)).toBe('instagram')
    expect(detectInApp(UA.androidWebView)).toBe('other')
  })
  it('일반 브라우저(Safari, Chrome, 삼성 인터넷)는 인앱이 아니다', () => {
    expect(detectInApp(UA.safari)).toBeNull()
    expect(detectInApp(UA.chrome)).toBeNull()
    expect(detectInApp(UA.samsung)).toBeNull()
    expect(detectInApp(null)).toBeNull()
  })
})

describe('externalOpenUrl', () => {
  const href = 'https://trip.example/join#tok123'
  it('카카오톡은 openExternal 스킴, 토큰(#)까지 그대로 넘긴다', () => {
    expect(externalOpenUrl('kakaotalk', href)).toBe(
      'kakaotalk://web/openExternal?url=https%3A%2F%2Ftrip.example%2Fjoin%23tok123',
    )
  })
  it('라인은 openExternalBrowser=1 (한 번만)', () => {
    const u = externalOpenUrl('line', href)!
    expect(u).toBe('https://trip.example/join?openExternalBrowser=1#tok123')
    expect(externalOpenUrl('line', u)).toBeNull()
  })
  it('인스타그램은 자동으로 열 방법이 없다', () => {
    expect(externalOpenUrl('instagram', href)).toBeNull()
  })
})
