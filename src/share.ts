/** 공유 시트 → 클립보드 → 직접 복사 순으로 시도 */
export async function shareLink(url: string, title: string, text: string): Promise<void> {
  try {
    if (navigator.share) {
      await navigator.share({ title, text, url })
      return
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
  }
  await copyText(url)
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    alert('복사했어요')
  } catch {
    prompt('복사하세요', text)
  }
}
