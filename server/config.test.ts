import { describe, expect, it, vi } from 'vitest'
import { readServerConfig } from './config'

const jwt = (role: string) =>
  ['e30', Buffer.from(JSON.stringify({ role })).toString('base64url'), 'sig'].join('.')
const base = {
  SUPABASE_URL: 'https://abcd.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_xxxxxxxx',
  ADMIN_PASSWORD: 'pw',
  SESSION_SECRET: 'x'.repeat(32),
}

describe('readServerConfig', () => {
  it('ADMIN_PASSWORD가 12자 미만이면 실패시키지 않고 경고만 (값은 로그에 넣지 않는다)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(readServerConfig({ ...base, ADMIN_PASSWORD: 'short-pw' }).adminPassword).toBe('short-pw')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).not.toContain('short-pw')
    warn.mockClear()
    readServerConfig({ ...base, ADMIN_PASSWORD: 'long-enough-password' })
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
  it('정상 값', () => {
    expect(readServerConfig(base)).toEqual({
      supabaseUrl: 'https://abcd.supabase.co',
      supabaseKey: 'sb_secret_xxxxxxxx',
      adminPassword: 'pw',
      sessionSecret: 'x'.repeat(32),
      geminiApiKey: null,
      cronSecret: null,
    })
  })
  it('CRON_SECRET은 선택, 넣으면 32자 이상', () => {
    expect(readServerConfig({ ...base, CRON_SECRET: 'c'.repeat(32) }).cronSecret).toBe('c'.repeat(32))
    expect(() => readServerConfig({ ...base, CRON_SECRET: 'short' })).toThrow('CRON_SECRET')
  })
  it('GEMINI_API_KEY는 선택 (없으면 인식만 꺼짐)', () => {
    expect(readServerConfig({ ...base, GEMINI_API_KEY: ' k ' }).geminiApiKey).toBe('k')
    expect(readServerConfig({ ...base, GEMINI_API_KEY: '' }).geminiApiKey).toBeNull()
  })
  it('REST 주소(/rest/v1/)나 끝 슬래시가 붙어 있어도 origin만 쓴다', () => {
    expect(readServerConfig({ ...base, SUPABASE_URL: 'https://abcd.supabase.co/rest/v1/' }).supabaseUrl).toBe(
      'https://abcd.supabase.co',
    )
    expect(readServerConfig({ ...base, SUPABASE_URL: ' https://abcd.supabase.co/ ' }).supabaseUrl).toBe(
      'https://abcd.supabase.co',
    )
  })
  it('legacy service_role JWT는 통과', () => {
    expect(readServerConfig({ ...base, SUPABASE_SERVICE_ROLE_KEY: jwt('service_role') }).supabaseKey).toBe(jwt('service_role'))
  })
  it('브라우저용 키(publishable / anon JWT)는 거부', () => {
    expect(() => readServerConfig({ ...base, SUPABASE_SERVICE_ROLE_KEY: 'sb_publishable_abc' })).toThrow(/브라우저용/)
    expect(() => readServerConfig({ ...base, SUPABASE_SERVICE_ROLE_KEY: jwt('anon') })).toThrow(/브라우저용/)
  })
  it('빠진 값·짧은 SESSION_SECRET·잘못된 URL', () => {
    expect(() => readServerConfig({ ...base, ADMIN_PASSWORD: '' })).toThrow('환경변수 없음: ADMIN_PASSWORD')
    expect(() => readServerConfig({ ...base, SESSION_SECRET: 'short' })).toThrow(/32자/)
    expect(() => readServerConfig({ ...base, SUPABASE_URL: 'abcd.supabase.co' })).toThrow(/형식/)
    expect(() => readServerConfig({ ...base, SUPABASE_URL: 'http://abcd.supabase.co' })).toThrow(/https/)
  })
  it('에러 메시지에 값이 들어가지 않는다', () => {
    try {
      readServerConfig({ ...base, SUPABASE_SERVICE_ROLE_KEY: 'sb_publishable_SECRETVALUE' })
    } catch (e) {
      expect((e as Error).message).not.toContain('SECRETVALUE')
    }
  })
})
