/* 随手记小窗（P1 批次 7）—— 挂整页，桥用真桥形状，断言落在 main 实际收到的参数上
 *
 * 覆盖任务单 §4.2 里小窗那几条：
 *   · Enter 识别、Shift+Enter 换行、Alt+1～3 选类型、Esc 收起（字留着）；
 *   · 默认归属三种设置 + 主窗口在「全部」时交给识别；问题锁在工程；
 *   · 一条 / 多条草稿；点开修改字段；只保存勾选的；
 *   · 保存走 items.createDrafts 一次；失败提示、草稿原样留着；
 *   · 成功「已记下 N 条」约 1 秒后收起并清空；
 *   · 收起后字留着；重启（重新挂载）从 capture.state 恢复；保存后清空。
 *
 * 一律假时钟：业务时间钉在 2026-09-29 10:00（+08:00），防抖存盘与 1 秒收起都靠推进时钟。
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import CaptureApp from '../src/capture/CaptureApp'
import { serializeState, recognize, type CaptureState } from '../src/capture/logic'
import { dayLabel } from '../src/lib/date'
import { businessDateTimeParts, parseReminderInstant } from '@core/domain/date.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { declared, injectAppCss } from './css-cascade'

const NOW = Date.parse('2026-09-29T10:00:00+08:00')

interface Call { method: string; params: unknown }
let calls: Call[] = []
let showCb: (() => void) | null = null
let heights: number[] = []
let prefs: Record<string, unknown> = {}
let settings = { accelerator: 'Ctrl+Alt+J', status: 'ok', defaultSide: 'follow' }
let stored: string | null = null
let failSave: string | null = null
/** 假 main 记下的已提交批次（r2 F1：同一批再来 → 已保存过） */
let committed = new Set<string>()

const bindApi = (): void => {
  window.api = {
    request: async (method: string, params: unknown) => {
      calls.push({ method, params })
      switch (method) {
        case 'app.getUiState': return { ok: true as const, value: { prefs, warning: null } }
        case 'capture.settings': return { ok: true as const, value: settings }
        case 'capture.state': return { ok: true as const, value: stored }
        case 'capture.saveState':
          stored = (params as { state: string }).state
          return { ok: true as const, value: { ok: true } }
        case 'capture.hide': return { ok: true as const, value: { ok: true } }
        case 'items.createDrafts': {
          if (failSave) return { ok: false as const, code: 'BAD_FIELD', message: failSave }
          /* 照真 main：建事项的同一个事务里清掉暂存；同一批第二次什么都不写 */
          const b = (params as { batchId?: string }).batchId
          stored = null
          if (b && committed.has(b)) return { ok: true as const, value: { items: [], revision: 1, alreadySaved: true } }
          if (b) committed.add(b)
          return { ok: true as const, value: { items: [], revision: 1 } }
        }
      }
      return { ok: false as const, code: 'ERR', message: `未实现 ${method}` }
    },
    subscribe: () => () => {},
    onCaptureShow: cb => { showCb = cb; return () => { showCb = null } },
    reportCaptureHeight: (px: number) => { heights.push(px) },
  }
}

class FakeRO {
  cb: () => void
  constructor(cb: () => void) { this.cb = cb }
  observe(): void { this.cb() }
  unobserve(): void {}
  disconnect(): void {}
}

const flush = async (ms = 0): Promise<void> => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}
const mount = async (): Promise<void> => {
  render(<CaptureApp />)
  await flush()
}
const input = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: '记一件事' })
const typeText = async (t: string): Promise<void> => {
  await act(async () => { fireEvent.change(input(), { target: { value: t } }) })
}
const key = async (k: string, opts: Record<string, unknown> = {}, target: Element = input()): Promise<void> => {
  await act(async () => { fireEvent.keyDown(target, { key: k, ...opts }) })
}
const sent = (m: string): Call[] => calls.filter(c => c.method === m)
const lastDrafts = (): Record<string, unknown>[] =>
  (sent('items.createDrafts').at(-1)!.params as { drafts: Record<string, unknown>[] }).drafts
const pressed = (group: string): string => {
  const label = group === '记到' ? '归属' : group
  const text = screen.getByRole('button', { name: label, exact: true }).textContent?.replace(/ ▾$/, '') ?? ''
  return text === '按内容判断' ? '' : text
}

const openFields = (): void => {
  const button = screen.queryByRole('button', { name: '修改识别字段' })
  if (button?.getAttribute('aria-expanded') === 'false') fireEvent.click(button)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(NOW)
  calls = []; heights = []; prefs = {}; stored = null; failSave = null; showCb = null; committed = new Set()
  settings = { accelerator: 'Ctrl+Alt+J', status: 'ok', defaultSide: 'follow' }
  vi.stubGlobal('ResizeObserver', FakeRO)
  bindApi()
})

afterEach(async () => {
  /* 先等卸载与效果清理，再撤桩、恢复时钟 */
  await act(async () => { /* 让挂着的微任务落地 */ })
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
  delete window.api
})

describe('键盘', () => {
  test('B4 r1：草稿阶段直接触发类型回调，setType 守卫保持类型和草稿不变', async () => {
    await mount()
    await typeText('明天联系监理')
    fireEvent.click(screen.getByRole('button', { name: '类型', exact: true }))
    const option = within(screen.getByRole('group', { name: '类型选项' })).getByRole('button', { name: '记录' })
    // 草稿阶段菜单已隐藏、Alt 快捷键也被外层拦住。保存真实 React 回调，直接触发
    // 已卸载的输入阶段选项，才能走到 setType 的函数式更新守卫（不改随手记源码）。
    const propsKey = Object.getOwnPropertyNames(option).find(k => k.startsWith('__reactProps$'))!
    const changeType = (option as unknown as Record<string, { onClick: () => void }>)[propsKey]!.onClick
    expect(changeType).toBeTypeOf('function')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '识别', exact: true })) })
    await flush(400)
    const before = JSON.parse(stored!) as CaptureState
    expect(before.phase).toBe('draft')
    expect(before.type).toBe('WORK_TASK')
    expect(before.rows[0]!.type).toBe('WORK_TASK')
    await act(async () => { changeType() })
    await flush(400)
    expect(JSON.parse(stored!)).toEqual(before)
    expect(screen.queryByRole('group', { name: '类型选项' })).toBeNull()
    await key('Escape', {}, document.body)
    expect(pressed('类型')).toBe('待办')
  })

  test('r1 底栏按输入、草稿、已记下显示；草稿 Alt 和全局菜单都不能改类型', async () => {
    await mount()
    expect(document.querySelector('.qc-hint')).toHaveTextContent('↵ 识别Esc 收起')
    await typeText('明天联系监理\n临边防护栏杆缺失')
    await key('Enter')
    expect(screen.queryByRole('button', { name: '类型', exact: true })).toBeNull()
    expect(screen.queryByRole('button', { name: '识别', exact: true })).toBeNull()
    /* 1.4.4 F2（上屏次要-1）：草稿只有一行底栏——左归属、右两个按钮；提示语义收进按钮 title */
    expect(document.querySelector('.qc-hint')).toBeNull()
    expect(document.querySelectorAll('.qc-foot')).toHaveLength(1)
    expect(document.querySelector('.draft .qc-foot')).toBeNull()
    expect(document.querySelector('.qc')?.lastElementChild).toHaveClass('qc-bar')
    const draftBar = document.querySelector('.qc')!.lastElementChild as HTMLElement
    expect(within(draftBar).getByRole('button', { name: '归属', exact: true })).toBeInTheDocument()
    expect(within(draftBar).getByRole('button', { name: '返回修改' })).toHaveAttribute('title', 'Esc 返回修改')
    expect(within(draftBar).getByRole('button', { name: '保存 2 条' })).toHaveAttribute('title', '↵ 保存')
    expect(draftBar.textContent).not.toMatch(/↵ 保存|Esc 返回修改/)
    const before = document.querySelector('.draft')!.textContent
    for (const k of ['1', '2', '3']) await key(k, { altKey: true, code: `Digit${k}` })
    expect(document.querySelector('.draft')!.textContent).toBe(before)
    fireEvent.click(screen.getByRole('button', { name: '归属', exact: true }))
    /* 1.4.4 B4（B6 复验 r1 · m3）：原来只断言「没有类型选项」，点归属本来就不会出类型，等于空断言。
     * 改成正向核对：草稿阶段唯一的全局菜单只有归属两项，里面没有任何类型按钮。 */
    const domainMenu = screen.getByRole('group', { name: '归属选项' })
    expect(within(domainMenu).getAllByRole('button').map(b => b.textContent)).toEqual(['工程', '日常'])
    expect(screen.queryByRole('group', { name: '类型选项' })).toBeNull()
    await key('Escape')
    fireEvent.click(screen.getByRole('button', { name: '保存 2 条' })); await flush()
    expect(lastDrafts().map(r => r.type)).toEqual(['WORK_TASK', 'SITE_ISSUE'])
    expect(screen.getByText('已记下 2 条')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '类型', exact: true })).toBeNull()
    expect(screen.queryByRole('button', { name: '识别', exact: true })).toBeNull()
    expect(document.querySelector('.qc-hint')).toHaveTextContent(/^Esc 收起$/)
  })

  test('一挂上焦点就在输入框里', async () => {
    await mount()
    expect(document.activeElement).toBe(input())
  })

  test('Enter 识别；Shift+Enter 不识别（留给换行）', async () => {
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter', { shiftKey: true })
    expect(screen.queryByText('识别结果')).toBeNull()
    await key('Enter')
    expect(screen.getByText('识别结果')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('给监理回电话')
  })

  test('输入法选字中的 Enter 不识别', async () => {
    await mount()
    await typeText('明天')
    await key('Enter', { isComposing: true })
    expect(screen.queryByText('识别结果')).toBeNull()
  })

  test('Alt+1～3 切类型：待办 / 问题 / 记录；选过的类型识别不改', async () => {
    await mount()
    expect(pressed('类型')).toBe('待办')
    await key('2', { altKey: true, code: 'Digit2' })
    expect(pressed('类型')).toBe('问题')
    await key('3', { altKey: true, code: 'Digit3' })
    expect(pressed('类型')).toBe('记录')
    await key('1', { altKey: true, code: 'Digit1' })
    expect(pressed('类型')).toBe('待办')

    /* 「渗水」按规则会判成问题——用户选了记录，识别不改 */
    await key('3', { altKey: true, code: 'Digit3' })
    await typeText('三楼卫生间渗水')
    await key('Enter')
    openFields()
    expect(within(screen.getByTestId('row-type')).getByText('记录')).toBeInTheDocument()
  })

  test('Esc 收起（叫 main 收），字留着', async () => {
    await mount()
    await typeText('给监理回电话')
    await key('Escape')
    expect(sent('capture.hide')).toHaveLength(1)
    expect(input()).toHaveValue('给监理回电话')
  })

  test('Esc 分层（r1）：草稿阶段 Esc = 返回修改，回到输入框、字在；再 Esc 才收起', async () => {
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    await key('Escape')
    expect(sent('capture.hide')).toHaveLength(0)
    expect(screen.queryByText('识别结果')).toBeNull()
    expect(input()).toHaveValue('明天下午三点给监理回电话')
    expect(input()).not.toHaveAttribute('readonly')
    expect(document.activeElement).toBe(input())
    await key('Escape')
    expect(sent('capture.hide')).toHaveLength(1)
    expect(input()).toHaveValue('明天下午三点给监理回电话')
  })

  test('返回修改后原话没改、再按 Enter：草稿里改过的内容还在', async () => {
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    await act(async () => { fireEvent.change(screen.getByRole('textbox', { name: '标题' }), { target: { value: '回监理电话' } }) })
    openFields()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /哪天做/ })) })
    await act(async () => { fireEvent.keyDown(document.querySelector('[data-day="2026-09-30"]')!, { key: 'ArrowRight' }) })
    await act(async () => { fireEvent.keyDown(document.querySelector('[data-day="2026-10-01"]')!, { key: 'Enter' }) })
    await key('Escape', {}, document.body)
    expect(screen.queryByText('识别结果')).toBeNull()
    await key('Enter')
    expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('回监理电话')
    openFields()
    expect(screen.getByTestId('row-plan')).toHaveTextContent(dayLabel('2026-10-01'))
    /* 按钮「返回修改」和 Esc 同一条路 */
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '返回修改' })) })
    await key('Enter')
    expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('回监理电话')
  })

  test('返回修改后改了原话：重新识别，不拿旧草稿', async () => {
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    await act(async () => { fireEvent.change(screen.getByRole('textbox', { name: '标题' }), { target: { value: '回监理电话' } }) })
    await key('Escape', {}, document.body)
    await typeText('后天上午十点给甲方回电话')
    await key('Enter')
    expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('给甲方回电话')
  })

  test('草稿阶段收起（快捷键/点外面）再弹出：还是草稿阶段，Esc 仍是返回修改', async () => {
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    await act(async () => { showCb?.() })
    await flush()
    expect(screen.getByText('识别结果')).toBeInTheDocument()
    await key('Escape', {}, document.body)
    expect(sent('capture.hide')).toHaveLength(0)
    expect(screen.queryByText('识别结果')).toBeNull()
  })

  test('打开了日期选择时 Esc 先关选择，不收窗', async () => {
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    openFields()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /哪天做/ })) })
    expect(screen.getByText('以后再说')).toBeInTheDocument()
    await key('Escape', {}, document.activeElement ?? document.body)
    expect(screen.queryByText('不安排')).toBeNull()
    expect(sent('capture.hide')).toHaveLength(0)
  })
})

describe('默认记到', () => {
  test('跟着主窗口：主窗口在日常 → 日常', async () => {
    prefs = { domain: 'daily' }
    await mount()
    expect(pressed('记到')).toBe('日常')
  })

  test('跟着主窗口：主窗口在「全部」→ 两边都不按下，识别模块判断', async () => {
    prefs = { domain: 'all' }
    await mount()
    expect(pressed('记到')).toBe('')
    await typeText('明天买菜')
    await key('Enter')
    openFields()
    expect(within(screen.getByTestId('row-domain')).getByText('日常')).toBeInTheDocument()
  })

  test('固定工程：不看主窗口', async () => {
    prefs = { domain: 'daily' }
    settings = { ...settings, defaultSide: 'work' }
    await mount()
    expect(pressed('记到')).toBe('工程')
  })

  test('固定日常', async () => {
    settings = { ...settings, defaultSide: 'daily' }
    await mount()
    expect(pressed('记到')).toBe('日常')
  })

  test('每次弹出重读：主窗口换了边就跟着换（没手动选过时）', async () => {
    prefs = { domain: 'work' }
    await mount()
    /* 偏好文件里残留旧 theme（1.4.4 前写入）：静默忽略，只换边 */
    prefs = { domain: 'daily', theme: 'dark' }
    await act(async () => { showCb?.() })
    await flush()
    expect(pressed('记到')).toBe('日常')
    /* 1.4.4 起只有浅色一套：不再给 <html> 写主题标记 */
    expect({ ...document.documentElement.dataset }).toEqual({})
    expect(document.activeElement).toBe(input())
  })

  test('全部模式的问题锁在工程，旁边写明', async () => {
    prefs = { domain: 'all' }
    await mount()
    await typeText('三楼卫生间渗水')
    await key('Enter')
    openFields()
    const row = screen.getByTestId('row-domain')
    expect(within(row).getByText('工程')).toBeInTheDocument()
    expect(within(row).getByText('问题一律归工程')).toBeInTheDocument()
    expect(within(row).queryByRole('button')).toBeNull()
  })
})

describe('一条草稿', () => {
  test('B6 行尾淡字可以展开和收回详细字段，收回仍可直接编辑标题并保存', async () => {
    await mount(); await typeText('明天下午三点给监理回电话'); await key('Enter')
    const fields = screen.getByRole('button', { name: '修改识别字段' })
    expect(fields).toHaveTextContent('待办 · 明天 15:00 提醒')
    expect(screen.queryByTestId('row-plan')).toBeNull()
    fireEvent.click(fields); expect(screen.getByTestId('row-plan')).toBeInTheDocument()
    fireEvent.click(fields); expect(screen.queryByTestId('row-plan')).toBeNull()
    fireEvent.change(screen.getByRole('textbox', { name: '标题' }), { target: { value: '联系监理' } })
    await key('Enter'); expect(lastDrafts()[0]).toMatchObject({ text: '联系监理', planDate: '2026-09-30' })
  })

  test('单条先显示标题和行尾提示；点开保留类型、归属、安排、提醒、截止及不确定原因', async () => {
    await mount()
    await typeText('后天下午提醒我约质监站验收')
    await key('Enter')
    openFields()
    for (const id of ['row-title', 'row-type', 'row-domain', 'row-plan']) {
      expect(screen.getByTestId(id)).toBeInTheDocument()
    }
    openFields()
    const remind = screen.getByTestId('row-plan')
    expect(remind.querySelector('.uns')).not.toBeNull()
    expect(within(remind).getByText(/没说几点/)).toBeInTheDocument()
  })

  test('点开改安排日：提醒跟着换日；保存的就是改后的值', async () => {
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    openFields()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /哪天做/ })) })
    await act(async () => { fireEvent.keyDown(document.querySelector('[data-day="2026-09-30"]')!, { key: 'ArrowRight' }) })
    await act(async () => { fireEvent.keyDown(document.querySelector('[data-day="2026-10-01"]')!, { key: 'Enter' }) })
    await key('Enter', {}, document.body)
    const d = lastDrafts()
    expect(d).toHaveLength(1)
    expect(d[0]).toMatchObject({ type: 'WORK_TASK', text: '给监理回电话', domain: 'work', planDate: '2026-10-01' })
    expect(businessDateTimeParts(parseReminderInstant(d[0]!['remindAt'] as string)!))
      .toEqual({ date: '2026-10-01', hour: 15, minute: 0 })
  })

  test('改标题、改类型为问题（分类必有、默认识别出的）、改归属', async () => {
    await mount()
    await typeText('明天给外架补连墙件')
    await key('Enter')
    await act(async () => { fireEvent.change(screen.getByRole('textbox', { name: '标题' }), { target: { value: '补连墙件' } }) })
    openFields()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^类型：/ })) })
    await act(async () => { fireEvent.click(within(screen.getByTestId('edit-type')).getByRole('button', { name: '问题' })) })
    openFields()
    expect(screen.getByTestId('row-category')).toHaveTextContent('安全')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存' })) })
    expect(lastDrafts()[0]).toMatchObject({ type: 'SITE_ISSUE', text: '补连墙件', category: '安全', domain: 'work' })
  })
})

describe('多条草稿', () => {
  const MULTI = '王工：\n明天上午把闭水试验记录发我\n周五前报下周劳务人数\n后天跟班组说停水'

  test('B6 多条识别只用行尾灰字，不再显示截止冲突 chip；字段仍可展开修改', async () => {
    const rows = recognize(MULTI, { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)
    rows[0] = { ...rows[0]!, planDate: '2026-10-06', dueAt: '2026-10-04', why: { due: '待确认' } }
    stored = serializeState({ text: MULTI, type: 'WORK_TASK', typeManual: false, side: 'work', sideManual: false,
      phase: 'draft', rows, rowsFor: '', batchId: 'cb-colors' })
    const removeAppCss = injectAppCss(), captureCss = document.createElement('style')
    captureCss.textContent = readFileSync(join(process.cwd(), 'app/src/capture/capture.css'), 'utf8'); document.head.append(captureCss)
    try {
      await mount()
      expect(document.querySelector('.mr .c')).toBeNull()
      for (const summary of document.querySelectorAll('.mr-summary')) expect(declared(summary, 'color')).toBe('var(--ink3)')
      fireEvent.click(screen.getByRole('button', { name: `改这一条：${rows[0]!.title}` }))
      openFields()
      expect(screen.getByTestId('row-plan')).toHaveTextContent('截止早于哪天做')
      expect(declared(screen.getByTestId('row-plan').querySelector('.why.r')!, 'color')).toBe('var(--ink3)')
    } finally { captureCss.remove(); removeAppCss() }
  })

  test('默认全勾；取消一条 → 只保存勾选的，按钮数字跟着变', async () => {
    await mount()
    await typeText(MULTI)
    await key('Enter')
    expect(screen.getByText('识别出 3 条')).toBeInTheDocument()
    const boxes = screen.getAllByRole('checkbox')
    expect(boxes.map(b => b.getAttribute('aria-checked'))).toEqual(['true', 'true', 'true'])
    await act(async () => { fireEvent.click(boxes[1]!) })
    expect(screen.getByRole('button', { name: '保存 2 条' })).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存 2 条' })) })
    const d = lastDrafts()
    expect(d.map(x => x['text'])).toEqual(['把闭水试验记录发我', '跟班组说停水'])
    expect(sent('items.createDrafts')).toHaveLength(1)
  })

  test('一条都没勾 → 保存按钮不能用', async () => {
    await mount()
    await typeText(MULTI)
    await key('Enter')
    for (const b of screen.getAllByRole('checkbox')) await act(async () => { fireEvent.click(b) })
    expect(screen.getByRole('button', { name: '保存 0 条' })).toBeDisabled()
    await key('Enter', {}, document.body)
    expect(sent('items.createDrafts')).toHaveLength(0)
  })

  test('点开某一条修改', async () => {
    await mount()
    await typeText(MULTI)
    await key('Enter')
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /^改这一条/ })[2]!) })
    await act(async () => { fireEvent.change(screen.getByRole('textbox', { name: '标题' }), { target: { value: '通知班组停水' } }) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存 3 条' })) })
    expect(lastDrafts()[2]).toMatchObject({ text: '通知班组停水' })
  })
})

describe('保存', () => {
  test('成功：「已记下 N 条」，约 1 秒后收起并清空；暂存由保存事务清掉，界面不再写回', async () => {
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    await key('Enter', {}, document.body)
    await flush()
    expect(screen.getByText('已记下 1 条')).toBeInTheDocument()
    expect(sent('capture.hide')).toHaveLength(0)
    await flush(1000)
    expect(sent('capture.hide')).toHaveLength(1)
    expect(input()).toHaveValue('')
    expect(screen.queryByText('识别结果')).toBeNull()
    expect(stored === null || (JSON.parse(stored) as { rows: unknown[] }).rows.length === 0).toBe(true)
  })

  test('失败：小窗里提示错误，草稿原样留着，可以再保存', async () => {
    failSave = '问题要先选分类'
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    await key('Enter', {}, document.body)
    await flush()
    expect(screen.getByRole('alert')).toHaveTextContent('问题要先选分类')
    expect(screen.getByText('识别结果')).toBeInTheDocument()
    await flush(2000)
    expect(sent('capture.hide')).toHaveLength(0)
    failSave = null
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存' })) })
    await flush()
    expect(screen.getByText('已记下 1 条')).toBeInTheDocument()
  })
})

describe('r2 F1：保存成功后提示期间退出，重启不会恢复可再提交的草稿', () => {
  const MULTI = '王工：\n明天上午把闭水试验记录发我\n周五前报下周劳务人数'
  const restart = async (): Promise<void> => {
    /* 正常退出：renderer 的定时器不会再跑——直接卸载整页，再用同一份「meta」重新挂上 */
    document.body.innerHTML = ''
    await mount()
  }

  for (const [name, text, n] of [['单条', '明天下午三点给监理回电话', 1], ['多条', MULTI, 2]] as const) {
    for (const at of [0, 150, 999]) {
      test(`${name}：提示出现后 ${at}ms 退出 → 重启是空白输入，没有草稿；只提交过一次`, async () => {
        await mount()
        await typeText(text)
        await key('Enter')
        await flush(400)                                   // 草稿已经防抖存进暂存
        expect(JSON.parse(stored!)).toMatchObject({ phase: 'draft' })
        await key('Enter', {}, document.body)
        await flush()
        expect(screen.getByText(`已记下 ${n} 条`)).toBeInTheDocument()
        await flush(at)
        await restart()
        expect(input()).toHaveValue('')
        expect(screen.queryByText('识别结果')).toBeNull()
        expect(screen.queryByText(/识别出/)).toBeNull()
        expect(sent('items.createDrafts')).toHaveLength(1)
      })
    }
  }

  test('提示期间窗口失焦（补存一次）：不把刚提交的草稿写回暂存', async () => {
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    await flush(400)
    await key('Enter', {}, document.body)
    await flush()
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    await flush(400)
    expect(stored === null || (JSON.parse(stored) as { rows: unknown[] }).rows.length === 0).toBe(true)
  })

  test('保存请求在路上时失焦：不补存（不和保存事务抢暂存）', async () => {
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    await flush(400)
    const before = sent('capture.saveState').length
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Enter' })
      window.dispatchEvent(new Event('blur'))
    })
    await flush()
    const after = calls.slice(calls.findIndex(c => c.method === 'items.createDrafts'))
    expect(after.filter(c => c.method === 'capture.saveState' && (c.params as { state: string }).state.includes('给监理'))).toHaveLength(0)
    expect(sent('capture.saveState').length).toBeGreaterThanOrEqual(before)
  })

  test('批次 ID：同一批带同一个；返回修改原样拿回不换；改了原话重识别换新的', async () => {
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    await flush(400)
    const b1 = (JSON.parse(stored!) as { batchId: string }).batchId
    expect(b1).toMatch(/.+/)
    await key('Escape', {}, document.body)
    await key('Enter')
    await flush(400)
    expect((JSON.parse(stored!) as { batchId: string }).batchId).toBe(b1)
    await key('Escape', {}, document.body)
    await typeText('后天给甲方回电话')
    await key('Enter')
    await flush(400)
    const b2 = (JSON.parse(stored!) as { batchId: string }).batchId
    expect(b2).not.toBe(b1)
    await key('Enter', {}, document.body)
    await flush()
    expect((sent('items.createDrafts')[0]!.params as { batchId: string }).batchId).toBe(b2)
  })

  test('万一恢复出已提交过的那批（旧版本留下的）：再保存 → main 回「已保存过」→ 当成功、清空', async () => {
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    await flush(400)
    const snapshot = stored!
    await key('Enter', {}, document.body)
    await flush(1000)
    stored = snapshot                                     // 模拟残留的暂存
    await act(async () => { document.body.innerHTML = '' })
    await mount()
    expect(screen.getByText('识别结果')).toBeInTheDocument()
    await key('Enter', {}, document.body)
    await flush()
    expect(screen.getByText('已记下 1 条')).toBeInTheDocument()
    await flush(1000)
    expect(input()).toHaveValue('')
    expect(sent('items.createDrafts')).toHaveLength(2)
    expect(committed.size).toBe(1)                        // 两次是同一批，只落了一次
  })

  test('保存失败：草稿原样留着，之后照常边打边存', async () => {
    failSave = '长度超过 5000'
    await mount()
    await typeText('明天下午三点给监理回电话')
    await key('Enter')
    await flush(400)
    await key('Enter', {}, document.body)
    await flush()
    expect(screen.getByRole('alert')).toBeInTheDocument()
    await act(async () => { fireEvent.change(screen.getByRole('textbox', { name: '标题' }), { target: { value: '回电话' } }) })
    await flush(400)
    expect(JSON.parse(stored!)).toMatchObject({ phase: 'draft' })
    expect(stored).toContain('回电话')
  })
})

describe('r3 F3：快速提交失败后，不再编辑也能恢复最新草稿', () => {
  for (const [name, text, count] of [
    ['单条', '失败边界原始标题', 1],
    ['多条', '王工：\n明天上午把闭水试验记录发我\n周五前报下周劳务人数', 2],
  ] as const) {
    for (const afterFailureMs of [0, 1100]) {
      test(`${name}：修改后立即提交失败，不再编辑，${afterFailureMs}ms 后退出重启保留最新内容`, async () => {
        const view = render(<CaptureApp />)
        await flush()
        await typeText(text)
        await key('Enter')
        await flush(400)
        const previous = JSON.parse(stored!) as CaptureState
        expect(previous.rows).toHaveLength(count)
        if (count > 1) {
          await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /^改这一条/ })[0]!) })
        }
        const latest = '新'.repeat(5001)
        await act(async () => {
          fireEvent.change(screen.getByRole('textbox', { name: '标题' }), { target: { value: latest } })
        })
        expect((JSON.parse(stored!) as CaptureState).rows[0]!.title).toBe(previous.rows[0]!.title)
        failSave = '长度超过 5000'
        await key('Enter', {}, document.body)
        await flush()
        expect(screen.getByRole('alert')).toHaveTextContent('长度超过 5000')
        expect(lastDrafts()[0]).toMatchObject({ text: latest })
        await flush(afterFailureMs)
        expect(JSON.parse(stored!)).toMatchObject({
          phase: 'draft', batchId: previous.batchId,
          rows: [{ ...previous.rows[0], title: latest }, ...previous.rows.slice(1)],
        })
        await act(async () => { view.unmount() })
        await mount()
        if (count > 1) {
          await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /^改这一条/ })[0]!) })
        }
        expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue(latest)
        expect(sent('items.createDrafts')).toHaveLength(1)
        expect(committed.size).toBe(0)
      })
    }
  }
})

describe('字留着', () => {
  test('边打边存（防抖）；失焦立刻存', async () => {
    await mount()
    await typeText('给监理')
    expect(sent('capture.saveState')).toHaveLength(0)
    await flush(400)
    expect(JSON.parse(stored!)).toMatchObject({ text: '给监理' })
    await typeText('给监理回电话')
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    await flush()
    expect(JSON.parse(stored!)).toMatchObject({ text: '给监理回电话' })
  })

  test('重启后恢复：字和草稿都在', async () => {
    const rows = recognize('明天下午三点给监理回电话', { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)
    const s: CaptureState = {
      text: '明天下午三点给监理回电话', type: 'WORK_TASK', typeManual: false,
      side: 'daily', sideManual: true, phase: 'draft', rows, rowsFor: '', batchId: 'cb-restored',
    }
    stored = serializeState(s)
    await mount()
    expect(input()).toHaveValue('明天下午三点给监理回电话')
    expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('给监理回电话')
    expect(pressed('记到')).toBe('日常')
  })

  test('坏的存盘不炸，当空白开', async () => {
    stored = '{broken'
    await mount()
    expect(input()).toHaveValue('')
  })
})

describe('窗口高度', () => {
  test('内容高度 + 四周出血报给 main', async () => {
    await mount()
    expect(heights.length).toBeGreaterThan(0)
    expect(heights.at(-1)).toBeGreaterThanOrEqual(48)
  })
})

test('B6 归属与类型淡字菜单改值，与 Alt+1/2/3 一致', async () => {
  await mount()
  fireEvent.click(screen.getByRole('button', { name: '归属', exact: true }))
  fireEvent.click(within(screen.getByRole('group', { name: '归属选项' })).getByRole('button', { name: '日常' }))
  expect(pressed('记到')).toBe('日常')
  fireEvent.click(screen.getByRole('button', { name: '归属', exact: true }))
  fireEvent.click(within(screen.getByRole('group', { name: '归属选项' })).getByRole('button', { name: '工程' }))
  for (const [i, label] of ['待办', '问题', '记录'].entries()) {
    fireEvent.click(screen.getByRole('button', { name: '类型', exact: true }))
    fireEvent.click(within(screen.getByRole('group', { name: '类型选项' })).getByRole('button', { name: label }))
    expect(pressed('类型')).toBe(label)
    await key(String(i + 1), { altKey: true, code: `Digit${i + 1}` })
    expect(pressed('类型')).toBe(label)
  }
})
