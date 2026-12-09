// 설치 이벤트(beforeinstallprompt)는 일찍 오므로 가장 먼저 잡는다
import './install'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
