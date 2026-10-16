/* 1.4.3 修复B · 主窗口跨零点自动换到新的一天
 *
 * 业务日按墙上时间算（固定 +08:00，core todayKey）。假时钟把 Date.now 钉住，
 * 换日的三条路径都验：到点的零点定时器、睡眠/休眠把定时器漏跑后的
 * visibilitychange / focus 校准、以及什么事件都不来时 ≤60 秒的兜底轮询。
 * 断言全落 DOM 与 window.api 调用计数，不碰组件内部状态。 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import App from '../src/App'
import { setToday, today, todayIsOverridden } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'
import type { UiPrefs } from '../src/lib/ui-prefs'

/* 钉在 10-08 23:59:30（+08:00）：30 秒后业务日变成 10-09 */
const T0 = '2026-10-08T23:59:30+08:00'

let calls: string[] = []
let subCalls = 0
let transport: ReturnType<typeof createMockTransport>
let searchErrorObserver: MutationObserver | undefined

const flush = async (ms = 1): Promise<void> => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

const docVis = (state: 'visible' | 'hidden'): void => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

const greet = (): string => document.querySelector('.greet')?.textContent ?? ''
const countCalls = (m: string): number => calls.filter(c => c === m).length

/* 「全部·按计划排」里，这一行落在哪个分组标题下 */
const bucketOfId = (id: string): string | null =>
  document.querySelector(`[data-item-id="${id}"]`)?.parentElement
    ?.querySelector('.group-head')?.textContent ?? null

/* 1.4.4 B3：侧栏月历撤掉，手动选日改走日历页——切到日历，点本月第 n 天的日期数字回到我的一天 */
const railBtn = (name: string): HTMLElement =>
  within(screen.getByRole('navigation', { name: '页面' })).getByRole('button', { name })
async function pickDay(n: string): Promise<void> {
  fireEvent.click(railBtn('日历'))
  await flush()
  fireEvent.click(screen.getByRole('button', { name: `在我的一天查看 10 月 ${n} 日` }))
  await flush()
}

async function mountApp(
  prefs: UiPrefs,
  items: { text: string; p?: Record<string, unknown> }[] = [],
): Promise<Item[]> {
  calls = []; subCalls = 0
  transport = createMockTransport({ scenario: 'empty', net: 'instant', today })
  const made: Item[] = []
  for (const it of items) {
    const r = await transport.send('items.create', { type: 'WORK_TASK', text: it.text, ...(it.p ?? {}) }) as { item: Item }
    made.push(r.item)
  }
  window.api = {
    request: async (method, params) => {
      calls.push(method)
      switch (method) {
        case 'app.startupStatus': return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
        case 'app.getUiState': return { ok: true, value: { prefs, warning: null } }
        case 'app.setUiState': return { ok: true, value: {} }
        case 'sync.settings': return { ok: true, value: { enabled: false } }
        case 'sync.status': return { ok: true, value: { running: false } }
        case 'remote.status': return { ok: true, value: { running: false } }
        case 'assist.available': return { ok: true, value: { fast: false, deep: false } }
        case 'reminders.unanswered': return { ok: true, value: [] }
        case 'capture.settings': return { ok: true, value: { accelerator: 'Ctrl+Alt+Space', status: 'ok' } }
        case 'widget.settings': return { ok: true, value: { accelerator: 'Ctrl+Alt+D', status: 'ok' } }
        default:
          try { return { ok: true, value: await transport.send(method, params) } }
          catch (e) { return { ok: false, code: 'ERR', message: String(e) } }
      }
    },
    subscribe: cb => { subCalls++; return transport.onChange(cb) },
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
    onUiWarning: () => () => {},
    onOpenMyDay: () => () => {},
  }
  render(<App />)
  for (let i = 0; i < 40 && !document.querySelector('.listpane-rows'); i++) await flush()
  return made
}

beforeEach(() => {
  vi.useFakeTimers()
  Element.prototype.scrollIntoView = function () {}
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})

afterEach(() => {
  searchErrorObserver?.disconnect()
  searchErrorObserver = undefined
  delete window.api
  setToday(null)
  delete (document as { visibilityState?: string }).visibilityState
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('零点定时器到点', () => {
  test('「今天」分组换到新日期；昨天截止未完成进逾期；四象限按新的明天算', async () => {
    vi.setSystemTime(T0)
    const [over, due, later] = await mountApp({ page: 'all', view: 'plan' }, [
      { text: '昨天截止的', p: { dueAt: '2026-10-07' } },
      { text: '今天截止的', p: { dueAt: '2026-10-08' } },
      { text: '明天截止的', p: { dueAt: '2026-10-09' } },
    ])
    expect(bucketOfId(over!.id)).toBe('已逾期')
    expect(bucketOfId(due!.id)).toBe('今天')
    expect(bucketOfId(later!.id)).toBe('明天')

    await flush(31_000) // 越过 +08:00 零点
    expect(bucketOfId(over!.id)).toBe('已逾期')
    expect(bucketOfId(due!.id)).toBe('已逾期')  // 昨天的截止 → 逾期
    expect(bucketOfId(later!.id)).toBe('今天')  // 明天 → 今天
  })

  test('四象限「紧急」按新日期的后天判断', async () => {
    vi.setSystemTime(T0)
    const [it] = await mountApp({ page: 'myday', mydayView: 'quad' }, [
      { text: '大后天截止的', p: { dueAt: '2026-10-11' } },
    ])
    /* 10-08 看 10-11：截止 > 后天 → 不紧急，在右下 q4（四象限 v4：紧急 = 后天及以前） */
    for (let i = 0; i < 20 && !document.querySelector('.qc4'); i++) await flush()
    expect(document.querySelector(`.qc4.q4 [data-item-id="${it!.id}"]`)).not.toBeNull()

    await flush(31_000)
    /* 10-09 看 10-11：截止 = 后天 → 紧急，挪到左下 q3 */
    expect(document.querySelector(`.qc4.q3 [data-item-id="${it!.id}"]`)).not.toBeNull()
    expect(document.querySelector(`.qc4.q4 [data-item-id="${it!.id}"]`)).toBeNull()
  })
})

describe('定时器漏跑后的校准', () => {
  test('睡眠把零点定时器跳过去：恢复可见或聚焦时立即换日', async () => {
    vi.setSystemTime(T0)
    await mountApp({ page: 'myday' }, [{ text: '今天的事', p: { myDayDate: '2026-10-08' } }])
    expect(greet()).toContain('10月8日')

    /* 睡眠：时钟直接拨到次日上午，定好的零点回调在虚拟时间里没跑过 */
    vi.setSystemTime('2026-10-09T09:00:00+08:00')
    await flush()
    expect(greet()).toContain('10月8日') // 还没换，等一个事件

    act(() => { docVis('hidden'); docVis('visible') })
    expect(greet()).toContain('10月9日')

    /* 再过一天，这次靠窗口聚焦校准 */
    vi.setSystemTime('2026-10-10T08:00:00+08:00')
    await flush()
    expect(greet()).toContain('10月9日')
    act(() => { window.dispatchEvent(new Event('focus')) })
    await flush()
    expect(greet()).toContain('10月10日')
  })

  test('什么事件都不来：兜底轮询 ≤60 秒内换日', async () => {
    vi.setSystemTime('2026-10-08T10:00:00+08:00') // 白天挂载，零点定时器在 14 小时外
    await mountApp({ page: 'myday' })
    expect(greet()).toContain('10月8日')

    /* 睡眠/休眠直接把墙上时间带到次日上午；零点定时器没走过 */
    vi.setSystemTime('2026-10-09T08:00:00+08:00')
    await flush()
    expect(greet()).toContain('10月8日')
    await flush(60_000)
    expect(greet()).toContain('10月9日')
  })
})

describe('手动选日与跟随今天', () => {
  test('手动选过的日期跨零点不动；跟随今天的视图照常换日', async () => {
    vi.setSystemTime(T0)
    await mountApp({ page: 'myday' })
    expect(greet()).toContain('10月8日')

    await flush(31_000)
    expect(greet()).toContain('10月9日') // 跟随今天 → 新的一天

    /* 手动选 10-07：选中日与「回到今天」标记都按它走 */
    await pickDay('7')
    expect(greet()).toContain('10月7日')
    expect(screen.getByRole('button', { name: '回到今天' })).toBeTruthy()

    /* 墙上时间又过一天：手动选日保持不动，「今天」标记挪到 10-10 */
    vi.setSystemTime('2026-10-10T08:00:00+08:00')
    act(() => { window.dispatchEvent(new Event('focus')) })
    await flush()
    expect(greet()).toContain('10月7日')
    expect(screen.getByRole('button', { name: '回到今天' })).toBeTruthy()
    /* 「今天」标记挪到 10-10：日历页的今天格是 10 号；切回我的一天仍停在手动选的 10-07 */
    fireEvent.click(railBtn('日历'))
    await flush()
    expect(document.querySelector('.cd.t .dn-go')?.getAttribute('aria-label')).toBe('在我的一天查看 10 月 10 日')
    fireEvent.click(railBtn('我的一天'))
    await flush()
    expect(greet()).toContain('10月7日')

    /* 点「回到今天」回到跟随模式，显示新的业务日 */
    fireEvent.click(screen.getByRole('button', { name: '回到今天' }))
    expect(greet()).toContain('10月10日')
  })
})

describe('不重建后端、不发多余请求', () => {
  test('跨零点 client 不重建，也不额外发全量请求', async () => {
    vi.setSystemTime(T0)
    const [due] = await mountApp({ page: 'all', view: 'plan' }, [
      { text: '今天截止的', p: { dueAt: '2026-10-08' } },
    ])
    for (let i = 0; i < 20 && bucketOfId(due!.id) !== '今天'; i++) await flush()
    const baseSubs = subCalls
    const baseCalls = calls.length

    await flush(31_000)
    expect(bucketOfId(due!.id)).toBe('已逾期') // 换日确实发生了
    expect(subCalls).toBe(baseSubs)            // client/transport 没有重建
    /* 期间只允许 remote.status 这类既有周期轮询；items/filters 全量重拉为零 */
    const extra = calls.slice(baseCalls)
    expect(extra).not.toContain('items.list')
    expect(extra).not.toContain('filters.list')
    expect(extra).not.toContain('templates.list')
    expect(extra.every(m => m === 'remote.status')).toBe(true)
  })

  test('同一天里的可见性、聚焦、轮询：不换日、不查库', async () => {
    vi.setSystemTime('2026-10-08T10:00:00+08:00')
    await mountApp({ page: 'myday' }, [{ text: '今天的事', p: { myDayDate: '2026-10-08' } }])
    expect(greet()).toContain('10月8日')
    const baseSubs = subCalls
    const baseList = countCalls('items.list')

    act(() => { docVis('visible') })
    await flush(90_000) // 三次兜底轮询 + 既有 remote.status 轮询
    expect(greet()).toContain('10月8日')
    expect(subCalls).toBe(baseSubs)
    expect(countCalls('items.list')).toBe(baseList)

    act(() => { window.dispatchEvent(new Event('focus')) })
    await flush()
    expect(greet()).toContain('10月8日')
    /* focus 后 items.list 至多 +1：那是既有的「聚焦对账」invalidate('manual')，与日切无关 */
    expect(countCalls('items.list')).toBeLessThanOrEqual(baseList + 1)
  })
})

describe('注入的「今天」优先于墙上时间', () => {
  test('setToday 注入的日期：跨零点不被墙上时间顶掉', async () => {
    vi.setSystemTime(T0)
    setToday('2026-10-05')
    await mountApp({ page: 'myday' })
    expect(greet()).toContain('10月5日')

    await flush(31_000) // 越过零点
    vi.setSystemTime('2026-10-10T09:00:00+08:00')
    act(() => { window.dispatchEvent(new Event('focus')) })
    await flush()
    expect(greet()).toContain('10月5日')
  })

  test('DevPanel 里选过的日期：跨零点不被墙上时间顶掉', async () => {
    vi.setSystemTime(T0)
    await mountApp({ page: 'myday' })
    fireEvent.click(screen.getByText(/状态开关/))
    for (let i = 0; i < 40 && !document.querySelector('.devpanel input[type="date"]'); i++) await flush()
    const input = document.querySelector<HTMLInputElement>('.devpanel input[type="date"]')
    expect(input).not.toBeNull()
    fireEvent.change(input!, { target: { value: '2026-10-05' } })
    expect(greet()).toContain('10月5日')

    await flush(31_000) // 越过零点
    expect(greet()).toContain('10月5日')
  })
})

describe('假数据后端', () => {
  test('没有桥时走 mock：跨零点后 seed 的「今天」挪到昨天、新建落在新一天', async () => {
    vi.setSystemTime(T0)
    /* 不装 window.api → createBackend 走 mock 分支；scenario=normal 的种子里
     * businessDate=today() 的事项落在「今天」标题下 */
    render(<App />)
    for (let i = 0; i < 40 && !document.querySelector('.listpane-rows'); i++) await flush()
    fireEvent.click(screen.getByRole('button', { name: '全部事项' }))
    for (let i = 0; i < 20 && !document.querySelector('.group-head'); i++) await flush()
    const seedRow = [...document.querySelectorAll('[data-item-id]')]
      .find(el => el.parentElement?.querySelector('.group-head')?.textContent === '今天')
    expect(seedRow).toBeTruthy()

    await flush(31_000) // 越过零点：种子的 10-08 应挪到「昨天」
    expect(seedRow!.parentElement?.querySelector('.group-head')?.textContent).toBe('昨天')

    /* 新建一条：mock 的 items.create 用 choice.today() 写 businessDate，
     * 必须读到新日期 → 落在「今天」标题下（闭包写死的话会落到「昨天」） */
    const input = document.querySelector<HTMLInputElement>('.composer input')
    expect(input).not.toBeNull()
    fireEvent.change(input!, { target: { value: '零点之后新记的' } })
    fireEvent.keyDown(input!, { key: 'Enter' })
    for (let i = 0; i < 20; i++) {
      await flush()
      const row = [...document.querySelectorAll('[data-item-id]')]
        .find(el => el.textContent?.includes('零点之后新记的'))
      if (row) { expect(row.parentElement?.querySelector('.group-head')?.textContent).toBe('今天'); break }
      if (i === 19) throw new Error('新建的事项没有出现在列表里')
    }
  })
})

/* r1 · I1：首次日期窗搜索在零点前发出、零点后回包——光 invalidate 只会
 * 复用在途 promise（query-core fetch 开头直接 return），旧日结果落进
 * 新日缓存还被标成新鲜，之后不再补查。日切必须先取消（revert 回
 * pending、无错误态）再失效，活跃查询才会按新日重发一次。
 * 边界日期取窗口下缘：7d 窗口含 [今天-6, 今天]，10-08 含 10-02、
 * 10-09 不含；30d 窗口含 [今天-29, 今天]，10-08 含 09-09、10-09 不含。 */
describe('日切时搜索查询的在途处理', () => {
  test.each([
    ['近 7 天', '7d', '2026-10-02'],
    ['近 30 天', '30d', '2026-09-09'],
  ] as const)('「%s」已有成功缓存：日切仅补查一次、移除旧边界命中', async (label, key, biz) => {
    vi.setSystemTime(T0)
    const [item] = await mountApp({ page: 'myday' }, [{ text: `已缓存${key}边界` }])
    item!.businessDate = biz
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    fireEvent.change(screen.getByRole('textbox', { name: '搜索事项' }), { target: { value: `已缓存${key}` } })
    await flush(10)
    fireEvent.click(screen.getByRole('button', { name: label }))
    await flush(10)
    expect(document.querySelector('.hit')).not.toBeNull()
    const searches = countCalls('items.search')
    const lists = countCalls('items.list')
    const subs = subCalls
    await flush(31_000)
    await flush(50) // 日切 effect 的取消/失效 promise 与 Query 通知落定
    expect(today()).toBe('2026-10-09')
    expect(document.querySelector('.hit')).toBeNull()
    expect(countCalls('items.search')).toBe(searches + 1)
    expect(countCalls('items.list')).toBe(lists)
    expect(subCalls).toBe(subs)
  })

  test('非活跃日期窗：午夜不请求，切回后只补查一次', async () => {
    vi.setSystemTime(T0)
    await mountApp({ page: 'myday' }, [{ text: '非活跃日期窗事项' }])
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    fireEvent.change(screen.getByRole('textbox', { name: '搜索事项' }), { target: { value: '非活跃日期窗' } })
    await flush(10)
    fireEvent.click(screen.getByRole('button', { name: '近 7 天' }))
    await flush(10)
    fireEvent.click(screen.getByRole('button', { name: '全部时间' }))
    await flush(10)
    const searches = countCalls('items.search')
    await flush(31_000)
    expect(countCalls('items.search')).toBe(searches)
    fireEvent.click(screen.getByRole('button', { name: '近 7 天' }))
    await flush(10)
    expect(countCalls('items.search')).toBe(searches + 1)
  })

  /* 把 window.api.request 包一层：首个 since=key 的 items.search
   * 挂住不放行，由 release 手动放包，模拟跨零点在途。 */
  const holdSearch = (key: string): { release: () => (() => void) | undefined } => {
    const orig = window.api!.request
    let release: (() => void) | undefined
    let held = false
    window.api!.request = async (method, params) => {
      const r = await orig(method, params)
      if (method === 'items.search' && (params as { since?: string }).since === key && !held) {
        held = true
        await new Promise<void>(res => { release = res })
      }
      return r
    }
    return { release: () => release }
  }

  test.each([
    ['近 7 天', '7d', '2026-10-02'],
    ['近 30 天', '30d', '2026-09-09'],
  ] as const)('「%s」首次搜索在途跨零点：取消旧回包、按新日补查一次、不出错误态', async (label, key, biz) => {
    vi.setSystemTime('2026-10-08T23:59:59+08:00')
    const made = await mountApp({ page: 'myday' }, [{ text: '在途边界事项' }])
    made[0]!.businessDate = biz // 旧日窗口下缘命中、新日窗口越出
    const hold = holdSearch(key)
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    fireEvent.change(screen.getByRole('textbox', { name: '搜索事项' }), { target: { value: '在途边界' } })
    await flush(10)
    fireEvent.click(screen.getByRole('button', { name: label }))
    for (let i = 0; i < 20 && !hold.release(); i++) await flush(10)
    const release = hold.release()
    expect(release).toBeTypeOf('function') // 该窗的首次搜索确实在途
    const searches = countCalls('items.search')
    const fullLists = ['items.list', 'filters.list', 'templates.list'].map(countCalls)
    const searchErrors: string[] = []
    // 记录整个日切期间插入或移除的错误提示，避免只检查最终 DOM 漏掉闪烁。
    searchErrorObserver = new MutationObserver(records => {
      for (const record of records) {
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (/搜索没有完成|重试/.test(node.textContent ?? '')) searchErrors.push(node.textContent!)
        }
      }
    })
    searchErrorObserver.observe(document.querySelector('.find-body')!, { childList: true, subtree: true })

    await flush(1_100) // 越过 +08:00 零点
    await flush(50)
    expect(today()).toBe('2026-10-09')
    await act(async () => { release!() })
    await flush(100)

    /* 旧日回包不得进缓存：命中已越出新日窗口，必须消失；
     * 同一活跃查询整好补查一次；取消不能留下错误态。 */
    expect(document.querySelector('.hit')).toBeNull()
    expect(countCalls('items.search')).toBe(searches + 1)
    expect(['items.list', 'filters.list', 'templates.list'].map(countCalls)).toEqual(fullLists)
    expect(searchErrors).toEqual([])
    expect(screen.queryByText(/搜索没有完成/)).toBeNull()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })

  test('「全部时间」搜索在途跨零点：不取消也不补查，回包照常生效', async () => {
    vi.setSystemTime('2026-10-08T23:59:59+08:00')
    /* 查询词须独立：模块级 QueryClient 跨用例共享缓存，沿用上一例的词
     * 会因 stamp 相同被判新鲜，'all' 搜索根本不发出、在途无从谈起。 */
    const made = await mountApp({ page: 'myday' }, [{ text: '全时在途事项' }])
    made[0]!.businessDate = '2026-10-02'
    const hold = holdSearch('all')
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    fireEvent.change(screen.getByRole('textbox', { name: '搜索事项' }), { target: { value: '全时在途' } })
    for (let i = 0; i < 20 && !hold.release(); i++) await flush(10)
    const release = hold.release()
    expect(release).toBeTypeOf('function')
    const searches = countCalls('items.search')

    await flush(1_100)
    await flush(50)
    await act(async () => { release!() })
    await flush(100)

    expect(countCalls('items.search')).toBe(searches) // all 与时间无关，不动
    expect(document.querySelector('.hit')).not.toBeNull()
  })
})

describe('卸载重挂与「今天」来源', () => {
  test('无人工覆写时重挂：App 自身同步的「今天」不算钉住，跨零点照常换日', async () => {
    vi.setSystemTime(T0)
    await mountApp({ page: 'myday' })
    expect(greet()).toContain('10月8日')
    expect(todayIsOverridden()).toBe(false) // App 镜像不能被认成人工覆写
    cleanup() // 故意不再 setToday(null)：App 写过的自身同步值必须随卸载清掉
    vi.setSystemTime('2026-10-09T08:00:00+08:00')
    expect(today()).toBe('2026-10-09') // 卸载后没有旧日镜像残留
    vi.setSystemTime(T0)
    render(<App />)
    for (let i = 0; i < 40 && !document.querySelector('.listpane-rows'); i++) await flush()
    expect(greet()).toContain('10月8日')

    await flush(31_000) // 越过零点
    expect(greet()).toContain('10月9日')
  })

  test('DevPanel 人工覆写跨重挂仍优先：钉住的「今天」不跟墙上时间走', async () => {
    vi.setSystemTime(T0)
    await mountApp({ page: 'myday' })
    fireEvent.click(screen.getByText(/状态开关/))
    for (let i = 0; i < 40 && !document.querySelector('.devpanel input[type="date"]'); i++) await flush()
    const input = document.querySelector<HTMLInputElement>('.devpanel input[type="date"]')
    expect(input).not.toBeNull()
    fireEvent.change(input!, { target: { value: '2026-10-05' } })
    expect(greet()).toContain('10月5日')

    cleanup() // 人工覆写留在模块态，重挂继续生效
    expect(todayIsOverridden()).toBe(true)
    render(<App />)
    for (let i = 0; i < 40 && !document.querySelector('.listpane-rows'); i++) await flush()
    expect(greet()).toContain('10月5日')

    await flush(31_000) // 越过零点仍不被顶掉
    expect(greet()).toContain('10月5日')
  })
})
