/* 仅本地发版：测试构建 → NSIS/ZIP → 版本目录、指纹与变更说明。 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`非正式版本号：${version}`)
const heading = `## [${version}] - `
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
const start = changelog.indexOf(heading)
if (start < 0) throw new Error(`CHANGELOG 缺少 ${version} 节`)
const remainder = changelog.slice(start)
const next = remainder.indexOf('\n## ', heading.length)
const notes = next < 0 ? remainder : remainder.slice(0, next)

function run(command, args) {
  // 只有 npm 的 .cmd 需要 shell；node.exe 路径含空格时必须直接 spawn。
  const result = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' && command.endsWith('.cmd'), env: process.env })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'])
run(process.execPath, ['build/pack.mjs', '--dist'])

const filenames = [`gongcheng-jilu-${version}-x64-setup.exe`, `gongcheng-jilu-${version}-x64-portable.zip`]
for (const filename of filenames) {
  if (!existsSync(join(root, 'release', filename))) throw new Error(`打包未生成 ${filename}`)
}
const destination = join(root, 'release', version)
mkdirSync(destination, { recursive: true })
const sums = filenames.map(filename => {
  const source = join(root, 'release', filename)
  const target = join(destination, filename)
  copyFileSync(source, target)
  return `${createHash('sha256').update(readFileSync(target)).digest('hex')}  ${filename}`
})
writeFileSync(join(destination, 'SHA256SUMS.txt'), sums.join('\n') + '\n', 'utf8')
// CHANGELOG 中的仓库相对链接改为从 release/<version>/ 出发。
writeFileSync(join(destination, 'RELEASE_NOTES.md'), notes.trim().replace(/\]\((docs\/[^)]+)\)/g, '](../../$1)') + '\n', 'utf8')
console.log(`本地发版完成：${destination}\n${sums.join('\n')}`)
