/* 运行期间窗口几何写盘失败 → 当前界面看得到（B6 / R8）
 *
 * main 侧的“只报一次、写成功后复位”在 main/test/window-geometry.test.ts；
 * 这里只验界面这头：收到 main 推来的提示就弹出来，不是等下次启动。
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test } from 'vitest'
import App from '../src/App'
import { today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'

let warn: ((m: string) => void) | null = null

beforeEach(() => {
  Element.prototype.scrollIntoView = function () {}
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  window.api = {
    request: async (method: string, params: unknown) => {
      if (method === 'app.startupStatus') return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs: {}, warning: null } }
      if (method === 'app.setUiState') return { ok: true as const, value: {} }
      try { return { ok: true as const, value: await transport.send(method, params) } }
      catch (e) { return { ok: false as const, code: 'ERR', message: String((e as Error).message ?? e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
    onUiWarning: cb => { warn = cb; return () => { warn = null } },
  }
})
afterEach(() => { delete window.api; warn = null })

test('main 推来“没能保存到磁盘”：当场弹提示', async () => {
  render(<App />)
  await screen.findByText('补测 B 区 3 层混凝土回弹')
  // 列表出现不代表订阅 effect 已跑（同 startup-migration S1），等订阅真的注册。
  await waitFor(() => expect(warn).toBeTypeOf('function'))
  act(() => warn!('界面偏好没能保存到磁盘'))
  expect(await screen.findByText('界面偏好没能保存到磁盘')).toBeTruthy()
})
