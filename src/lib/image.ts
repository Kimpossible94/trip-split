/** 긴 변을 maxSide 이하로 줄인 JPEG. 브라우저가 EXIF 방향을 적용한 상태로 그린다 */
export async function resizeToJpeg(file: Blob, maxSide = 1568, quality = 0.85): Promise<Blob> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    await img.decode()
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
    const w = Math.max(1, Math.round(img.naturalWidth * scale))
    const h = Math.max(1, Math.round(img.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas를 쓸 수 없어요')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality))
    if (!blob) throw new Error('사진을 변환하지 못했어요')
    return blob
  } finally {
    URL.revokeObjectURL(url)
  }
}
