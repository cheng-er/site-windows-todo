export interface PhotoDownloadResult {
  index: number
  ok: boolean
  filename?: string
  message?: string
}

/** 远程多选导出：逐张同源 GET，部分失败也保留其它成功结果。 */
export async function downloadRemotePhotos(
  itemId: string, indices: number[],
): Promise<PhotoDownloadResult[]> {
  const out: PhotoDownloadResult[] = []
  for (const index of indices) {
    const filename = `工程记录-${safeFilePart(itemId)}-${String(index + 1).padStart(2, '0')}.jpg`
    try {
      const response = await fetch(`/api/photos/${encodeURIComponent(itemId)}/${index}`, {
        credentials: 'same-origin',
      })
      if (!response.ok) throw new Error(response.status === 404 ? '云端未找到照片' : '照片下载失败')
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      out.push({ index, ok: true, filename })
    } catch (e) {
      out.push({ index, ok: false, message: e instanceof Error ? e.message : '照片下载失败' })
    }
  }
  return out
}

function safeFilePart(raw: string): string {
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^\.+$/, '_')
  return safe || 'item'
}
