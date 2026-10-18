import type { NativeImage } from 'electron'
import { open } from 'node:fs/promises'
import { MAX_PHOTO_BYTES, realPhotoIdentityInside } from '../../core/src/photo-cache.ts'
import type { AgentPhotoResult } from '../../core/src/agent/photos.ts'

export const MAX_PHOTO_BASE64 = 2 * 1024 * 1024

/** 注入 nativeImage，便于无窗口测试；始终从原图重新缩放，避免逐次损失画质。 */
export function encodeAgentPhoto(image: NativeImage, maxEdge: number): Omit<AgentPhotoResult, 'path'> {
  if (image.isEmpty()) return { status: 'unsupported' }
  const original = image.getSize()
  let edge = Math.min(maxEdge, Math.max(original.width, original.height))
  while (edge >= 1) {
    const ratio = edge / Math.max(original.width, original.height)
    const width = Math.max(1, Math.round(original.width * ratio)), height = Math.max(1, Math.round(original.height * ratio))
    const resized = image.resize({ width, height, quality: 'best' })
    const base64 = resized.toJPEG(85).toString('base64')
    if (!base64) return { status: 'unsupported' }
    if (base64.length <= MAX_PHOTO_BASE64) return { status: 'ready', mime: 'image/jpeg', base64, ...resized.getSize() }
    if (edge === 1) break
    edge = Math.max(1, Math.floor(edge * 0.75))
  }
  return { status: 'unsupported' }
}

/** 打开后复核文件身份，阻止缓存检查与读取之间的链接替换；只读原件。 */
export async function agentThumbnail(root: string, path: string, maxEdge: number, create: (buffer: Buffer) => NativeImage): Promise<Omit<AgentPhotoResult, 'path'>> {
  const identity = realPhotoIdentityInside(root, path)
  if (!identity) return { status: 'unsupported' }
  const file = await open(identity.path, 'r')
  try {
    const stat = await file.stat()
    const current = realPhotoIdentityInside(root, path)
    if (!current || !stat.isFile() || stat.size > MAX_PHOTO_BYTES || stat.dev !== identity.stat.dev || stat.ino !== identity.stat.ino
      || stat.dev !== current.stat.dev || stat.ino !== current.stat.ino) return { status: 'unsupported' }
    return encodeAgentPhoto(create(await file.readFile()), maxEdge)
  } finally { await file.close() }
}
