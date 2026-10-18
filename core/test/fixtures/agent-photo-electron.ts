// 由测试打包到临时目录，在无 BrowserWindow 的 Electron 主进程里验证真实编解码。
import { app, nativeImage } from 'electron'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { agentThumbnail, encodeAgentPhoto, MAX_PHOTO_BASE64 } from '../../../main/src/agent-photo.ts'
import { SMALL_JPEG } from './agent-photo-data.ts'

app.disableHardwareAcceleration()
const bitmap = (width: number, height: number, noise = false) => {
  const bytes = Buffer.alloc(width * height * 4, 255)
  let seed = 123456789
  if (noise) for (let i = 0; i < bytes.length; i += 4) {
    for (let j = 0; j < 3; j++) { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; bytes[i + j] = seed & 255 }
  }
  return nativeImage.createFromBitmap(bytes, { width, height, scaleFactor: 1 })
}
void app.whenReady().then(async () => {
  const root = process.argv[2]!
  assert.deepEqual(nativeImage.createFromBuffer(Buffer.from(SMALL_JPEG, 'base64')).getSize(), { width: 4, height: 4 })
  const landscape = bitmap(3200, 1600)
  const normal = encodeAgentPhoto(landscape, 1600)
  assert.equal(normal.status, 'ready'); assert.equal(normal.width, 1600); assert.equal(normal.height, 800)
  const decoded = nativeImage.createFromBuffer(Buffer.from(normal.base64!, 'base64'))
  assert.deepEqual(decoded.getSize(), { width: 1600, height: 800 })
  const large = encodeAgentPhoto(landscape, 2400)
  assert.deepEqual([large.width, large.height], [2400, 1200])
  assert.equal(Buffer.from(normal.base64!, 'base64').subarray(0, 3).toString('hex'), 'ffd8ff')
  const portrait = encodeAgentPhoto(bitmap(1000, 2000), 512)
  assert.deepEqual([portrait.width, portrait.height], [256, 512])
  const small = encodeAgentPhoto(bitmap(24, 12), 2400)
  assert.deepEqual([small.width, small.height], [24, 12])
  const noisyImage = bitmap(2400, 2400, true)
  assert.ok(noisyImage.toJPEG(85).toString('base64').length > MAX_PHOTO_BASE64, '测试原始编码必须真的超限')
  const noisy = encodeAgentPhoto(noisyImage, 2400)
  assert.equal(noisy.status, 'ready'); assert.ok(noisy.width! < 2400); assert.ok(noisy.base64!.length <= MAX_PHOTO_BASE64)
  assert.deepEqual(nativeImage.createFromBuffer(Buffer.from(noisy.base64!, 'base64')).getSize(), { width: noisy.width, height: noisy.height })
  assert.deepEqual(encodeAgentPhoto(nativeImage.createEmpty(), 1600), { status: 'unsupported' })
  await mkdir(root, { recursive: true })
  const path = join(root, 'original.png'), original = landscape.toPNG()
  await writeFile(path, original)
  const fromFile = await agentThumbnail(root, path, 512, b => nativeImage.createFromBuffer(b))
  assert.deepEqual([fromFile.width, fromFile.height], [512, 256])
  assert.deepEqual(await readFile(path), original, '缩图不改变照片原件')
  assert.deepEqual(await agentThumbnail(join(root, 'other'), path, 512, b => nativeImage.createFromBuffer(b)), { status: 'unsupported' })
  process.stdout.write(JSON.stringify({ normal: [normal.width, normal.height], portrait: [portrait.width, portrait.height],
    small: [small.width, small.height], degraded: [noisy.width, noisy.height, noisy.base64!.length],
    jpeg: small.base64, originalUnchanged: true, outsideRejected: true }) + '\n')
  app.exit(0)
}).catch(e => { console.error(e); app.exit(1) })
