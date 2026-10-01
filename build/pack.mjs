/* electron-builder 的包装
 *
 *   node build/pack.mjs        免安装目录（release/win-unpacked/），验打包态用
 *   node build/pack.mjs --dist NSIS 安装包
 *
 * 为什么要包一层而不是直接跑 electron-builder：
 *   打包过程要下三样东西——Electron 本体、NSIS、winCodeSign——
 *   后两样从 GitHub Releases 拉，国内基本超时（实测卡满 600 秒然后失败）。
 *
 *   镜像**只能**用环境变量配。写在 .npmrc 里不行：
 *   electron-builder 读的是 ELECTRON_BUILDER_BINARIES_MIRROR 这个 env，
 *   不读 npm_config_*，npm 还会为那个未知键刷警告。
 *
 *   所以固化在这里。谁 clone 下来都能直接打包，不用先知道有这么回事。
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function readIcon(rel) {
  const p = join(ROOT, rel)
  if (!existsSync(p)) {
    console.error(`✗ 缺少图标: ${rel}`)
    console.error(`  请先运行 node build/make-icons.mjs 生成（事实源为 build/resources/icon/，定稿「日食光环」）`)
    process.exit(1)
  }
  return readFileSync(p)
}

function assertPng(rel, w, h) {
  const buf = readIcon(rel)
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    console.error(`✗ 图标不是有效 PNG: ${rel}`)
    process.exit(1)
  }
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  if (width !== w || height !== h) {
    console.error(`✗ 图标尺寸不符: ${rel} 实际 ${width}×${height}，期望 ${w}×${h}`)
    process.exit(1)
  }
  console.log(`✓ 图标校验通过: ${rel} ${w}×${h}`)
}

/**
 * win.icon 用的 ico：必须带齐手调的尺寸，而且和事实源里的定稿逐字节一致。
 * 只查「存在」不够——拿一张单尺寸 ico 顶上去，electron-builder 照样打包成功，
 * 小尺寸就退回系统现缩，手调白做了。
 */
function assertIco(rel, sourceRel, sizes) {
  const buf = readIcon(rel)
  if (buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) {
    console.error(`✗ 图标不是有效 ICO: ${rel}`)
    process.exit(1)
  }
  const n = buf.readUInt16LE(4)
  const got = new Set()
  for (let i = 0; i < n; i++) got.add(buf[6 + i * 16] || 256)   // 宽度字节 0 表示 256
  const missing = sizes.filter(s => !got.has(s))
  if (missing.length) {
    console.error(`✗ ${rel} 缺尺寸: ${missing.join('/')}（实有 ${[...got].toSorted((a, b) => a - b).join('/')}）`)
    process.exit(1)
  }
  if (!buf.equals(readIcon(sourceRel))) {
    console.error(`✗ ${rel} 与定稿 ${sourceRel} 字节不一致，请重跑 node build/make-icons.mjs`)
    process.exit(1)
  }
  console.log(`✓ 图标校验通过: ${rel} ${sizes.join('/')}，与定稿一致`)
}

// 生产图标必须已提交、尺寸齐全，否则 electron-builder 会静默回退到默认 Electron 图标
// （或者退回自己从 256 缩小图）
assertIco('build/resources/icon.ico', 'build/resources/icon/日食光环.ico', [16, 20, 24, 32, 40, 48, 64, 96, 128, 256])
assertPng('build/resources/icon.png', 256, 256)

const MIRRORS = {
  ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/',
  ELECTRON_BUILDER_BINARIES_MIRROR: 'https://npmmirror.com/mirrors/electron-builder-binaries/',
}

const dist = process.argv.includes('--dist')
// 此仓库只生成本地产物，禁止 builder 根据环境或 CI 自动上传。
const args = dist ? ['--win', 'nsis', 'zip', '--x64', '--publish', 'never'] : ['--dir', '--win', '--x64', '--publish', 'never']

console.log(`  electron-builder ${dist ? '（NSIS 安装包与 ZIP）' : '（免安装目录）'}`)
for (const [k, v] of Object.entries(MIRRORS)) console.log(`  ${k}=${v}`)

const bin = process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder'
const r = spawnSync(bin, args, {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, ...MIRRORS },
})

process.exit(r.status ?? 1)
