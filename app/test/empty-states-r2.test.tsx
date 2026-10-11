import { render, screen, fireEvent } from '@testing-library/react'
import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { StatsView } from '../src/components/StatsView'
import { QuadView } from '../src/components/QuadView'
import { ListPane } from '../src/components/ListPane'
import { createMockTransport } from '../src/lib/mock-transport'
import { setToday, today } from '../src/lib/date'
import type { Item } from '../src/types'

beforeEach(() => { setToday('2026-09-30'); Element.prototype.scrollIntoView = () => {} })
afterEach(() => { setToday(null); vi.restoreAllMocks() })

test('统计2→3条边界：2条无KPI/图表，3条才显示', async () => {
  const items = await createMockTransport({scenario:'normal',net:'instant',today}).send('items.list',{}) as Item[]
  const view=render(<StatsView items={items.slice(0,2)}/>);
  expect(screen.getByText('还没有足够的数据')).toBeInTheDocument()
  expect(view.container.querySelector('.kpi')).toBeNull()
  expect(view.container.querySelector('.chart-card')).toBeNull()
  view.rerender(<StatsView items={items.slice(0,3)}/>);
  expect(screen.queryByText('还没有足够的数据')).toBeNull()
  expect(screen.getByText('完成率')).toBeInTheDocument()
  expect(view.container.querySelector('.kpi')).not.toBeNull()
  expect(view.container.querySelector('.chart-card')).not.toBeNull()
})

const listProps=():ComponentProps<typeof ListPane>=>({view:'myday',title:'我的一天',variant:'myday',items:[],query:'',filter:{},tags:[],
  selectedId:null,pendingIds:new Set(),loading:false,selecting:false,checkedIds:new Set(),quickAddNonce:0,
  onSelect:vi.fn(),onNavigate:vi.fn(),onToggle:vi.fn(),onCreate:vi.fn(),onFilter:vi.fn(),onSaveFilter:vi.fn(),
  onToggleSelecting:vi.fn(),onSetSelecting:vi.fn(),onCheck:vi.fn(),onCheckAll:vi.fn(),onOpenPhoto:vi.fn(),onMenu:vi.fn(),
  onBatchSaveTemplate:vi.fn(),onBatchStatus:vi.fn(),onBatchPriority:vi.fn(),onBatchMyDay:vi.fn(),onBatchDelete:vi.fn(),
  myday:{day:'2026-10-01',isToday:false,lede:null,firstUse:false,carried:[],onCarryAll:vi.fn(),newItems:[],onAddNew:vi.fn(),doneList:[],logs:[]}})

test('非当天空态显示这一天没有安排，隐藏要做/筛选/多选', () => {
  render(<ListPane {...listProps()}/>);
  expect(screen.getByText('这一天没有安排')).toBeInTheDocument()
  /* 1.4.4 B3：侧栏月历撤掉，提示改指向日历页 */
  expect(screen.getByText('可在「日历」里点日期，切换要看的日子。')).toBeInTheDocument()
  expect(screen.queryByText('要做')).toBeNull()
  expect(screen.queryByRole('button',{name:/筛选|多选/})).toBeNull()
})

test('筛选零结果：无要做标题，保留筛选与清除条件入口', () => {
  const props=listProps();props.filter={priority:'high'};
  render(<ListPane {...props}/>);
  expect(screen.getByText('没有符合条件的事项')).toBeInTheDocument()
  expect(screen.queryByText('要做')).toBeNull()
  expect(screen.getByRole('button',{name:/筛选/})).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button',{name:'清除条件'}));expect(props.onFilter).toHaveBeenCalledWith({})
})

const quadProps=(items:Item[]):ComponentProps<typeof QuadView>=>({items,domain:'all',selectedId:null,pendingIds:new Set(),client:null,
  onSelect:vi.fn(),onNavigate:vi.fn(),onToggle:vi.fn(),onMenu:vi.fn(),onPriority:vi.fn(),onPlan:vi.fn(),toast:vi.fn()})
test('有事项时四象限空格留白；无事项时不显示体检', async () => {
  const items=await createMockTransport({scenario:'normal',net:'instant',today}).send('items.list',{}) as Item[]
  const item=items.find(x=>x.type==='WORK_TASK'&&x.status==='OPEN')!;
  const view=render(<QuadView {...quadProps([item])}/>);
  const empty=view.container.querySelectorAll('.qc-empty');expect(empty.length).toBe(3)
  for(const cell of empty){expect(cell.textContent).toBe('');expect(cell.childElementCount).toBe(0)}
  view.rerender(<QuadView {...quadProps([])}/>);
  expect(screen.queryByText(/体检/)).toBeNull()
  expect(view.container.querySelector('.chk-box,.chk-line')).toBeNull()
})
