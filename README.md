# trip-split

친구 4명 일본 여행 정산 PWA. 규칙과 범위는 [CLAUDE.md](CLAUDE.md).

## 실행

```bash
npm install
npm run dev          # http://localhost:5173
npm run dev -- --host  # 같은 와이파이의 폰에서 확인
npm run test         # 정산 로직 단위 테스트
npm run lint
npm run build
```

지금은 데이터가 목(브라우저 localStorage)이다. `/t/demo`에 데모 여행방이 있다.
영수증 인식도 목이라 항상 같은 편의점 영수증 결과를 돌려주고, 파일 이름에 `fail`이 들어 있으면 한도 초과 흐름을 보여준다.

## 나중에

- (1차 범위 밖 아이디어는 여기에 적는다)
