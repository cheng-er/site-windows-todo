// @vitest-environment node
import { testTempDir as mkdtempSync } from './temp-dir.ts'
import { rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { UiStateStore, parsePrefsPatch, sanitizeState } from '../src/ui-state'

test('我的一天视图偏好经过白名单，拒绝非法值；旧 quad 页面只读不写', () => {
  for (const mydayView of ['list', 'quad']) expect(parsePrefsPatch({ page: 'myday', mydayView })).toEqual({ page: 'myday', mydayView })
  for (const mydayView of ['other', '', null, 1]) expect(() => parsePrefsPatch({ mydayView })).toThrow()
  expect(() => parsePrefsPatch({ page: 'quad' })).toThrow()
  /* 1.4.4：旧文件里的 theme 静默丢掉 */
  expect(sanitizeState({ version: 1, prefs: { page: 'quad', mydayView: 'other', theme: 'dark' } }).prefs)
    .toEqual({ page: 'quad' })
})

test('我的一天视图真实写入隔离 ui-state.json，重新构造 Store 后恢复', () => {
  const root = mkdtempSync(join(tmpdir(), 'v4-myday-prefs-'))
  try {
    const store = new UiStateStore(root)
    store.savePrefs({ page: 'myday', mydayView: 'quad' })
    expect(new UiStateStore(root).view().prefs).toMatchObject({ page: 'myday', mydayView: 'quad' })
    const persisted = JSON.parse(readFileSync(join(root, 'ui-state.json'), 'utf8'))
    expect(persisted.prefs).toMatchObject({ page: 'myday', mydayView: 'quad' })
    writeFileSync(join(root, 'ui-state.json'), JSON.stringify({ version: 1, prefs: { page: 'quad', view: 'WORK_TASK' } }))
    expect(new UiStateStore(root).view().prefs).toEqual({ page: 'quad', view: 'WORK_TASK' })
  } finally { rmSync(root, { recursive: true }) }
})
