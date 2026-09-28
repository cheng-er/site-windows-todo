/* 草稿与提交代次（B1 / R1）
 *
 * 失焦提交是异步的，同一个字段可以有多笔提交同时在路上。
 * 存档只能由「对应那一笔」的成功来清：
 *   · 旧的成功不能删掉之后形成的新草稿；
 *   · 乐观显示值和草稿相等，不等于权威保存成功——在路上的那笔还可能失败。
 *
 * 前半是组件级：onPatch 由测试逐笔放行，到达顺序完全可控。
 * 后半挂整页：真实 useActions / queries.patch 的乐观更新与回滚，只把 IPC 卡住。
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import App from '../src/App'
import { DetailPane, type DraftStore } from '../src/components/DetailPane'
import { today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'
import type { ItemPatch } from '@core/domain/item.ts'

const base: Item = {
  id: 'g1', type: 'WORK_TASK', status: 'OPEN', text: '原标题', note: '原备注',
  businessDate: '2026-09-20', createdBy: 'pc',
  createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [], steps: [],
}
const mk = (over: Partial<Item> = {}): Item => ({ ...base, ...over })

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

const handlers = () => ({
  onPatch: vi.fn<(p: ItemPatch, l: string) => Promise<boolean>>().mockResolvedValue(true),
  onToggle: vi.fn(), onStatus: vi.fn(),
  onToggleMyDay: vi.fn(), onDelete: vi.fn(), onOpenPhoto: vi.fn(), onClose: vi.fn(),
  drafts: new Map<string, string>() as DraftStore,
})

const FIELDS = [
  { name: '标题', label: '标题', key: 'text', ext: (v: string) => ({ text: v }) },
  { name: '备注', label: '添加备注', key: 'note', ext: (v: string) => ({ note: v }) },
] as const
const box = (f: (typeof FIELDS)[number]) =>
  (f.key === 'text' ? screen.getByLabelText('标题') : screen.getByPlaceholderText('添加备注')) as HTMLTextAreaElement
const edit = (el: HTMLTextAreaElement, v: string) => {
  act(() => el.focus())
  fireEvent.change(el, { target: { value: v } })
  act(() => el.blur())
}

describe.each(FIELDS)('组件级：$name', f => {
  test('先提交的成功、后提交的失败：留下后提交的草稿', async () => {
    const first = deferred<boolean>(), second = deferred<boolean>(), h = handlers()
    h.onPatch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { rerender } = render(<DetailPane item={mk()} {...h} />)
    edit(box(f), '第一版')
    rerender(<DetailPane item={mk(f.ext('第一版'))} {...h} />)      // 乐观更新回流
    edit(box(f), '第二版 必须留下')
    expect(h.onPatch).toHaveBeenCalledTimes(2)

    await act(async () => first.resolve(true))
    expect(h.drafts.get(`g1:${f.key}`)).toBe('第二版 必须留下')
    await act(async () => second.resolve(false))
    rerender(<DetailPane item={mk(f.ext('第一版'))} {...h} />)       // 第二笔回滚到第一版
    expect(box(f).value).toBe('第二版 必须留下')
    expect(h.drafts.get(`g1:${f.key}`)).toBe('第二版 必须留下')
  })

  test('反过来：后提交的先成功、先提交的后失败——以后提交的为准，清档', async () => {
    const first = deferred<boolean>(), second = deferred<boolean>(), h = handlers()
    h.onPatch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { rerender } = render(<DetailPane item={mk()} {...h} />)
    edit(box(f), '第一版')
    rerender(<DetailPane item={mk(f.ext('第一版'))} {...h} />)
    edit(box(f), '第二版')
    await act(async () => second.resolve(true))
    await act(async () => first.resolve(false))
    rerender(<DetailPane item={mk(f.ext('第二版'))} {...h} />)
    expect(h.drafts.has(`g1:${f.key}`)).toBe(false)
    expect(box(f).value).toBe('第二版')
  })

  test('在路上时点进点出不改字：不算保存成功，第一笔失败后草稿还在', async () => {
    const first = deferred<boolean>(), h = handlers()
    h.onPatch.mockReturnValueOnce(first.promise)
    const { rerender } = render(<DetailPane item={mk()} {...h} />)
    edit(box(f), '在路上的草稿')
    rerender(<DetailPane item={mk(f.ext('在路上的草稿'))} {...h} />)  // 乐观值 == 草稿
    act(() => box(f).focus())
    act(() => box(f).blur())
    expect(h.onPatch).toHaveBeenCalledTimes(1)
    expect(h.drafts.get(`g1:${f.key}`)).toBe('在路上的草稿')
    await act(async () => first.resolve(false))
    rerender(<DetailPane item={mk()} {...h} />)                         // 回滚
    expect(box(f).value).toBe('在路上的草稿')
  })

  test('卸载时交出的旧提交成功，不清掉重开后新形成的草稿', async () => {
    const first = deferred<boolean>(), second = deferred<boolean>(), h = handlers()
    h.onPatch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { rerender } = render(<DetailPane item={mk()} {...h} />)
    act(() => box(f).focus())
    fireEvent.change(box(f), { target: { value: '卸载时的第一版' } })
    rerender(<DetailPane item={mk({ id: 'other', text: '别的', note: '' })} {...h} />)
    rerender(<DetailPane item={mk()} {...h} />)
    edit(box(f), '重开后的第二版')
    await act(async () => first.resolve(true))
    await act(async () => second.resolve(false))
    expect(h.drafts.get(`g1:${f.key}`)).toBe('重开后的第二版')
  })

  test('唯一一笔成功：清档（原有行为保持）', async () => {
    const h = handlers()
    render(<DetailPane item={mk()} {...h} />)
    edit(box(f), '一次就成')
    await act(async () => {})
    expect(h.drafts.has(`g1:${f.key}`)).toBe(false)
  })

  test('在路上时按 Esc 放弃后续编辑，那一笔随后失败：它的内容还留着', async () => {
    const first = deferred<boolean>(), h = handlers()
    h.onPatch.mockReturnValueOnce(first.promise)
    const { rerender } = render(<DetailPane item={mk()} {...h} />)
    edit(box(f), '已提交的一版')
    rerender(<DetailPane item={mk(f.ext('已提交的一版'))} {...h} />)
    act(() => box(f).focus())
    fireEvent.change(box(f), { target: { value: '想放弃的改动' } })
    fireEvent.keyDown(box(f), { key: 'Escape' })
    expect(box(f).value).toBe('已提交的一版')
    await act(async () => first.resolve(false))
    rerender(<DetailPane item={mk()} {...h} />)
    expect(box(f).value).toBe('已提交的一版')
  })
})

/* ---------------- 整页：真实 actions 与乐观回滚 ---------------- */

let transport: ReturnType<typeof createMockTransport>
type Gate = { ok: () => Promise<void>; fail: (msg: string) => void }
let gates: Gate[] = []
let holdPatch = false

beforeEach(() => {
  Element.prototype.scrollIntoView = function () {}
  transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  gates = []; holdPatch = false
  const pass = async (method: string, params: unknown) => {
    try { return { ok: true as const, value: await transport.send(method, params) } }
    catch (e) { return { ok: false as const, code: 'ERR', message: String((e as Error).message ?? e) } }
  }
  window.api = {
    request: async (method: string, params: unknown) => {
      if (method === 'app.startupStatus') return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs: {}, warning: null } }
      if (method === 'app.setUiState') return { ok: true as const, value: {} }
      if (method === 'items.patch' && holdPatch) {
        return new Promise(resolve => gates.push({
          ok: async () => resolve(await pass(method, params)),
          fail: (message: string) => resolve({ ok: false as const, code: 'INTERNAL', message }),
        }))
      }
      return pass(method, params)
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
  }
})
afterEach(() => { delete window.api })

const openFirst = async () => {
  render(<App />)
  await screen.findByText('补测 B 区 3 层混凝土回弹')
  const row = document.querySelector<HTMLElement>('.row[data-item-id]')!
  fireEvent.click(row)
  return row.dataset.itemId!
}

describe('整页', () => {
  test('标题：先一笔成功、后一笔失败——框里是后一笔', async () => {
    await openFirst()
    holdPatch = true
    edit(screen.getByLabelText('标题') as HTMLTextAreaElement, '先提交的标题')
    await waitFor(() => expect(gates).toHaveLength(1))
    edit(screen.getByLabelText('标题') as HTMLTextAreaElement, '后提交的标题 必须留下')
    await waitFor(() => expect(gates).toHaveLength(2))
    await act(async () => gates[0].ok())
    await act(async () => gates[1].fail('SECOND_WRITE_FAILED'))
    await screen.findByText('SECOND_WRITE_FAILED')
    await waitFor(() => expect((screen.getByLabelText('标题') as HTMLTextAreaElement).value).toBe('后提交的标题 必须留下'))
  })

  test('备注：在路上时点进点出，第一笔失败后草稿还在', async () => {
    await openFirst()
    holdPatch = true
    const note = () => screen.getByPlaceholderText('添加备注') as HTMLTextAreaElement
    edit(note(), '在路上的备注 必须留下')
    await waitFor(() => expect(gates).toHaveLength(1))
    act(() => note().focus())
    act(() => note().blur())
    expect(gates).toHaveLength(1)
    await act(async () => gates[0].fail('NOTE_WRITE_FAILED'))
    await screen.findByText('NOTE_WRITE_FAILED')
    await waitFor(() => expect(note().value).toBe('在路上的备注 必须留下'))
  })

  test('标题：在路上时点进点出，第一笔失败后草稿还在', async () => {
    await openFirst()
    holdPatch = true
    const title = () => screen.getByLabelText('标题') as HTMLTextAreaElement
    edit(title(), '在路上的标题 必须留下')
    await waitFor(() => expect(gates).toHaveLength(1))
    act(() => title().focus())
    act(() => title().blur())
    expect(gates).toHaveLength(1)
    await act(async () => gates[0].fail('PENDING_BLUR_FAILURE'))
    await screen.findByText('PENDING_BLUR_FAILURE')
    await waitFor(() => expect(title().value).toBe('在路上的标题 必须留下'))
  })

  test('关掉详情时交出的一笔失败，重开还能看到', async () => {
    const id = await openFirst()
    holdPatch = true
    const title = screen.getByLabelText('标题') as HTMLTextAreaElement
    act(() => title.focus())
    fireEvent.change(title, { target: { value: '关详情前的草稿 必须留下' } })
    fireEvent.click(screen.getByRole('button', { name: '关闭详情' }))
    await waitFor(() => expect(gates).toHaveLength(1))
    await act(async () => gates[0].fail('UNMOUNT_FAILURE'))
    await screen.findByText('UNMOUNT_FAILURE')
    fireEvent.click(document.querySelector(`.row[data-item-id="${id}"]`)!)
    expect((screen.getByLabelText('标题') as HTMLTextAreaElement).value).toBe('关详情前的草稿 必须留下')
  })
})
