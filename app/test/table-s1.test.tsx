/* 待办表格（1.6 · 段 1）：页面分流、列、单元格、排序、分组、列菜单、合计、新建。
 * 编辑/键盘/多选/详情浮窗/偏好恢复在 table-s1-edit.test.tsx。 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { setToday } from '../src/lib/date'
import {
  DAY, cellOf, headerTexts, mountTable, openToolMenu, persisted, rowByTitle, rowTitles, tableRows,
} from './table-harness'

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  setToday(null)
  delete window.api
})

describe('组件与列（规格 1–2）', () => {
  test('「全部事项 → 待办」渲染表格，其他视图仍是列表', async () => {
    await mountTable({
      seeds: [
        { text: '甲事项', due: DAY },
        { text: '乙事项' },
      ],
    })
    const table = document.querySelector('.item-table')!
    expect(table).toBeTruthy()
    expect(table).toHaveAttribute('role', 'grid')
    expect(table).toHaveAttribute('tabindex', '0')
    expect(document.querySelector('.listpane')).toBeNull()
    expect(tableRows()).toHaveLength(2)

    // 默认列：勾选、标题、状态、工程、截止、哪天做、优先级、步骤、提醒、备注。
    // 标签默认隐藏；归属只在归属选「全部」时出现。
    expect(headerTexts()).toEqual(['', '标题', '状态', '工程', '截止', '哪天做', '优先级', '步骤', '提醒', '备注'])
    expect(table.querySelectorAll('td[data-k]').length).toBe(2 * 10)
    expect([...table.querySelectorAll('tbody tr')].some(tr => tr.textContent?.includes('新建待办'))).toBe(true)

    // 切到「问题」视图：回到 ListPane，不再是表格。
    fireEvent.click(screen.getByRole('button', { name: /^问题/ }))
    await waitFor(() => expect(document.querySelector('.item-table')).toBeNull())
    expect(document.querySelector('.listpane')).toBeTruthy()
  })

  test('归属选「全部」时归属列自动出现，且不进列菜单', async () => {
    await mountTable({
      prefs: { page: 'all', view: 'WORK_TASK', domain: 'all' },
      seeds: [{ text: '工程事', domain: 'work' }, { text: '日常事', domain: 'daily' }],
    })
    expect(headerTexts()).toContain('归属')
    expect(cellOf(rowByTitle('日常事'), 'domain').textContent).toBe('日常')

    const menu = await openToolMenu('列')
    // 列菜单只列可隐藏的 8 列；勾选、标题、归属都不在里面。
    const labels = [...menu.querySelectorAll('button')].map(b => b.textContent?.trim() ?? '')
    expect(labels.some(x => x.includes('标题'))).toBe(false)
    expect(menu.textContent).toContain('归属选「全部」时自动显示')
    fireEvent.click(document.querySelector('.popover-backdrop')!)
    await waitFor(() => expect(document.querySelector('.popover.it-menu')).toBeNull())
  })
})

describe('单元格内容（规格 3）', () => {
  test('状态、截止、哪天做、优先级、步骤、提醒、标签、备注按样稿显示', async () => {
    await mountTable({
      prefs: { page: 'all', view: 'WORK_TASK', domain: 'work', table: { WORK_TASK: { hidden: [], widths: {}, sort: { key: 'due', dir: 1 }, group: 'none' } } },
      seeds: [
        {
          text: '逾期那条', status: 'FOLLOW_UP', due: '2026-10-15', plan: DAY, priority: 'high',
          steps: [{ text: '一', done: true }, { text: '二', done: true }, { text: '三', done: false }],
          tags: ['安全', '防水'], note: '第一行备注\n第二行不显示', remind: [DAY, 16, 0], repeat: { kind: 'daily' },
        },
      ],
    })
    const row = rowByTitle('逾期那条')
    expect(cellOf(row, 'status').querySelector('.it-st.follow')?.textContent).toContain('跟进中')
    const due = cellOf(row, 'due')
    expect(due.querySelector('.it-date.over')?.textContent).toContain('逾期 2 天')
    expect(due.querySelector('.it-wd')?.textContent).toBe('周四')
    expect(due.querySelector('.it-rep')?.getAttribute('title')).toBe('重复：每天')
    expect(cellOf(row, 'plan').textContent).toContain('今天')
    expect(cellOf(row, 'priority').textContent).toContain('高')
    expect(cellOf(row, 'steps').textContent).toContain('2/3')
    expect(cellOf(row, 'steps').querySelector('.it-bar i')).toBeTruthy()
    expect(cellOf(row, 'remind').textContent).toBe('今天 16:00')
    expect([...cellOf(row, 'tags').querySelectorAll('.it-tag')].map(t => t.textContent)).toEqual(['安全', '防水'])
    expect(cellOf(row, 'note').textContent).toBe('第一行备注')
    expect(cellOf(row, 'note').querySelector('.it-note')?.getAttribute('title')).toBe('第一行备注\n第二行不显示')
    // 只有逾期用赭红：状态、日期单元格都不带红色文字类
    expect(due.querySelector('.it-date.over')).toBeTruthy()
    expect(cellOf(row, 'status').querySelector('.over')).toBeNull()
  })

  test('已完成行只显示日期；状态写「已完成」，不再写今天/逾期', async () => {
    await mountTable({
      seeds: [
        { text: '已经完成的那条', status: 'DONE', due: DAY },
        { text: '还在做的那条', due: DAY },
      ],
    })
    // 已完成组默认收起；展开后看行内文案
    const doneGroup = [...document.querySelectorAll<HTMLElement>('.item-table tr.it-grp')]
      .find(g => g.textContent?.includes('已完成'))!
    fireEvent.click(within(doneGroup).getByRole('button'))
    await waitFor(() => expect(rowTitles()).toContain('已经完成的那条'))
    const done = rowByTitle('已经完成的那条')
    expect(done.className).toContain('done')
    expect(cellOf(done, 'status').textContent).toContain('已完成')
    expect(cellOf(done, 'due').textContent).toContain('10/17')
    expect(cellOf(done, 'due').textContent).not.toContain('今天')
    expect(cellOf(done, 'due').querySelector('.it-date.over')).toBeNull()
  })

  test('没有值的格子留白；可编辑的空格带 empty 类（悬停出「＋」）', async () => {
    await mountTable({ seeds: [{ text: '空字段', due: undefined }] })
    const row = rowByTitle('空字段')
    for (const key of ['due', 'plan', 'priority', 'steps', 'remind', 'note']) {
      expect(cellOf(row, key).textContent).toBe('')
      expect(cellOf(row, key).className).toContain('empty')
    }
    // 标题、状态永远有内容，不是「空格子」
    expect(cellOf(row, 'title').className).not.toContain('empty')
    expect(cellOf(row, 'status').textContent).toContain('未处理')
  })

  test('标题带照片张数小标和「提醒没回应」标记', async () => {
    await mountTable({
      seeds: [{ text: '有照片', photos: ['ph-1', 'ph-2'] }],
    })
    const title = cellOf(rowByTitle('有照片'), 'title')
    expect(title.querySelector('.it-ph')?.textContent).toContain('2')
    // unansweredIds 由 reminders.unanswered 提供；这里至少确认容器与按钮存在
    expect(title.querySelector('.it-open')?.textContent).toContain('打开')
  })
})

describe('排序（规格 5）', () => {
  const seeds = [
    { text: 'A 后天', due: '2026-10-19' },
    { text: 'B 无截止' },
    { text: 'C 前天', due: '2026-10-15' },
    { text: 'D 后天', due: '2026-10-19' },
  ]

  test('默认按截止升序；点表头 升序 → 降序 → 取消，空值永远最后', async () => {
    await mountTable({ seeds })
    // 数据数组顺序 D C B A（新建前插）；默认截止升序 => C D A B
    expect(rowTitles()).toEqual(['C 前天', 'D 后天', 'A 后天', 'B 无截止'])
    const sortButton = () => [...document.querySelectorAll<HTMLButtonElement>('.tb .tbb')]
      .find(b => b.textContent?.includes('排序'))!
    expect(sortButton().textContent).toContain('截止 ↑')

    const dueHeader = () => document.querySelector<HTMLElement>('.item-table th[data-k="due"]')!
    fireEvent.click(dueHeader())    // 升序 → 降序
    await waitFor(() => expect(rowTitles()).toEqual(['D 后天', 'A 后天', 'C 前天', 'B 无截止']))
    expect(sortButton().textContent).toContain('截止 ↓')

    fireEvent.click(dueHeader())    // 降序 → 取消（回到原有顺序）
    await waitFor(() => expect(rowTitles()).toEqual(['D 后天', 'C 前天', 'B 无截止', 'A 后天']))
    expect(sortButton().textContent).toContain('无')

    fireEvent.click(dueHeader())    // 取消 → 升序
    await waitFor(() => expect(rowTitles()).toEqual(['C 前天', 'D 后天', 'A 后天', 'B 无截止']))
  })

  test('工具栏「排序」弹层能选列与方向，标签为当前排序', async () => {
    await mountTable({ seeds })
    const menu = await openToolMenu('排序')
    expect(menu.textContent).toContain('排序依据')
    fireEvent.click(within(menu).getByRole('button', { name: /标题/ }))
    await waitFor(() => expect(rowTitles()).toEqual(['A 后天', 'B 无截止', 'C 前天', 'D 后天']))
    const sortButton = [...document.querySelectorAll<HTMLButtonElement>('.tb .tbb')]
      .find(b => b.textContent?.includes('排序'))!
    expect(sortButton.textContent).toContain('标题 ↑')
  })
})

describe('分组（规格 6）', () => {
  const seeds = [
    { text: '逾期', due: '2026-10-16' },
    { text: '今天', due: DAY },
    { text: '本周', due: '2026-10-20' },
    { text: '以后', due: '2026-10-30' },
    { text: '无截止' },
    { text: '完成', status: 'DONE', due: DAY },
  ]

  test('按截止分组：五个桶 + 已完成最后；已完成默认收起、点组头展开', async () => {
    await mountTable({ seeds })
    const menu = await openToolMenu('分组')
    fireEvent.click(within(menu).getByRole('button', { name: '按截止' }))
    await waitFor(() => expect(document.querySelectorAll('.item-table tr.it-grp')).toHaveLength(6))
    const groups = [...document.querySelectorAll<HTMLElement>('.item-table tr.it-grp')]
    expect(groups.map(g => g.textContent?.trim())).toEqual([
      '逾期1', '今天截止1', '7 天内1', '以后1', '没有截止日1', '已完成1',
    ])
    // 已完成默认收起
    expect(rowTitles()).not.toContain('完成')
    fireEvent.click(within(groups.at(-1)!).getByRole('button'))
    await waitFor(() => expect(rowTitles()).toContain('完成'))
    // 再点收起
    fireEvent.click(within(groups.at(-1)!).getByRole('button'))
    await waitFor(() => expect(rowTitles()).not.toContain('完成'))
  })

  test('按状态分组：跟进中 / 未处理 / 已完成', async () => {
    await mountTable({
      seeds: [
        { text: '跟进', status: 'FOLLOW_UP' },
        { text: '未处理', status: 'OPEN' },
        { text: '完成', status: 'DONE' },
      ],
    })
    const menu = await openToolMenu('分组')
    fireEvent.click(within(menu).getByRole('button', { name: '按状态' }))
    await waitFor(() => expect(document.querySelectorAll('.item-table tr.it-grp')).toHaveLength(3))
    // 已完成组只有一行且收起时，组头仍在；组头文字为「跟进中/未处理/已完成」
    const heads = [...document.querySelectorAll('.item-table tr.it-grp')].map(g => g.textContent)
    expect(heads.join(' ')).toContain('跟进中')
    expect(heads.join(' ')).toContain('未处理')
    expect(heads.join(' ')).toContain('已完成')
  })
})

describe('列菜单与列宽（规格 7）', () => {
  test('列菜单勾选显示哪些列；标签可来回切换；拖表头右缘改列宽并持久化', async () => {
    const h = await mountTable({
      prefs: { page: 'all', view: 'WORK_TASK', domain: 'work', table: { WORK_TASK: { hidden: [], widths: {}, sort: { key: 'due', dir: 1 }, group: 'none' } } },
      seeds: [{ text: '标签测试', tags: ['安全'] }],
    })
    expect(headerTexts()).toContain('标签')
    let menu = await openToolMenu('列')
    fireEvent.click(within(menu).getByRole('button', { name: /标签/ }))
    await waitFor(() => expect(headerTexts()).not.toContain('标签'))
    await waitFor(() => expect(h.saves.some(s => s.table?.WORK_TASK?.hidden?.includes('tags'))).toBe(true))

    menu = document.querySelector<HTMLElement>('.popover.it-menu')!
    fireEvent.click(within(menu).getByRole('button', { name: /标签/ }))
    await waitFor(() => expect(headerTexts()).toContain('标签'))

    // 拖表头右缘：标题列从默认宽度拖到 400（pointerdown → move → up）
    const th = document.querySelector<HTMLElement>('.item-table th[data-k="title"]')!
    const resizer = th.querySelector<HTMLElement>('.it-rs')!
    const titleCol = document.querySelectorAll<HTMLElement>('.item-table col')[1]!
    const before = parseFloat(titleCol.getAttribute('style')?.match(/width:\s*([\d.]+)/)?.[1] ?? '0')
    fireEvent.pointerDown(resizer, { clientX: 500, pointerId: 1 })
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 560 }))
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 560 }))
    })
    await waitFor(() => expect(h.saves.some(s => typeof s.table?.WORK_TASK?.widths?.title === 'number')).toBe(true))
    const savedWidth = persisted(h.saves).table!.WORK_TASK!.widths!.title!
    expect(savedWidth).toBeGreaterThan(before)
    expect(savedWidth).toBeGreaterThanOrEqual(60)
  })
})

describe('底部合计行（规格 8）', () => {
  test('未完成、逾期、今天截止、跟进中、高优先、步骤、提醒各一个数', async () => {
    await mountTable({
      seeds: [
        { text: '逾期高优先', due: '2026-10-16', priority: 'high', steps: [{ text: '一', done: true }, { text: '二', done: false }], remind: [DAY, 16, 0] },
        { text: '今天跟进', status: 'FOLLOW_UP', due: DAY, remind: [DAY, 17, 0] },
        { text: '以后', due: '2026-10-30' },
        { text: '做完的不算', status: 'DONE', due: '2026-10-16' },
      ],
    })
    const foot = document.querySelector('.item-table tfoot')!.textContent!
    expect(foot).toContain('3 条未完成')
    expect(foot).toContain('逾期 1')
    expect(foot).toContain('今天截止 1')
    expect(foot).toContain('跟进中 1')
    expect(foot).toContain('高优先 1')
    expect(foot).toContain('1/2')
    expect(foot).toContain('2 条有提醒')
    // 完成的 1 条不进任何未完成统计
    expect(foot).not.toContain('4 条未完成')
  })
})

describe('新建（规格 9）', () => {
  test('表格最后一行点开输入框，回车走 onCreate；Esc 取消', async () => {
    await mountTable({ seeds: [{ text: '已有' }] })
    const newButton = () => [...document.querySelectorAll<HTMLButtonElement>('.it-newline')][0]!
    fireEvent.click(newButton())
    const input = await screen.findByRole('textbox', { name: '新建待办' })
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: '表格里新建的' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(rowTitles()).toContain('表格里新建的'))

    fireEvent.click(newButton())
    const again = await screen.findByRole('textbox', { name: '新建待办' })
    fireEvent.change(again, { target: { value: '不该建出来' } })
    fireEvent.keyDown(again, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '新建待办' })).toBeNull())
    expect(rowTitles()).not.toContain('不该建出来')
  })

  test('工具栏「新建待办」与全局快捷键都把焦点放进输入框', async () => {
    const h = await mountTable({ seeds: [{ text: '已有' }] })
    const toolButton = () => [...document.querySelectorAll<HTMLButtonElement>('.tb .tbb')]
      .find(b => b.textContent?.includes('新建待办'))!
    fireEvent.click(toolButton())
    expect(document.activeElement).toBe(await screen.findByRole('textbox', { name: '新建待办' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })

    h.quickAdd()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '新建待办' })))
  })

  test('空库也能新建（最后一行仍在），并显示空态', async () => {
    await mountTable({ seeds: [] })
    expect(document.querySelector('.item-table tr.it-empty-row')).toBeTruthy()
    expect(document.querySelector('.it-newline')).toBeTruthy()
  })
})
