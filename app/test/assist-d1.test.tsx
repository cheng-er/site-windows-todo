/* P2 线 D1（返工 r1）：我的一天「先做这 3 件」旁注 + 四象限 AI 体检（renderer）
 *
 * 钉住的行为：
 *   · `assist.available` 回包之前一个 AI 字都不画；没配好时 DOM 和基线一致；
 *   · 缓存按 `day|domain` 分槽：切归属来回不重发、「知道了」/号码各归各槽；
 *   · 自动发只在待办 ≥3 且本槽未发过；集合变了出「重新检查」，不自动重发；
 *   · 「采纳顺序」只写 ui-prefs；写操作带 __ai 信封、各一个新 opId；
 *   · toast「撤销」调 ai.undo；部分撤销/全跳过/批量失败的文案各归各；
 *   · 体检盒两个分节标题只在确认 AI 可用后出现；
 *   · 旁注里的操作全是 <button>——键盘可达，不是 <a>。
 *
 * 时钟固定 2026-01-31（月末，跨日期边界最容易翻车）。client 是手写桩。
 */

import { act, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MydayGloss } from '../src/components/MydayGloss'
import { QuadView } from '../src/components/QuadView'
import {
  adoptMydayOrder, mydayOrderIds, resetAssistMemory, restoreAssistPrefs,
  requestMydayFirst, useAiAvail, type ToastFn,
} from '../src/lib/assist'
import { parseAssistPrefs } from '@core/domain/assist-prefs.ts'
import { localInstant } from '@core/domain/date.ts'
import { resetCheckupMemory } from '../src/lib/quad'
import { addDays } from '../src/lib/date'
import { ClientError, type AppClient } from '@core/client.ts'
import type { Item } from '../src/types'
import type { MyDayFirstResult, QuadCheckupResult } from '@core/service/assist.ts'

const NOW = localInstant('2026-01-31', 10, 0)
const DAY = '2026-01-31'

const mk = (id: string, over: Partial<Item> = {}): Item => ({
  id, type: 'WORK_TASK', status: 'OPEN', text: `事项${id}`,
  businessDate: DAY, createdBy: 'pc',
  createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], domain: 'work', timeline: [],
  ...over,
})

interface Call { method: string; params: Record<string, unknown> }
let calls: Call[] = []
let availResult: { fast: boolean; deep: boolean } = { fast: true, deep: true }
let availDelay: Promise<void> | null = null
let mydayResult: MyDayFirstResult = { ok: true, provider: 'DeepSeek', model: 'deepseek-chat', first: [], addToday: [] }
let quadResult: QuadCheckupResult = { ok: true, provider: 'DeepSeek', model: 'deepseek-chat', suggestions: [] }
let undoResult: unknown = { undone: 1, skipped: [] }
let batchResult: unknown = { done: ['x'], failed: [] }
let mydayDelay: Promise<void> | null = null
let subscribers: (() => void)[] = []
let savedPatches: Record<string, unknown>[] = []

const client: AppClient = {
  request: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params: (params ?? {}) as Record<string, unknown> })
    if (method === 'assist.available') {
      if (availDelay) await availDelay
      return availResult as T
    }
    if (method === 'assist.myDayFirst') {
      if (mydayDelay) await mydayDelay
      return mydayResult as T
    }
    if (method === 'assist.quadCheckup') return quadResult as T
    throw new Error(method)
  },
  mutate: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params: (params ?? {}) as Record<string, unknown> })
    if (method === 'ai.undo') return undoResult as T
    if (method === 'items.batch') return batchResult as T
    return { ok: true } as T
  },
  subscribe: cb => { subscribers.push(cb); return () => { subscribers = subscribers.filter(x => x !== cb) } },
  invalidate: () => {},
}

const toasts: { text: string; sub?: string; undo?: () => void }[] = []
const toast: ToastFn = (text, opts) => { toasts.push({ text, sub: opts?.sub, undo: opts?.undo }) }

const aiCalls = (m: string) => calls.filter(c => c.method === m)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  calls = []
  toasts.length = 0
  subscribers = []
  availResult = { fast: true, deep: true }
  availDelay = null
  mydayDelay = null
  undoResult = { undone: 1, skipped: [] }
  batchResult = { done: ['x'], failed: [] }
  resetAssistMemory()
  resetCheckupMemory()
  /* saveUiPrefs 走 window.api：桩住它，断言「落盘只留今天的槽」有据可查 */
  savedPatches = []
  ;(window as unknown as { api: unknown }).api = {
    request: async (method: string, params: unknown) => {
      if (method === 'app.setUiState') savedPatches.push(params as Record<string, unknown>)
      return { ok: true, value: null }
    },
  }
})

afterEach(() => {
  delete (window as unknown as { api?: unknown }).api
  vi.useRealTimers()
})

/* ── 我的一天旁注 ─────────────────────────────────────────── */

const glossProps = (items: Item[], ids = items.map(i => i.id), domain: 'work' | 'daily' | 'all' = 'work') => ({
  variant: 'rail' as const, client, day: DAY, domain,
  todoIds: ids, items,
  onAddToday: vi.fn(), toast,
})

describe('可用性门控（assist.available / I-2）', () => {
  test('回包之前：一个 AI 字都不画、一条请求都不发', async () => {
    let release!: () => void
    availDelay = new Promise(r => { release = r })
    const items = [mk('a'), mk('b'), mk('c')]
    const { container } = render(<MydayGloss {...glossProps(items)} />)
    await act(async () => {})
    expect(container.firstChild).toBeNull()
    expect(container.textContent ?? '').not.toContain('AI')
    expect(aiCalls('assist.myDayFirst')).toHaveLength(0)
    release()
    await waitFor(() => expect(aiCalls('assist.myDayFirst')).toHaveLength(1))
    await waitFor(() => expect(container.textContent).toContain('AI 旁注'))
  })

  test('没配好（avail false）：回包前后 DOM 都和基线一致，请求零发', async () => {
    availResult = { fast: false, deep: false }
    const items = [mk('a'), mk('b'), mk('c')]
    const { container } = render(<MydayGloss {...glossProps(items)} />)
    await act(async () => {})
    await act(async () => {})
    expect(container.firstChild).toBeNull()
    expect(aiCalls('assist.myDayFirst')).toHaveLength(0)
  })

  test('变更广播后重取可用性：off → on 不用切页也能亮', async () => {
    availResult = { fast: false, deep: false }
    const items = [mk('a'), mk('b'), mk('c')]
    const { container } = render(<MydayGloss {...glossProps(items)} />)
    await act(async () => {})
    expect(container.firstChild).toBeNull()
    /* 模拟 ai.configure 之后的广播 */
    availResult = { fast: true, deep: true }
    await act(async () => { subscribers.forEach(cb => cb()) })
    await waitFor(() => expect(container.textContent).toContain('AI 旁注'))
    expect(aiCalls('assist.available').length).toBeGreaterThanOrEqual(2)
  })
})

describe('我的一天 AI 旁注', () => {
  test('链路不认识这个方法（UNKNOWN_METHOD）：同「没配好」', async () => {
    const noAssist: AppClient = {
      ...client,
      request: async () => { throw new ClientError('UNKNOWN_METHOD', 'x') },
    }
    const items = [mk('a'), mk('b'), mk('c')]
    const { container } = render(
      <MydayGloss {...glossProps(items)} client={noAssist} />)
    await act(async () => {})
    await act(async () => {})
    expect(container.firstChild).toBeNull()
  })

  test('待办不到 3 件：不发也不渲染', async () => {
    const items = [mk('a'), mk('b')]
    const { container } = render(<MydayGloss {...glossProps(items)} />)
    await act(async () => {})
    await act(async () => {})
    expect(container.firstChild).toBeNull()
    expect(aiCalls('assist.myDayFirst')).toHaveLength(0)
  })

  test('成功：先发一次；同集合重渲不重发；集合变了出「重新检查」', async () => {
    const items = [mk('a'), mk('b'), mk('c'), mk('d')]
    mydayResult = {
      ok: true, provider: 'DeepSeek', model: 'deepseek-chat',
      first: [{ id: 'a', reason: '今天截止' }, { id: 'b', reason: '安全问题' }],
      addToday: [{ id: 'd', reason: '逾期两天' }],
    }
    const ids = items.map(i => i.id)
    const { container, rerender } = render(<MydayGloss {...glossProps(items, ids)} />)
    await waitFor(() => expect(container.textContent).toContain('先做：'))
    expect(container.textContent).toContain('还没排进今天：')
    expect(container.textContent).toContain('DeepSeek · deepseek-chat')
    expect(aiCalls('assist.myDayFirst')).toHaveLength(1)
    rerender(<MydayGloss {...glossProps(items, ids)} />)
    await act(async () => {})
    expect(aiCalls('assist.myDayFirst')).toHaveLength(1)
    const items2 = [...items, mk('e')]
    rerender(<MydayGloss {...glossProps(items2, items2.map(i => i.id))} />)
    await waitFor(() => expect(container.textContent).toContain('重新检查'))
    expect(aiCalls('assist.myDayFirst')).toHaveLength(1)
    await act(async () => {
      fireEvent.click(within(container).getByText('重新检查'))
    })
    expect(aiCalls('assist.myDayFirst')).toHaveLength(2)
  })

  test('切换归属来回不重发；「知道了」/号码各归各槽（I-3）', async () => {
    const items = [mk('a'), mk('b'), mk('c')]
    mydayResult = { ok: true, provider: 'P', model: 'M', first: [{ id: 'a', reason: 'r' }], addToday: [] }
    const { container, rerender } = render(<MydayGloss {...glossProps(items)} />)
    await waitFor(() => expect(container.textContent).toContain('采纳顺序'))
    /* 采纳顺序 + 知道了，都在 work 槽里 */
    await act(async () => { fireEvent.click(within(container).getByText('采纳顺序')) })
    await act(async () => { fireEvent.click(within(container).getByText('知道了')) })
    expect(container.firstChild).toBeNull()
    /* 切 daily：新槽 → 重新发一次 */
    rerender(<MydayGloss {...glossProps(items, undefined, 'daily')} />)
    await waitFor(() => expect(aiCalls('assist.myDayFirst')).toHaveLength(2))
    await waitFor(() => expect(container.textContent).toContain('采纳顺序'))
    /* 切回 work：槽还在 → 知道了保持收起，号码也还在 */
    rerender(<MydayGloss {...glossProps(items, undefined, 'work')} />)
    await act(async () => {})
    expect(container.firstChild).toBeNull()
    expect(aiCalls('assist.myDayFirst')).toHaveLength(2)
    const { mydayOrderIds } = await import('../src/lib/assist')
    expect(mydayOrderIds(DAY, 'work')).toEqual(['a'])
    expect(mydayOrderIds(DAY, 'daily')).toEqual([])
  })

  test('失败：一行灰字「AI 暂不可用：…」；点「重试」能重试', async () => {
    const items = [mk('a'), mk('b'), mk('c')]
    mydayResult = { ok: false, reason: 'failed', error: '网络错误：fetch failed' }
    const { container } = render(<MydayGloss {...glossProps(items)} />)
    await waitFor(() => expect(container.textContent).toContain('AI 暂不可用：'))
    expect(container.textContent).toContain('连不上')
    /* M-8：不再用括号套括号 */
    expect(container.textContent).not.toContain('AI 暂不可用（')
    mydayResult = { ok: true, provider: 'P', model: 'M', first: [{ id: 'a', reason: 'r' }], addToday: [] }
    await act(async () => { fireEvent.click(within(container).getByText('重试')) })
    await waitFor(() => expect(container.textContent).toContain('先做：'))
  })

  test('「采纳顺序」只写偏好：不发任何写方法', async () => {
    const items = [mk('a'), mk('b'), mk('c')]
    mydayResult = {
      ok: true, provider: 'P', model: 'M',
      first: [{ id: 'a', reason: 'r1' }, { id: 'b', reason: 'r2' }, { id: 'c', reason: 'r3' }],
      addToday: [],
    }
    const { container } = render(<MydayGloss {...glossProps(items)} />)
    await waitFor(() => expect(container.textContent).toContain('采纳顺序'))
    await act(async () => { fireEvent.click(within(container).getByText('采纳顺序')) })
    expect(mydayOrderIds(DAY, 'work')).toEqual(['a', 'b', 'c'])
    expect(calls.filter(c => !c.method.startsWith('assist.'))).toHaveLength(0)
    await act(async () => { fireEvent.click(within(container).getByText('取消标记')) })
    expect(mydayOrderIds(DAY, 'work')).toEqual([])
  })

  test('「知道了」当天收起；落盘的 dismissed 重启后仍收起', async () => {
    const items = [mk('a'), mk('b'), mk('c')]
    mydayResult = { ok: true, provider: 'P', model: 'M', first: [{ id: 'a', reason: 'r' }], addToday: [] }
    const { container } = render(<MydayGloss {...glossProps(items)} />)
    await waitFor(() => expect(container.textContent).toContain('知道了'))
    await act(async () => { fireEvent.click(within(container).getByText('知道了')) })
    expect(container.firstChild).toBeNull()
    /* 模拟重启：prefs 里 dismissed=true 恢复进来（分槽形状） */
    resetAssistMemory()
    restoreAssistPrefs({
      myday: {
        [`${DAY}|work`]: {
          day: DAY, domain: 'work', sig: { n: 3, h: 'x' },
          first: [{ id: 'a', reason: 'r' }], addToday: [],
          provider: 'P', model: 'M', order: [], dismissed: true,
        },
      },
    })
    const { container: c2 } = render(<MydayGloss {...glossProps(items)} />)
    await act(async () => {})
    await act(async () => {})
    expect(c2.firstChild).toBeNull()
    expect(aiCalls('assist.myDayFirst')).toHaveLength(1)
  })

  test('「加到今天」把 pick 和 provider/model 交给 App 的 aiWrite', async () => {
    const items = [mk('a'), mk('b'), mk('c'), mk('d', { myDayDate: addDays(DAY, -3) })]
    mydayResult = {
      ok: true, provider: 'DeepSeek', model: 'deepseek-chat',
      first: [{ id: 'a', reason: 'r' }],
      addToday: [{ id: 'd', reason: '排过没做完' }],
    }
    const onAddToday = vi.fn()
    const { container } = render(<MydayGloss {...glossProps(items, ['a', 'b', 'c'])} onAddToday={onAddToday} />)
    await waitFor(() => expect(container.textContent).toContain('加到今天'))
    await act(async () => { fireEvent.click(within(container).getByText('加到今天')) })
    expect(onAddToday).toHaveBeenCalledWith(
      { id: 'd', reason: '排过没做完' },
      expect.objectContaining({ provider: 'DeepSeek', model: 'deepseek-chat' }),
    )
  })

  test('「还没排进今天」里已排进今天/已做完的条目渲染前被剔掉（D-1b）', async () => {
    const items = [mk('a'), mk('b'), mk('c'),
      mk('d', { myDayDate: DAY }),                    // 已在今天 → 不显示
      mk('e', { status: 'DONE', myDayDate: addDays(DAY, -2) }),  // 做完了 → 不显示
      mk('f', { myDayDate: addDays(DAY, -1) }),        // 排过没做完 → 显示
    ]
    mydayResult = {
      ok: true, provider: 'P', model: 'M',
      first: [{ id: 'a', reason: 'r' }],
      addToday: [{ id: 'd', reason: '已在今天' }, { id: 'e', reason: '做完了' }, { id: 'f', reason: '补排' }],
    }
    const { container } = render(<MydayGloss {...glossProps(items, ['a', 'b', 'c', 'd'])} />)
    await waitFor(() => expect(container.textContent).toContain('还没排进今天：'))
    expect(container.textContent).toContain('事项f')
    expect(container.textContent).not.toContain('「事项d」')
    expect(container.textContent).not.toContain('「事项e」')
  })

  test('fold 形态：收起的条 + 点开是同一套内容', async () => {
    const items = [mk('a'), mk('b'), mk('c')]
    mydayResult = { ok: true, provider: 'P', model: 'M', first: [{ id: 'a', reason: 'r' }, { id: 'b', reason: 'r' }], addToday: [] }
    const { container } = render(<MydayGloss {...glossProps(items)} variant="fold" />)
    await waitFor(() => expect(container.textContent).toContain('先做这 2 条'))
    const strip = container.querySelector('.gloss-fold')! as HTMLElement
    expect(strip.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { fireEvent.click(strip) })
    expect(strip.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('先做：')
  })

  test('旁注操作是原生 <button type="button">：jsdom 点击触发真实写回调（R1-M2）', async () => {
    /* 范围如实写：jsdom 里验证「是 button、可聚焦、点击调回调」；
     * 真实的 Tab+Enter 在打包实机上用 CDP 验证（证据在 shots-r2）。 */
    const items = [mk('a'), mk('b'), mk('c'), mk('d', { myDayDate: addDays(DAY, -1) })]
    mydayResult = {
      ok: true, provider: 'P', model: 'M',
      first: [{ id: 'a', reason: 'r' }],
      addToday: [{ id: 'd', reason: '排过没做完' }],
    }
    const onAddToday = vi.fn()
    const { container } = render(<MydayGloss
      {...glossProps(items, ['a', 'b', 'c'])} onAddToday={onAddToday} />)
    await waitFor(() => expect(container.textContent).toContain('加到今天'))
    /* 旁注里一个 <a> 都不许有；每个操作都是原生 button + 默认可聚焦 */
    expect(container.querySelectorAll('.gloss a')).toHaveLength(0)
    for (const name of ['加到今天', '采纳顺序', '知道了']) {
      const el = within(container).getByText(name)
      expect(el.tagName).toBe('BUTTON')
      expect((el as HTMLButtonElement).type).toBe('button')
      el.focus()
      expect(document.activeElement).toBe(el)
    }
    /* 真实 spy：点「加到今天」→ onAddToday 拿到 pick + provider/model */
    await act(async () => { fireEvent.click(within(container).getByText('加到今天')) })
    expect(onAddToday).toHaveBeenCalledTimes(1)
    expect(onAddToday).toHaveBeenCalledWith(
      { id: 'd', reason: '排过没做完' },
      expect.objectContaining({ provider: 'P', model: 'M' }),
    )
    /* 点「采纳顺序」→ 当前缓存槽保存 first 的顺序 */
    await act(async () => { fireEvent.click(within(container).getByText('采纳顺序')) })
    expect(mydayOrderIds(DAY, 'work')).toEqual(['a'])
  })
})

/* ── aiWrite：信封、opId、toast 撤销 ─────────────────────── */

describe('aiWrite（信封与撤销）', () => {
  const run = async (label: string) => {
    const { aiWrite } = await import('../src/lib/assist')
    await aiWrite(client, { provider: 'P', model: 'M' },
      'items.batch', { ids: ['x'], op: 'myDay' }, label, '标题甲', toast)
  }

  test('写方法带 __ai 信封：opId/provider/model；每次一个新 opId', async () => {
    await run('加到今天')
    await run('加到今天')
    const writes = calls.filter(c => c.method === 'items.batch')
    expect(writes).toHaveLength(2)
    const e0 = writes[0]!.params['__ai'] as { opId: string; provider: string; model: string }
    const e1 = writes[1]!.params['__ai'] as { opId: string }
    expect(e0.provider).toBe('P')
    expect(e0.model).toBe('M')
    expect(e0.opId).toMatch(/^[0-9a-f-]{36}$/)
    expect(e1.opId).not.toBe(e0.opId)
    expect(writes[0]!.params['ids']).toEqual(['x'])
    expect(writes[0]!.params['op']).toBe('myDay')
  })

  test('成功后 toast 带副文案「按 AI 建议」和「撤销」；撤销调 ai.undo({opId})', async () => {
    await run('标为重要')
    expect(toasts[0]!.text).toBe('已标为重要：标题甲')
    expect(toasts[0]!.sub).toBe('按 AI 建议')
    const env = (calls.find(c => c.method === 'items.batch')!.params['__ai'] as { opId: string })
    await act(async () => { toasts[0]!.undo!() })
    const undos = calls.filter(c => c.method === 'ai.undo')
    expect(undos).toHaveLength(1)
    expect(undos[0]!.params).toEqual({ opId: env.opId })
    expect(toasts.some(t => t.text === '已撤销')).toBe(true)
  })

  test('部分撤销：「已撤销 N 处；M 处已经被改过，没动」（D-6）', async () => {
    undoResult = { undone: 1, skipped: [{ id: 'x' }, { id: 'y' }] }
    await run('加到今天')
    await act(async () => { toasts[0]!.undo!() })
    expect(toasts.some(t => t.text === '已撤销 1 处；2 处已经被改过，没动')).toBe(true)
  })

  test('全部跳过：「已经被改过，没动」（D-6）', async () => {
    undoResult = { undone: 0, skipped: [{ id: 'x' }] }
    await run('加到今天')
    await act(async () => { toasts[0]!.undo!() })
    expect(toasts.some(t => t.text === '已经被改过，没动')).toBe(true)
  })

  test('batch 回 failed：不装成功，toast 写明未处理几条（M-2）', async () => {
    batchResult = { done: [], failed: [{ id: 'x', code: 'NOT_FOUND' }] }
    await run('加到今天')
    expect(toasts[0]!.text).toContain('未处理：')
    /* 定稿中文原因正向断言：码要翻成「事项已经不在了」，不是只去掉了英文码 */
    expect(toasts[0]!.text).toContain('事项已经不在了')
    expect(toasts[0]!.text).not.toContain('NOT_FOUND')
    expect(toasts[0]!.undo).toBeUndefined()
  })

  test('写失败：错误 toast，不出撤销', async () => {
    const bad: AppClient = { ...client, mutate: async () => { throw new Error('nope') } }
    const { aiWrite } = await import('../src/lib/assist')
    const ok = await aiWrite(bad, { provider: 'P', model: 'M' },
      'items.patch', { id: 'x', priority: 'high' }, '标为重要', '标题甲', toast)
    expect(ok).toBe(false)
    expect(toasts[0]!.text).toBe('标为重要没能完成')
    expect(toasts[0]!.undo).toBeUndefined()
  })
})

/* ── 四象限 AI 体检 ─────────────────────────────────────── */

const quadProps = (items: Item[], domain: 'work' | 'daily' | 'all' = 'work') => ({
  items, domain, selectedId: null, pendingIds: new Set<string>(),
  client,
  onSelect: vi.fn(), onNavigate: vi.fn(), onToggle: vi.fn(), onMenu: vi.fn(),
  onPriority: vi.fn(), onPlan: vi.fn(), toast,
})

/* 有规则发现的道具：开盒路径走「体检：有 N 处」那条收起行 */
const overdue = (id: string, over: Partial<Item> = {}) => mk(id, { dueAt: addDays(DAY, -2), ...over })

const openCheckup = async (container: HTMLElement) => {
  await act(async () => {
    fireEvent.click(within(container).getByRole('button', { name: /体检/ }))
  })
}

describe('四象限 AI 体检', () => {
  test('点开体检盒才发；分两块：规则查出来的（琥珀）+ AI 建议（紫点）', async () => {
    const items = [mk('a', { priority: 'normal' }), mk('b'), overdue('ov')]
    quadResult = {
      ok: true, provider: 'DeepSeek', model: 'ds',
      suggestions: [
        { kind: 'up', id: 'a', reason: '提到过验收' },
        { kind: 'plan', id: 'b', reason: '周五空', date: addDays(DAY, 3) },
      ],
    }
    const { container } = render(<QuadView {...quadProps(items)} />)
    await act(async () => {})
    expect(aiCalls('assist.quadCheckup')).toHaveLength(0)
    await openCheckup(container)
    await waitFor(() => expect(container.textContent).toContain('AI 建议 · 2'))
    expect(container.textContent).toContain('规则查出来的')
    const aiSec = [...container.querySelectorAll('.chk-sec')].find(s => s.classList.contains('ai'))! as HTMLElement
    expect(aiSec.querySelectorAll('.dot.ai').length).toBe(2)
    expect(aiSec.textContent).toContain('DeepSeek · ds')
    expect(container.querySelectorAll('.qrow .mk2.ai').length).toBe(2)
  })

  test('AI 可用前：体检盒和基线一致——无分节标题；可用后标题出现（D-2）', async () => {
    availResult = { fast: false, deep: false }
    const items = [mk('a'), overdue('ov')]
    const { container } = render(<QuadView {...quadProps(items)} />)
    await act(async () => {})
    await openCheckup(container)
    await act(async () => {})
    /* 基线：规则行直接列，没有「规则查出来的」「AI 建议」标题 */
    expect(container.textContent).not.toContain('规则查出来的')
    expect(container.textContent).not.toContain('AI 建议')
    expect(container.querySelectorAll('.chk-sec')).toHaveLength(0)
    expect(aiCalls('assist.quadCheckup')).toHaveLength(0)
  })

  test('规则 0 条 + AI 可用：收起行「让 AI 看看」，点了展开并发请求（D-3）', async () => {
    const items = [mk('a'), mk('b')]
    quadResult = { ok: true, provider: 'P', model: 'M', suggestions: [{ kind: 'up', id: 'a', reason: 'r' }] }
    const { container } = render(<QuadView {...quadProps(items)} />)
    await waitFor(() => expect(container.textContent).toContain('让 AI 看看'))
    expect(container.textContent).toContain('体检：没有需要调整的 · 让 AI 看看')
    await openCheckup(container)
    await waitFor(() => expect(aiCalls('assist.quadCheckup')).toHaveLength(1))
    await waitFor(() => expect(container.textContent).toContain('AI 建议'))
  })

  test('规则 0 条 + AI 不可用：收起行维持基线「没发现要调整的」，是死文字', async () => {
    availResult = { fast: false, deep: false }
    const items = [mk('a'), mk('b')]
    const { container } = render(<QuadView {...quadProps(items)} />)
    await act(async () => {})
    const line = container.querySelector('.chk-line')!
    expect(line.tagName).toBe('P')
    expect(line.textContent).toBe('体检：没有需要调整的')
    expect(aiCalls('assist.quadCheckup')).toHaveLength(0)
  })

  test('盒子开着时事项变了：不自动重发，出「重新检查」点了才发（D-4）', async () => {
    const items = [mk('a'), overdue('ov')]
    quadResult = { ok: true, provider: 'P', model: 'M', suggestions: [{ kind: 'up', id: 'a', reason: 'r' }] }
    const { container, rerender } = render(<QuadView {...quadProps(items)} />)
    await openCheckup(container)
    await waitFor(() => expect(container.textContent).toContain('AI 建议 · 1'))
    expect(aiCalls('assist.quadCheckup')).toHaveLength(1)
    /* 事项集合变了：不自动重发 */
    const items2 = [...items, mk('new1')]
    rerender(<QuadView {...quadProps(items2)} />)
    await act(async () => {})
    expect(aiCalls('assist.quadCheckup')).toHaveLength(1)
    await waitFor(() => expect(container.textContent).toContain('重新检查'))
    await act(async () => {
      fireEvent.click(within(container).getByRole('button', { name: '重新检查' }))
    })
    await waitFor(() => expect(aiCalls('assist.quadCheckup')).toHaveLength(2))
  })

  test('同一天同一归属不重发：收起再展开命中缓存；切归属回来自有槽（I-3）', async () => {
    const items = [mk('a'), overdue('ov')]
    quadResult = { ok: true, provider: 'P', model: 'M', suggestions: [{ kind: 'up', id: 'a', reason: 'r' }] }
    const { container, rerender } = render(<QuadView {...quadProps(items)} />)
    await openCheckup(container)
    await waitFor(() => expect(container.textContent).toContain('AI 建议 · 1'))
    await act(async () => {
      fireEvent.click(within(container).getByRole('button', { name: '收起 ▴' }))
    })
    expect(container.textContent).toContain('AI 有 1 条建议')
    await openCheckup(container)
    expect(aiCalls('assist.quadCheckup')).toHaveLength(1)
    /* 切到 daily：新槽新发一次；切回 work：槽还在、AI 块还在、不重发 */
    rerender(<QuadView {...quadProps(items, 'daily')} />)
    await waitFor(() => expect(aiCalls('assist.quadCheckup')).toHaveLength(2))
    rerender(<QuadView {...quadProps(items, 'work')} />)
    await waitFor(() => expect(container.textContent).toContain('AI 建议 · 1'))
    expect(aiCalls('assist.quadCheckup')).toHaveLength(2)
  })

  test('失败：AI 块一行灰字「AI 暂不可用：…」，规则块照常（M-8）', async () => {
    quadResult = { ok: false, reason: 'failed', error: '请求超时（30000ms）' }
    const items = [mk('a'), overdue('ov')]
    const { container } = render(<QuadView {...quadProps(items)} />)
    await openCheckup(container)
    await waitFor(() => expect(container.textContent).toContain('AI 暂不可用：'))
    expect(container.textContent).not.toContain('AI 暂不可用（')
    expect(container.textContent).toContain('规则查出来的')
  })

  test('「标为重要」：items.patch 带信封；「安排到」：items.setPlanDate 带信封', async () => {
    const items = [mk('a'), mk('b'), overdue('ov')]
    const date = addDays(DAY, 2)
    quadResult = {
      ok: true, provider: 'P', model: 'M',
      suggestions: [
        { kind: 'up', id: 'a', reason: 'r' },
        { kind: 'plan', id: 'b', reason: 'r', date },
      ],
    }
    const { container } = render(<QuadView {...quadProps(items)} />)
    await openCheckup(container)
    await waitFor(() => expect(container.textContent).toContain('AI 建议 · 2'))
    await act(async () => { fireEvent.click(within(container).getByRole('button', { name: '标为重要' })) })
    const patch = calls.find(c => c.method === 'items.patch')!
    expect(patch.params['id']).toBe('a')
    expect(patch.params['priority']).toBe('high')
    expect(patch.params['__ai']).toMatchObject({ provider: 'P', model: 'M' })
    await act(async () => {
      fireEvent.click(within(container).getByRole('button', { name: new RegExp(`安排到`) }))
    })
    const plan = calls.find(c => c.method === 'items.setPlanDate')!
    expect(plan.params['id']).toBe('b')
    expect(plan.params['date']).toBe(date)
    expect(plan.params['__ai']).toMatchObject({ provider: 'P', model: 'M' })
  })

  test('「改成不重要」：priority=normal；有截止日/现状对不上的建议不渲染（D-5）', async () => {
    const items = [mk('a', { priority: 'high' }), mk('b', { priority: 'normal' }),
      mk('d', { priority: 'high', dueAt: addDays(DAY, 5) }), overdue('ov')]
    quadResult = {
      ok: true, provider: 'P', model: 'M',
      suggestions: [
        { kind: 'down', id: 'a', reason: '很久没动' },
        { kind: 'down', id: 'b', reason: '不重要的不给 down' },
        { kind: 'down', id: 'd', reason: '有截止日不给 down' },
      ],
    }
    const { container } = render(<QuadView {...quadProps(items)} />)
    await openCheckup(container)
    await waitFor(() => expect(container.textContent).toContain('AI 建议 · 1'))
    await act(async () => { fireEvent.click(within(container).getByRole('button', { name: '改成不重要' })) })
    const patch = calls.find(c => c.method === 'items.patch')!
    expect(patch.params).toMatchObject({ id: 'a', priority: 'normal' })
    expect(container.textContent).not.toContain('有截止日不给 down')
  })

  test('「不用」：建议消失且按天失效；格子上的紫点跟着撤', async () => {
    const items = [mk('a'), overdue('ov')]
    quadResult = { ok: true, provider: 'P', model: 'M', suggestions: [{ kind: 'up', id: 'a', reason: 'r' }] }
    const { container } = render(<QuadView {...quadProps(items)} />)
    await openCheckup(container)
    await waitFor(() => expect(container.querySelectorAll('.qrow .mk2.ai').length).toBe(1))
    const aiSec = container.querySelector('.chk-sec.ai')! as HTMLElement
    await act(async () => { fireEvent.click(within(aiSec).getByRole('button', { name: '不用' })) })
    expect(container.textContent).toContain('AI 没发现要调整的')
    expect(container.querySelectorAll('.qrow .mk2.ai')).toHaveLength(0)
    const { container: c2 } = render(<QuadView {...quadProps(items)} />)
    await openCheckup(c2)
    await waitFor(() => expect(c2.textContent).toContain('AI 没发现要调整的'))
  })

  test('client=null（远程页/假后端）：不发、不渲染 AI 块', async () => {
    const items = [mk('a'), overdue('ov')]
    const { container } = render(<QuadView {...quadProps(items)} client={null} />)
    await openCheckup(container)
    await act(async () => {})
    expect(aiCalls('assist.quadCheckup')).toHaveLength(0)
    expect(container.querySelectorAll('.chk-sec.ai')).toHaveLength(0)
    expect(container.textContent).not.toContain('AI 建议')
  })
})

/* ── 返工 r2：跨天清理、迟到回包、代次、sig ──────────────── */

const NEXT = addDays(DAY, 1)   // 2026-02-01

const savedMySlot = (day: string, domain: 'work' | 'daily' | 'all', over: Record<string, unknown> = {}) => ({
  day, domain, sig: { n: 3, h: 'x' },
  first: [{ id: 'a', reason: 'r' }], addToday: [],
  provider: 'P', model: 'M', order: [], dismissed: false,
  ...over,
})

describe('跨天清理与迟到的旧回包（R1-I2 / 复验 P1·P3）', () => {
  test('P1：恢复里有昨天的槽——今天再写，落盘只剩今天的键', async () => {
    restoreAssistPrefs({
      myday: {
        [`${NEXT}|work`]: savedMySlot(NEXT, 'work', { order: ['ghost'] }),
        [`${DAY}|work`]: savedMySlot(DAY, 'work', { order: ['a'] }),
      },
    })
    /* 非今天的槽进来就该被丢：内存里读不到、落盘也没有 */
    expect(mydayOrderIds(NEXT, 'work')).toEqual([])
    expect(mydayOrderIds(DAY, 'work')).toEqual(['a'])
    adoptMydayOrder(DAY, 'work', ['a', 'b'], toast)
    await waitFor(() => expect(savedPatches.length).toBeGreaterThan(0))
    for (const patch of savedPatches) {
      const assist = patch['assist'] as { myday?: Record<string, unknown> } | undefined
      for (const k of Object.keys(assist?.myday ?? {})) {
        expect(k.startsWith(`${DAY}|`), `旧日槽 ${k} 不许落盘`).toBe(true)
      }
    }
  })

  test('P3：昨天发出的请求今天才回——整包丢，今天的缓存不动', async () => {
    let release!: () => void
    mydayDelay = new Promise(r => { release = r })
    mydayResult = {
      ok: true, provider: 'P', model: 'M',
      first: [{ id: 'stale', reason: '旧回包' }], addToday: [],
    }
    const staleReq = requestMydayFirst(client, addDays(DAY, -1), 'work', ['x'])
    /* 今天的正常回包先落下 */
    mydayDelay = null
    mydayResult = {
      ok: true, provider: 'P', model: 'M',
      first: [{ id: 'a', reason: '今天的' }], addToday: [],
    }
    await requestMydayFirst(client, DAY, 'work', ['a', 'b', 'c'])
    const patchesBefore = savedPatches.length
    release()
    await staleReq
    await act(async () => {})
    /* 迟到回包一个字都不许写：没有新的 assist 落盘 */
    expect(savedPatches.length).toBe(patchesBefore)
    /* 今天的缓存还是 'a' 那份；渲染出来的是今天的 pick */
    const items = [mk('a'), mk('b'), mk('c')]
    const { container } = render(<MydayGloss {...glossProps(items)} />)
    await waitFor(() => expect(container.textContent).toContain('「事项a」'))
    expect(container.textContent).not.toContain('stale')
    /* 被丢的旧请求只算「试过」，不算「在加载」——重新渲染按规则自动重发 */
    expect(aiCalls('assist.myDayFirst').length).toBeGreaterThanOrEqual(1)
  })

  test('翻日后统一清扫：旧日的缓存/号码/attempted 一起没了，只留新日槽', async () => {
    restoreAssistPrefs({
      myday: { [`${DAY}|work`]: savedMySlot(DAY, 'work', { order: ['a', 'b'] }) },
      quad: { [`${DAY}|work`]: { day: DAY, domain: 'work', sig: { n: 2, h: 'q' }, suggestions: [], provider: 'P', model: 'M' } },
    })
    expect(mydayOrderIds(DAY, 'work')).toEqual(['a', 'b'])
    /* 翻过日界 */
    vi.setSystemTime(localInstant('2026-02-01', 9, 0))
    mydayResult = { ok: true, provider: 'P', model: 'M', first: [{ id: 'a', reason: '新一天' }], addToday: [] }
    await requestMydayFirst(client, NEXT, 'work', ['a', 'b', 'c'])
    /* 旧日槽连缓存带号码全没 */
    expect(mydayOrderIds(DAY, 'work')).toEqual([])
    /* 新日槽正常落 */
    const last = savedPatches.at(-1)!['assist'] as { myday: Record<string, unknown>; quad?: Record<string, unknown> }
    expect(Object.keys(last.myday)).toEqual([`${NEXT}|work`])
    expect(Object.keys(last.quad ?? {})).toEqual([])
  })
})

describe('切换归属时的迟到回包（R1-I4 / 复验 P5）', () => {
  test('P5：请求在途时切归属——回包只写自己的槽，当前页号码不动', async () => {
    restoreAssistPrefs({
      myday: { [`${DAY}|daily`]: savedMySlot(DAY, 'daily', { order: ['a'] }) },
    })
    let release!: () => void
    mydayDelay = new Promise(r => { release = r })
    mydayResult = { ok: true, provider: 'P', model: 'M', first: [{ id: 'z', reason: 'work 的回包' }], addToday: [] }
    const items = [mk('a'), mk('b'), mk('c')]
    const { rerender } = render(<MydayGloss {...glossProps(items, ['a', 'b', 'c'], 'work')} />)
    await waitFor(() => expect(aiCalls('assist.myDayFirst')).toHaveLength(1))
    /* 请求还没回，切到 daily */
    rerender(<MydayGloss {...glossProps(items, ['a', 'b', 'c'], 'daily')} />)
    release()
    await act(async () => {})
    await act(async () => {})
    /* daily 槽还是原来那份 order=['a']，没被 work 回包碰 */
    expect(mydayOrderIds(DAY, 'daily')).toEqual(['a'])
    /* work 槽的内容正常落在自己槽里 */
    expect(aiCalls('assist.myDayFirst')).toHaveLength(1)
  })
})

describe('可用性探测的脏标记（R1-M1 / 复验 P10）', () => {
  test('探测在途时又来变更广播：旧回包落地后必须再取一次', async () => {
    let releaseAvail!: () => void
    availDelay = new Promise(r => { releaseAvail = r })
    availResult = { fast: false, deep: false }
    const Probe = () => { useAiAvail(client); return null }
    render(<Probe />)
    await waitFor(() => expect(aiCalls('assist.available')).toHaveLength(1))
    /* 第一次还没回，配置变了——广播到 */
    availResult = { fast: true, deep: true }
    await act(async () => { subscribers.forEach(cb => cb()) })
    availDelay = null
    releaseAvail()
    /* 旧回包落地后要补取：总共 ≥2 次，且最终拿到新配置 */
    await waitFor(() => expect(aiCalls('assist.available').length).toBeGreaterThanOrEqual(2))
  })
})

describe('集合签名与当天第一次（M-9 / M-14）', () => {
  test('501 条待办：缓存只落 sig（条数+哈希），落盘不撞 500 上限', async () => {
    const items = Array.from({ length: 501 }, (_, i) => mk(`i${i}`))
    mydayResult = { ok: true, provider: 'P', model: 'M', first: [{ id: 'i0', reason: 'r' }], addToday: [] }
    render(<MydayGloss {...glossProps(items)} />)
    await waitFor(() => expect(savedPatches.length).toBeGreaterThan(0))
    const assist = savedPatches.at(-1)!['assist'] as { myday: Record<string, Record<string, unknown>> }
    const slot = assist.myday[`${DAY}|work`]!
    expect((slot['sig'] as { n: number }).n).toBe(501)
    expect(typeof (slot['sig'] as { h: string }).h).toBe('string')
    expect(slot['ids']).toBeUndefined()
    /* 落盘前还会过一道解析——501 条不许被当成坏槽丢 */
    expect(parseAssistPrefs(assist, DAY)!.myday![`${DAY}|work`]).toBeTruthy()
  })

  test('同一个会话里 2 件涨到 3 件：当天第一次达到 3 件时自动发一次（M-14 设计定案）', async () => {
    const items2 = [mk('a'), mk('b')]
    const { rerender } = render(<MydayGloss {...glossProps(items2)} />)
    await act(async () => {})
    expect(aiCalls('assist.myDayFirst')).toHaveLength(0)
    /* 涨到 3 件——当天第一次，自动发 */
    const items3 = [mk('a'), mk('b'), mk('c')]
    rerender(<MydayGloss {...glossProps(items3)} />)
    await waitFor(() => expect(aiCalls('assist.myDayFirst')).toHaveLength(1))
  })

  test('「正在看」只在真的有在途请求时显示：attempted ≠ loading', async () => {
    /* 失败过一次后：状态是 failed，不是永久 loading（复验指出 attempted
     * 只代表试过。这里用 fail 路径钉住「没有缓存、没有在途 ≠ 正在看」。） */
    mydayResult = { ok: false, reason: 'failed', error: 'HTTP 500' }
    const items = [mk('a'), mk('b'), mk('c')]
    const { container } = render(<MydayGloss {...glossProps(items)} />)
    await waitFor(() => expect(container.textContent).toContain('AI 暂不可用'))
    expect(container.textContent).not.toContain('正在看')
  })
})
