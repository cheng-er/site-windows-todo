/* 生成第三方许可声明（1.7 W4）
 *
 * 依据不是 package-lock（那是安装了什么），而是构建留下的两份 meta（那是**真进了产物**什么）：
 *   dist/meta/esbuild-*.json     主进程 / preload 的 esbuild metafile
 *   dist/meta/vite-modules.json  渲染进程每个 chunk 实际包含的 node_modules 模块
 *
 * 从路径里取包名（含 @scope/name），按包名去重，读各自 package.json 的 name / version /
 * license（或 licenses），再收包目录下的 LICENSE* / LICENCE* / COPYING* / NOTICE* 全文。
 * 输出 UTF-8 纯文本，按包名排序：dist/renderer/third-party-notices.txt 给「关于」页 fetch，
 * 另存 dist/third-party-notices.txt 给 electron-builder 的 extraResources。
 *
 * 用法：node build/third-party-notices.mjs [根目录]
 * 根目录参数只给测试用；默认是脚本所在仓库。
 *
 * 不联网，不新增依赖。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const NM = 'node_modules/'
const LICENSE_FILE = /^(LICENSE|LICENCE|COPYING|NOTICE)/i
const MISSING_TEXT = '包内未附许可证文本'

/** 按 Unicode 码位排序：不受运行环境的 locale 影响，换机器生成结果一致。 */
function byString(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/**
 * 归一化模块 id：去掉 Vite 虚拟 id 的真实 NUL 前缀、query 后缀，反斜杠转正斜杠。
 * NUL 必须在路径判定前去掉——否则相对 id 会被当成非包，绝对 id 的包目录会带 NUL。
 * @returns {string}
 */
export function normalizeModulePath(input) {
  return String(input)
    .replace(/^\0+/, '')
    .replaceAll('\\', '/')
    .split('?')[0]
    .split('#')[0]
}

/**
 * 从模块 id / 相对路径里解析包名与包目录。
 * 取**最后一个** node_modules 段，嵌套安装（如 markdown-it/node_modules/argparse）
 * 拿到的是真正被引用的那一份，而不是顶层同名包。
 * @returns {{ name: string, dir: string } | null}
 */
export function parsePackagePath(input) {
  const clean = normalizeModulePath(input)
  const at = clean.lastIndexOf(NM)
  if (at < 0) return null
  // 排除 foo_node_modules/ 这类只是名字里带 node_modules 的普通目录
  if (at > 0 && clean[at - 1] !== '/') return null
  const parts = clean.slice(at + NM.length).split('/')
  const scoped = parts[0].startsWith('@')
  if (scoped && (parts[0].length < 2 || !parts[1])) return null
  const name = scoped ? `${parts[0]}/${parts[1]}` : parts[0]
  // npm 的内部目录（.bin / .vite / .pnpm / .cache）不是包
  if (!name || name.startsWith('.')) return null
  return { name, dir: clean.slice(0, at + NM.length) + name }
}

/**
 * 读 dist/meta 下的全部构建元数据，返回模块路径列表。
 *
 * esbuild 侧只认 outputs 里每一项的 inputs 中 bytesInOutput > 0 的模块：
 * metafile.inputs 是解析过的输入图，被 tree-shaking 整个去掉的包也在里面。
 * Vite 侧继续用实际 chunk 的 moduleIds——那是真的进了产物。
 */
export function readMetaModules(root) {
  const metaDir = join(root, 'dist', 'meta')
  const esbuild = []
  let vite = []
  if (existsSync(metaDir)) {
    for (const name of readdirSync(metaDir).toSorted(byString)) {
      if (!/^esbuild-.*\.json$/.test(name)) continue
      const meta = readJson(join(metaDir, name))
      if (!meta || typeof meta.outputs !== 'object' || meta.outputs === null) continue
      for (const output of Object.values(meta.outputs)) {
        if (!output || typeof output !== 'object' || typeof output.inputs !== 'object' || output.inputs === null) continue
        for (const [input, info] of Object.entries(output.inputs)) {
          if (info && typeof info.bytesInOutput === 'number' && info.bytesInOutput > 0) esbuild.push(input)
        }
      }
    }
    const viteFile = join(metaDir, 'vite-modules.json')
    if (existsSync(viteFile)) {
      const data = readJson(viteFile)
      if (Array.isArray(data)) vite = data.filter(item => typeof item === 'string')
    }
  }
  return [...esbuild, ...vite]
}

/** 包目录下附带的许可证 / 通知文件名，大小写不敏感。 */
function licenseFileNames(dir) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter(entry => LICENSE_FILE.test(entry.name))
    .filter(entry => {
      try {
        return statSync(join(dir, entry.name)).isFile()
      } catch {
        return false
      }
    })
    .map(entry => entry.name)
    .toSorted(byString)
}

/** package.json 的 license / licenses 归一成一行文字。 */
export function licenseLabel(pkg) {
  const direct = pkg.license
  if (typeof direct === 'string' && direct.trim()) return direct.trim()
  if (direct && typeof direct === 'object' && typeof direct.type === 'string' && direct.type.trim()) {
    return direct.type.trim()
  }
  if (Array.isArray(pkg.licenses)) {
    const parts = pkg.licenses
      .map(item => typeof item === 'string' ? item : item?.type)
      .filter(item => typeof item === 'string' && item.trim())
      .map(item => item.trim())
    if (parts.length) return parts.join(' OR ')
  }
  return '未标注'
}

/**
 * 读一个包的元数据与许可证全文。
 * 只读 meta 里解析出的真实包目录：读不到 package.json 就报错，
 * **不回退顶层同名包**——嵌套安装时那会给出错误的版本和许可证文本。
 */
export function readPackage(root, name, dir) {
  const pkgDir = resolve(root, dir)
  const pkgFile = join(pkgDir, 'package.json')
  const pkg = readJson(pkgFile)
  if (!pkg || typeof pkg !== 'object') {
    throw new Error(`找不到 ${name} 的真实包目录：${dir}（不从顶层同名包回退；构建元数据可能已过期，重新构建后再生成）`)
  }
  const files = licenseFileNames(pkgDir).map(file => ({
    name: file,
    text: readFileSync(join(pkgDir, file), 'utf8').replaceAll('\r\n', '\n').replace(/\s+$/, ''),
  }))
  return {
    name: typeof pkg.name === 'string' && pkg.name.trim() ? pkg.name.trim() : name,
    version: typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '未知版本',
    license: licenseLabel(pkg),
    files,
  }
}

/**
 * 收集实际打进产物的包。
 * 同一包的多个模块路径先按**真实包目录**去重，再按「包名@版本」去重：
 * 嵌套安装的同名不同版本各列一条，不会只留一条、也不会把两个版本混成一个。
 * 排序按包名，再按版本。
 */
export function collectPackages(root) {
  const modules = readMetaModules(root)
  const metaDir = join(root, 'dist', 'meta')
  const esbuildMeta = existsSync(metaDir)
    && readdirSync(metaDir).some(name => /^esbuild-.*\.json$/.test(name))
  if (!modules.length && !esbuildMeta) {
    throw new Error('没有找到构建元数据（dist/meta/），请先运行构建再生成第三方声明')
  }
  const dirs = new Map()
  for (const modulePath of modules) {
    const parsed = parsePackagePath(modulePath)
    if (!parsed) continue
    const dir = resolve(root, parsed.dir)
    if (!dirs.has(dir)) dirs.set(dir, parsed.name)
  }
  const seen = new Set()
  const packages = []
  for (const [dir, name] of dirs) {
    const pkg = readPackage(root, name, dir)
    const key = `${pkg.name}@${pkg.version}`
    if (seen.has(key)) continue
    seen.add(key)
    packages.push(pkg)
  }
  return packages.toSorted((a, b) => byString(a.name, b.name) || byString(a.version, b.version))
}

/** 把包信息渲染成纯文本声明。 */
export function renderNotices(packages) {
  const lines = [
    '闪记使用了以下开源软件。',
    '本声明由构建过程根据实际打包进本产物的模块自动生成，只列出实际进入产物的第三方软件（含传递依赖），按包名排序；不包含仅用于开发、测试或构建的工具。',
    '',
    `共 ${packages.length} 个第三方软件包。`,
    '',
  ]
  for (const pkg of packages) {
    lines.push('='.repeat(78), `名称：${pkg.name}`, `版本：${pkg.version}`, `许可证：${pkg.license}`)
    if (pkg.files.length) {
      lines.push(`许可证文件：${pkg.files.map(file => file.name).join('、')}`, '')
      for (const file of pkg.files) {
        lines.push(`--- ${file.name} ---`, file.text, '')
      }
    } else {
      lines.push(MISSING_TEXT, '')
    }
  }
  return lines.join('\n').replace(/\n+$/, '') + '\n'
}

/** 收集 + 渲染 + 写两份产物；返回摘要给测试和命令行共用。 */
export function generateNotices(root) {
  const packages = collectPackages(root)
  const text = renderNotices(packages)
  const rendererFile = join(root, 'dist', 'renderer', 'third-party-notices.txt')
  const rootFile = join(root, 'dist', 'third-party-notices.txt')
  mkdirSync(dirname(rendererFile), { recursive: true })
  mkdirSync(dirname(rootFile), { recursive: true })
  writeFileSync(rendererFile, text, 'utf8')
  writeFileSync(rootFile, text, 'utf8')
  return { packages, text, rendererFile, rootFile }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const rootArg = process.argv[2]
  if (rootArg && !existsSync(rootArg)) {
    console.error(`✗ 根目录不存在：${rootArg}`)
    process.exit(1)
  }
  const root = rootArg ? resolve(rootArg) : ROOT
  try {
    const { packages, rendererFile } = generateNotices(root)
    console.log(`✓ 第三方声明：${packages.length} 个包 → ${rendererFile}（另存 dist/third-party-notices.txt）`)
  } catch (error) {
    console.error(`✗ 生成第三方声明失败：${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
