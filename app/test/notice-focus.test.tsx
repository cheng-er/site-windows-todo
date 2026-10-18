/* 通知定位与全局快捷添加（M4）——整页挂载
 *
 * 为什么挂整页而不是只测组件：通知定位的要求恰恰是跨层的——
 * 「停在设置页/搜索中/多选中，点了通知也要进到目标所在的列表并选中它」。
 * 只有把 App 真挂起来、用真桥形状的 window.api 喂数据，这个链路才算验过。
 *
 * window.api.request 的实现是把内存 mock transport 包成信封：
 * 业务方法走 mock；`app.*` 桌面方法（启动自检、ui-state）在这里拦下。
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import App from '../src/App'
import { today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'

let noticeCb: ((id: string) => void) | null = null
let quickAddCb: (() => void) | null = null
let transport: ReturnType<typeof createMockTransport>

/** 把 window.api 绑到指定 transport——单个用例要慢网/失败网时用 */
const bindApi = (t: ReturnType<typeof createMockTransport>) => {
  transport = t
  window.api = {
    request: async (method: string, params: unknown) => {
      if (method === 'app.startupStatus') {
        return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      }
      if (method === 'app.getUiState') {
        return { ok: true as const, value: { prefs: { page: 'all', view: 'all' }, warning: null } }
      }
      if (method === 'app.setUiState') return { ok: true as const, value: {} }
      try {
        return { ok: true as const, value: await transport.send(method, params) }
      } catch (e) {
        return { ok: false as const, code: (e as { code?: string }).code ?? 'ERR', message: String((e as Error).message ?? e) }
      }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: cb => { noticeCb = cb; return () => { noticeCb = null } },
    onQuickAdd: cb => { quickAddCb = cb; return () => { quickAddCb = null } },
  }
}

beforeEach(() => {
  /* jsdom 不实现 scrollIntoView；通知定位的滚动调用需要空实现 */
  Element.prototype.scrollIntoView = function () {}
  bindApi(createMockTransport({ scenario: 'normal', net: 'instant', today }))
})

afterEach(() => {
  delete window.api
  noticeCb = null
  quickAddCb = null
})

const firstRowId = async (text: string): Promise<string> => {
  await screen.findByText(text)
  const row = [...document.querySelectorAll<HTMLElement>('.row[data-item-id]')]
    .find(r => r.textContent?.includes(text))
  expect(row, `找不到行「${text}」`).toBeTruthy()
  return row!.dataset.itemId!
}

const noticeReady = () => waitFor(() => { if (!noticeCb) throw new Error('onFocusItem 未订阅') })

describe('通知定位', () => {
  test('停在设置页时来点通知：回列表、切全部、选中并闪烁目标行', async () => {
    render(<App />)
    await firstRowId('补测 B 区 3 层混凝土回弹')
    await noticeReady()

    /* 取一条默认待办视图里看不到的 OPEN 问题——视图不切换就永远定位不到它 */
    const items = await transport.send('items.list', {}) as Item[]
    const target = items.find(i => i.type === 'SITE_ISSUE' && i.status === 'OPEN')!

    act(() => {
      const btn = screen.getByRole('button', { name: '设置' })
      btn.click()
    })
    await waitFor(() => expect(document.querySelector('.set-scroll')).toBeTruthy())

    act(() => { noticeCb!(target.id) })

    await waitFor(() => {
      const row = document.querySelector(`.row[data-item-id="${target.id}"]`)
      expect(row, '目标行没有出现在结果里').toBeTruthy()
      expect(row).toHaveClass('notice-flash')
    })
    /* 详情也打开了——定位的意义是让人立刻看见这条 */
    await waitFor(() => {
      const pane = document.querySelector('.detailpane')
      expect(pane?.textContent).toContain(target.text)
    })
  })

  test('目标已不存在：不静默，给「已不在列表」提示', async () => {
    render(<App />)
    await firstRowId('补测 B 区 3 层混凝土回弹')
    await noticeReady()

    act(() => { noticeCb!('ghost-id-not-in-list') })

    await waitFor(() => expect(screen.getByText(/已不在列表中/)).toBeTruthy())
  })
})

describe('R3：搜索中的通知定位', () => {
  test('搜索词把目标挤出结果集时，通知定位先清搜索再选中（deferredQuery 追平才对账）', async () => {
    render(<App />)
    const targetText = '补测 B 区 3 层混凝土回弹'
    const id = await firstRowId(targetText)
    await noticeReady()

    /* 输入一个跟目标无关的搜索词——目标被挤出结果集 */
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true })
    const search = await screen.findByRole('textbox', { name: '搜索事项' }) as HTMLInputElement
    act(() => {
      search.focus()
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(search, 'zzz-none')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await waitFor(() =>
      expect(document.querySelector(`.row[data-item-id="${id}"]`)).toBeNull())

    /* 通知到达：清搜索 → deferredQuery 追平 → 选中才对账。
     * 若对账抢跑（用旧 deferredQuery 判可见性），刚选中的目标会被立刻关掉。 */
    act(() => { noticeCb!(id) })

    await waitFor(() => {
      const row = document.querySelector(`.row[data-item-id="${id}"]`)
      expect(row, '清掉搜索后目标行没回来').toBeTruthy()
      expect(row).toHaveClass('notice-flash')
    })
    await waitFor(() =>
      expect(document.querySelector('.detailpane')?.textContent).toContain(targetText))
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true })
    expect((await screen.findByRole('textbox', { name: '搜索事项' }) as HTMLInputElement).value).toBe('')
  })
})

describe('R4：多选与详情互斥', () => {
  test('进入多选收起详情；退出多选不自动重开', async () => {
    render(<App />)
    const id = await firstRowId('补测 B 区 3 层混凝土回弹')
    const row = document.querySelector<HTMLElement>(`.row[data-item-id="${id}"]`)!
    act(() => { row.click() })
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())

    /* 进入多选：详情必须收掉，右侧不该指着一条「批量里的一员」 */
    const multiBtn = [...document.querySelectorAll<HTMLElement>('.tool')]
      .find(b => b.textContent === '多选')!
    act(() => { multiBtn.click() })
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())

    /* 退出多选：不许把刚才那条又自动打开 */
    const exitBtn = [...document.querySelectorAll<HTMLElement>('.tool')]
      .find(b => b.textContent === '退出多选')!
    act(() => { exitBtn.click() })
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
  })
})

describe('R5/R6：快捷键让位与菜单范围', () => {
  test('菜单开着时 Ctrl+F 不抢焦点；Esc 关菜单后恢复', async () => {
    render(<App />)
    const id = await firstRowId('补测 B 区 3 层混凝土回弹')
    const row = document.querySelector<HTMLElement>(`.row[data-item-id="${id}"]`)!
    act(() => { fireEvent.contextMenu(row) })
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())

    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true })
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('textbox', { name: '搜索事项' })).toBeNull()
    expect(screen.getByRole('menu')).toBeTruthy()

    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true })
    const search = await screen.findByRole('textbox', { name: '搜索事项' })
    await waitFor(() => expect(document.activeElement).toBe(search))
  })

  test('记录的右键菜单没有「标记完成」；待办有「查看详情」并可打开', async () => {
    render(<App />)
    await firstRowId('补测 B 区 3 层混凝土回弹')
    await noticeReady()
    const items = await transport.send('items.list', {}) as Item[]

    /* 用通知定位把一条记录摆到结果集里 */
    const note = items.find(i => i.type === 'WORK_NOTE')!
    act(() => { noticeCb!(note.id) })
    await waitFor(() =>
      expect(document.querySelector(`.row[data-item-id="${note.id}"]`)).toBeTruthy())

    const noteRow = document.querySelector<HTMLElement>(`.row[data-item-id="${note.id}"]`)!
    act(() => { fireEvent.contextMenu(noteRow) })
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    expect(screen.queryByRole('menuitem', { name: '标记完成' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '撤销闭环' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: '查看详情' })).toBeTruthy()
    act(() => { fireEvent.keyDown(document.body, { key: 'Escape' }) })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    const task = items.find(i => i.type === 'WORK_TASK' && i.status === 'OPEN')!
    act(() => { noticeCb!(task.id) })
    await waitFor(() =>
      expect(document.querySelector(`.row[data-item-id="${task.id}"]`)).toBeTruthy())
    const taskRow = document.querySelector<HTMLElement>(`.row[data-item-id="${task.id}"]`)!
    act(() => { fireEvent.contextMenu(taskRow) })
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    expect(screen.getByRole('menuitem', { name: '标记完成' })).toBeTruthy()
    act(() => {
      fireEvent.click(screen.getByRole('menuitem', { name: '查看详情' }))
    })
    await waitFor(() =>
      expect(document.querySelector('.detailpane')?.textContent).toContain(task.text))
  })

  test('多选中右键已勾选行：菜单仍只作用这一条，不出现批量动作', async () => {
    render(<App />)
    const idA = await firstRowId('补测 B 区 3 层混凝土回弹')
    const rowA = document.querySelector<HTMLElement>(`.row[data-item-id="${idA}"]`)!
    const rowB = [...document.querySelectorAll<HTMLElement>('.row[data-item-id]')]
      .find(r => r.dataset.itemId !== idA)!

    act(() => { fireEvent.click(rowA, { ctrlKey: true }) })
    act(() => { fireEvent.click(rowB, { ctrlKey: true }) })
    await waitFor(() => expect(document.querySelector('.batchbar')).toBeTruthy())

    act(() => { fireEvent.contextMenu(rowA) })
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    /* 关键收窄：批量动作归批量工具栏，右键菜单永远对着「这一条」 */
    expect(screen.queryByRole('menuitem', { name: /删除 \d+ 条/ })).toBeNull()
    expect(screen.getByRole('menuitem', { name: '查看详情' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '标记完成' })).toBeTruthy()
  })

  test('条目写入在途时，菜单里的写动作禁用（R6 pending）', async () => {
    bindApi(createMockTransport({ scenario: 'normal', net: 'slow', today }))
    render(<App />)
    const id = await firstRowId('补测 B 区 3 层混凝土回弹')
    const row = document.querySelector<HTMLElement>(`.row[data-item-id="${id}"]`)!

    /* 打开详情 → 点状态段触发一笔在途写入（slow = 300ms） */
    act(() => { row.click() })
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
    /* 1.4.4 B4：状态改成点值弹出选择——先点开状态值，选项在详情里的弹层中 */
    act(() => { [...document.querySelectorAll<HTMLElement>('.detailpane button')].find(b => b.getAttribute('aria-label')?.startsWith('状态：'))!.click() })
    const followBtn = [...document.querySelectorAll<HTMLElement>('.detailpane button')]
      .find(b => b.textContent === '跟进中')!
    act(() => { followBtn.click() })

    /* 写入还在路上就右键——写动作必须是 disabled，不是「点了没反应」 */
    act(() => { fireEvent.contextMenu(row) })
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    expect(screen.getByRole('menuitem', { name: '标记完成' })).toBeDisabled()
    await waitFor(() =>
      expect(screen.queryByRole('menu')).toBeTruthy(), { timeout: 1000 })
  })
})

describe('Ctrl+Alt+N 快捷添加', () => {
  test('搜索中触发：清掉搜索、焦点进添加框', async () => {
    render(<App />)
    await firstRowId('补测 B 区 3 层混凝土回弹')
    await waitFor(() => { if (!quickAddCb) throw new Error('onQuickAdd 未订阅') })

    /* 搜索中不渲染添加框——快捷键必须先退出这个状态再聚焦 */
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true })
    const search = await screen.findByRole('textbox', { name: '搜索事项' }) as HTMLInputElement
    act(() => {
      search.focus()
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(search, '不存在的东西')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await waitFor(() => expect(document.querySelector('.composer input')).toBeNull())

    act(() => { quickAddCb!() })

    await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('.composer input')
      expect(input, '添加框没有随快捷键回到视图').toBeTruthy()
      expect(document.activeElement).toBe(input)
    })
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true })
    expect((await screen.findByRole('textbox', { name: '搜索事项' }) as HTMLInputElement).value).toBe('')
  })
})
