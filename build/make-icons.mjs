/* 图标同步器 —— 把定稿图标铺到软件要用的位置。跑一次，结果提交进仓库
 *
 *   node build/make-icons.mjs                    从 build/resources/icon/ 重新铺一遍
 *   node build/make-icons.mjs --from <定稿目录>   先把定稿目录整份导入 build/resources/icon/，再铺
 *
 * **这个脚本不画图、不缩放、不依赖 Python。** 图标由设计方逐尺寸手调定稿
 * （「勾破环」：10 个尺寸逐个手调 + 12 个托盘图），这里只做字节拷贝；
 * 自己再缩一遍只会把手调的小尺寸抹掉。
 *
 * 事实源：`build/resources/icon/` —— 定稿目录（`svg/`、`png/`、`勾破环.ico`）的原样拷贝。
 * 产出：
 *   · `build/resources/icon.ico` ← `勾破环.ico`（10 个尺寸），electron-builder 的 `win.icon`，
 *     安装包、exe、快捷方式都从这里取，小尺寸用的是手调版本
 *   · `build/resources/icon.png` ← `png/勾破环-256.png`，需要 png 的地方用
 *   · `app/public/favicon.png`   ← `png/勾破环-32.png`，renderer 标签页图标
 *   · `main/src/tray-icons.ts`   ← `png/托盘-{浅色,深色}任务栏-{平常,同步中,同步失败}-{16,32}.png`，
 *     两套 × 三态 × 两个尺寸，内联成 base64 常量
 *
 * 每一份拷贝写完都读回来比 SHA-256，不一致当场失败。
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

import { createHash } from 'node:crypto'
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative, resolve } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ICON_DIR = join(ROOT, 'build/resources/icon')

/** 定稿名。换图标时改这里，并同步 build/pack.mjs 里的校验路径。 */
const NAME = '勾破环'
const APP_ICO = `${NAME}.ico`
const APP_PNG_256 = `png/${NAME}-256.png`
const FAVICON_PNG = `png/${NAME}-32.png`
/** 定稿的 ico 里必须有的尺寸（设计方交付的 10 个）。 */
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]

const TASKBARS = { light: '浅色任务栏', dark: '深色任务栏' }
const STATES = { idle: '平常', syncing: '同步中', failed: '同步失败' }
const TRAY_SIZES = [16, 32]
const trayPng = (taskbar, state, size) =>
  `png/托盘-${TASKBARS[taskbar]}-${STATES[state]}-${size}.png`

/* ── 工具 ────────────────────────────────────────────────────── */

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const rel = (p) => relative(ROOT, p).split('\\').join('/')

function fail(msg) {
  console.error(`✗ ${msg}`)
  process.exit(1)
}

/** 拷贝并读回核对。`src`、`dst` 都是绝对路径。 */
function copyVerified(src, dst) {
  mkdirSync(dirname(dst), { recursive: true })
  copyFileSync(src, dst)
  const a = sha256(readFileSync(src))
  const b = sha256(readFileSync(dst))
  if (a !== b) fail(`拷贝后字节不一致：${src} → ${dst}`)
  return a
}

function listFiles(dir) {
  const out = []
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) out.push(...listFiles(p))
    else out.push(p)
  }
  return out
}

function pngSize(buf, name) {
  const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (buf.length < 24 || !buf.subarray(0, 8).equals(SIG)) fail(`不是 PNG：${name}`)
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)]
}

/** ICO 目录里登记的边长（宽度字节 0 表示 256）。 */
function icoSizes(buf, name) {
  if (buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) fail(`不是 ICO：${name}`)
  const n = buf.readUInt16LE(4)
  const sizes = []
  for (let i = 0; i < n; i++) sizes.push(buf[6 + i * 16] || 256)
  return sizes.toSorted((a, b) => a - b)
}

/* ── 1. 可选：导入定稿 ───────────────────────────────────────── */

const fromIdx = process.argv.indexOf('--from')
if (fromIdx !== -1) {
  const from = process.argv[fromIdx + 1]
  if (!from || !existsSync(from)) fail(`--from 指的目录不存在：${from ?? '（没给）'}`)
  const src = resolve(from)
  if (src === ICON_DIR || ICON_DIR.startsWith(src + '\\') || ICON_DIR.startsWith(src + '/')) {
    fail('--from 不能是 build/resources/icon/ 本身或它的上级——导入前会清空那个目录')
  }
  /* 整份替换，不做合并：定稿里删掉的文件不许在事实源里残留。 */
  rmSync(ICON_DIR, { recursive: true, force: true })
  const files = listFiles(src)
  for (const f of files) copyVerified(f, join(ICON_DIR, relative(src, f)))
  console.log(`✓ 导入定稿 ${files.length} 个文件 → ${rel(ICON_DIR)}/（逐个 SHA-256 核对一致）`)
}

/* ── 2. 核对事实源 ───────────────────────────────────────────── */

const need = (p) => {
  const abs = join(ICON_DIR, p)
  if (!existsSync(abs)) fail(`缺定稿文件：${rel(abs)}（先 node build/make-icons.mjs --from <定稿目录>）`)
  return abs
}

const icoBuf = readFileSync(need(APP_ICO))
const got = icoSizes(icoBuf, APP_ICO)
if (got.join() !== ICO_SIZES.join()) fail(`${APP_ICO} 的尺寸是 ${got.join('/')}，期望 ${ICO_SIZES.join('/')}`)

const [w256, h256] = pngSize(readFileSync(need(APP_PNG_256)), APP_PNG_256)
if (w256 !== 256 || h256 !== 256) fail(`${APP_PNG_256} 是 ${w256}×${h256}`)
const [wFav, hFav] = pngSize(readFileSync(need(FAVICON_PNG)), FAVICON_PNG)
if (wFav !== 32 || hFav !== 32) fail(`${FAVICON_PNG} 是 ${wFav}×${hFav}`)

/* ── 3. 铺到软件要用的位置 ───────────────────────────────────── */

copyVerified(join(ICON_DIR, APP_ICO), join(ROOT, 'build/resources/icon.ico'))
copyVerified(join(ICON_DIR, APP_PNG_256), join(ROOT, 'build/resources/icon.png'))
copyVerified(join(ICON_DIR, FAVICON_PNG), join(ROOT, 'app/public/favicon.png'))

/* ── 4. 托盘：两套 × 三态 × 16/32，内联 base64 ───────────────── */

const blocks = Object.keys(TASKBARS).map((taskbar) => {
  const states = Object.keys(STATES).map((state) => {
    const sizes = TRAY_SIZES.map((size) => {
      const p = trayPng(taskbar, state, size)
      const buf = readFileSync(need(p))
      const [w, h] = pngSize(buf, p)
      if (w !== size || h !== size) fail(`${p} 是 ${w}×${h}，期望 ${size}×${size}`)
      return `      ${size}: '${buf.toString('base64')}',`
    })
    return `    ${state}: {\n${sizes.join('\n')}\n    },`
  })
  return `  ${taskbar}: {\n${states.join('\n')}\n  },`
})

writeFileSync(join(ROOT, 'main/src/tray-icons.ts'), `\
/* 托盘图标 —— **本文件由 \`node build/make-icons.mjs\` 生成，不要手改。**
 *
 * 来源：\`build/resources/icon/png/托盘-{浅色,深色}任务栏-{平常,同步中,同步失败}-{16,32}.png\`
 * （定稿「${NAME}」原样拷贝），这里是那些 PNG 文件的字节原样转 base64。
 *
 *   · 两套：\`light\` 给浅色任务栏，\`dark\` 给深色任务栏——按任务栏深浅挑，不按应用主题
 *   · 每张两个尺寸：16 是 100% 缩放用的，32 是 200% 用的；
 *     tray.ts 把它们拼成一个多倍率的 nativeImage，由系统按缩放取
 *
 * 内联成 base64 PNG 而不是放资源文件：打包只把 \`dist/**\` 收进 asar，
 * 资源目录不进去；常量则天然跟着代码走，开发态与打包态没有差别。
 *
 * **不要改回 SVG。** Electron 的 \`nativeImage\` 只解 PNG 与 JPEG——
 * SVG 的 data URL 进去出来是 \`isEmpty=true\`、尺寸 \`0×0\`，托盘就是一片空白。
 * 那个坑踩过一次，图标空白了整整一个阶段没人发现。
 */

export type TrayTaskbar = 'light' | 'dark'
export type TrayIconState = 'idle' | 'syncing' | 'failed'
export type TrayIconSize = 16 | 32

export const TRAY_ICON_PNG_BASE64: Record<TrayTaskbar, Record<TrayIconState, Record<TrayIconSize, string>>> = {
${blocks.join('\n')}
}
`)

console.log(`✓ build/resources/icon.ico ← ${APP_ICO}（${ICO_SIZES.join('/')}）`)
console.log(`✓ build/resources/icon.png ← ${APP_PNG_256}`)
console.log(`✓ app/public/favicon.png ← ${FAVICON_PNG}`)
console.log('✓ main/src/tray-icons.ts（浅色/深色任务栏 × 平常/同步中/同步失败 × 16/32，内联 base64 PNG）')
