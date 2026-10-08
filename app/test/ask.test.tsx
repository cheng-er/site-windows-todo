import { afterEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { AskPanel } from '../src/capture/ask/AskPanel'
import { createClient, ClientError } from '@core/client.ts'
import { readFileSync } from 'node:fs'
import { createIpcTransport } from '../src/lib/ipc-transport'
import type { AskResult } from '@core/ask/contracts.ts'
import type { AppClient } from '@core/client.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks(); delete window.api })
const fixture = (patch: Partial<AskResult> = {}): AskResult => ({
  mode: 'answer', question: '闭水发了吗', expanded: false,
  query: { keywords: ['闭水'], domain: 'work', types: [], status: 'any', dateField: null, from: null, to: null, sort: null },
  answer: '还没有发，今天先处理闭水记录。', sources: [{ id: 'a', reason: '截止昨天，时间线里还没发' }],
  items: [{ id: 'a', type: 'WORK_TASK', status: 'OPEN', text: '发闭水试验记录给王工', domain: 'work', businessDate: '2026-10-04', createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1, photos: [], tags: [], timeline: [] }],
  usage: { count: 1, categories: ['结构字段', '标题', '时间线片段'], provider: '本地测试', model: 'fake-deep' }, ...patch,
})
const flush = async () => { await act(async () => {}) }
function setup(result = fixture()) {
  const calls: { method: string; params: any; signal?: AbortSignal }[] = []
  let response = result, finish: ((r: AskResult) => void) | undefined, hold = false
  let write: any = { done: ['a'], failed: [] }
  let currentItem = fixture().items[0], onChange: ((reason: any) => void) | undefined
  let undoResult = { undone: 1, skipped: [] as { reason: string }[] }
  let writeError: Error | undefined
  let queryError: Error | undefined
  const getErrors = new Map<string, Error>()
  const clientFor = (signal?: AbortSignal): AppClient => ({
    request: async (method, params) => {
      calls.push({ method, params, signal })
      if (method === 'ask.run') { if (queryError) throw queryError; return (hold ? await new Promise<AskResult>(r => { finish = r }) : response) as any }
      if (method === 'items.get') { const id = (params as { id: string }).id; if (getErrors.has(id)) throw getErrors.get(id); return { ...currentItem, id } as any }
      return currentItem as any
    },
    mutate: async (method, params) => { calls.push({ method, params }); if (writeError) throw writeError; return (method === 'ai.undo' ? undoResult
      : method === 'items.toggleDone' ? { item: { ...fixture().items[0], status: 'DONE' } } : write) as any },
    subscribe: cb => { onChange = cb; return () => { onChange = undefined } }, invalidate: () => {},
  })
  const open = vi.fn(), close = vi.fn(), copy = vi.fn(async () => {})
  const props = { clientFor, side: 'work' as const, onOpenItem: open, onClose: close, copyText: copy, today: '2026-10-04' }
  const view = render(<AskPanel {...props} />)
  return { calls, open, close, copy, props, view, setResult(r: AskResult) { response = r }, hold() { hold = true }, resolve(r = result) { finish!(r) }, setWrite(v: any) { write = v },
    setUndo(v: typeof undoResult) { undoResult = v }, failWrite() { writeError = new Error('HTTP 503') }, changeItem(text: string) { currentItem = { ...currentItem, text }; onChange?.('change') },
    failQuery(code: 'BAD_PARAMS' | 'INTERNAL') { queryError = new ClientError(code, '无法读取事项') },
    failGet(id: string, code: 'NOT_FOUND' | 'INTERNAL') { getErrors.set(id, new ClientError(code, '无法读取事项')) }, broadcast() { onChange?.('change') } }
}
const input = () => screen.getByRole('textbox', { name: '问 AI' })
const enter = () => fireEvent.keyDown(input(), { key: 'Enter', code: 'Enter' })
async function ask(text = '闭水发了吗') { fireEvent.change(input(), { target: { value: text } }); enter(); await flush() }

test('D2U01 结论、依据、范围、底部实际内容及纯文本复制', async () => {
  const s = setup(); await ask()
  expect(screen.getByText('还没有发，今天先处理闭水记录。')).toBeInTheDocument()
  expect(screen.getByText('截止昨天，时间线里还没发')).toBeInTheDocument()
  expect(screen.getByText(/回答 · 范围/)).toHaveTextContent('工程')
  expect(screen.getByText(/这次用到/)).toHaveTextContent('工程这边 1 条事项的结构字段、标题、时间线片段；不含照片 · 本地测试 · fake-deep')
  fireEvent.click(screen.getByRole('button', { name: '复制' })); await flush()
  expect(s.copy).toHaveBeenCalledWith('还没有发，今天先处理闭水记录。\n\n依据：\n1. 发闭水试验记录给王工')
})
test('D2U02 没找到三条路，扩大范围重问并显示日常＋工程', async () => {
  const s = setup(fixture({ mode: 'not-found', answer: '', sources: [], items: [], usage: { count: 0, categories: [] } })); await ask()
  expect(screen.getByText('没找到')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '换个说法' })); expect(input()).toHaveFocus()
  s.setResult(fixture({ expanded: true, query: { ...fixture().query, domain: 'all' } }))
  fireEvent.click(screen.getByRole('button', { name: '也查日常' })); await flush()
  expect(s.calls.filter(c => c.method === 'ask.run').at(-1)?.params).toMatchObject({ text: '闭水发了吗', side: 'work', expand: true })
  expect(screen.getByText(/回答 · 范围/)).toHaveTextContent('日常＋工程'); expect(screen.queryByRole('button', { name: '也查日常' })).toBeNull()
})
test('D2U03 完成是用户操作不带信封，不伪造完成撤销；加到今天每次UUID信封、toast撤销ai.undo', async () => {
  const s = setup(); await ask(); fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
  expect(s.calls.find(c => c.method === 'items.toggleDone')?.params).toEqual({ id: 'a' })
  expect(s.calls.some(c => c.method === 'items.setStatus')).toBe(false)
  expect(screen.getByRole('status')).toHaveTextContent('已完成'); expect(screen.getByRole('status')).not.toHaveTextContent('AI')
  expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
  cleanup(); const second = setup(); await ask(); fireEvent.click(screen.getByRole('button', { name: '加到今天' })); await flush()
  const p = second.calls.find(c => c.method === 'items.batch')!.params
  expect(p).toMatchObject({ ids: ['a'], op: 'myDay', __ai: { provider: '本地测试', model: 'fake-deep' } })
  expect(p.__ai.opId).toMatch(/^[0-9a-f-]{36}$/)
  fireEvent.click(screen.getByRole('button', { name: '撤销' })); await flush()
  expect(second.calls.find(c => c.method === 'ai.undo')?.params).toEqual({ opId: p.__ai.opId }); expect(screen.getByRole('status')).toHaveTextContent('已撤销 1 条')
  fireEvent.click(screen.getByRole('button', { name: '加到今天' })); await flush()
  expect(second.calls.filter(c => c.method === 'items.batch').at(-1)?.params.__ai.opId).not.toBe(p.__ai.opId)
})
test('D2U04 标题及打开按钮调用注入的主窗定位回调，记录与已完成禁用完成', async () => {
  const s = setup(); await ask(); fireEvent.click(screen.getByRole('button', { name: '发闭水试验记录给王工' })); fireEvent.click(screen.getByRole('button', { name: '打开' }))
  expect(s.open.mock.calls).toEqual([['a'], ['a']])
  cleanup(); setup(fixture({ items: [{ ...fixture().items[0], type: 'WORK_NOTE' }] })); await ask(); expect(screen.getByRole('button', { name: '完成' })).toBeDisabled()
  cleanup(); const done = setup(fixture({ items: [{ ...fixture().items[0], status: 'DONE' }] })); await ask()
  fireEvent.click(screen.getByRole('button', { name: '已完成' })); expect(screen.getByRole('button', { name: '已完成' })).toBeDisabled()
  expect(done.calls.some(c => c.method === 'items.toggleDone')).toBe(false)
})
test('D2U05 普通搜索退路说明不外发；手动改用普通搜索传searchOnly', async () => {
  setup(fixture({ mode: 'search', sources: [], answer: '', usage: { count: 0, categories: [] } })); await ask()
  expect(screen.getByText(/普通搜索 · AI 暂不可用/)).toHaveTextContent('改用关键词「闭水发了吗」搜')
  expect(screen.getByText('普通搜索不会把任何内容发出这台电脑')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '加到今天' })).toBeNull()
  cleanup(); const n = setup(fixture({ mode: 'not-found', answer: '', sources: [] })); await ask(); fireEvent.click(screen.getByRole('button', { name: '改用普通搜索' })); await flush()
  expect(n.calls.filter(c => c.method === 'ask.run').at(-1)?.params.searchOnly).toBe(true)
  cleanup(); setup(fixture({ mode: 'search', searchReason: 'user-choice', sources: [], answer: '', usage: { count: 0, categories: [] } })); await ask()
  expect(screen.getByText(/普通搜索 · 关键词/)).toBeInTheDocument(); expect(screen.queryByText(/AI 暂不可用/)).toBeNull()
})
test('D2U06 第二步失败显示查到事项和ai-fail人话，底部无未发类别', async () => {
  setup(fixture({ mode: 'fallback', answer: '', sources: [], fail: { ok: false, reason: 'http', status: 429, message: 'HTTP 429' }, usage: { count: 1, categories: ['结构字段'] } })); await ask()
  expect(screen.getByText('AI 暂不可用：请求太频繁或额度用完，下面是查到的事项')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '发闭水试验记录给王工' })).toBeInTheDocument()
  expect(screen.getByText(/这次用到/)).not.toHaveTextContent('步骤')
})
test('D2U07 再回车、Esc、关窗/卸载、归属改变取消且迟到结果不能盖回来', async () => {
  for (const cancel of ['enter', 'esc', 'close', 'unmount', 'side'] as const) {
    cleanup(); const s = setup(); s.hold(); await ask(); expect(screen.getByText('正在想…')).toBeInTheDocument()
    const call = s.calls.find(c => c.method === 'ask.run')!
    if (cancel === 'enter') enter()
    if (cancel === 'esc') fireEvent.keyDown(document, { key: 'Escape' })
    if (cancel === 'close') fireEvent.click(screen.getByRole('button', { name: '关闭问答' }))
    if (cancel === 'unmount') cleanup()
    if (cancel === 'side') { cleanup(); render(<AskPanel {...s.props} side="daily" />) }
    expect(call.signal?.aborted).toBe(true)
    await act(async () => s.resolve()); expect(screen.queryByText('还没有发，今天先处理闭水记录。')).toBeNull()
  }
})
test('D2U08 真实IPC适配器取消ask.run发通道，预先取消不发请求', async () => {
  const cancel = vi.fn(), request = vi.fn(() => new Promise<any>(() => {}))
  window.api = { request, subscribe: () => () => {}, cancelCaptureRecognition: cancel }
  const c = new AbortController(), client = createClient(createIpcTransport(c.signal)), p = client.request('ask.run', { text: '闭水', side: 'work' })
  c.abort(); await expect(p).rejects.toMatchObject({ name: 'AbortError' })
  expect(cancel).toHaveBeenCalledWith(request.mock.calls[0][2])
  await expect(client.request('ask.run', {})).rejects.toMatchObject({ name: 'AbortError' }); expect(request).toHaveBeenCalledTimes(1)
})
test('D2U09 批量失败不能显示成功撤销；写入异常与撤销跳过必须明确报告', async () => {
  const s = setup(); s.setWrite({ done: [], failed: [{ id: 'a', code: 'NOT_FOUND' }] }); await ask()
  fireEvent.click(screen.getByRole('button', { name: '加到今天' })); await flush()
  /* 失败原因按码翻中文，不显示内部码也不装成功 */
  expect(screen.getByRole('status')).toHaveTextContent('事项已经不在了')
  expect(screen.getByRole('status')).not.toHaveTextContent('NOT_FOUND')
  expect(within(screen.getByRole('status')).queryByRole('button', { name: '撤销' })).toBeNull()
})
test('D2U10 同实例归属改变取消；广播刷新标题不重问AI', async () => {
  const s = setup(); s.hold(); await ask()
  const signal = s.calls.find(c => c.method === 'ask.run')!.signal
  s.view.rerender(<AskPanel {...s.props} side="daily" />); expect(signal!.aborted).toBe(true)
  expect(screen.getByText('范围 日常')).toBeInTheDocument()
  await act(async () => s.resolve()); expect(screen.queryByText('还没有发，今天先处理闭水记录。')).toBeNull()
  cleanup(); const live = setup(); await ask(); await act(async () => live.changeItem('新标题'))
  expect(screen.getByRole('button', { name: '新标题' })).toBeInTheDocument()
  expect(live.calls.filter(c => c.method === 'ask.run')).toHaveLength(1)
})
test('D2U11 输入法Enter和Shift+Enter不提交；编辑取消在途', async () => {
  const s = setup(); fireEvent.change(input(), { target: { value: '闭水' } })
  fireEvent.keyDown(input(), { key: 'Enter', isComposing: true }); fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true })
  expect(s.calls.filter(c => c.method === 'ask.run')).toHaveLength(0)
  s.hold(); enter(); await flush(); fireEvent.change(input(), { target: { value: '新问题' } })
  expect(s.calls[0].signal?.aborted).toBe(true); await act(async () => s.resolve()); expect(screen.queryByText('还没有发，今天先处理闭水记录。')).toBeNull()
})
test('D2U12 撤销冲突保留重试，写入异常不显示成功；一次点击只一个opId', async () => {
  const s = setup(); await ask(); s.setUndo({ undone: 0, skipped: [{ reason: 'changed' }] })
  const add = screen.getByRole('button', { name: '加到今天' }); fireEvent.click(add); fireEvent.click(add); await flush()
  expect(s.calls.filter(c => c.method === 'items.batch')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '撤销' })); await flush()
  expect(screen.getByRole('status')).toHaveTextContent('已撤销 0 条，1 处已有修改，未撤销'); expect(screen.getByRole('button', { name: '撤销' })).toBeInTheDocument()
  cleanup(); const failed = setup(); await ask(); failed.failWrite(); fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
  expect(screen.getByRole('status')).toHaveTextContent('操作失败：服务报错（HTTP 503）'); expect(screen.getByRole('button', { name: '完成' })).toBeEnabled()
})

test('R1U01 用户普通搜索后扩大范围保持searchOnly，后续Enter也保持，提示按实际范围', async () => {
  const s = setup(fixture({ mode: 'not-found', answer: '', sources: [] })); await ask()
  s.setResult(fixture({ mode: 'search', searchReason: 'user-choice', answer: '', sources: [] }))
  fireEvent.click(screen.getByRole('button', { name: '改用普通搜索' })); await flush()
  s.setResult(fixture({ mode: 'search', searchReason: 'user-choice', expanded: true, query: { ...fixture().query, domain: 'all' }, answer: '', sources: [] }))
  fireEvent.click(screen.getByRole('button', { name: '也查日常' })); await flush()
  expect(s.calls.filter(c => c.method === 'ask.run').at(-1)?.params).toMatchObject({ expand: true, searchOnly: true })
  expect(screen.getByText('普通搜索 · 范围 日常＋工程')).toBeInTheDocument()
  enter(); await flush(); expect(s.calls.filter(c => c.method === 'ask.run').at(-1)?.params.searchOnly).toBe(true)
})
test('R1U02 0条底注说明原问题已发给第一步模型而未发送事项', async () => {
  setup(fixture({ mode: 'not-found', answer: '', sources: [], items: [], usage: { count: 0, categories: [], provider: '本地测试', model: 'fake-fast' } })); await ask()
  expect(screen.getByText('问题已发给 本地测试·fake-fast，没有发送任何事项')).toBeInTheDocument()
})
test('R1U03 库错误和参数错误显示没查成，不能归因AI', async () => {
  for (const code of ['INTERNAL', 'BAD_PARAMS'] as const) {
    cleanup(); const s = setup(); s.failQuery(code); await ask()
    expect(screen.getByRole('alert')).toHaveTextContent('没查成：'); expect(screen.getByRole('alert')).not.toHaveTextContent('AI 暂不可用')
  }
})
test('R1U04 广播allSettled移除已删除事项，其余刷新；全删显示依据的事项已经不在了', async () => {
  const s = setup(fixture({ sources: [{ id: 'a', reason: '依据a' }, { id: 'b', reason: '依据b' }], items: [fixture().items[0], { ...fixture().items[0], id: 'b', text: '第二条' }] })); await ask()
  s.failGet('a', 'NOT_FOUND'); await act(async () => s.broadcast())
  expect(screen.queryByText('依据a')).toBeNull(); expect(screen.getByText('依据b')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: '打开' })).toHaveLength(1); expect(screen.queryByRole('alert')).toBeNull()
  s.failGet('b', 'NOT_FOUND'); await act(async () => s.broadcast())
  expect(screen.getByText('依据的事项已经不在了')).toBeInTheDocument()
  expect(screen.queryByText(fixture().answer)).toBeNull(); expect(screen.queryByRole('button', { name: '打开' })).toBeNull()
  expect(screen.queryByRole('button', { name: '复制' })).toBeNull()
  expect(s.calls.filter(c => c.method === 'ask.run')).toHaveLength(1)
})
test('R1U05 广播非删除错误保留事项并报告，不伪装全删', async () => {
  const s = setup(); await ask(); s.failGet('a', 'INTERNAL'); await act(async () => s.broadcast())
  expect(screen.getByRole('alert')).toHaveTextContent('没查成：'); expect(screen.getByRole('button', { name: '打开' })).toBeInTheDocument()
  expect(screen.queryByText('这些事项已经不在了')).toBeNull()
})
test('R1U06 输入框禁用拖动resize，容器限制可用高度；真实1024布局另待验', () => {
  const style = document.createElement('style')
  style.textContent = readFileSync('app/src/capture/ask/ask.css', 'utf8')
  document.head.append(style)
  try { setup(); expect(getComputedStyle(input()).resize).toBe('none'); expect(getComputedStyle(screen.getByLabelText('问 AI 面板')).maxHeight).not.toBe('none') }
  finally { style.remove() }
})
