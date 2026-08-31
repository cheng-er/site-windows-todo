/* 图标候选：把设计稿光栅成 PNG（当前仅保留 blossom-lobe）
 *
 *   node build/render-icon-proposals.mjs
 *
 *  历史候选的实现已归档为生成结果（build/resources/icon-proposal-*.png）与
 *  设计说明，实验代码不再保留在生产工具链中，避免无调用函数堆积。
 */

import { deflateSync } from 'node:zlib'
import { writeFileSync, writeSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const RESOURCES = join(ROOT, 'build', 'resources')

const PAPER = '#FFFFFF'
const INK = '#1A1A1A'
const CLAY = '#C4563A'

const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()

function crc32(buf) {
  let c = -1
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

function encodePng(rgba, w, h) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = Buffer.alloc(h * (w * 4 + 1))
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const hex = (s) => [
  parseInt(s.slice(1, 3), 16),
  parseInt(s.slice(3, 5), 16),
  parseInt(s.slice(5, 7), 16),
]

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1
  const dy = y2 - y1
  const len2 = dx * dx + dy * dy
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}

function roundedRect(px, py, x, y, w, h, r) {
  const cx = Math.max(x + r, Math.min(px, x + w - r))
  const cy = Math.max(y + r, Math.min(py, y + h - r))
  return Math.hypot(px - cx, py - cy) - r
}

function inHexPointy(px, py, cx, cy, r) {
  const x = Math.abs(px - cx)
  const y = Math.abs(py - cy)
  const sqrt3 = Math.sqrt(3)
  return x <= r * sqrt3 / 2 && y + x / sqrt3 <= r
}

function sampleBlossomLobe(u, v) {
  const cx = 8, cy = 8
  const half = 0.5
  const lobeR = 1.12
  const lobeD = 3.38
  const armInner = 1.72
  if (inHexPointy(u, v, cx, cy, 1.72)) return null
  for (let k = 0; k < 6; k++) {
    const th = -Math.PI / 2 + k * Math.PI / 3
    const lx = cx + lobeD * Math.cos(th)
    const ly = cy + lobeD * Math.sin(th)
    const ix = cx + armInner * Math.cos(th)
    const iy = cy + armInner * Math.sin(th)
    if (Math.hypot(u - lx, v - ly) < lobeR) return INK
    if (distToSegment(u, v, ix, iy, lx, ly) < half) return INK
  }
  return null
}

function rasterPixels(size, sample, ss = 2) {
  const S = size / 16
  const px = Buffer.alloc(size * size * 4)
  const paper = hex(PAPER)
  const ink = hex(INK)
  const clay = hex(CLAY)
  const lookup = { [INK]: ink, [CLAY]: clay, [PAPER]: paper }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rr = 0, gg = 0, bb = 0, aa = 0
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) / S
          const v = (y + (sy + 0.5) / ss) / S
          let color = null
          if (roundedRect(u, v, 0.5, 0.5, 15, 15, 3.5) < 0) color = paper
          const mark = sample(u, v)
          if (mark) color = lookup[mark]
          if (color) {
            rr += color[0]
            gg += color[1]
            bb += color[2]
            aa += 255
          }
        }
      }
      const n = ss * ss
      const i = (y * size + x) * 4
      px[i] = Math.round(rr / n)
      px[i + 1] = Math.round(gg / n)
      px[i + 2] = Math.round(bb / n)
      px[i + 3] = Math.round(aa / n)
    }
  }
  return px
}

function sheet(images, size) {
  const n = images.length
  const w = size * n
  const out = Buffer.alloc(w * size * 4)
  for (let i = 0; i < n; i++) {
    const src = images[i]
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const si = (y * size + x) * 4
        const di = (y * w + i * size + x) * 4
        out[di] = src[si]
        out[di + 1] = src[si + 1]
        out[di + 2] = src[si + 2]
        out[di + 3] = src[si + 3]
      }
    }
  }
  return encodePng(out, w, size)
}

function log(msg) { writeSync(1, msg + '\n') }

mkdirSync(RESOURCES, { recursive: true })
log('start')

const specs = [
  { id: 'blossom-lobe', sample: sampleBlossomLobe },
]

const pixels256 = []
const pixels64 = []
for (const spec of specs) {
  log('raster ' + spec.id)
  const big = rasterPixels(256, spec.sample, 2)
  const small = rasterPixels(64, spec.sample, 3)
  pixels256.push(big)
  pixels64.push(small)
  writeFileSync(join(RESOURCES, `icon-proposal-${spec.id}.png`), encodePng(big, 256, 256))
  writeFileSync(join(RESOURCES, `icon-proposal-${spec.id}-64.png`), encodePng(small, 64, 64))
  log('wrote ' + spec.id)
}

writeFileSync(join(RESOURCES, 'icon-proposals-sheet.png'), sheet(pixels256, 256))
writeFileSync(join(RESOURCES, 'icon-proposals-sheet-64.png'), sheet(pixels64, 64))
log('done')
