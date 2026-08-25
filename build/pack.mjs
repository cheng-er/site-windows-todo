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
