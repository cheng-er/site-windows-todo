/* build/third-party-notices.mjs 的正式测试（1.7 W4）
 *
 * 覆盖任务单点名的六件事：scoped 包解析、去重、licenses 数组、多个 LICENSE/NOTICE
 * 文件、缺许可证文本、排序；另外补：没进产物的包不出现、嵌套安装取实际版本、
 * CLI 根目录参数能直接跑。
 *
 * 返工 1 补两类边界：
 *   N01 用副本里的真实 esbuild 做 tree-shaking 夹具——被解析但 0 输出字节的包不能进声明；
 *   N02 相对 / 绝对 NUL 虚拟 id、Windows 反斜杠、scoped、嵌套同名不同版本、
 *       以及真实包目录缺失时必须报错而不是回退顶层同名包。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { testTempDir } from './temp-dir-node.ts'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import {
  collectPackages, generateNotices, parsePackagePath, renderNotices,
} from '../../build/third-party-notices.mjs'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const SCRIPT = join(REPO, 'build', 'third-party-notices.mjs')

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8')
}

function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

function addPackage(root: string, rel: string, pkg: Record<string, unknown>, files: Record<string, string> = {}): void {
  const dir = join(root, 'node_modules', rel)
  writeJson(join(dir, 'package.json'), pkg)
  for (const [name, text] of Object.entries(files)) writeText(join(dir, name), text)
}

/** esbuild metafile 的最小输出形态：只把 bytesInOutput > 0 的输入算作贡献。 */
function esbuildMeta(outputs: Record<string, Record<string, number>>): unknown {
  return {
    outputs: Object.fromEntries(Object.entries(outputs).map(([file, inputs]) => [file, {
      bytes: 100,
      inputs: Object.fromEntries(Object.entries(inputs).map(([input, bytesInOutput]) => [input, { bytesInOutput }])),
    }])),
  }
}

/** 一份假仓库：meta 里出现 4 个包，node_modules 里多放没进产物的包和一个 0 字节包。 */
function fixture(): string {
  const root = testTempDir(join(tmpdir(), 'third-party-notices-'))
  writeJson(join(root, 'dist', 'meta', 'esbuild-main.json'), esbuildMeta({
    'dist/main/main.cjs': {
      'main/src/bootstrap.cts': 10,
      'node_modules/yaml/dist/index.js': 20,
      'node_modules\\@scope\\tool\\lib\\index.js': 30,
      // 解析过、但整个被 tree-shaking 去掉：不能进声明
      'node_modules/tree-shaken/index.js': 0,
    },
  }))
  writeJson(join(root, 'dist', 'meta', 'vite-modules.json'), [
    'node_modules/@scope/tool/index.js',
    '\0node_modules/react/index.js?import',
    'node_modules/react-dom/client.js',
    '\0node_modules\\yaml\\dist\\index.js',
    'app/src/main.tsx',
    'node_modules/.vite/deps/react.js',
  ])
  writeText(join(root, 'app', 'src', 'main.tsx'), 'export {}\n')

  addPackage(root, '@scope/tool', { name: '@scope/tool', version: '1.2.3', license: 'MIT' }, {
    LICENSE: 'SCOPED LICENSE TEXT\n',
    NOTICE: 'SCOPED NOTICE TEXT\n',
    COPYING: 'SCOPED COPYING TEXT\n',
  })
  addPackage(root, 'react', {
    name: 'react', version: '19.2.8', licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }],
  }, { 'LICENSE': 'REACT LICENSE TEXT\n' })
  addPackage(root, 'react-dom', { name: 'react-dom', version: '19.2.8', license: 'MIT' })
  addPackage(root, 'yaml', { name: 'yaml', version: '2.9.1', license: 'ISC' })
  addPackage(root, 'tree-shaken', { name: 'tree-shaken', version: '1.0.0', license: 'MIT' })
  // 只在 node_modules，meta 里没有：声明里绝不能出现
  addPackage(root, 'vitest', { name: 'vitest', version: '4.0.16', license: 'MIT' }, { LICENSE: 'VITEST\n' })
  return root
}

describe('第三方声明：包集合', () => {
  test('scoped 包解析、去重、按包名排序，只列输出里非零贡献的包', () => {
    const root = fixture()
    const report = generateNotices(root)
    assert.deepEqual(report.packages.map(pkg => pkg.name), ['@scope/tool', 'react', 'react-dom', 'yaml'])
    assert.equal(report.packages.filter(pkg => pkg.name === 'yaml').length, 1, '两份 meta 都提到 yaml，只能有一条')
    assert.equal(report.text.includes('tree-shaken'), false, '0 输出字节的包不能列进声明')
    assert.equal(report.text.includes('vitest'), false, '没进产物的包不能列进声明')
    assert.match(report.text, /^闪记使用了以下开源软件。/)
    assert.match(report.text, /共 4 个第三方软件包。/)
  })

  test('parsePackagePath 识别 scoped / NUL 虚拟前缀 / Windows 反斜杠 / 嵌套安装，忽略非包路径', () => {
    assert.deepEqual(parsePackagePath('node_modules/@scope/pkg/index.js'), {
      name: '@scope/pkg', dir: 'node_modules/@scope/pkg',
    })
    assert.deepEqual(parsePackagePath('\0node_modules/@scope/pkg/index.js?import#x'), {
      name: '@scope/pkg', dir: 'node_modules/@scope/pkg',
    })
    assert.deepEqual(parsePackagePath('C:\\repo\\node_modules\\react\\index.js'), {
      name: 'react', dir: 'C:/repo/node_modules/react',
    })
    assert.deepEqual(parsePackagePath('\0C:\\repo\\node_modules\\react\\index.js?x'), {
      name: 'react', dir: 'C:/repo/node_modules/react',
    })
    assert.deepEqual(parsePackagePath('node_modules/markdown-it/node_modules/argparse/lib/a.js'), {
      name: 'argparse', dir: 'node_modules/markdown-it/node_modules/argparse',
    })
    assert.equal(parsePackagePath('app/src/main.tsx'), null)
    assert.equal(parsePackagePath('\0vite/modulepreload-polyfill.js'), null)
    assert.equal(parsePackagePath('node_modules/.vite/deps/react.js'), null)
    assert.equal(parsePackagePath('foo_node_modules/pkg/index.js'), null)
  })

  test('嵌套安装读被真正引用的那一份 package.json 版本', () => {
    const root = testTempDir(join(tmpdir(), 'third-party-notices-'))
    writeJson(join(root, 'dist', 'meta', 'vite-modules.json'), [
      'node_modules/markdown-it/node_modules/argparse/lib/a.js',
    ])
    addPackage(root, 'argparse', { name: 'argparse', version: '2.0.1', license: 'Python-2.0' })
    addPackage(root, 'markdown-it/node_modules/argparse', { name: 'argparse', version: '3.0.3', license: 'PSF-2.0' })
    const report = generateNotices(root)
    assert.equal(report.packages.length, 1)
    assert.equal(report.packages[0]!.version, '3.0.3')
    assert.equal(report.packages[0]!.license, 'PSF-2.0')
  })
})

describe('第三方声明：返工 1 · N01 esbuild 输出贡献', () => {
  test('真实 esbuild tree-shaking：解析过但 0 输出字节的 removed-package 不出现', async () => {
    const root = testTempDir(join(tmpdir(), 'third-party-notices-'))
    writeText(join(root, 'entry.js'), "import { kept } from 'kept-package'\nconsole.log(kept)\n")
    addPackage(root, 'kept-package', {
      name: 'kept-package', version: '1.0.0', license: 'MIT', type: 'module', main: 'index.js', sideEffects: false,
    }, { 'index.js': "export const kept = 42\nexport { unused } from 'removed-package'\n" })
    addPackage(root, 'removed-package', {
      name: 'removed-package', version: '1.0.0', license: 'ISC', type: 'module', main: 'index.js', sideEffects: false,
    }, { 'index.js': 'export const unused = 1\n' })

    const result = await build({
      absWorkingDir: root,
      entryPoints: ['entry.js'],
      bundle: true,
      write: false,
      metafile: true,
      format: 'esm',
      platform: 'node',
      logLevel: 'silent',
    })
    // 夹具本身必须成立：removed-package 在输入图里，但输出贡献为 0 / 不存在
    assert.ok(Object.keys(result.metafile.inputs).some(path => path.includes('removed-package')), 'removed-package 应在 inputs')
    const contributions = Object.values(result.metafile.outputs)
      .flatMap(output => Object.entries(output.inputs))
      .filter(([path]) => path.includes('removed-package'))
    assert.ok(contributions.every(([, info]) => info.bytesInOutput === 0), 'removed-package 不应有非零输出贡献')

    writeJson(join(root, 'dist', 'meta', 'esbuild-main.json'), result.metafile)
    const names = collectPackages(root).map(pkg => pkg.name)
    assert.deepEqual(names, ['kept-package'], '只列真正进入输出的 kept-package')
  })

  test('只有 inputs（旧 meta 形态）时不把任何包算作入包', () => {
    const root = testTempDir(join(tmpdir(), 'third-party-notices-'))
    writeJson(join(root, 'dist', 'meta', 'esbuild-main.json'), {
      inputs: { 'node_modules/react/index.js': { bytes: 20 } },
    })
    addPackage(root, 'react', { name: 'react', version: '19.2.8', license: 'MIT' })
    assert.deepEqual(collectPackages(root).map(pkg => pkg.name), [])
  })
})

describe('第三方声明：返工 1 · N02 NUL 虚拟 id 与嵌套版本', () => {
  test('相对 / 绝对 NUL、反斜杠、scoped、嵌套同名不同版本各列一条', () => {
    const root = testTempDir(join(tmpdir(), 'third-party-notices-'))
    const nestedInner = join(root, 'node_modules', 'outer', 'node_modules', 'inner', 'index.js')
    writeJson(join(root, 'dist', 'meta', 'vite-modules.json'), [
      `\0${nestedInner}`,
      '\0node_modules/inner/index.js?import',
      '\0node_modules\\@scope\\pkg\\index.js',
    ])
    addPackage(root, 'inner', { name: 'inner', version: '1.0.0', license: 'MIT' }, { LICENSE: 'TOP INNER MIT\n' })
    addPackage(root, 'outer/node_modules/inner', { name: 'inner', version: '2.0.0', license: 'ISC' }, { LICENSE: 'NESTED INNER ISC\n' })
    addPackage(root, '@scope/pkg', { name: '@scope/pkg', version: '3.0.0', license: 'Apache-2.0' })

    const report = generateNotices(root)
    assert.deepEqual(report.packages.map(pkg => `${pkg.name}@${pkg.version}`), [
      '@scope/pkg@3.0.0', 'inner@1.0.0', 'inner@2.0.0',
    ])
    const inners = report.packages.filter(pkg => pkg.name === 'inner')
    assert.deepEqual(inners.map(pkg => pkg.license), ['MIT', 'ISC'])
    assert.match(report.text, /TOP INNER MIT/)
    assert.match(report.text, /NESTED INNER ISC/)
    assert.equal((report.text.match(/^名称：inner$/gm) ?? []).length, 2, '同名两个版本各列一条')
  })

  test('meta 指向的包目录不存在时报错，不回退顶层同名包', () => {
    const root = testTempDir(join(tmpdir(), 'third-party-notices-'))
    writeJson(join(root, 'dist', 'meta', 'vite-modules.json'), [
      'node_modules/outer/node_modules/inner/index.js',
    ])
    addPackage(root, 'inner', { name: 'inner', version: '1.0.0', license: 'MIT' })
    assert.throws(() => generateNotices(root), /找不到 inner 的真实包目录.*不从顶层同名包回退/)
  })

  test('CLI 在真实包目录缺失时非 0 退出并说明原因', () => {
    const root = testTempDir(join(tmpdir(), 'third-party-notices-'))
    writeJson(join(root, 'dist', 'meta', 'vite-modules.json'), [
      'node_modules/outer/node_modules/inner/index.js',
    ])
    addPackage(root, 'inner', { name: 'inner', version: '1.0.0', license: 'MIT' })
    let status = 0
    let stderr = ''
    try {
      execFileSync(process.execPath, [SCRIPT, root], { cwd: root, encoding: 'utf8', stdio: 'pipe' })
    } catch (error) {
      const failed = error as { status?: number; stderr?: string }
      status = failed.status ?? -1
      stderr = failed.stderr ?? ''
    }
    assert.equal(status, 1)
    assert.match(stderr, /找不到 inner 的真实包目录/)
    assert.match(stderr, /不从顶层同名包回退/)
  })
})

describe('第三方声明：许可证信息', () => {
  test('licenses 数组、多个 LICENSE/NOTICE 文件全文、缺文本提示', () => {
    const root = fixture()
    const report = generateNotices(root)
    const react = report.packages.find(pkg => pkg.name === 'react')!
    assert.equal(react.license, 'MIT OR Apache-2.0')
    assert.match(report.text, /REACT LICENSE TEXT/)

    const scoped = report.packages.find(pkg => pkg.name === '@scope/tool')!
    assert.deepEqual(scoped.files.map(file => file.name), ['COPYING', 'LICENSE', 'NOTICE'])
    assert.match(report.text, /--- LICENSE ---\nSCOPED LICENSE TEXT/)
    assert.match(report.text, /--- NOTICE ---\nSCOPED NOTICE TEXT/)
    assert.match(report.text, /--- COPYING ---\nSCOPED COPYING TEXT/)

    assert.match(report.text, /许可证：ISC\n包内未附许可证文本/)
    /* 有文本的包不该被写上「未附」 */
    assert.equal(report.text.split('包内未附许可证文本').length - 1, 2, 'react-dom 与 yaml 各一处')
  })

  test('renderNotices 空列表也给出可读说明', () => {
    const text = renderNotices([])
    assert.match(text, /共 0 个第三方软件包/)
  })
})

describe('第三方声明：命令行与输出', () => {
  test('传入根目录参数直接运行，两份声明写入 dist 且内容一致', () => {
    const root = fixture()
    const output = execFileSync(process.execPath, [SCRIPT, root], { cwd: root, encoding: 'utf8' })
    assert.match(output, /第三方声明：4 个包/)
    const rendererText = readFileSync(join(root, 'dist', 'renderer', 'third-party-notices.txt'), 'utf8')
    const rootText = readFileSync(join(root, 'dist', 'third-party-notices.txt'), 'utf8')
    assert.equal(rendererText, rootText)
    assert.match(rendererText, /@scope\/tool/)
  })

  test('没有 meta 时失败并给出可执行提示', () => {
    const root = testTempDir(join(tmpdir(), 'third-party-notices-'))
    assert.throws(() => generateNotices(root), /请先运行构建/)
  })
})
