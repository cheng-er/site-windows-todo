import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Item, ViewKey } from '../src/types'
import { TYPE_LABEL } from '../src/types'
import { ItemRow } from '../src/components/ItemRow'
import { ListPane } from '../src/components/ListPane'
import { composeType } from '../src/lib/list-view'
import { PhotoViewer } from '../src/components/PhotoViewer'
import { md, setToday } from '../src/lib/date'

afterEach(() => setToday(null))

const base = {
  createdBy: 'pc' as const,
  createdAtMs: 1,
  updatedAtMs: 1,
  statusUpdatedAtMs: 1,
  photos: [] as string[],
  tags: [] as string[],
  timeline: [] as Item['timeline'],
}

function item(over: Partial<Item> & Pick<Item, 'id' | 'type' | 'status' | 'text'>): Item {
  return { businessDate: '2026-08-26', ...base, ...over }
}

const rowHandlers = {
  selected: false,
  pending: false,
  selecting: false,
  checked: false,
  focusable: false,
  onSelect: vi.fn(),
  onNavigate: vi.fn(),
  onToggle: vi.fn(),
  onCheck: vi.fn(),
  onCheckRange: vi.fn(),
  onEnterMulti: vi.fn(),
  onMenu: vi.fn(),
  onFocusRow: vi.fn(),
  onOpenPhoto: vi.fn(),
}

function listProps(over: {
  view: ViewKey
  items: Item[]
  query?: string
  title?: string
}) {
  return {
    title: over.title ?? '全部',
    query: over.query ?? '',
    filter: {},
    tags: [] as string[],
    selectedId: null as string | null,
    pendingIds: new Set<string>(),
    loading: false,
    selecting: false,
    checkedIds: new Set<string>(),
    onSelect: vi.fn(),
    onNavigate: vi.fn(),
    onToggle: vi.fn(),
    onCreate: vi.fn(),
    onFilter: vi.fn(),
    onSaveFilter: vi.fn(),
    onToggleSelecting: vi.fn(),
    onSetSelecting: vi.fn(),
    onCheck: vi.fn(),
    onCheckAll: vi.fn(),
    onOpenPhoto: vi.fn(),
    onMenu: vi.fn(),
    onBatchStatus: vi.fn(),
    onBatchPriority: vi.fn(),
    onBatchMyDay: vi.fn(),
    onBatchDelete: vi.fn(),
    onBatchSaveTemplate: vi.fn(),
    quickAddNonce: 0,
    ...over,
  }
}

describe('U2 已闭环标签', () => {
  test('DONE 的问题/待办出现「已闭环」', () => {
    render(<ItemRow item={item({ id: 'd1', type: 'SITE_ISSUE', status: 'DONE', text: '已修', category: '质量' })} view="all" {...rowHandlers} />)
    expect(screen.getByText('已闭环')).toBeInTheDocument()
  })

  test('OPEN、跟进中、记录都不出现「已闭环」', () => {
    const { rerender } = render(
      <ItemRow item={item({ id: 'o1', type: 'SITE_ISSUE', status: 'OPEN', text: '未处理', category: '安全' })} view="all" {...rowHandlers} />,
    )
    expect(screen.queryByText('已闭环')).not.toBeInTheDocument()

    rerender(<ItemRow item={item({ id: 'f1', type: 'WORK_TASK', status: 'FOLLOW_UP', text: '跟进' })} view="all" {...rowHandlers} />)
    expect(screen.getByText('跟进中')).toBeInTheDocument()
    expect(screen.queryByText('已闭环')).not.toBeInTheDocument()

    rerender(<ItemRow item={item({ id: 'n1', type: 'WORK_NOTE', status: 'DONE', text: '流水' })} view="all" {...rowHandlers} />)
    expect(screen.queryByText('已闭环')).not.toBeInTheDocument()
  })
})

describe('U3 全部改流水账', () => {
  test('已闭环出现在「全部」里，不再进折叠', () => {
    render(<ListPane {...listProps({
      view: 'all',
      items: [
        item({ id: 'closed', type: 'SITE_ISSUE', status: 'DONE', text: '钢筋已整改', category: '质量' }),
        item({ id: 'open', type: 'WORK_TASK', status: 'OPEN', text: '明天浇筑' }),
      ],
    })} />)
    expect(screen.getByText('钢筋已整改')).toBeInTheDocument()
    expect(screen.getByText('明天浇筑')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /已闭环 \d/ })).not.toBeInTheDocument()
  })

  test('分节段首是日期，按业务日倒序', () => {
    setToday('2026-08-26')
    render(<ListPane {...listProps({
      view: 'all',
      items: [
        item({ id: 'older', type: 'WORK_NOTE', status: 'OPEN', text: '昨天的记录', businessDate: '2026-08-25' }),
        item({ id: 'newer', type: 'WORK_TASK', status: 'DONE', text: '今天的待办', businessDate: '2026-08-26' }),
      ],
    })} />)
    const heads = [...document.querySelectorAll('.group-head')].map(el => el.textContent)
    expect(heads).toEqual(['今天', '昨天'])
    const rows = document.querySelectorAll('.row-title')
    expect([...rows].map(el => el.textContent)).toEqual(['今天的待办', '昨天的记录'])
  })
})

describe('U4 日期章去重', () => {
  /* 1.4.4 B3：日期章改成行尾的日期段（记录行左槽留空，和勾选框同宽，左缘对齐 L5） */
  test('分节页记录行不出现日期段，左槽仍是 row-date（宽度与圆圈同一套）', () => {
    const note = item({ id: 'n', type: 'WORK_NOTE', status: 'OPEN', text: '现场记录' })
    const { rerender, container } = render(
      <ItemRow item={note} view="WORK_NOTE" dateGrouped {...rowHandlers} />,
    )
    expect(container.querySelector('.row-date')).toBeTruthy()
    expect(container.querySelector('.row-date')!.textContent).toBe('')
    expect(container.querySelector('[data-k="date"]')).toBeNull()

    rerender(<ItemRow item={note} view="WORK_NOTE" dateGrouped={false} {...rowHandlers} />)
    expect(container.querySelector('.row-date')!.textContent).toBe('')
    expect(container.querySelector('.row-meta [data-k="date"]')?.textContent).toBe(md(note.businessDate))
  })

  test('搜索结果不分节，记录行仍然出现日期章', () => {
    render(<ListPane {...listProps({
      view: 'all',
      query: '流水',
      title: '搜索',
      items: [item({ id: 'n', type: 'WORK_NOTE', status: 'OPEN', text: '流水账一条' })],
    })} />)
    expect(document.querySelector('.row-meta [data-k="date"]')?.textContent).toBe(md('2026-08-26'))
    expect(screen.getByText('流水账一条')).toBeInTheDocument()
    expect(document.querySelector('.group-head')).toBeNull()
  })
})

describe('U5 照片查看器滚轮缩放', () => {
  const photo = item({
    id: 'p1',
    type: 'WORK_TASK',
    status: 'OPEN',
    text: '裂缝照片',
    photos: ['2026-08-25/原图/p1/01.jpg', '2026-08-25/原图/p1/02.jpg'],
  })

  const scaleOf = () => Number(document.querySelector('.viewer-stage')!.getAttribute('data-scale'))

  test('滚轮向上比例变大且不越上限', () => {
    render(<PhotoViewer item={photo} index={0} onIndex={vi.fn()} onClose={vi.fn()} onExport={vi.fn()} />)
    const stage = document.querySelector('.viewer-stage')!
    expect(scaleOf()).toBe(1)
    fireEvent.wheel(stage, { deltaY: -120, clientX: 40, clientY: 40 })
    const up = scaleOf()
    expect(up).toBeGreaterThan(1)
    for (let i = 0; i < 40; i++) fireEvent.wheel(stage, { deltaY: -400, clientX: 40, clientY: 40 })
    expect(scaleOf()).toBeLessThanOrEqual(8)
    expect(scaleOf()).toBe(8)
  })

  test('滚轮向下到适应窗口后不再继续缩小', () => {
    render(<PhotoViewer item={photo} index={0} onIndex={vi.fn()} onClose={vi.fn()} onExport={vi.fn()} />)
    const stage = document.querySelector('.viewer-stage')!
    fireEvent.wheel(stage, { deltaY: -200, clientX: 40, clientY: 40 })
    expect(scaleOf()).toBeGreaterThan(1)
    for (let i = 0; i < 40; i++) fireEvent.wheel(stage, { deltaY: 400, clientX: 40, clientY: 40 })
    expect(scaleOf()).toBe(1)
  })

  test('缩略图条上的滚轮不改变比例', () => {
    render(<PhotoViewer item={photo} index={0} onIndex={vi.fn()} onClose={vi.fn()} onExport={vi.fn()} />)
    const stage = document.querySelector('.viewer-stage')!
    fireEvent.wheel(stage, { deltaY: -160, clientX: 40, clientY: 40 })
    const zoomed = scaleOf()
    expect(zoomed).toBeGreaterThan(1)
    fireEvent.wheel(document.querySelector('.viewer-strip')!, { deltaY: -200, clientX: 40, clientY: 40 })
    expect(scaleOf()).toBe(zoomed)
  })
})

describe('V1 关掉原生图片拖放', () => {
  test('PhotoViewer 渲染出的 img 带 draggable=false', () => {
    render(<PhotoViewer item={item({
      id: 'p1',
      type: 'WORK_TASK',
      status: 'OPEN',
      text: '裂缝照片',
      photos: ['2026-08-25/原图/p1/01.jpg', '2026-08-25/原图/p1/02.jpg'],
    })} index={0} onIndex={vi.fn()} onClose={vi.fn()} onExport={vi.fn()} />)
    const imgs = screen.getAllByRole('img')
    expect(imgs.length).toBeGreaterThan(0)
    for (const img of imgs) expect(img).toHaveAttribute('draggable', 'false')
  })
})

describe('v3 墨色焦点圈与复合输入框例外', () => {
  const css = readFileSync(join(process.cwd(), 'app/src/styles/app.css'), 'utf8')

  test('全局 :focus-visible 统一为焦点环色（1.4.4 --ring）2px，外扩 2px', () => {
    expect(css).toMatch(/:focus-visible \{ outline: 2px solid var\(--ring\); outline-offset: 2px;[^}]*\}/)
  })

  test('有容器焦点表达的裸输入框去掉内层圈', () => {
    expect(css).not.toContain('.composer-box')
    expect(css).toContain('.detail-title textarea:focus-visible')
    expect(css).toContain('.step-row input:focus-visible')
    /* 只截到这条规则自己的 `}` 为止。原来是 slice 到文件末尾——
       将来别处只要出现一句 box-shadow: none，这条断言就白站岗了：
       三个选择器还在、声明被改成 var(--ring) 也照样绿。 */
    const start = css.indexOf('.detail-title textarea:focus-visible')
    const rule = css.slice(start, css.indexOf('}', start) + 1)
    expect(rule).toMatch(/box-shadow:\s*none/)
  })
})

describe('V3 提示语从 composeType 推导', () => {
  const views: ViewKey[] = [
    'myday', 'today', 'plan', 'all', 'SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE',
  ]

  test('七个视图 placeholder 都等于 添加 + TYPE_LABEL[composeType(view)]', () => {
    for (const view of views) {
      const want = `添加${TYPE_LABEL[composeType(view)]}`
      const { unmount } = render(<ListPane {...listProps({ view, items: [] })} />)
      expect(screen.getByRole('textbox')).toHaveAttribute('placeholder', want)
      unmount()
    }
  })

  test('全部页是「添加待办」——流水账页默默建待办，这次疑问的原点', () => {
    render(<ListPane {...listProps({ view: 'all', items: [] })} />)
    expect(screen.getByRole('textbox')).toHaveAttribute('placeholder', '添加待办')
    expect(composeType('all')).toBe('WORK_TASK')
  })
})
