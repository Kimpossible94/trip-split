export function inviteUrl(tripId: string): string {
  return `${location.origin}/t/${tripId}`
}

/** 공유 시트 → 클립보드 → 직접 복사 순으로 시도 */
export async function shareInvite(tripId: string, tripName: string): Promise<void> {
  const url = inviteUrl(tripId)
  try {
    if (navigator.share) {
      await navigator.share({ title: tripName, text: `${tripName} 정산방`, url })
      return
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
  }
  try {
    await navigator.clipboard.writeText(url)
    alert('초대 링크를 복사했어요')
  } catch {
    prompt('초대 링크를 복사하세요', url)
  }
}
