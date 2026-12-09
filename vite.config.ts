/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // 새 버전이 배포되면 다음에 열 때 자동으로 바뀐다
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'trip-split 여행 정산',
        short_name: '여행 정산',
        description: '여행 중 쓴 돈을 영수증으로 모아 누가 누구에게 얼마를 보낼지 계산해요',
        lang: 'ko',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#f1f5f9',
        theme_color: '#0f766e',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // 앱 껍데기(정적 파일)만 미리 받아 둔다
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        // 화면 이동은 index.html로 (SPA). /api는 절대 가로채지 않는다
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api(\/|$)/],
        // API 응답(지출·세션·서명 URL)은 캐시하지 않는다: runtimeCaching을 두지 않으면 서비스워커가 손대지 않고 네트워크로 간다
        runtimeCaching: [],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  test: {
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
  },
})
