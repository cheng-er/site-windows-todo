/* v4 S1：从所有窗口 HTML 入口追踪源码 import 与 CSS @import，
 * 检查全部加载声明（包括被后续规则覆盖的旧值），而非仅检查最终层叠。 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, extname, relative, resolve } from 'node:path'
import postcss from 'postcss'
import ts from 'typescript'
import { expect, test } from 'vitest'

const APP = resolve(process.cwd(), 'app')
const ALLOWED = new Set([11, 12, 13, 14, 17, 20, 26, 28])
/* 仅这两个既有界面豁免；精确到文件和选择器，禁止扩大为整张表豁免。
 * tag-chip 只用于 PhotoViewer 的照片标签。提醒卡片的 22/30 是规格档位。 */
const EXEMPT = new Map([
  ['src/styles/app.css', new Set([
    '.tag-chip', '.viewer-btn', '.viewer-hint',
  ])],
  ['src/styles/v3.css', new Set([
    '.remote-login', '.remote-card', '.remote-card h1', '.remote-card p',
    '.remote-card form', '.remote-card input', '.remote-card .err',
  ])],
])

function loadedStyles(): Set<string> {
  const visited = new Set<string>()
  const sheets = new Set<string>()
  function visit(file: string): void {
    if (visited.has(file)) return
    visited.add(file)
    const source = readFileSync(file, 'utf8')
    if (extname(file) === '.css') {
      sheets.add(file)
      postcss.parse(source).walkAtRules('import', rule => {
        const target = rule.params.match(/^(?:url\(\s*)?['"]([^'"]+)['"]/)?.[1]
        if (!target) throw new Error(`无法追踪 CSS import：${file}: ${rule.params}`)
        visit(resolve(dirname(file), target))
      })
      return
    }
    for (const entry of ts.preProcessFile(source, true, true).importedFiles) {
      if (!entry.fileName.startsWith('.')) continue
      const base = resolve(dirname(file), entry.fileName)
      const target = [base, base + '.ts', base + '.tsx', resolve(base, 'index.ts'), resolve(base, 'index.tsx')]
        .find(p => /\.(?:css|[jt]sx?)$/.test(p) && existsSync(p))
      if (target) visit(target)
    }
  }
  for (const html of readdirSync(APP).filter(name => name.endsWith('.html'))) {
    const source = readFileSync(resolve(APP, html), 'utf8')
    for (const match of source.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)=['"]([^'"]+)['"]/g)) {
      if (/\.(?:css|[jt]sx?)$/.test(match[1])) visit(resolve(APP, match[1].replace(/^\//, '')))
    }
  }
  return sheets
}

test('全部窗口加载的样式表只使用 v4 字号档位，登录页和照片查看器沿用明确豁免', () => {
  const sheets = loadedStyles()
  const names = [...sheets].map(file => relative(APP, file).replaceAll('\\', '/'))
  expect(names).toEqual(expect.arrayContaining([
    'src/styles/app.css', 'src/styles/views.css', 'src/styles/controls.css',
    'src/styles/tokens.css', 'src/styles/v3.css',
    'src/capture/capture.css', 'src/reminder/reminder.css',
  ]))
  const violations: string[] = []
  for (const file of sheets) {
    const name = relative(APP, file).replaceAll('\\', '/')
    postcss.parse(readFileSync(file, 'utf8')).walkDecls(decl => {
      if (!['font', 'font-size'].includes(decl.prop) && !decl.prop.startsWith('--fs-')) return
      const selector = decl.parent?.type === 'rule' ? decl.parent.selector : ''
      if (selector.split(',').every(s => EXEMPT.get(name)?.has(s.trim()))) return
      // font 简写只提取字号，跳过斜线后以 px 写的行高。
      const size = decl.value.match(/(?:^|\s)(\d+(?:\.\d+)?)px\b/)?.[1]
      if (!size) return // inherit / 合法令牌 / 浏览器系统字体
      const allowed = ALLOWED.has(Number(size))
        || (name === 'src/reminder/reminder.css' && [22, 30].includes(Number(size)))
      if (!allowed) violations.push(`${name}:${decl.source?.start?.line} ${selector} ${decl.prop}: ${decl.value}`)
    })
  }
  expect(violations).toEqual([])
})
