/* 图标生成器 —— 跑一次，把结果提交进仓库
 *
 *   node build/make-icons.mjs
 *
 * 产出：
 *   · `build/resources/icon.png`（256×256）—— 应用图标。源文件是
 *     `build/resources/icon-source.png`（行星+轨道，1024²），这里只缩小。
 *     electron-builder 从 buildResources 里认 icon.png，转 ico。
 *   · `app/public/favicon.png` —— renderer 标签页图标，同一份源。
 *   · `main/src/tray-icons.ts` —— 三态托盘图标，**内联成 base64 PNG 常量**。
 *     图形与应用图标同一份源；失败态仍盖红点（同步失败只在托盘上标）。
 *
 * ## 为什么托盘图标要内联而不是放文件
 *
 * 打包时只有 `dist/**` 进 asar（见 electron-builder.yml 的 files），
 * `build/resources/` 不进。托盘图标要在运行时拿得到，放文件就得再开一条
 * 打包规则；内联成常量则天然跟着代码走，打包态与开发态没有差别。
 *
 * ## 为什么不直接用 SVG
 *
 * **Electron 的 `nativeImage` 只解 PNG 与 JPEG，不认 SVG。**
 * 实测：SVG 的 data URL 进去，出来 `isEmpty=true`、尺寸 `0×0`。
 * 之前托盘一直是空白的，根因就是这个——那不是「画得不好看」，是根本没画出来。
 */

import { execFileSync } from 'node:child_process'
import { deflateSync } from 'node:zlib'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/* ── 最小 PNG 编码器 ─────────────────────────────────────────── */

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

/** RGBA 像素 → PNG。`rgba` 长度必须是 w*h*4。 */
function encodePng(rgba, w, h) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8        // 位深
  ihdr[9] = 6        // 颜色类型 6 = RGBA
  // 10/11/12 = 压缩 0 · 滤波 0 · 隔行 0，Buffer.alloc 已经是 0

  /* 每行前面加一个滤波字节 0（None）。图很小，不值得为压缩率做滤波选择。 */
  const raw = Buffer.alloc(h * (w * 4 + 1))
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4)
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/* ── 画图 ────────────────────────────────────────────────────── */

const hex = (s) => [
  parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16),
]

/** 点到线段的距离。画对勾用的。 */
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1
  const dy = y2 - y1
  const len2 = dx * dx + dy * dy
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2
  t = Math.max(0, Math.min(1, t))
  const cx = x1 + t * dx
  const cy = y1 + t * dy
  return Math.hypot(px - cx, py - cy)
}

/** 圆角矩形的「在里面吗」。返回到边界的有符号距离，负数在内。 */
function roundedRect(px, py, x, y, w, h, r) {
  const cx = Math.max(x + r, Math.min(px, x + w - r))
  const cy = Math.max(y + r, Math.min(py, y + h - r))
  return Math.hypot(px - cx, py - cy) - r
}

/**
 * 新应用图标候选：只用一条开放路径、一个圆点和四个纯色。
 * 坐标仍按 16×16 设计稿给；与托盘图标分开，避免候选稿影响三态语义。
 */
function drawAppConcept(size, depth = false) {
  const S = size / 16
  const SS = 4
  const px = Buffer.alloc(size * size * 4)
  const colors = {
    paper: hex('#F5F1E8'),
    paperShadow: hex('#D8D1C6'),
    ink: hex(depth ? '#2A2F38' : '#20242D'),
    inkShadow: hex('#111318'),
    coral: hex(depth ? '#F0644D' : '#E95C43'),
    coralShadow: hex('#B53F30'),
    blue: hex(depth ? '#3B73FF' : '#2F6BFF'),
    blueShadow: hex('#174CC7'),
  }

  /* 两段开放路径。拐角用短折线逼近圆弧；粗圆头会把折线连接抹平。 */
  const inkPath = [
    [4, 4.125], [10.5, 4.125], [11.074, 4.239],
    [11.561, 4.561], [11.886, 5.051], [12, 5.625], [12, depth ? 7.6875 : 7.1875],
  ]
  const coralPath = [
    [12, depth ? 8.0625 : 9.3125], [12, 10.5], [11.886, 11.074],
    [11.561, 11.561], [11.074, 11.886], [10.5, 12], [5.875, 12],
  ]

  const distToPath = (u, v, points) => {
    let d = Infinity
    for (let i = 1; i < points.length; i++) {
      d = Math.min(d, distToSegment(u, v, ...points[i - 1], ...points[i]))
    }
    return d
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rr = 0, gg = 0, bb = 0, aa = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / S
          const v = (y + (sy + 0.5) / SS) / S
          let color = null

          if (depth && roundedRect(u, v, 0.5, 0.75, 15, 14.75, 3.5) < 0) color = colors.paperShadow
          if (roundedRect(u, v, 0.5, depth ? 0.375 : 0.5, 15, depth ? 14.75 : 15, 3.5) < 0) color = colors.paper

          if (depth && distToPath(u - 0.1875, v - 0.3125, coralPath) < 0.75) color = colors.coralShadow
          if (distToPath(u, v, coralPath) < 0.75) color = colors.coral
          if (depth && distToPath(u - 0.1875, v - 0.3125, inkPath) < 0.75) color = colors.inkShadow
          if (distToPath(u, v, inkPath) < 0.75) color = colors.ink
          if (depth && Math.hypot(u - 4.1875, v - 12.3125) < 0.8125) color = colors.blueShadow
          if (Math.hypot(u - 4, v - 12) < 0.8125) color = colors.blue

          if (color) {
            rr += color[0]
            gg += color[1]
            bb += color[2]
            aa += 255
          }
        }
      }
      const n = SS * SS
      const i = (y * size + x) * 4
      px[i] = Math.round(rr / n)
      px[i + 1] = Math.round(gg / n)
      px[i + 2] = Math.round(bb / n)
      px[i + 3] = Math.round(aa / n)
    }
  }
  return encodePng(px, size, size)
}

/**
 * 极简品牌候选：三条同权曲线围出一个中心负形。
 * 只保留暖白、石墨、陶土三色；没有阴影、渐变或层叠效果。
 */
function drawMinimalBrandConcept(size) {
  const S = size / 16
  const SS = 4
  const px = Buffer.alloc(size * size * 4)
  const paper = hex('#F4F1EA')
  const ink = hex('#20201E')
  const clay = hex('#D97757')

  const cubic = (p0, p1, p2, p3, steps = 18) => {
    const points = []
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const mt = 1 - t
      points.push([
        mt ** 3 * p0[0] + 3 * mt ** 2 * t * p1[0] + 3 * mt * t ** 2 * p2[0] + t ** 3 * p3[0],
        mt ** 3 * p0[1] + 3 * mt ** 2 * t * p1[1] + 3 * mt * t ** 2 * p2[1] + t ** 3 * p3[1],
      ])
    }
    return points
  }
  const rotate = ([x, y], angle) => {
    const a = angle * Math.PI / 180
    const dx = x - 8, dy = y - 8
    return [8 + dx * Math.cos(a) - dy * Math.sin(a), 8 + dx * Math.sin(a) + dy * Math.cos(a)]
  }
  const base = [
    ...cubic([8, 3.625], [10.4375, 3.625], [12.375, 5.5625], [12.375, 8]),
    ...cubic([12.375, 8], [12.375, 8.9375], [11, 9.375], [9.375, 8]).slice(1),
  ]
  const paths = [0, 120, 240].map(a => base.map(p => rotate(p, a)))
  const distToPath = (u, v, points) => {
    let d = Infinity
    for (let i = 1; i < points.length; i++) {
      d = Math.min(d, distToSegment(u, v, ...points[i - 1], ...points[i]))
    }
    return d
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rr = 0, gg = 0, bb = 0, aa = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / S
          const v = (y + (sy + 0.5) / SS) / S
          let color = null
          if (roundedRect(u, v, 0.5, 0.5, 15, 15, 3.5) < 0) color = paper
          if (paths.some(path => distToPath(u, v, path) < 0.6875)) color = ink
          if (Math.hypot(u - 8, v - 8) < 0.5625) color = clay
          if (color) {
            rr += color[0]
            gg += color[1]
            bb += color[2]
            aa += 255
          }
        }
      }
      const n = SS * SS
      const i = (y * size + x) * 4
      px[i] = Math.round(rr / n)
      px[i + 1] = Math.round(gg / n)
      px[i + 2] = Math.round(bb / n)
      px[i + 3] = Math.round(aa / n)
    }
  }
  return encodePng(px, size, size)
}

/**
 * 白底极简候选：一条原创开放轨迹，以陶土色收尾。
 * 造型刻意避开结、星芒、花瓣与放射结构。
 */
function drawWhiteConcept(size) {
  const S = size / 16
  const SS = 4
  const px = Buffer.alloc(size * size * 4)
  const paper = hex('#FFFFFF')
  const ink = hex('#20211F')
  const clay = hex('#D97757')
  const inkPath = [
    [3.875, 3.875], [10.5, 3.875], [11.074, 3.989],
    [11.561, 4.311], [11.886, 4.801], [12, 5.375],
    [12, 6.5], [11.886, 7.074], [11.561, 7.561],
    [11.074, 7.886], [10.5, 8], [5.5, 8],
    [4.926, 8.114], [4.439, 8.436], [4.114, 8.926], [4, 9.5],
    [4, 10.625], [4.114, 11.199], [4.439, 11.689],
    [4.926, 12.011], [5.5, 12.125], [7.9375, 12.125],
  ]
  const clayPath = [[7.875, 12.125], [11.875, 12.125]]
  const distToPath = (u, v, points) => {
    let d = Infinity
    for (let i = 1; i < points.length; i++) {
      d = Math.min(d, distToSegment(u, v, ...points[i - 1], ...points[i]))
    }
    return d
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rr = 0, gg = 0, bb = 0, aa = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / S
          const v = (y + (sy + 0.5) / SS) / S
          let color = null
          if (roundedRect(u, v, 0.5, 0.5, 15, 15, 3.5) < 0) color = paper
          if (distToPath(u, v, inkPath) < 0.75) color = ink
          if (distToPath(u, v, clayPath) < 0.75) color = clay
          if (color) {
            rr += color[0]
            gg += color[1]
            bb += color[2]
            aa += 255
          }
        }
      }
      const n = SS * SS
      const i = (y * size + x) * 4
      px[i] = Math.round(rr / n)
      px[i + 1] = Math.round(gg / n)
      px[i + 2] = Math.round(bb / n)
      px[i + 3] = Math.round(aa / n)
    }
  }
  return encodePng(px, size, size)
}

/**
 * 白底原创结构标记：三根等粗圆角骨架 + 一个陶土色句点。
 * 非对称比例来自项目自身的“结构 / 记录”气质，不借用现成品牌轮廓。
 */
function drawOriginalConcept(size) {
  const S = size / 16
  const SS = 4
  const px = Buffer.alloc(size * size * 4)
  const paper = hex('#FFFFFF')
  const ink = hex('#191A18')
  const clay = hex('#D97757')

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rr = 0, gg = 0, bb = 0, aa = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / S
          const v = (y + (sy + 0.5) / SS) / S
          let color = null
          if (roundedRect(u, v, 0.5, 0.5, 15, 15, 3.5) < 0) color = paper
          if (roundedRect(u, v, 3.375, 3.5, 8.5, 1.625, 0.8125) < 0) color = ink
          if (roundedRect(u, v, 5.6875, 3.5, 1.625, 8.25, 0.8125) < 0) color = ink
          if (roundedRect(u, v, 3.375, 10.875, 6.625, 1.625, 0.8125) < 0) color = ink
          if (Math.hypot(u - 11.75, v - 11.6875) < 0.8125) color = clay
          if (color) {
            rr += color[0]
            gg += color[1]
            bb += color[2]
            aa += 255
          }
        }
      }
      const n = SS * SS
      const i = (y * size + x) * 4
      px[i] = Math.round(rr / n)
      px[i + 1] = Math.round(gg / n)
      px[i + 2] = Math.round(bb / n)
      px[i + 3] = Math.round(aa / n)
    }
  }
  return encodePng(px, size, size)
}

/* ── 产出 ────────────────────────────────────────────────────── */

mkdirSync(join(ROOT, 'build/resources'), { recursive: true })

const ICON_SOURCE = join(ROOT, 'build/resources/icon-source.png')
if (!existsSync(ICON_SOURCE)) {
  throw new Error('缺 build/resources/icon-source.png —— 应用图标的源文件')
}
const py = `
from PIL import Image, ImageDraw
import base64, io, json

src = Image.open(${JSON.stringify(ICON_SOURCE)}).convert('RGBA')
src.resize((256, 256), Image.Resampling.LANCZOS).convert('RGB').save(${JSON.stringify(join(ROOT, 'build/resources/icon.png'))}, 'PNG')
src.resize((256, 256), Image.Resampling.LANCZOS).convert('RGB').save(${JSON.stringify(join(ROOT, 'app/public/icon.png'))}, 'PNG')
src.resize((48, 48), Image.Resampling.LANCZOS).convert('RGB').save(${JSON.stringify(join(ROOT, 'app/public/favicon.png'))}, 'PNG')

def tray(badge=None, size=32):
    im = src.resize((size, size), Image.Resampling.LANCZOS).convert('RGBA')
    if badge:
        d = ImageDraw.Draw(im)
        r = max(4, size // 5)
        cx, cy = size - r - 1, r + 1
        d.ellipse((cx-r-1, cy-r-1, cx+r+1, cy+r+1), fill=(255, 255, 255, 255))
        d.ellipse((cx-r, cy-r, cx+r, cy+r), fill=badge)
    buf = io.BytesIO()
    im.save(buf, 'PNG')
    return base64.b64encode(buf.getvalue()).decode('ascii')

print(json.dumps({
    'idle': tray(None),
    'syncing': tray((36, 111, 224, 255)),
    'failed': tray((214, 69, 69, 255)),
}))
`
const trayJson = execFileSync('python', ['-c', py], { encoding: 'utf8' }).trim()
const trayB64 = JSON.parse(trayJson.split('\n').at(-1))

/* 评审候选，不替换正式图标。 */
writeFileSync(join(ROOT, 'build/resources/icon-concept.png'), drawAppConcept(256))
writeFileSync(join(ROOT, 'build/resources/icon-concept-depth.png'), drawAppConcept(256, true))
writeFileSync(join(ROOT, 'build/resources/icon-concept-minimal.png'), drawMinimalBrandConcept(256))
writeFileSync(join(ROOT, 'build/resources/icon-concept-white.png'), drawWhiteConcept(256))
writeFileSync(join(ROOT, 'build/resources/icon-concept-original.png'), drawOriginalConcept(256))

const lines = ['idle', 'syncing', 'failed'].map((k) =>
  `  ${k}: '${trayB64[k]}',`)

writeFileSync(join(ROOT, 'main/src/tray-icons.ts'), `\
/* 托盘图标 —— **本文件由 \`node build/make-icons.mjs\` 生成，不要手改。**
 *
 * 内联成 base64 PNG 而不是放资源文件：打包只把 \`dist/**\` 收进 asar，
 * 资源目录不进去；常量则天然跟着代码走，开发态与打包态没有差别。
 *
 * **不要改回 SVG。** Electron 的 \`nativeImage\` 只解 PNG 与 JPEG——
 * SVG 的 data URL 进去出来是 \`isEmpty=true\`、尺寸 \`0×0\`，托盘就是一片空白。
 * 那个坑踩过一次，图标空白了整整一个阶段没人发现。
 */

export const TRAY_ICON_PNG_BASE64: Record<'idle' | 'syncing' | 'failed', string> = {
${lines.join('\n')}
}
`)

console.log('✓ build/resources/icon.png（256×256，从 icon-source.png 缩小）')
console.log('✓ app/public/favicon.png · app/public/icon.png（同一份源）')
console.log('✓ build/resources/icon-concept.png（256×256 简约候选）')
console.log('✓ build/resources/icon-concept-depth.png（256×256 空间感候选）')
console.log('✓ build/resources/icon-concept-minimal.png（256×256 极简品牌候选）')
console.log('✓ build/resources/icon-concept-white.png（256×256 白底原创候选）')
console.log('✓ build/resources/icon-concept-original.png（256×256 原创结构候选）')
console.log('✓ main/src/tray-icons.ts（三态托盘图标，内联 base64 PNG）')
