import { handle } from '../server/handler.js'
import { supabaseDeps } from '../server/supabase.js'

// /api/* 전체를 이 함수 하나로 받는다 (vercel.json rewrite)
export default {
  async fetch(request: Request): Promise<Response> {
    let deps
    try {
      deps = supabaseDeps()
    } catch (e) {
      console.error(e)
      return Response.json({ error: '서버 설정이 끝나지 않았어요' }, { status: 500 })
    }
    return handle(request, deps)
  },
}
