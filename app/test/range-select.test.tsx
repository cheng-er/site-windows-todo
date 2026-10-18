/* 普通模式 Ctrl+Shift 点击：范围追加（B4 / R5）
 *
 * 多选模式里 Shift 优先（Ctrl+Shift = 并进现有勾选的区间）；
 * 普通模式以前先判 Ctrl，Ctrl+Shift 被当成“Ctrl 点一下”，只勾两头、漏掉中间。
 * 两种模式要同一套组合键优先级。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import App from '../src/App'
import { today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'

beforeEach(() => {
  Element.prototype.scrollIntoView = function () {}
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  window.api = {
    request: async (method: string, params: unknown) => {
      if (method === 'app.startupStatus') return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs: { page: 'all', view: 'SITE_ISSUE' }, warning: null } }
      if (method === 'app.setUiState') return { ok: true as const, value: {} }
      try { return { ok: true as const, value: await transport.send(method, params) } }
      catch (e) { return { ok: false as const, code: 'ERR', message: String((e as Error).message ?? e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
  }
})
afterEach(() => { delete window.api })

const rows = () => [...document.querySelectorAll<HTMLElement>('.listpane-rows .row[data-item-id]')]
const checkedIds = () => rows().filter(r => r.classList.contains('checked')).map(r => r.dataset.itemId)
const ready = async () => { render(<App />); await screen.findByText('外架安全网破损未及时更换'); await waitFor(() => expect(rows().length).toBeGreaterThanOrEqual(3)) }

describe('普通模式的组合键', () => {
  test('点第一行建锚点，Ctrl+Shift 点第三行：一到三行全选中', async () => {
    await ready()
    const r = rows()
    fireEvent.click(r[0])
    fireEvent.click(r[2], { ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(checkedIds()).toEqual([r[0], r[1], r[2]].map(x => x.dataset.itemId)))
    expect(screen.getByText(/已选\s*3\s*条/)).toBeTruthy()
  })

  test('Ctrl+Shift 拉到最后一条可见行：只含可见行，不含折叠的已闭环', async () => {
    await ready()
    const r = rows()
    fireEvent.click(r[0])
    fireEvent.click(r[r.length - 1], { ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(checkedIds()).toHaveLength(r.length))
    expect(document.querySelectorAll('.row.done.checked')).toHaveLength(0)
  })

  test('没有锚点时第一次 Shift：只选当前行（原有行为保持）', async () => {
    await ready()
    const r = rows()
    fireEvent.click(r[2], { shiftKey: true })
    await waitFor(() => expect(checkedIds()).toEqual([r[2].dataset.itemId]))
  })

  test('只按 Ctrl：进多选，勾上详情里选中的那条和点的这条（原有行为保持）', async () => {
    await ready()
    const r = rows()
    fireEvent.click(r[0])
    fireEvent.click(r[2], { ctrlKey: true })
    await waitFor(() => expect(checkedIds()).toEqual([r[0], r[2]].map(x => x.dataset.itemId)))
  })
})
