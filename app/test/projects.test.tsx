import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { mountTable, rowByTitle, tableRows } from './table-harness'
import { matches, isEmptyFilter, chipEntries, withoutChip } from '../src/lib/filter'
import { setToday } from '../src/lib/date'
import type { Item } from '../src/types'
import type { Project } from '@core/project-types.ts'
import { ClientError } from '@core/client.ts'
import { ProjectsContext, type ProjectsData } from '../src/projects/queries'
import { ProjectSidebar } from '../src/projects/ProjectSidebar'
import { ProjectPicker } from '../src/projects/ProjectPicker'
import { FilterPopover } from '../src/components/FilterPopover'
import { hasSideCtx } from '../src/lib/nav'

beforeEach(() => {
  localStorage.clear()
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => { cleanup(); delete window.api; setToday(null); vi.restoreAllMocks() })

async function mount() {
  const h = await mountTable({ prefs: { page: 'all', view: 'WORK_TASK', domain: 'all' }, seeds: [{ text: '工程甲事项' }, { text: '未分配事项' }] })
  // 通用表格夹具将所有失败转成 ERR；本测试要验证服务返回的 BAD_FIELD 人话。
  const request = window.api!.request
  window.api!.request = async (method, params) => {
    if (!method.startsWith('projects.') && method !== 'items.setProject') return request(method, params)
    try { return { ok: true as const, value: await h.transport.send(method, params) } }
    catch (e) { return { ok: false as const, code: e instanceof ClientError ? e.code : 'INTERNAL', message: (e as Error).message } }
  }
  return h
}

test('工程侧栏与工程页：未归档列表、计数、未分配、复用事项表且手机改归属不丢绑定', async () => {
  const h = await mount()
  const list = await h.transport.send('items.list', {}) as Item[]
  const id = list.find(it => it.text === '工程甲事项')!.id
  const projects = await h.transport.send('projects.list', {}) as Project[]
  await act(async () => {
    await h.transport.send('items.setProject', { itemId: id, projectId: projects[0]!.id })
    await h.transport.send('items.setDomain', { id, domain: 'daily' })
  })
  const side = screen.getByRole('region', { name: '工程' })
  await waitFor(() => expect(within(side).getByRole('button', { name: /东城项目/ })).toHaveTextContent('1'))
  fireEvent.click(within(side).getByRole('button', { name: /东城项目/ }))
  await waitFor(() => expect(tableRows()).toHaveLength(1))
  expect(rowByTitle('工程甲事项')).toBeTruthy()
  expect(document.querySelector('.tb-title')).toHaveTextContent('东城项目')
  fireEvent.click(within(side).getByRole('button', { name: /未分配/ }))
  await waitFor(() => expect(tableRows()).toHaveLength(1))
  expect(rowByTitle('未分配事项')).toBeTruthy()
  await act(async () => { await h.transport.send('projects.archive', { id: projects[0]!.id }) })
  await waitFor(() => expect(within(side).queryByRole('button', { name: /东城项目/ })).toBeNull())
})

test('工程列默认可见、可隐藏；工程与未分配筛选使用独立 bindings', async () => {
  const h = await mount()
  const items = await h.transport.send('items.list', {}) as Item[]
  const projects = await h.transport.send('projects.list', {}) as Project[]
  await act(async () => { await h.transport.send('items.setProject', { itemId: items.find(i => i.text === '工程甲事项')!.id, projectId: projects[0]!.id }) })
  await waitFor(() => expect(rowByTitle('工程甲事项').querySelector('[data-k="project"]')).toHaveTextContent('东城项目'))
  expect(rowByTitle('未分配事项').querySelector('[data-k="project"]')).toHaveTextContent('未分配')
  fireEvent.click(screen.getByRole('button', { name: /筛选/ }))
  const select = screen.getByRole('combobox', { name: '按工程筛选' })
  fireEvent.change(select, { target: { value: projects[0]!.id } })
  await waitFor(() => expect(tableRows()).toHaveLength(1))
  expect(rowByTitle('工程甲事项')).toBeTruthy()
  expect(screen.getByRole('button', { name: '去掉条件：东城项目' })).toBeTruthy()
  fireEvent.change(select, { target: { value: '__unassigned' } })
  await waitFor(() => expect(rowByTitle('未分配事项')).toBeTruthy())
  expect(tableRows()).toHaveLength(1)
  fireEvent.change(select, { target: { value: '' } })
  await waitFor(() => expect(tableRows()).toHaveLength(2))
  fireEvent.keyDown(document, { key: 'Escape' })
  const columns = [...document.querySelectorAll<HTMLButtonElement>('.tb .tbb')].find(b => b.textContent?.startsWith('列'))!
  fireEvent.click(columns)
  fireEvent.click(within(document.querySelector('.it-menu') as HTMLElement).getByRole('button', { name: '工程', exact: true }))
  expect(rowByTitle('工程甲事项').querySelector('[data-k="project"]')).toBeNull()
})

test('详情工程选择器：选择、归档显示、清除、新建并绑定，Esc 还焦点', async () => {
  const h = await mount()
  fireEvent.click(within(rowByTitle('工程甲事项')).getByRole('button', { name: '打开' }))
  const detail = await screen.findByRole('region', { name: '详情' })
  const trigger = within(detail).getByRole('button', { name: '工程：未分配' })
  trigger.focus()
  fireEvent.click(trigger)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(trigger).toHaveFocus()
  fireEvent.click(trigger)
  fireEvent.click(within(screen.getByRole('group', { name: '选择工程' })).getByRole('button', { name: '东城项目' }))
  await waitFor(() => expect(within(detail).getByRole('button', { name: '工程：东城项目' })).toBeTruthy())
  const projects = await h.transport.send('projects.list', {}) as Project[]
  await act(async () => { await h.transport.send('projects.archive', { id: projects[0]!.id }) })
  const archived = await within(detail).findByRole('button', { name: '工程：东城项目（已归档）' })
  fireEvent.click(archived)
  const options = screen.getByRole('group', { name: '选择工程' })
  expect(within(options).queryByRole('button', { name: '东城项目' })).toBeNull()
  fireEvent.click(within(options).getByRole('button', { name: '未分配' }))
  await waitFor(() => expect(within(detail).getByRole('button', { name: '工程：未分配' })).toBeTruthy())
  fireEvent.click(within(detail).getByRole('button', { name: '工程：未分配' }))
  fireEvent.click(within(screen.getByRole('group', { name: '选择工程' })).getByRole('button', { name: '＋ 新建工程' }))
  const dialog = screen.getByRole('dialog', { name: '新建工程' })
  fireEvent.change(within(dialog).getByRole('textbox', { name: '工程名称' }), { target: { value: '新工程' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
  await waitFor(() => expect(within(detail).getByRole('button', { name: '工程：新工程' })).toBeTruthy())
})

test('工程管理：新建、改名、归档与取消归档、有引用删除原因、无引用删除', async () => {
  const h = await mount()
  const list = await h.transport.send('items.list', {}) as Item[]
  const projects = await h.transport.send('projects.list', {}) as Project[]
  await act(async () => { await h.transport.send('items.setProject', { itemId: list[0]!.id, projectId: projects[0]!.id }) })
  fireEvent.click(screen.getByRole('button', { name: '管理工程' }))
  const manager = screen.getByRole('dialog', { name: '工程管理' })
  const row = () => [...manager.querySelectorAll<HTMLElement>('.project-manager-row')].find(el => el.textContent?.includes('东城项目'))!
  fireEvent.click(within(row()).getByRole('button', { name: '删除' }))
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '删除' }))
  await waitFor(() => expect(within(manager).getByRole('alert')).toHaveTextContent('工程还有 1 条事项 / 0 条笔记'))
  fireEvent.click(within(row()).getByRole('button', { name: '归档' }))
  await waitFor(() => expect(row()).toHaveTextContent('（已归档）'))
  fireEvent.click(within(row()).getByRole('button', { name: '取消归档' }))
  await waitFor(() => expect(within(row()).getByRole('button', { name: '归档' })).toBeTruthy())
  fireEvent.click(within(manager).getByRole('button', { name: '＋ 新建工程' }))
  let dialog = screen.getByRole('dialog', { name: '新建工程' })
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '可删除工程' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
  await waitFor(() => expect(within(manager).getByText('可删除工程')).toBeTruthy())
  let empty = within(manager).getByText('可删除工程').closest('.project-manager-row') as HTMLElement
  fireEvent.click(within(empty).getByRole('button', { name: '改名' }))
  dialog = screen.getByRole('dialog', { name: '改名工程' })
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '已改名工程' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
  await waitFor(() => expect(within(manager).getByText('已改名工程')).toBeTruthy())
  empty = within(manager).getByText('已改名工程').closest('.project-manager-row') as HTMLElement
  fireEvent.click(within(empty).getByRole('button', { name: '删除' }))
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '删除' }))
  await waitFor(() => expect(within(manager).queryByText('已改名工程')).toBeNull())
})

test('工程筛选纯函数：null 是未分配，移除 chip 后恢复无限制', () => {
  const it = { id: 'item', tags: [] } as unknown as Item
  expect(isEmptyFilter({ projectId: null })).toBe(false)
  expect(matches(it, { projectId: null }, '2026-10-01', {})).toBe(true)
  expect(matches(it, { projectId: null }, '2026-10-01', { item: 'p' })).toBe(false)
  expect(matches(it, { projectId: 'p' }, '2026-10-01', { item: 'p' })).toBe(true)
  expect(chipEntries({ projectId: null })).toEqual([{ key: 'projectId', label: '未分配' }])
  expect(withoutChip({ projectId: 'p' }, 'projectId')).toEqual({})
})

test('工程筛选 chip 显示调用方传入的工程名，未分配保持原文', () => {
  expect(chipEntries({ projectId: 'p' }, { p: '东城项目' })).toEqual([{ key: 'projectId', label: '东城项目' }])
  expect(chipEntries({ projectId: null }, { p: '东城项目' })).toEqual([{ key: 'projectId', label: '未分配' }])
})

test('工程页保留索引、禁用归属并提示、标题计数和更多菜单定位管理；返回索引恢复归属切换', async () => {
  const h = await mount()
  const list = await h.transport.send('items.list', {}) as Item[]
  const projects = await h.transport.send('projects.list', {}) as Project[]
  await act(async () => {
    for (const item of list) await h.transport.send('items.setProject', { itemId: item.id, projectId: projects[0]!.id })
    await h.transport.send('items.toggleDone', { id: list[0]!.id })
  })
  fireEvent.click(within(screen.getByRole('group', { name: '归属' })).getByRole('button', { name: '日常', exact: true }))
  fireEvent.click(within(screen.getByRole('region', { name: '工程' })).getByRole('button', { name: /东城项目/ }))
  await waitFor(() => expect(document.querySelector('.tb-title')).toHaveTextContent('东城项目'))
  const index = document.querySelector('.side-ctx') as HTMLElement
  for (const label of ['今天', '全部事项', '待办', '问题', '记录']) expect(within(index).getByRole('button', { name: new RegExp(label) })).toBeTruthy()
  // 工程页的当前位置只在工程项上，索引不高亮任何视图
  expect(index.querySelector('[aria-current="true"], .on')).toBeNull()
  for (const button of within(screen.getByRole('group', { name: '归属' })).getAllByRole('button')) {
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', '工程页显示该工程的全部事项')
  }
  expect(document.querySelector('.tb .tb-sub')).toHaveTextContent('2 条事项')
  fireEvent.click(screen.getByRole('button', { name: '工程操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '改名 / 归档' }))
  const manager = screen.getByRole('dialog', { name: '工程管理' })
  const target = within(manager).getByText('东城项目').closest('.project-manager-row') as HTMLElement
  expect(target).toHaveFocus()
  expect(target).toHaveAttribute('data-selected', 'true')
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.click(within(index).getByRole('button', { name: /今天/ }))
  expect(within(index).getByRole('button', { name: /今天/ })).toHaveAttribute('aria-current', 'true')
  for (const button of within(screen.getByRole('group', { name: '归属' })).getAllByRole('button')) expect(button).toBeEnabled()
  expect(hasSideCtx('project')).toBe(true)
  expect(hasSideCtx('find')).toBe(false)
  expect(hasSideCtx('settings')).toBe(false)
})

test('后台工程载入失败保留可重试状态，禁用选择与筛选；绑定失败仍主动告警', async () => {
  const retry = vi.fn()
  const data: ProjectsData = {
    enabled: true, projects: [], bindings: {}, loading: false, error: new Error('载入失败'), retry,
    mutate: async () => { throw new ClientError('BAD_FIELD', '绑定失败') },
  }
  const content = (value: ProjectsData) => <ProjectsContext.Provider value={value}>
    <ProjectSidebar active={false} selectedId={null} unassignedCount={0} onSelect={vi.fn()} />
    <ProjectPicker itemId="item" />
    <FilterPopover filter={{}} tags={[]} onChange={vi.fn()} onClear={vi.fn()} />
  </ProjectsContext.Provider>
  const view = render(content(data))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getAllByRole('status')).toHaveLength(2)
  for (const status of screen.getAllByRole('status')) {
    expect(status).toHaveTextContent('工程载入失败')
    fireEvent.click(within(status).getByRole('button', { name: '重试' }))
  }
  expect(retry).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('button', { name: '工程：载入失败' })).toBeDisabled()
  expect(screen.getByRole('combobox', { name: '按工程筛选' })).toBeDisabled()
  view.rerender(content({ ...data, error: null, projects: [{ id: 'p', name: '工程甲', sortOrder: 0,
    createdAtMs: 0, updatedAtMs: 0, archivedAtMs: null, itemCount: 0, noteCount: 0 }] }))
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByRole('combobox', { name: '按工程筛选' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: '工程：未分配' }))
  fireEvent.click(within(screen.getByRole('group', { name: '选择工程' })).getByRole('button', { name: '工程甲' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('绑定失败')
})
