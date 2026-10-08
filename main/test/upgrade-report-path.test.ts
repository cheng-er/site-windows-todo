// @vitest-environment node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { selectUpgradeReport, openUpgradeReport } from '../src/upgrade-report'
import { afterEach, expect, test } from 'vitest'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) })

function select(userData: string, markedPath: string | null): unknown {
  return selectUpgradeReport(userData, markedPath ?? undefined)
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'p143b-report-'))
  dirs.push(dir)
  return dir
}

test('标记指向 userData 外文件 → 不选中', () => {
  const dir = fixture(), outside = mkdtempSync(join(tmpdir(), 'p143b-outside-'))
  dirs.push(outside)
  const ext = join(outside, 'db-upgrade-2099-01-01.log'); writeFileSync(ext, 'x')
  expect(select(dir, ext)).toBeUndefined()
})

test('标记指向 userData 外的上级目录穿越 → 不选中', () => {
  const dir = fixture()
  const escape = join(dir, '..', 'escape.log')
  writeFileSync(escape, 'x')
  try { expect(select(dir, escape)).toBeUndefined() }
  finally { rmSync(escape, { force: true }) }
})

test('标记指向目录 → 不选中', () => {
  const dir = fixture()
  const sub = join(dir, 'db-upgrade-x.log'); mkdirSync(sub)
  expect(select(dir, sub)).toBeUndefined()
})

test('标记指向非 .log 扩展名 → 不选中', () => {
  const dir = fixture()
  const f = join(dir, 'db-upgrade-blocked.json'); writeFileSync(f, '{}')
  expect(select(dir, f)).toBeUndefined()
})

test('标记指向 userData 内合法 .log → 选中', () => {
  const dir = fixture()
  const f = join(dir, 'db-upgrade-2026-01-01.log'); writeFileSync(f, 'x')
  expect(select(dir, f)).toBe(resolve(f))
})

test('无标记时目录扫描取最新 db-upgrade-*.log；.json 标记不回退', () => {
  const dir = fixture()
  writeFileSync(join(dir, 'db-upgrade-2026-01-01.log'), 'a')
  writeFileSync(join(dir, 'db-upgrade-2026-01-02.log'), 'b')
  writeFileSync(join(dir, 'db-upgrade-blocked.json'), '{}')
  expect(select(dir, null)).toBe(resolve(join(dir, 'db-upgrade-2026-01-02.log')))
})

test('只有 .json 标记、没有 .log → 没有报告', () => {
  const dir = fixture()
  writeFileSync(join(dir, 'db-upgrade-blocked.json'), '{}')
  expect(select(dir, null)).toBeUndefined()
})

test('标记失效时回退到目录扫描', () => {
  const dir = fixture()
  writeFileSync(join(dir, 'db-upgrade-2026-01-03.log'), 'a')
  expect(select(dir, join(dir, 'gone.log'))).toBe(resolve(join(dir, 'db-upgrade-2026-01-03.log')))
})

test('选中的路径永远在 userData 之内（与探针断言同形）', () => {
  const dir = fixture()
  writeFileSync(join(dir, 'db-upgrade-2026-01-01.log'), 'a')
  const selected = select(dir, null)
  expect(String(selected).startsWith(resolve(dir) + sep)).toBe(true)
})

test('userData 内联接指向外部目录，其 .log 不得选中', () => {
  const dir = fixture(), outside = fixture()
  const file = join(outside, 'external.log')
  writeFileSync(file, 'outside')
  symlinkSync(outside, join(dir, 'linked'), 'junction')
  expect(select(dir, join(dir, 'linked', 'external.log'))).toBeUndefined()
})

test('目录扫描中的 .log 联接目录不能冒充普通报告文件', () => {
  const dir = fixture(), outside = fixture()
  symlinkSync(outside, join(dir, 'db-upgrade-2099.log'), 'junction')
  expect(select(dir, null)).toBeUndefined()
})


test('选中报告后被替换成外部联接：打开前复验拒绝，open回调不触达', () => {
  const dir = fixture(), outside = fixture()
  const f = join(dir, 'db-upgrade-2099.log')
  writeFileSync(f, 'safe')
  const selected = selectUpgradeReport(dir, f)
  rmSync(f)
  symlinkSync(outside, f, 'junction')
  let opened = false
  expect(openUpgradeReport(dir, selected, () => { opened = true })).toEqual({ opened: false })
  expect(opened).toBe(false)
})

test('实际打开已核验内部普通log', () => {
  const dir = fixture(), f = join(dir, 'db-upgrade-2099.log')
  writeFileSync(f, 'safe')
  const paths: string[] = []
  openUpgradeReport(dir, selectUpgradeReport(dir, f), path => { paths.push(path); return { opened: true } })
  expect(paths).toEqual([resolve(f)])
})
