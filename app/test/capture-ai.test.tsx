import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import CaptureApp from '../src/capture/CaptureApp'
import { parseCapture } from '@core/capture/parse.ts'
import type { CaptureRecognition } from '@core/capture/ai.ts'
import { recognizeCaptureAi } from '@core/capture/ai.ts'
import { businessReminderInstant } from '@core/domain/date.ts'
import { captureAiAvailable } from '../src/capture/ai'
import { restoreState, serializeState, EMPTY_STATE, mergeDraftRows, recognize } from '../src/capture/logic'
import type { AiSettingsView } from '@core/service/ai-gateway.ts'

const NOW = Date.parse('2026-10-04T10:00:00+08:00')
let configured = true
let stored: string | null = null
let calls: { method: string; params: any; requestId?: string }[]
let cancellations: string[]
let resolveAi: (value: any) => void
const result = (multi = false): CaptureRecognition => ({ source: 'ai', provider: '本地测试', model: 'fake-model',
  drafts: parseCapture(multi ? '明天联系监理\n后天联系监理' : '明天联系监理', { side: 'work', today: '2026-10-04', now: '10:00' }).map((d, i) => ({ ...d, title: `AI 标题${i}`, remindUnsure: true, remindReason: '上午没说几点' })),
  duplicates: multi ? [{ kind: 'batch', draftIndex: 1, earlierIndex: 0 }] : [],
})
const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const type = (text: string) => fireEvent.change(screen.getByRole('textbox', { name: '记一件事' }), { target: { value: text } })
const enter = () => fireEvent.keyDown(screen.getByRole('textbox', { name: '记一件事' }), { key: 'Enter' })
const mount = async () => { render(<CaptureApp />); await flush(); type('明天联系监理'); enter() }
const complete = async (value = result()) => { await act(async () => resolveAi({ ok: true, value })) }
const openFields = (): void => {
  const button = screen.queryByRole('button', { name: '修改识别字段' })
  if (button?.getAttribute('aria-expanded') === 'false') fireEvent.click(button)
}

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW); configured = true; stored = null; calls = []; cancellations = []
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  window.api = {
    request: async (method, params, requestId) => {
      calls.push({ method, params, requestId })
      if (method === 'ai.settings') return { ok: true, value: { enabled: configured, providers: configured ? [{ id: 'local', name: '本地测试', baseUrl: 'http://127.0.0.1:18888', hasKey: false, models: ['fake-model'], format: 'openai' }] : [], routes: { fast: configured ? { providerId: 'local', model: 'fake-model' } : null } } }
      if (method === 'capture.recognize') return await new Promise(r => { resolveAi = r })
      if (method === 'capture.state') return { ok: true, value: stored }
      if (method === 'capture.saveState') stored = params.state
      if (method === 'app.getUiState') return { ok: true, value: { prefs: {}, warning: null } }
      if (method === 'ai.undo') return { ok: true, value: { undone: 2, skipped: [{ itemId: 'one', field: null }, { itemId: 'one', field: 'text' }] } }
      return { ok: true, value: {} }
    },
    cancelCaptureRecognition: id => { cancellations.push(id) },
    subscribe: () => () => {},
  }
})
afterEach(async () => { cleanup(); await act(async () => {}); delete window.api; vi.unstubAllGlobals(); vi.useRealTimers() })

test('R01 规则版先出，停手 800ms 才发；3 秒后提示网络较慢', async () => {
  await mount(); expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('联系监理')
  await flush(799); expect(calls.filter(c => c.method === 'capture.recognize')).toHaveLength(0)
  await flush(1); expect(calls.filter(c => c.method === 'capture.recognize')).toHaveLength(1)
  expect(screen.getByText('AI 正在识别…')).toBeInTheDocument()
  await flush(2999); expect(screen.queryByText(/网络较慢/)).toBeNull()
  await flush(1); expect(screen.getByText(/网络较慢/)).toBeInTheDocument()
})
test('R02 再打字取消请求，旧响应丢弃', async () => {
  await mount(); await flush(800); const old = resolveAi
  fireEvent.click(screen.getByRole('button', { name: '返回修改' })); type('后天买菜'); enter()
  expect(cancellations).toHaveLength(1)
  await act(async () => old({ ok: true, value: result() }))
  expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('买菜'); expect(screen.queryByText('AI 识别结果')).toBeNull()
})
test('R03 用户改过任一字段就不替换', async () => {
  await mount(); await flush(800)
  fireEvent.change(screen.getByRole('textbox', { name: '标题' }), { target: { value: '我的版本' } })
  await complete()
  expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('我的版本')
  expect(screen.getByText('已按你改的为准')).toBeInTheDocument()
})
test('R04 等 AI 时 Enter 保存当前规则结果，不带信封', async () => {
  await mount(); await flush(800); enter(); await flush()
  const saves = calls.filter(c => c.method === 'items.createDrafts')
  expect(saves).toHaveLength(1); expect(saves[0]!.params.__ai).toBeUndefined()
  expect(saves[0]!.params.drafts[0].text).toBe('联系监理')
  await complete(); expect(screen.queryByText('AI 识别结果')).toBeNull()
})
test('R05 AI 结果用户再改保存仍带一个 opId；撤销无信封，展示 undone 与按事项去重的 skipped', async () => {
  await mount(); await flush(800); await complete()
  expect(screen.getByText('AI 识别结果')).toBeInTheDocument(); expect(screen.getByText('原文：明天联系监理')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: '标题' }), { target: { value: '改过的 AI' } })
  enter(); enter(); await flush()
  const saves = calls.filter(c => c.method === 'items.createDrafts')
  expect(saves).toHaveLength(1); expect(saves[0]!.params.__ai).toEqual({ opId: expect.any(String), provider: '本地测试', model: 'fake-model' })
  fireEvent.click(screen.getByRole('button', { name: '撤销' })); await flush()
  expect(calls.find(c => c.method === 'ai.undo')!.params).toEqual({ opId: saves[0]!.params.__ai.opId })
  expect(screen.getByText('已撤销 2 条，1 条已经被改过，没动')).toBeInTheDocument()
  await flush(1500); expect(calls.filter(c => c.method === 'capture.hide')).toHaveLength(1)
})
test('R06 合并保留前条，以后条非空补前条空字段，AI 来源保持', async () => {
  await mount(); await flush(800); const r = result(true); r.drafts[0]!.due = null; r.drafts[1]!.due = '2026-10-08'; await complete(r)
  fireEvent.click(screen.getByRole('button', { name: '合并成一条' }))
  expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('AI 标题0')
  enter(); await flush(); const save = calls.find(c => c.method === 'items.createDrafts')!.params
  expect(save.drafts).toHaveLength(1); expect(save.drafts[0].dueAt).toBe('2026-10-08'); expect(save.__ai).toBeDefined()
})
test('R07 已有重复单条不记清空输入，不能误存', async () => {
  await mount(); await flush(800); const r = result(); r.duplicates = [{ kind: 'existing', draftIndex: 0, itemId: 'existing', title: '已有事项' }]; await complete(r)
  expect(screen.getByText(/可能和已有的「已有事项」是一件事/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '这条不记了' })); enter(); await flush()
  expect(screen.queryByRole('button', { name: '保存' })).toBeNull(); expect(screen.getByRole('textbox', { name: '记一件事' })).toHaveValue(''); expect(calls.filter(c => c.method === 'items.createDrafts')).toHaveLength(0)
})
test('R08 没配好零识别请求，规则标题提示字段和原来一致，没有 AI 或撤销字样', async () => {
  configured = false; await mount(); await flush(4000)
  expect(screen.getByText('识别结果')).toBeInTheDocument(); expect(screen.queryByText('不确定的地方已标黄，可以直接保存')).toBeNull()
  expect(screen.queryByText(/AI|原文：|撤销/)).toBeNull(); expect(calls.filter(c => c.method === 'capture.recognize')).toHaveLength(0)
  expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('联系监理')
})
test('R09 失败显示人话，不阻塞规则保存', async () => {
  await mount(); await flush(800); await complete({ source: 'rules', drafts: [], duplicates: [], fail: { ok: false, reason: 'network', message: '网络错误：fetch failed' } })
  expect(screen.getByText('AI 暂不可用：连不上：地址不对或网络没通。已按内置规则识别')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '保存' })).toBeEnabled()
})
test('R10 停手之前连续输入只发最新一次，AI 可先于 Enter 到达', async () => {
  render(<CaptureApp />); await flush(); type('明天联系监理'); await flush(600); type('后天联系监理'); await flush(799)
  expect(calls.filter(c => c.method === 'capture.recognize')).toHaveLength(0)
  await flush(1); await complete(); enter()
  expect(screen.getByText('AI 识别结果')).toBeInTheDocument()
  expect(calls.filter(c => c.method === 'capture.recognize')).toHaveLength(1)
  expect(calls.find(c => c.method === 'capture.recognize')!.params.text).toBe('后天联系监理')
})
test('R11 总开关、路由、服务商与 key 各自缺失时不可用，本机地址无需 key', () => {
  const p = { id: 'p', name: '测试', format: 'openai', baseUrl: 'https://invalid.example', hasKey: false } as AiSettingsView['providers'][number]
  const v = { enabled: true, providers: [p], routes: { fast: { providerId: 'p', model: 'm' }, deep: null, vision: null } } as AiSettingsView
  expect(captureAiAvailable(v)).toBe(false)
  expect(captureAiAvailable({ ...v, providers: [{ ...p, hasKey: true }] })).toBe(true)
  expect(captureAiAvailable({ ...v, providers: [{ ...p, baseUrl: 'http://127.0.0.1:18888' }] })).toBe(true)
  expect(captureAiAvailable({ ...v, enabled: false })).toBe(false)
  expect(captureAiAvailable({ ...v, routes: { ...v.routes, fast: null } })).toBe(false)
  expect(captureAiAvailable({ ...v, providers: [] })).toBe(false)
})
test('R12 AI 来源和查重暂存恢复；合并后所有查重索引重新映射', () => {
  const rows = recognize('明天联系监理\n后天联系监理\n明天整理材料', EMPTY_STATE, NOW)
  const s = { ...EMPTY_STATE, phase: 'draft' as const, rows, ai: { provider: 'p', model: 'm', duplicates: [
    { kind: 'batch' as const, draftIndex: 1, earlierIndex: 0 }, { kind: 'batch' as const, draftIndex: 2, earlierIndex: 1 },
    { kind: 'existing' as const, draftIndex: 1, itemId: 'e', title: '已有' },
  ] } }
  expect(restoreState(serializeState(s))!.ai).toEqual(s.ai)
  const merged = mergeDraftRows(s, 0, 1)
  expect(merged.rows).toHaveLength(2)
  expect(merged.ai!.duplicates).toEqual([{ kind: 'batch', draftIndex: 1, earlierIndex: 0 }, { kind: 'existing', draftIndex: 0, itemId: 'e', title: '已有' }])
  const emptyTitle = { ...s, rows: s.rows.map((r, i) => i === 0 ? { ...r, title: '  ' } : r) }
  expect(mergeDraftRows(emptyTitle, 0, 1).rows[0]!.title).toBe(s.rows[1]!.title)
})
test('R13 修改原文后 AI 先到也生成新 batchId，避免复用旧批次防重账本', async () => {
  await mount(); await flush(800); await complete(); await flush(300)
  const first = JSON.parse(calls.filter(c => c.method === 'capture.saveState').at(-1)!.params.state).batchId
  fireEvent.click(screen.getByRole('button', { name: '返回修改' })); type('后天整理材料清单')
  await flush(800); await complete(); enter(); enter(); await flush()
  expect(calls.find(c => c.method === 'items.createDrafts')!.params.batchId).not.toBe(first)
})

test('R14 r1 HTTP 降级用冒号，保留人话原因而无嵌套括号', async () => {
  await mount(); await flush(800); await complete({ source: 'rules', drafts: [], duplicates: [], fail: { ok: false, reason: 'http', status: 503, message: 'HTTP 503' } })
  expect(screen.getByText('AI 暂不可用：服务报错（HTTP 503）。已按内置规则识别')).toBeInTheDocument()
})
test('R15 r1 日期行多条原因用分号隔开，推断截止日也标黄', async () => {
  await mount(); await flush(800)
  const r = result(); Object.assign(r.drafts[0]!, { planDateUnsure: true, planDateReason: '安排日原因',
    remind: { date: '2026-10-05', time: '09:00' }, remindReason: '提醒原因', due: '2026-10-09', dueUnsure: true, dueReason: '截止原因' })
  await complete(r)
  openFields()
  expect(screen.getByTestId('row-plan')).toHaveTextContent('安排日原因；提醒原因；截止原因')
  expect(screen.getByText('10/9 截止').closest('.date-part')).toHaveClass('uns')
})
test('R16 r1 从网关到渲染再保存，规则提醒日期不会被 AI 安排日重写', async () => {
  await mount(); fireEvent.click(screen.getByRole('button', { name: '返回修改' }))
  const text = '周五前下午三点联系监理'; type(text); enter(); await flush(800)
  const recognized = await recognizeCaptureAi({ text, side: 'work' }, { available: () => true,
    contentScope: () => ({ title: false, steps: false, note: false, timeline: false }),
    complete: async () => ({ ok: true, provider: '本地测试', providerId: 'fake', model: 'fake-model', ms: 1,
      json: { drafts: [{ original: text, title: '联系监理', type: 'WORK_TASK', category: null, domain: 'work',
        planDate: '2026-10-06', due: null, date: null, remind: null }], duplicates: [] } }),
  }, () => [], NOW)
  await complete(recognized); enter(); await flush()
  const d = calls.find(c => c.method === 'items.createDrafts')!.params.drafts[0]
  expect(d.planDate).toBe('2026-10-09'); expect(d.dueAt).toBe('2026-10-09')
  expect(d.remindAt).toBe(businessReminderInstant('2026-10-09', 15, 0))
})

test('I1 D2 手选问题后 AI 每条都锁类型，标题条数仍按 AI', async () => {
  render(<CaptureApp />); await flush(); type('明天联系监理')
  fireEvent.keyDown(screen.getByRole('textbox', { name: '记一件事' }), { key: '2', code: 'Digit2', altKey: true }); enter()
  await flush(800); await complete(result(true)); enter(); await flush()
  const drafts = calls.find(c => c.method === 'items.createDrafts')!.params.drafts
  expect(drafts).toHaveLength(2); expect(drafts.every((d: any) => d.type === 'SITE_ISSUE' && d.domain === 'work')).toBe(true)
  expect(drafts[0].text).toBe('AI 标题0')
})
test('I5 D3 D4 日常的 AI 问题转待办，归属随记到，提示与规则一致', async () => {
  await mount(); fireEvent.click(screen.getByRole('button', { name: '归属', exact: true })); fireEvent.click(screen.getByRole('button', { name: '日常' })); await flush(800)
  const r = result(); Object.assign(r.drafts[0]!, { type: 'SITE_ISSUE', domain: 'work', category: '质量', typeHint: '过期提示' }); await complete(r)
  openFields()
  expect(screen.getByTestId('row-type')).toHaveTextContent('待办日常一边不记问题，要记问题请切到工程')
  openFields()
  expect(screen.getByTestId('row-domain')).toHaveTextContent('日常'); expect(screen.queryByText('过期提示')).toBeNull()
})
test('I2 D6 单条不记清暂存聚焦，可立即输入，重新打开不恢复', async () => {
  await mount(); await flush(800); const r = result(); r.duplicates = [{ kind: 'existing', draftIndex: 0, itemId: 'e', title: '已有' }]; await complete(r)
  fireEvent.click(screen.getByRole('button', { name: '这条不记了' })); await flush()
  expect(screen.getByRole('textbox', { name: '记一件事' })).toHaveValue(''); expect(screen.getByRole('textbox', { name: '记一件事' })).toHaveFocus()
  expect(screen.getByText('没记')).toBeInTheDocument(); expect(JSON.parse(stored!).rows).toEqual([])
  cleanup(); render(<CaptureApp />); await flush(); expect(screen.getByRole('textbox', { name: '记一件事' })).toHaveValue('')
  type('后天买菜'); expect(screen.queryByText('没记')).toBeNull(); enter(); expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('买菜')
})
test('I3 m8 Q5 切记到或类型不重发不清手改，只有原话改变才清零', async () => {
  await mount(); await flush(800); await complete()
  fireEvent.change(screen.getByRole('textbox', { name: '标题' }), { target: { value: '我的版本' } })
  fireEvent.click(screen.getByRole('button', { name: '归属', exact: true })); fireEvent.click(screen.getByRole('button', { name: '日常' })); await flush(800)
  expect(calls.filter(c => c.method === 'capture.recognize')).toHaveLength(1)
  expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('我的版本')
  fireEvent.click(screen.getByRole('button', { name: '返回修改' })); fireEvent.click(screen.getByRole('button', { name: '类型', exact: true })); fireEvent.click(screen.getByRole('button', { name: '记录' })); enter(); await flush(800)
  expect(calls.filter(c => c.method === 'capture.recognize')).toHaveLength(1)
  expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('我的版本'); expect(JSON.parse(stored!).edited).toBe(true)
})
test('I3 m8 重启恢复的手改草稿不能被 AI 覆盖', async () => {
  await mount(); await flush(800); await complete()
  fireEvent.change(screen.getByRole('textbox', { name: '标题' }), { target: { value: '重启仍保留' } }); await flush(300)
  const snapshot = stored; cleanup(); stored = snapshot; render(<CaptureApp />); await flush(); await flush(800); await complete()
  expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('重启仍保留'); expect(screen.getByText('已按你改的为准')).toBeInTheDocument()
})
test('D7 撤销按钮停留4秒，悬停与焦点暂停，离开重计4秒', async () => {
  await mount(); await flush(800); await complete(); enter(); await flush(3000)
  const button = screen.getByRole('button', { name: '撤销' }); expect(calls.filter(c => c.method === 'capture.hide')).toHaveLength(0)
  fireEvent.mouseEnter(button); await flush(5000); expect(calls.filter(c => c.method === 'capture.hide')).toHaveLength(0)
  fireEvent.mouseLeave(button); await flush(3999); expect(calls.filter(c => c.method === 'capture.hide')).toHaveLength(0)
  fireEvent.focus(button); await flush(5000); expect(calls.filter(c => c.method === 'capture.hide')).toHaveLength(0)
  fireEvent.blur(button); await flush(4000); expect(calls.filter(c => c.method === 'capture.hide')).toHaveLength(1)
})
test('D7 撤销等待期间不收起，显示结果后停留1.5秒；规则保存仍1秒', async () => {
  await mount(); await flush(800); await complete(); enter(); await flush()
  const request = window.api!.request; let finish!: (v: any) => void
  window.api!.request = async (method, params, id) => method === 'ai.undo' ? await new Promise(r => { finish = r }) : request(method, params, id)
  fireEvent.click(screen.getByRole('button', { name: '撤销' })); await flush(5000)
  expect(calls.filter(c => c.method === 'capture.hide')).toHaveLength(0)
  await act(async () => finish({ ok: true, value: { undone: 1, skipped: [] } })); await flush(1499)
  expect(screen.getByText('已撤销 1 条')).toBeInTheDocument(); expect(calls.filter(c => c.method === 'capture.hide')).toHaveLength(0)
  await flush(1); expect(calls.filter(c => c.method === 'capture.hide')).toHaveLength(1)
  cleanup(); calls = []; configured = false; await mount(); enter(); await flush(999)
  expect(calls.filter(c => c.method === 'capture.hide')).toHaveLength(0); await flush(1); expect(calls.filter(c => c.method === 'capture.hide')).toHaveLength(1)
})
test('m5 周五上午原因逐句去重，全文title可查看', async () => {
  configured = false; render(<CaptureApp />); await flush(); type('周五上午联系监理'); enter()
  const reason = '本周这天已经过了，先按下周；「上午」没说几点，先按 9:00'
  openFields()
  expect(screen.getByTestId('row-plan').querySelector('.why')).toHaveTextContent(reason)
  openFields()
  expect(screen.getByTestId('row-plan').querySelector('.why')).toHaveAttribute('title', reason)
})
test('m6 随手记未知错误兜底为出错了', async () => {
  await mount(); await flush(800); await complete({ source: 'rules', drafts: [], duplicates: [], fail: { ok: false, reason: 'network', message: '内部错误：fixture' } })
  expect(screen.getByText('AI 暂不可用：出错了。已按内置规则识别')).toBeInTheDocument()
})
test('m7 输入法组词期间不计时，结束后重新800ms', async () => {
  render(<CaptureApp />); await flush(); const input = screen.getByRole('textbox', { name: '记一件事' })
  fireEvent.compositionStart(input); type('mingtian'); await flush(1200); expect(calls.filter(c => c.method === 'capture.recognize')).toHaveLength(0)
  type('明天联系监理'); fireEvent.compositionEnd(input); await flush(799); expect(calls.filter(c => c.method === 'capture.recognize')).toHaveLength(0)
  await flush(1); expect(calls.filter(c => c.method === 'capture.recognize')).toHaveLength(1)
})
test('m9 多条AI头显示条数，头与查重有spark图标', async () => {
  await mount(); await flush(800); await complete(result(true))
  expect(screen.getByText('识别出 2 条')).toBeInTheDocument()
  expect(document.querySelector('.draft-h .spark-filled')).not.toBeNull(); expect(document.querySelector('.qc-duplicate svg')).not.toBeNull()
})
test('I1 D2 在途时切类型锁最新手选，不重发，原话改变才再识别', async () => {
  render(<CaptureApp />); await flush(); type('明天联系监理'); await flush(800)
  fireEvent.click(screen.getByRole('button', { name: '类型', exact: true })); fireEvent.click(screen.getByRole('button', { name: '问题' })); await flush(800)
  expect(calls.filter(c => c.method === 'capture.recognize')).toHaveLength(1)
  await complete(); enter(); openFields(); expect(screen.getByTestId('row-type')).toHaveTextContent('问题你选的')
  fireEvent.change(screen.getByRole('textbox', { name: '标题' }), { target: { value: '修改标题' } })
  fireEvent.click(screen.getByRole('button', { name: '返回修改' })); type('后天联系监理'); await flush(800); await complete(); enter()
  expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('AI 标题0'); expect(calls.filter(c => c.method === 'capture.recognize')).toHaveLength(2)
})
test('I2 D6 多条这条不记了仍仅取消勾选，保留原话和其他草稿', async () => {
  await mount(); await flush(800); const r = result(true); r.duplicates = [{ kind: 'existing', draftIndex: 1, itemId: 'e', title: '已有' }]; await complete(r)
  fireEvent.click(screen.getByRole('button', { name: '这条不记了' })); await flush(300)
  expect(screen.getAllByRole('checkbox')).toHaveLength(2); expect(screen.getAllByRole('checkbox')[1]).toHaveAttribute('aria-checked', 'false')
  expect(screen.getByRole('textbox', { name: '记一件事' })).toHaveValue('明天联系监理'); expect(JSON.parse(stored!).rows).toHaveLength(2)
})
test('I1 D2 手选记录时业务日期仍保留原话规则的截止日期', async () => {
  render(<CaptureApp />); await flush(); type('周五前整理资料')
  fireEvent.keyDown(screen.getByRole('textbox', { name: '记一件事' }), { key: '3', code: 'Digit3', altKey: true }); enter(); await flush(800)
  const r = result(); r.drafts = parseCapture('周五前整理资料', { side: 'work', today: '2026-10-04', now: '10:00' })
  await complete(r); enter(); await flush()
  expect(calls.find(c => c.method === 'items.createDrafts')!.params.drafts[0]).toMatchObject({ type: 'WORK_NOTE', businessDate: '2026-10-09' })
})
