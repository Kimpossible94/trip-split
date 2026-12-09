/**
 * 서버 환경변수 검사. 에러 메시지에는 변수 이름만 넣고 값은 넣지 않는다.
 */
export interface ServerConfig {
  supabaseUrl: string
  supabaseKey: string
  adminPassword: string
  sessionSecret: string
  /** 없으면 영수증 인식만 꺼진다 (직접 입력은 그대로) */
  geminiApiKey: string | null
  /** pg_cron → /api/internal/scan-due 공유 비밀. 없으면 그 엔드포인트가 꺼진다 (재시도는 앱을 열 때만) */
  cronSecret: string | null
}

const REQUIRED = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'ADMIN_PASSWORD', 'SESSION_SECRET'] as const

/** legacy JWT 키의 role (anon / service_role). JWT가 아니면 null */
function jwtRole(key: string): string | null {
  const parts = key.split('.')
  if (parts.length !== 3) return null
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { role?: unknown }
    return typeof payload.role === 'string' ? payload.role : null
  } catch {
    return null
  }
}

export function readServerConfig(env: Record<string, string | undefined>): ServerConfig {
  const missing = REQUIRED.filter((k) => !env[k]?.trim())
  if (missing.length) throw new Error(`환경변수 없음: ${missing.join(', ')}`)

  let url: URL
  try {
    url = new URL(env.SUPABASE_URL!.trim())
  } catch {
    throw new Error('SUPABASE_URL 형식이 올바르지 않아요 (예: https://<project>.supabase.co)')
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1')
    throw new Error('SUPABASE_URL은 https 주소여야 해요')

  const key = env.SUPABASE_SERVICE_ROLE_KEY!.trim()
  // 브라우저용 키로는 RLS·권한 회수 때문에 아무것도 못 한다 → 원인을 바로 알 수 있게 막는다
  if (key.startsWith('sb_publishable_') || jwtRole(key) === 'anon')
    throw new Error('SUPABASE_SERVICE_ROLE_KEY에 브라우저용(publishable/anon) 키가 들어 있어요. secret 키(sb_secret_...) 또는 service_role 키를 넣어 주세요')

  // 이미 설정해 둔 비밀번호를 막지는 않고 경고만 (로그인은 IP별 5회/15분으로 잠긴다)
  if (env.ADMIN_PASSWORD!.length < 12) console.warn('ADMIN_PASSWORD가 12자 미만이에요. 더 긴 비밀번호를 권장해요')

  const sessionSecret = env.SESSION_SECRET!
  if (sessionSecret.length < 32) throw new Error('SESSION_SECRET은 32자 이상이어야 해요')
  const cronSecret = env.CRON_SECRET?.trim() || null
  if (cronSecret && cronSecret.length < 32) throw new Error('CRON_SECRET은 32자 이상이어야 해요')

  return {
    // 대시보드에서 REST 주소(…/rest/v1/)를 그대로 복사해 넣는 경우가 많아 origin만 쓴다
    supabaseUrl: url.origin,
    supabaseKey: key,
    adminPassword: env.ADMIN_PASSWORD!,
    sessionSecret,
    geminiApiKey: env.GEMINI_API_KEY?.trim() || null,
    cronSecret,
  }
}
