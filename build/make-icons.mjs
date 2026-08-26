/* 图标生成器 —— 跑一次，把结果提交进仓库
 *
 *   node build/make-icons.mjs
 *
 * 产出两样：
 *   · `build/resources/icon.png`（256×256）—— 应用图标。electron-builder 从
 *     buildResources 里自动认这个名字，安装包、快捷方式、任务栏都用它。
 *   · `main/src/tray-icons.ts` —— 三态托盘图标，**内联成 base64 PNG 常量**。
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

import { deflateSync } from 'node:zlib'
import { writeFileSync, mkdirSync } from 'node:fs'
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
 * 画一张图标。所有坐标按 16×16 的设计稿给，内部按 `size/16` 缩放，
 * 所以同一份形状可以出 16×16 的托盘图和 256×256 的应用图标。
 *
 * `badge` 为真时右上角加一个角标（同步失败态）。
 */
function draw(size, fill, badge) {
  const S = size / 16
  const SS = 4                       // 4×4 超采样，边缘不至于锯齿
  const px = Buffer.alloc(size * size * 4)
  const [fr, fg, fb] = hex(fill)

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let body = 0, check = 0, dot = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          /* 采样点换算回 16×16 设计稿坐标 */
          const u = (x + (sx + 0.5) / SS) / S
          const v = (y + (sy + 0.5) / SS) / S
          if (roundedRect(u, v, 2, 2, 12, 12, 3) < 0) body++
          /* 对勾：两段折线，线宽 1.6（设计稿单位） */
          const d = Math.min(
            distToSegment(u, v, 5, 8.2, 7, 10.2),
            distToSegment(u, v, 7, 10.2, 11, 6.2),
          )
          if (d < 0.8) check++
          if (badge && Math.hypot(u - 13, v - 3) < 3) dot++
        }
      }
      const n = SS * SS
      const i = (y * size + x) * 4
      /* 先铺主体色，再把对勾涂白，最后盖角标。 */
      let r = fr, g = fg, b = fb
      let a = body / n
      if (check > 0) {
        const c = Math.min(1, check / n)
        r = Math.round(r * (1 - c) + 255 * c)
        g = Math.round(g * (1 - c) + 255 * c)
        b = Math.round(b * (1 - c) + 255 * c)
        a = Math.max(a, c)
      }
      if (dot > 0) {
        const c = Math.min(1, dot / n)
        r = Math.round(r * (1 - c) + 0xd6 * c)
        g = Math.round(g * (1 - c) + 0x45 * c)
        b = Math.round(b * (1 - c) + 0x45 * c)
        a = Math.max(a, c)
      }
      px[i] = r
      px[i + 1] = g
      px[i + 2] = b
      px[i + 3] = Math.round(a * 255)
    }
  }
  return encodePng(px, size, size)
}

/* ── 产出 ────────────────────────────────────────────────────── */

/** 三态的主体色。改颜色改这里，然后重跑本脚本。 */
const STATES = {
  idle: { fill: '#4a4a4a', badge: false },
  syncing: { fill: '#246fe0', badge: false },
  failed: { fill: '#d64545', badge: true },
}

mkdirSync(join(ROOT, 'build/resources'), { recursive: true })
writeFileSync(join(ROOT, 'build/resources/icon.png'), draw(256, '#246fe0', false))

const lines = Object.entries(STATES).map(([k, s]) =>
  `  ${k}: '${draw(16, s.fill, s.badge).toString('base64')}',`)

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

console.log('✓ build/resources/icon.png（256×256 应用图标）')
console.log('✓ main/src/tray-icons.ts（三态托盘图标，内联 base64 PNG）')
