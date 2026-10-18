/* 「今天做完的」时区回归（1.6 段 3 · 合并修复的回归测试）。
 *
 * 场景：电脑系统时区是太平洋时间，闪记设置里的业务时区是北京时间。
 * 一条北京时间当天早上 9 点完成、截止为今天的事项，必须进「今天」视图的
 * 「今天做完的」组。core 的 inDayDone 不传 zone 时按系统时区换算，会算成前一天——
 * 这正是不带 zone 的调用错的地方，也钉住了 table-model 必须走 app 的包装。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { businessDateTimeParts } from '../src/lib/business-date'
import { inDayDone as businessInDayDone } from '../src/lib/item'
import {
  groupTodayItems, todayPools,
} from '../src/lib/table-model'
import {
  businessDateTimeParts as coreDateTimeParts,
} from '@core/domain/date.ts'
import { inDayDone as coreInDayDone } from '@core/domain/day-pools.ts'
import { ItemTable } from '../src/components/table/ItemTable'
import { setToday } from '../src/lib/date'
import type { Item } from '../src/types'

const DAY = '2026-10-17'
const PACIFIC = 'America/Los_Angeles'
const BEIJING = 'Asia/Shanghai'
/* 北京时间 2026-10-17 09:00 = UTC 01:00，太平洋时间还是 10-16 18:00。 */
const INSTANT = Date.parse('2026-10-17T01:00:00Z')

const priorTZ = process.env.TZ
beforeAll(() => { process.env.TZ = PACIFIC })
afterAll(() => { process.env.TZ = priorTZ ?? BEIJING })

const item: Item = {
  id: 'tz-done-1',
  type: 'WORK_TASK',
  status: 'DONE',
  text: '北京时间早上做完的',
  businessDate: '2026-10-16',
  dueAt: DAY,
  createdBy: 'pc',
  createdAtMs: INSTANT - 86_400_000,
  updatedAtMs: INSTANT,
  statusUpdatedAtMs: INSTANT,
  photos: [],
  tags: [],
  manualUrgent: false,
  domain: 'work',
  timeline: [],
  steps: [],
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  setToday(DAY)
  window.api = {
    businessZone: () => BEIJING,
    request: vi.fn(),
    subscribe: () => () => {},
  } as never
})

afterEach(() => {
  cleanup()
  setToday(null)
  delete window.api
  vi.restoreAllMocks()
})

describe('太平洋系统时区 + 北京业务时区：北京时间当天完成算「今天做完的」', () => {
  test('前提：同一时刻的系统业务日是 10-16，设置里的业务日是 10-17', () => {
    expect(new Date(INSTANT).getDate()).toBe(16)
    // core 不带 zone：按系统时区（太平洋）→ 10-16；app 的 businessDateTimeParts 显式带北京
    expect(coreDateTimeParts(INSTANT).date).toBe('2026-10-16')
    expect(coreDateTimeParts(INSTANT, BEIJING).date).toBe(DAY)
    expect(businessDateTimeParts(INSTANT).date).toBe(DAY)
  })

  test('core 不带 zone 会算错；带 zone 和 app 的包装都算对', () => {
    // 不带 zone：按渲染进程的系统时区（太平洋）换算 → 10-16，落不进今天
    expect(coreInDayDone(item, DAY)).toBe(false)
    expect(coreInDayDone(item, DAY, BEIJING)).toBe(true)
    expect(businessInDayDone(item, DAY)).toBe(true)
  })

  test('todayPools / groupTodayItems：落进「今天做完的」组', () => {
    const pools = todayPools([item], DAY)
    expect(pools.done.map(i => i.id)).toEqual([item.id])
    const groups = groupTodayItems(pools, null)
    const done = groups.find(g => g.key === 'today-done')!
    expect(done.label).toBe('今天做完的')
    expect(done.rows.map(i => i.id)).toEqual([item.id])
  })

  test('「今天」视图 DOM：组头计数 1，展开后能看到这一行', async () => {
    render(
      <div className="sheet">
        <ItemTable
          viewKey="today" dayView title="今天" items={[item]} domain="work" tags={[]} filter={{}}
          selectedId={null} pendingIds={new Set()} loading={false} selecting={false}
          checkedIds={new Set()} quickAddNonce={0}
          prefs={{ hidden: [], widths: {}, sort: null, group: 'none' }}
          onSavePrefs={() => {}} onNavigate={() => {}} onToggle={() => {}} onCreate={() => {}}
          onFilter={() => {}} onToggleSelecting={() => {}} onSetSelecting={() => {}}
          onCheck={() => {}} onCheckAll={() => {}} onMenu={() => {}} onOpenPhoto={() => {}}
          onPatch={() => {}} onStatus={() => {}} onDomain={() => {}} onDates={async () => true}
          onBatchStatus={() => {}} onBatchPriority={() => {}} onBatchMyDay={() => {}}
          onBatchDelete={() => {}}
        />
      </div>,
    )
    const doneGroup = [...document.querySelectorAll<HTMLElement>('.item-table tr.it-grp')]
      .find(g => g.textContent?.includes('今天做完的'))!
    expect(doneGroup.textContent).toContain('1')
    // 默认收起；展开后行在
    expect(document.querySelector('tr[data-item-id="tz-done-1"]')).toBeNull()
    fireEvent.click(doneGroup.querySelector('.it-gbtn')!)
    await waitFor(() =>
      expect(document.querySelector('tr[data-item-id="tz-done-1"]')).toBeTruthy())
  })

  test('防回退：table-model 不能改回直接 import core 的 inDayDone', () => {
    const source = readFileSync(join(process.cwd(), 'app/src/lib/table-model.ts'), 'utf8')
    // 必须走带 businessZone() 的包装
    expect(source).toMatch(/import \{ inDayDone \} from '\.\/item'/)
    // 不许从 core 的 day-pools 里再拿一个不带 zone 的 inDayDone
    expect(source).not.toMatch(
      /import\s*\{[^}]*\binDayDone\b[^}]*\}\s*from\s*'@core\/domain\/day-pools\.ts'/,
    )
  })
})
