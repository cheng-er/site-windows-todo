// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'
import { expect, it } from 'vitest'

const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url))

it('所有 transparent 窗口的 backgroundColor 必须显式全透明（包括窗口选项工厂）', () => {
  const windows: { location: string; backgroundColor: string | undefined }[] = []
  const scan = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) { scan(path); continue }
      if (!entry.name.endsWith('.ts')) continue
      const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
      const visit = (node: ts.Node): void => {
        if (ts.isObjectLiteralExpression(node)) {
          const property = (name: string): ts.PropertyAssignment | undefined => node.properties.find(
            (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p)
              && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name,
          )
          if (property('transparent')?.initializer.kind === ts.SyntaxKind.TrueKeyword) {
            const bg = property('backgroundColor')?.initializer
            const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
            // 透明底是固定窗口契约，不能由主题或运行时兜底色覆盖；展开项也可能覆盖它。
            expect(node.properties.some(ts.isSpreadAssignment), `${path}:${line} 的透明窗口选项不可被展开项覆盖`).toBe(false)
            windows.push({
              location: `${relative(sourceRoot, path)}:${line}`,
              backgroundColor: bg && ts.isStringLiteral(bg) ? bg.text : bg?.getText(source),
            })
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
  }
  scan(sourceRoot)
  expect(windows.length).toBeGreaterThan(0)
  for (const win of windows) expect(win.backgroundColor, win.location).toBe('#00000000')
})
