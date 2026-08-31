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

function assertPng(rel, w, h) {
  const p = join(ROOT, rel)
  if (!existsSync(p)) {
    console.error(`✗ 缺少图标: ${rel}`)
    console.error(`  请先运行 node build/make-icons.mjs 生成（源为 build/resources/icon-source.png）`)
    process.exit(1)
  }
  const buf = readFileSync(p)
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

// 生产图标必须已提交且尺寸正确，否则 electron-builder 会静默回退到默认 Electron 图标
assertPng('build/resources/icon.png', 256, 256)

const MIRRORS = {
  ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/',
  ELECTRON_BUILDER_BINARIES_MIRROR: 'https://npmmirror.com/mirrors/electron-builder-binaries/',
}

const dist = process.argv.includes('--dist')
const args = dist ? [] : ['--dir']

console.log(`  electron-builder ${dist ? '（NSIS 安装包）' : '（免安装目录）'}`)
for (const [k, v] of Object.entries(MIRRORS)) console.log(`  ${k}=${v}`)

const bin = process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder'
const r = spawnSync(bin, args, {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, ...MIRRORS },
})

process.exit(r.status ?? 1)
