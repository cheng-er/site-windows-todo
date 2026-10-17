// @vitest-environment node
import { expect, test } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diagnosticStartup, needsVersionCheck, recordCheckedVersion } from '../src/startup-check-policy.ts'

test('同版本重启只写轻量摘要；完整报告完成后才记版本，升级/降级/坏标记重新检查', () => {
  const dir = mkdtempSync(join(tmpdir(), 'startup-version-'))
  try {
    expect(needsVersionCheck(dir, '1.5.1')).toBe(true)
    expect(needsVersionCheck(dir, '1.5.1')).toBe(true)
    recordCheckedVersion(dir, '1.5.1')
    expect(needsVersionCheck(dir, '1.5.1')).toBe(false)
    expect(needsVersionCheck(dir, '1.5.2')).toBe(true)
    expect(needsVersionCheck(dir, '1.4.9')).toBe(true)
    writeFileSync(join(dir, 'startup-check-version.json'), 'broken')
    expect(needsVersionCheck(dir, '1.5.1')).toBe(true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
test('SELFTEST / SHOT / TOUR 保留显式完整自检；普通启动不运行', () => {
  expect(diagnosticStartup({})).toBe(false)
  for (const name of ['SELFTEST', 'SHOT', 'TOUR', 'STARTUP_DIAGNOSTIC']) expect(diagnosticStartup({ [name]: '1' })).toBe(true)
})
