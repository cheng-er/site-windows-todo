// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
vi.mock('../../core/schema/001-init.sql', () => ({ default: readFileSync(new URL('../../core/schema/001-init.sql', import.meta.url), 'utf8') }))
import { runSelfCheck } from '../../core/src/selfcheck.ts'

test('every probe step including close is timed without changing check verdicts', () => {
  const root = mkdtempSync(join(tmpdir(), 'selfcheck-timing-'))
  try {
    const observer = vi.fn()
    const report = runSelfCheck(root, {}, observer)
    expect(report.ok).toBe(true)
    expect(report.timings).toHaveLength(report.checks.length + 1)
    expect(report.timings?.map(t => t.name)).toEqual([...report.checks.map(c => c.name), '探测库关闭'])
    expect(report.timings?.every(t => Number.isFinite(t.durationMs) && t.durationMs >= 0)).toBe(true)
    expect(observer).toHaveBeenCalledTimes(11)
    expect(runSelfCheck(root, {}).timings).toBeUndefined()
    expect(runSelfCheck(root, {}, () => { throw new Error('timing sink failed') }).ok).toBe(true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
