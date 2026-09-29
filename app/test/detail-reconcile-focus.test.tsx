/* 对账关详情后的替代焦点——非通知路径（P1 批次 1 · 焦点遗留）
 *
 * 上一轮 C1 只修了通知这一条路径：通知目标不存在时对账关掉详情，
 * 下一帧焦点若掉到 body 就落回列表。复检确认了同类问题的另一条路径：
 * **数据变化**（不经通知）让选中项离开当前结果集，对账照样关详情；
 * 焦点原本在详情里的话，会随详情一起卸掉，落到 body，用户得重新找入口。
 *
 * 整页挂 App + 内存后端。数据变化直接打到 transport（模拟手机同步或另一处写入），
 * **不调通知回调**——onFocusItem 在这里是空桩。
 *
 * 约定（`focusRowOrList`）：原行还在就回原行，不在就落列表容器 `.listpane-rows`；
 * 日历页落 `.calview`。焦点在详情之外仍可用的控件上时不接手。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import App from '../src/App'
import { today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'

const NOTICE_MISSING = '这条事项已不在列表中（可能已删除）'

let transport: ReturnType<typeof createMockTransport>
/** 让 items.patch 失败——排除「草稿其实已经存上了」的解释 */
let rejectPatch = false
let patchCalls = 0

beforeEach(() => {
  /* jsdom 不实现 scrollIntoView */
  Element.prototype.scrollIntoView = function () {}
  rejectPatch = false
  patchCalls = 0
  transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  window.api = {
    request: async (method: string, params: unknown) => {
      if (method === 'app.startupStatus') return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs: {}, warning: null } }
      if (method === 'app.setUiState') return { ok: true as const, value: {} }
      if (method === 'items.patch') {
        patchCalls++
        if (rejectPatch) return { ok: false as const, code: 'INTERNAL', message: 'P1_TEST_PATCH_DENIED' }
      }
      try { return { ok: true as const, value: await transport.send(method, params) } }
      catch (e) { return { ok: false as const, code: 'ERR', message: String((e as Error).message ?? e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
  }
})
afterEach(() => { delete window.api })

const ready = async () => {
  render(<App />)
  await screen.findByText('补测 B 区 3 层混凝土回弹')
}

/** 状态筛选只留「未处理」，然后 Esc 收起筛选弹层 */
const filterOpenOnly = () => {
  fireEvent.click(screen.getByRole('button', { name: '筛选', exact: true }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '未处理', exact: true }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
}

/** 点列表第一行打开详情，返回它的 id */
const openFirstRow = async () => {
  const row = document.querySelector<HTMLElement>('.listpane-rows .row[data-item-id]')!
  const id = row.dataset.itemId!
  fireEvent.click(row)
  await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
  return id
}
const statusOf = async (id: string) =>
  (await transport.send('items.list', {}) as Item[]).find(i => i.id === id)!.status

const titleBox = () => screen.getByLabelText('标题') as HTMLTextAreaElement
const searchBox = () => screen.getByRole('textbox', { name: '搜索事项' }) as HTMLInputElement
const navItem = (name: string) => [...document.querySelectorAll<HTMLElement>('.nav-item')]
  .find(b => b.textContent?.includes(name))!

/** 不经通知回调，直接让后端把状态改成「跟进中」——它就出了「未处理」的结果集 */
const moveOutOfOpen = (id: string) => act(async () => {
  await transport.send('items.setStatus', { id, status: 'FOLLOW_UP' })
})

/** 等两帧：修复若在下一帧接手焦点，两帧后必须已经落定 */
const twoFrames = () => act(async () => {
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))
})

describe('非通知原因让选中项离开结果集：对账关详情后的焦点', () => {
  test('(a) 焦点在详情标题框：详情关掉后焦点落回列表容器，不掉到 body', async () => {
    await ready()
    filterOpenOnly()
    const id = await openFirstRow()
    expect(await statusOf(id)).toBe('OPEN')
    act(() => titleBox().focus())
    expect(document.activeElement).toBe(titleBox())

    await moveOutOfOpen(id)
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    await twoFrames()

    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement?.closest('.listpane-rows')).toBeTruthy()
    /* 原行已不在结果里——按约定落列表容器本身 */
    expect(document.querySelector(`.row[data-item-id="${id}"]`)).toBeNull()
    expect(document.activeElement).toBe(document.querySelector('.listpane-rows'))
    /* 那句提示只属于通知路径 */
    expect(screen.queryByText(NOTICE_MISSING)).toBeNull()
  })

  /* 真实浏览器里，条目只是改了状态时，对账那一刻详情还挂着、焦点还在标题框里；
   * setSelectedId(null) 引起的卸载要等 React 后面的任务才提交。下一帧若先到，
   * 「下一帧看焦点丢没丢」就会扑空，随后详情卸载，焦点照样掉到 body。
   * jsdom 的 rAF 是 16ms 定时器，总比 React 的后续渲染晚，默认测不出这个先后。
   * 这里把 rAF 换成「当前任务一结束就跑」来模拟帧先到，
   * 数据变化也不包 act，让 React 按真实调度走。 */
  test('(a2) 帧先于详情卸载到来：焦点照样落回列表容器', async () => {
    await ready()
    filterOpenOnly()
    const id = await openFirstRow()
    expect(await statusOf(id)).toBe('OPEN')
    act(() => titleBox().focus())
    expect(document.activeElement).toBe(titleBox())

    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const actEnv = env.IS_REACT_ACT_ENVIRONMENT
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      queueMicrotask(() => cb(performance.now()))
      return 0
    })
    env.IS_REACT_ACT_ENVIRONMENT = false
    try {
      await transport.send('items.setStatus', { id, status: 'FOLLOW_UP' })
      await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
      await waitFor(() => expect(document.activeElement).toBe(document.querySelector('.listpane-rows')))
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = actEnv
      raf.mockRestore()
    }
  })

  test.each([
    ['侧栏搜索框', searchBox],
    ['筛选按钮', () => screen.getByRole('button', { name: '筛选', exact: true })],
  ] as const)('(b) 焦点在详情之外的%s：不接手，焦点留在原处', async (_name, target) => {
    await ready()
    filterOpenOnly()
    const id = await openFirstRow()
    expect(await statusOf(id)).toBe('OPEN')
    const el = target()
    act(() => el.focus())
    expect(document.activeElement).toBe(el)

    await moveOutOfOpen(id)
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    await twoFrames()

    expect(document.activeElement).toBe(el)
  })

  test('(c) 标题有未保存的改动时被移出结果集：焦点落回列表，草稿不丢', async () => {
    await ready()
    filterOpenOnly()
    const id = await openFirstRow()
    expect(await statusOf(id)).toBe('OPEN')
    const original = (await transport.send('items.list', {}) as Item[]).find(i => i.id === id)!.text

    rejectPatch = true
    act(() => titleBox().focus())
    fireEvent.change(titleBox(), { target: { value: 'P1_UNSAVED_TITLE' } })
    expect(patchCalls).toBe(0)   // 还没失焦，一笔都没交

    await moveOutOfOpen(id)
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    await twoFrames()
    expect(document.activeElement).toBe(document.querySelector('.listpane-rows'))

    /* 详情卸载时照常交稿（草稿机制没被绕开），这一笔被后端拒掉 */
    await screen.findByText(/P1_TEST_PATCH_DENIED/)
    expect(patchCalls).toBe(1)
    expect((await transport.send('items.list', {}) as Item[]).find(i => i.id === id)!.text).toBe(original)

    /* 清掉筛选、重开原事项：标题框里仍是没存上的那段字，并标着未保存 */
    fireEvent.click(screen.getByRole('button', { name: '清除', exact: true }))
    await waitFor(() => expect(document.querySelector(`.row[data-item-id="${id}"]`)).toBeTruthy())
    fireEvent.click(document.querySelector<HTMLElement>(`.row[data-item-id="${id}"]`)!)
    await waitFor(() => expect(titleBox().value).toBe('P1_UNSAVED_TITLE'))
    expect(screen.getByText('有未保存的修改')).toBeTruthy()
    expect((await transport.send('items.list', {}) as Item[]).find(i => i.id === id)!.text).toBe(original)
  })

  test('日历页：打开的事项被删掉，焦点落回日历，不掉到 body', async () => {
    await ready()
    act(() => navItem('日历').click())
    const text = '补测 B 区 3 层混凝土回弹'
    const chip = await waitFor(() => {
      const c = [...document.querySelectorAll<HTMLElement>('.cal-chip')].find(b => b.title.includes(text))
      if (!c) throw new Error('日历上找不到目标事项')
      return c
    })
    fireEvent.click(chip)
    await waitFor(() => expect(titleBox().value).toBe(text))
    const id = (await transport.send('items.list', {}) as Item[]).find(i => i.text === text)!.id
    act(() => titleBox().focus())

    await act(async () => { await transport.send('items.delete', { id }) })
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    await twoFrames()

    expect(document.activeElement).toBe(document.querySelector('.calview'))
    expect(screen.queryByText(NOTICE_MISSING)).toBeNull()
  })

  /* 范围之外：切到统计/设置页导致的关闭，焦点归新页面管。
   * 统计页上 focusRowOrList 唯一能落的是侧栏搜索框——这里确认 App 没把焦点搬过去。 */
  test('切到统计页关掉详情：不在这条路径上抢焦点', async () => {
    await ready()
    await openFirstRow()
    act(() => titleBox().focus())

    act(() => navItem('统计').click())
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    await twoFrames()

    expect(document.activeElement).not.toBe(searchBox())
  })
})
