# trip-split

친구 4명 일본 여행 정산 PWA. 규칙과 범위는 [CLAUDE.md](CLAUDE.md).

## 구조

- `src/` 화면 (Vite + React). `src/lib/`은 정산 순수 함수 (분배, 환산, 최소 송금)
- `api/index.ts` Vercel 함수 하나가 `/api/*`를 모두 받는다 (`vercel.json` rewrite)
- `server/` API 로직. `handler.ts`(라우팅·권한) / `supabase.ts`(DB·Storage) / `auth.ts`(세션·초대 토큰) / `rate.ts`(환율 API)
- `supabase/schema.sql` DB·Storage 스키마 (Supabase SQL Editor에서 실행)

## 접근 방식

- 관리자: 첫 화면에서 `ADMIN_PASSWORD`로 로그인 → 여행방 만들기(전체 1개, 내 이름 포함) → 관리 탭에서 친구 이름 입력 → 1회용 초대 링크(24시간) 공유
- 친구: 초대 링크를 열면 그 이름으로 바로 입장 (httpOnly 쿠키 세션)
- iPhone: 링크를 **Safari에서 연 다음** 홈 화면에 추가해야 앱에서도 로그인이 유지된다 (iOS 17.2+는 추가하는 순간 Safari 쿠키가 앱으로 복사됨). 앱이 로그인 화면으로 열리면 관리자가 재발급한 링크를 앱의 "초대 링크 붙여넣기"에 넣는다
- 관리자도 정산에 참여하려면 자기 이름으로 초대해서 그 링크로 들어간다

## 실행

```bash
npm install
npm run test    # 정산·API 단위 테스트
npm run lint
npm run build
npx vercel dev  # 화면 + /api (Vercel 로그인·link, 환경변수 필요)
```

`npm run dev`(vite만)에는 `/api`가 없어서 화면이 동작하지 않는다.

환경변수 이름은 `env.example` 참고. `SESSION_SECRET`은 32자 이상 랜덤 값:
`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`

영수증 인식은 서버(`server/scan.ts`)가 Gemini 무료 티어로 한다. 기본은 `gemini-3.5-flash-lite`, 혼잡(503)·타임아웃이면 `gemini-3.6-flash`로 한 번만 다시 시도한다. `GEMINI_API_KEY`가 없으면 인식만 꺼진다.

분석은 비동기다 (`server/scanJobs.ts`). 사진만 올려 저장하면 응답 뒤 바로 한 번 분석하고, 실패하면 지수 백오프로 대기한다. 재시도는 Supabase pg_cron이 2분마다 `/api/internal/scan-due`를 불러 처리한다.
- DB: `supabase/migrations/004_async_scan.sql` 실행
- 배포 후: Vercel 환경변수 `CRON_SECRET`(32자 이상 랜덤)을 넣고 재배포 → `supabase/migrations/005_scan_cron.sql`의 `<APP_URL>`, `<CRON_SECRET>`을 바꿔 SQL Editor에서 실행 (파일에 실제 값을 커밋하지 않는다)

## 나중에

- 영수증을 올렸지만 지출을 저장하지 않은 사진 정리 (지금은 Storage에 남는다)
- 지출 목록 자동 새로고침 (지금은 화면을 다시 열 때 불러온다)
