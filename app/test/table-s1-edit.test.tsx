/* 待办表格（1.6 · 段 1）：格子编辑、键盘、多选、详情浮窗、偏好恢复。
 * 页面/列/排序/分组/列菜单/合计/新建在 table-s1.test.tsx。 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Item } from '../src/types'
import { setToday } from '../src/lib/date'
import { ItemTable } from '../src/components/table/ItemTable'
import { TbContext } from '../src/components/TbContext'
import {
  DAY, cellOf, headerTexts, mountTable, openToolMenu, persisted, rowByTitle, rowTitles,
  type TableHarness,
} from './table-harness'

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  setToday(null)
  delete window.api
})

const itemsNow = async (transport: TableHarness['transport']): Promise<Item[]> =>
  await transport.send('items.list', {}) as Item[]

const itemByText = async (transport: TableHarness['transport'], text: string): Promise<Item> =>
  (await itemsNow(transport)).find(i => i.text === text)!

const popover = () => document.querySelector<HTMLElement>('.popover')!
/** DatePanel 自己也是 role=dialog，Popover 外壳也是；按类名锁定真正那个。 */
const datePanel = () => document.querySelector<HTMLElement>('.datepick')

describe('格子直接编辑（规格 10）', () => {
  test('标题：格子里变输入框，回车保存；Esc 取消', async () => {
    const h = await mountTable({ seeds: [{ text: '原标题' }] })
    fireEvent.click(cellOf(rowByTitle('原标题'), 'title'))
    const input = await screen.findByRole('textbox', { name: '标题' })
    expect((input as HTMLInputElement).value).toBe('原标题')
    fireEvent.change(input, { target: { value: '改过的标题' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(async () => expect((await itemByText(h.transport, '改过的标题')).id).toBeTruthy())
    await waitFor(() => expect(rowTitles()).toContain('改过的标题'))

    fireEvent.click(cellOf(rowByTitle('改过的标题'), 'title'))
    const again = await screen.findByRole('textbox', { name: '标题' })
    fireEvent.change(again, { target: { value: '不该保存' } })
    fireEvent.keyDown(again, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '标题' })).toBeNull())
    expect((await itemByText(h.transport, '改过的标题')).text).toBe('改过的标题')
  })

  test('状态：下拉三项，选中即走 setStatus', async () => {
    const h = await mountTable({ seeds: [{ text: '改状态' }] })
    fireEvent.click(cellOf(rowByTitle('改状态'), 'status'))
    const pop = await waitFor(() => popover())
    expect(within(pop).getByText('状态')).toBeTruthy()
    fireEvent.click(within(pop).getByRole('button', { name: /跟进中/ }))
    await waitFor(async () => expect((await itemByText(h.transport, '改状态')).status).toBe('FOLLOW_UP'))
    await waitFor(() => expect(cellOf(rowByTitle('改状态'), 'status').textContent).toContain('跟进中'))
  })

  test('优先级：点一下在高与普通之间切换', async () => {
    const h = await mountTable({ seeds: [{ text: '改优先级' }] })
    fireEvent.click(cellOf(rowByTitle('改优先级'), 'priority'))
    await waitFor(async () => expect((await itemByText(h.transport, '改优先级')).priority).toBe('high'))
    await waitFor(() => expect(cellOf(rowByTitle('改优先级'), 'priority').textContent).toContain('高'))
    fireEvent.click(cellOf(rowByTitle('改优先级'), 'priority'))
    await waitFor(async () => expect((await itemByText(h.transport, '改优先级')).priority).toBe('normal'))
    await waitFor(() => expect(cellOf(rowByTitle('改优先级'), 'priority').textContent).toBe(''))
  })

  test('截止 / 哪天做：弹 DatePanel，提交走 commitDates', async () => {
    const h = await mountTable({ seeds: [{ text: '改日期', plan: DAY }] })
    fireEvent.click(cellOf(rowByTitle('改日期'), 'due'))
    await waitFor(() => expect(datePanel()).toBeTruthy())
    let dialog = datePanel()!
    expect(dialog.textContent).toContain('截止日')
    fireEvent.click(within(dialog).getByRole('button', { name: /^今天/ }))
    await waitFor(async () => expect((await itemByText(h.transport, '改日期')).dueAt).toBe(DAY))

    fireEvent.click(cellOf(rowByTitle('改日期'), 'plan'))
    await waitFor(() => expect(datePanel()).toBeTruthy())
    dialog = datePanel()!
    fireEvent.click(within(dialog).getByRole('button', { name: /^明天/ }))
    await waitFor(async () => expect((await itemByText(h.transport, '改日期')).myDayDate).toBe('2026-10-18'))
  })

  test('截止往后挪：弹延期说明框（证明确实走了 commitDates，而不是直接写 dueAt）', async () => {
    await mountTable({ seeds: [{ text: '要延期的', due: '2026-10-16' }] })
    fireEvent.click(cellOf(rowByTitle('要延期的'), 'due'))
    await waitFor(() => expect(datePanel()).toBeTruthy())
    fireEvent.click(within(datePanel()!).getByRole('button', { name: /^明天/ }))
    const delayDialog = await screen.findByRole('alertdialog', { name: '往后挪截止日' })
    expect(delayDialog).toBeTruthy()
    // 这条路径不直接写 dueAt：先弹说明框（items.delay 只在确认时才发）
    fireEvent.click(within(delayDialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  test('提醒：点空格子打开 DatePanel 的提醒区', async () => {
    await mountTable({ seeds: [{ text: '改提醒', plan: DAY }] })
    fireEvent.click(cellOf(rowByTitle('改提醒'), 'remind'))
    await waitFor(() => expect(datePanel()).toBeTruthy())
    const dialog = datePanel()!
    expect(dialog.textContent).toContain('提醒')
    expect(within(dialog).getByRole('radiogroup', { name: '提醒' })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(datePanel()).toBeNull())
  })

  test('步骤：弹层里勾选，也可以输入新步骤', async () => {
    const h = await mountTable({
      seeds: [{ text: '改步骤', steps: [{ text: '第一步', done: false }, { text: '第二步', done: false }] }],
    })
    fireEvent.click(cellOf(rowByTitle('改步骤'), 'steps'))
    let pop = await waitFor(() => popover())
    fireEvent.click(within(pop).getAllByRole('checkbox')[0]!)
    await waitFor(async () => expect((await itemByText(h.transport, '改步骤')).steps![0]!.done).toBe(true))

    pop = popover()
    const adder = within(pop).getByRole('textbox', { name: '添加步骤' })
    fireEvent.change(adder, { target: { value: '第三步' } })
    fireEvent.keyDown(adder, { key: 'Enter' })
    await waitFor(async () => expect((await itemByText(h.transport, '改步骤')).steps).toHaveLength(3))
    expect(cellOf(rowByTitle('改步骤'), 'steps').textContent).toContain('1/3')
  })

  test('标签：勾选已有标签，或新建一个', async () => {
    const h = await mountTable({
      prefs: { page: 'all', view: 'WORK_TASK', domain: 'work', table: { WORK_TASK: { hidden: [], widths: {}, sort: { key: 'due', dir: 1 }, group: 'none' } } },
      seeds: [{ text: '改标签', tags: ['安全'] }],
    })
    fireEvent.click(cellOf(rowByTitle('改标签'), 'tags'))
    let pop = await waitFor(() => popover())
    fireEvent.click(within(pop).getByRole('checkbox'))
    await waitFor(async () => expect((await itemByText(h.transport, '改标签')).tags).toEqual([]))

    pop = popover()
    const adder = within(pop).getByRole('textbox', { name: '新建标签' })
    fireEvent.change(adder, { target: { value: '防水' } })
    fireEvent.keyDown(adder, { key: 'Enter' })
    await waitFor(async () => expect((await itemByText(h.transport, '改标签')).tags).toEqual(['防水']))
  })

  test('归属：下拉工程 / 日常', async () => {
    const h = await mountTable({
      prefs: { page: 'all', view: 'WORK_TASK', domain: 'all' },
      seeds: [{ text: '改归属' }],
    })
    fireEvent.click(cellOf(rowByTitle('改归属'), 'domain'))
    const pop = await waitFor(() => popover())
    fireEvent.click(within(pop).getByRole('button', { name: /日常/ }))
    await waitFor(async () => expect((await itemByText(h.transport, '改归属')).domain).toBe('daily'))
  })

  test('备注：多行文本框，Ctrl+Enter 保存（只存全文，格子只显示第一行）', async () => {
    const h = await mountTable({ seeds: [{ text: '改备注' }] })
    fireEvent.click(cellOf(rowByTitle('改备注'), 'note'))
    const ta = await screen.findByRole('textbox', { name: '备注' })
    fireEvent.change(ta, { target: { value: '第一行\n第二行' } })
    fireEvent.keyDown(ta, { key: 'Enter', ctrlKey: true })
    await waitFor(async () => expect((await itemByText(h.transport, '改备注')).note).toBe('第一行\n第二行'))
    await waitFor(() => expect(cellOf(rowByTitle('改备注'), 'note').textContent).toBe('第一行'))
  })

  test('已完成的行只能改标题和备注，其余格子不可编辑', async () => {
    await mountTable({ seeds: [{ text: '完成了', status: 'DONE', due: DAY }] })
    const group = [...document.querySelectorAll<HTMLElement>('.item-table tr.it-grp')]
      .find(g => g.textContent?.includes('已完成'))!
    fireEvent.click(within(group).getByRole('button'))
    await waitFor(() => expect(rowTitles()).toContain('完成了'))
    const row = rowByTitle('完成了')
    for (const key of ['status', 'due', 'plan', 'priority', 'steps', 'remind']) {
      expect(cellOf(row, key).className).not.toContain('it-ed')
    }
    // 点状态 / 截止都不弹层
    fireEvent.click(cellOf(row, 'status'))
    fireEvent.click(cellOf(row, 'due'))
    await new Promise(r => setTimeout(r, 10))
    expect(document.querySelector('.popover')).toBeNull()
    // 标题仍可点开编辑
    fireEvent.click(cellOf(row, 'title'))
    expect(await screen.findByRole('textbox', { name: '标题' })).toBeTruthy()
  })
})

describe('键盘与多选（规格 11）', () => {
  test('整张表一个 Tab 停靠点；方向键 / Tab 横向走，Enter 在勾选列切换完成', async () => {
    const h = await mountTable({
      seeds: [
        { text: '第一行', due: '2026-10-18' },
        { text: '第二行', due: '2026-10-19' },
      ],
    })
    const table = document.querySelector<HTMLTableElement>('.item-table')!
    act(() => table.focus())
    await waitFor(() => expect(table.querySelector('td.fc')?.getAttribute('data-k')).toBe('check'))

    fireEvent.keyDown(table, { key: 'ArrowRight' })
    await waitFor(() => expect(table.querySelector('td.fc')?.getAttribute('data-k')).toBe('title'))
    fireEvent.keyDown(table, { key: 'Tab' })
    await waitFor(() => expect(table.querySelector('td.fc')?.getAttribute('data-k')).toBe('status'))
    fireEvent.keyDown(table, { key: 'Tab', shiftKey: true })
    await waitFor(() => expect(table.querySelector('td.fc')?.getAttribute('data-k')).toBe('title'))
    fireEvent.keyDown(table, { key: 'ArrowDown' })
    await waitFor(() => expect(table.querySelector('td.fc')?.closest('tr')?.textContent).toContain('第二行'))
    fireEvent.keyDown(table, { key: 'End' })
    await waitFor(() => expect(table.querySelector('td.fc')?.getAttribute('data-k')).toBe('note'))
    fireEvent.keyDown(table, { key: 'Home' })
    await waitFor(() => expect(table.querySelector('td.fc')?.getAttribute('data-k')).toBe('check'))
    // Tab 不离开表格（只占一个 Tab 停靠点）
    expect(document.activeElement).toBe(table)

    fireEvent.keyDown(table, { key: 'Enter' })
    await waitFor(async () => expect((await itemByText(h.transport, '第二行')).status).toBe('DONE'))
  })

  test('空格打开详情；ContextMenu 键开行菜单', async () => {
    await mountTable({ seeds: [{ text: '键盘详情' }] })
    const table = document.querySelector<HTMLTableElement>('.item-table')!
    act(() => table.focus())
    await waitFor(() => expect(table.querySelector('td.fc')).toBeTruthy())
    fireEvent.keyDown(table, { key: ' ' })
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())

    act(() => table.focus())
    fireEvent.keyDown(table, { key: 'ContextMenu' })
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
  })

  test('Ctrl 点行进多选；Shift 点行按区间选；批量条照旧', async () => {
    await mountTable({
      seeds: [
        { text: '一行', due: '2026-10-15' },
        { text: '二行', due: '2026-10-16' },
        { text: '三行', due: '2026-10-18' },
      ],
    })
    fireEvent.click(rowByTitle('一行'), { ctrlKey: true })
    await waitFor(() => expect(document.querySelector('.batchbar')?.textContent).toContain('已选 1 条'))
    fireEvent.click(rowByTitle('三行'), { shiftKey: true })
    await waitFor(() => expect(document.querySelector('.batchbar')?.textContent).toContain('已选 3 条'))
    // 多选时勾选列换成选择圆圈
    expect(document.querySelectorAll('.it-pk').length).toBeGreaterThan(0)
    expect(document.querySelectorAll('.it-check').length).toBe(0)

    const exit = [...document.querySelectorAll<HTMLButtonElement>('.tb .tbb')]
      .find(b => b.textContent?.includes('退出多选'))!
    fireEvent.click(exit)
    await waitFor(() => expect(document.querySelector('.batchbar')).toBeNull())
  })

  test('工具栏多选开关与全选本页', async () => {
    await mountTable({ seeds: [{ text: '甲' }, { text: '乙' }] })
    const multi = [...document.querySelectorAll<HTMLButtonElement>('.tb .tbb')]
      .find(b => b.textContent?.includes('多选'))!
    fireEvent.click(multi)
    await waitFor(() => expect(document.querySelector('.select-all')).toBeTruthy())
    fireEvent.click(within(document.querySelector('.select-all')!).getByRole('button'))
    await waitFor(() => expect(document.querySelector('.batchbar')?.textContent).toContain('已选 2 条'))
  })
})

describe('详情浮窗（规格 12）', () => {
  test('点「打开」浮在表格上、不挤压、选中行有底色；× 与 Esc 关闭', async () => {
    await mountTable({ seeds: [{ text: '看详情', due: DAY }] })
    const row = rowByTitle('看详情')
    fireEvent.click(within(row).getByRole('button', { name: '打开' }))
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
    expect(document.querySelector('.detail-host')).toHaveClass('peek')
    expect(document.querySelector('.detail-backdrop')).toBeNull()
    expect(row.className).toContain('sel')
    expect(document.querySelector('.mainwrap .item-table')).toBeTruthy()
    // 详情标题与行标题一致
    const detailTitle = document.querySelector<HTMLTextAreaElement>('.detailpane textarea[aria-label="标题"]')!
    expect(detailTitle.value).toBe('看详情')

    fireEvent.click(document.querySelector<HTMLElement>('.detail-close')!)
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    await waitFor(() => expect(rowByTitle('看详情').className).not.toContain('sel'))

    fireEvent.click(within(rowByTitle('看详情')).getByRole('button', { name: '打开' }))
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
  })
})

describe('通知定位与「提醒没回应」标记（规格 3）', () => {
  test('flashId 给行闪一下；unansweredIds 在标题列挂标记', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const noop = vi.fn()
    const one: Item = {
      id: 'flash-1', type: 'WORK_TASK', status: 'OPEN', text: '定位到的这条',
      businessDate: DAY, createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
      photos: [], tags: [], manualUrgent: false, domain: 'work', timeline: [], steps: [],
    }
    render(
      <TbContext.Provider value={host}>
        <div className="sheet">
          <ItemTable
            viewKey="WORK_TASK" title="待办" items={[one]} domain="work" tags={[]} filter={{}}
            selectedId={null} pendingIds={new Set()} loading={false} selecting={false}
            checkedIds={new Set()} flashId={one.id} unansweredIds={new Set([one.id])}
            quickAddNonce={0} prefs={{ hidden: [], widths: {}, sort: { key: 'due', dir: 1 }, group: 'none' }}
            onSavePrefs={noop} onNavigate={noop} onToggle={noop} onCreate={noop}
            onFilter={noop} onSaveFilter={noop} onToggleSelecting={noop} onSetSelecting={noop}
            onCheck={noop} onCheckAll={noop} onMenu={noop} onOpenPhoto={noop}
            onPatch={noop} onStatus={noop} onDomain={noop}
            onDates={async () => true}
            onBatchStatus={noop} onBatchPriority={noop} onBatchMyDay={noop}
            onBatchDelete={noop} onBatchSaveTemplate={noop}
          />
        </div>
      </TbContext.Provider>,
    )
    const row = rowByTitle('定位到的这条')
    expect(row.className).toContain('notice-flash')
    expect(cellOf(row, 'title').querySelector('.mark-unans')?.textContent).toBe('提醒没回应')
    host.remove()
  })
})

describe('偏好持久化（规格 13）', () => {
  test('排序、分组、隐藏列写进本机偏好；重启后恢复', async () => {
    const seeds = [
      { text: '跟进那条', status: 'FOLLOW_UP' as const },
      { text: '普通那条' },
    ]
    const h = await mountTable({ seeds })
    // 分组 → 按状态
    let menu = await openToolMenu('分组')
    fireEvent.click(within(menu).getByRole('button', { name: '按状态' }))
    await waitFor(() => expect(h.saves.some(s => s.table?.WORK_TASK?.group === 'status')).toBe(true))
    // 表头 → 降序
    fireEvent.click(document.querySelector<HTMLElement>('.item-table th[data-k="due"]')!)
    await waitFor(() => expect(h.saves.some(s => s.table?.WORK_TASK?.sort?.dir === -1)).toBe(true))
    // 列菜单显示标签
    menu = await openToolMenu('列')
    fireEvent.click(within(menu).getByRole('button', { name: /标签/ }))
    await waitFor(() => expect(h.saves.some(s => s.table?.WORK_TASK?.hidden !== undefined
      && !s.table.WORK_TASK.hidden.includes('tags'))).toBe(true))

    const saved = persisted(h.saves)
    expect(saved.table!.WORK_TASK!.group).toBe('status')
    expect(saved.table!.WORK_TASK!.sort).toEqual({ key: 'due', dir: -1 })
    h.unmount()

    // 重启：同一份偏好重新挂 App，状态照旧。
    // 真实的 ui-state.json 里还有 page/view（App 启动时就有），这里一并带上。
    await mountTable({ prefs: { ...saved, page: 'all', view: 'WORK_TASK', domain: 'work' }, seeds })
    await waitFor(() => expect(
      [...document.querySelectorAll('.item-table tr.it-grp')].map(g => g.textContent).join(' '),
    ).toContain('跟进中'))
    const sortButton = [...document.querySelectorAll<HTMLButtonElement>('.tb .tbb')]
      .find(b => b.textContent?.includes('排序'))!
    expect(sortButton.textContent).toContain('截止 ↓')
    expect(headerTexts()).toContain('标签')
  })

  test('偏好里的非法值一律回落默认：截止升序、不分组、标签隐藏', async () => {
    await mountTable({
      prefs: {
        page: 'all', view: 'WORK_TASK', domain: 'work',
        table: {
          WORK_TASK: {
            hidden: 'nope' as never,
            widths: { due: 0 },
            sort: { key: 'bogus' as never, dir: 2 as never },
            group: 'bogus' as never,
          },
        },
      },
      seeds: [{ text: '默认状态' }],
    })
    const sortButton = [...document.querySelectorAll<HTMLButtonElement>('.tb .tbb')]
      .find(b => b.textContent?.includes('排序'))!
    expect(sortButton.textContent).toContain('截止 ↑')
    // 只有一条未完成、没有已完成时，没有分组头
    expect(document.querySelector('.item-table tr.it-grp')).toBeNull()
    expect(headerTexts()).not.toContain('标签')
    // 标题列不能被藏掉
    expect(headerTexts()).toContain('标题')
  })
})
