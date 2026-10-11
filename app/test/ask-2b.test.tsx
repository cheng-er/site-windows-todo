import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import CaptureApp from '../src/capture/CaptureApp'
import { askFailureText } from '../src/capture/ask/useAsk'
import type { AskResult } from '@core/ask/contracts.ts'

const NOW = Date.parse('2026-10-04T10:00:00+08:00')
const here = dirname(fileURLToPath(import.meta.url))
interface Call { method: string; params: unknown; requestId?: string }
let calls: Call[] = []
let cancellations: string[] = []
let opened: string[] = []
let reading: () => void = () => {}
let holdAsk = false
let askError = false
let repeatDone = false
const pending = new Map<string, (value: unknown) => void>()
const answer = (): AskResult => ({
  mode: 'answer', question: '闭水发了吗', expanded: false,
  query: { keywords: ['闭水'], domain: 'work', types: [], status: 'any', dateField: null, from: null, to: null, sort: null },
  answer: '还没有发。', sources: [{ id: 'a', reason: '时间线里还没发' }],
  items: [{ id: 'a', type: 'WORK_TASK', status: 'OPEN', text: '发闭水试验记录给王工', domain: 'work', businessDate: '2026-10-04', createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1, photos: [], tags: [], timeline: [] }],
  usage: { count: 1, categories: ['标题'], provider: '本地测试', model: 'fake-deep' },
})
const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const writeBox = () => screen.getByRole('textbox', { name: '记一件事' })
const askBox = () => screen.getByRole('textbox', { name: '问 AI' })
const typeWrite = async (text: string) => { await act(async () => { fireEvent.change(writeBox(), { target: { value: text } }) }) }
const tabOn = async (target: Element, extra: Record<string, unknown> = {}) => {
  await act(async () => { fireEvent.keyDown(target, { key: 'Tab', ...extra }) })
}

test('r1 问答进行中底栏提示 Enter 和 Esc 都取消，结束后恢复问一问', async () => {
  render(<CaptureApp />); await flush(); await tabOn(writeBox())
  expect(document.querySelector('.qc-hint')).toHaveTextContent('↵ 问一问Esc 收起')
  holdAsk = true
  fireEvent.change(askBox(), { target: { value: '今天有哪些事' } })
  fireEvent.keyDown(askBox(), { key: 'Enter' }); await flush()
  expect(document.querySelector('.qc-hint')).toHaveTextContent('↵ 取消Esc 取消')
  fireEvent.keyDown(askBox(), { key: 'Escape' }); await flush()
  expect(document.querySelector('.qc-hint')).toHaveTextContent('↵ 问一问Esc 收起')
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  calls = []; cancellations = []; opened = []; pending.clear()
  holdAsk = false; askError = false; repeatDone = false
  reading = () => {}
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  window.api = {
    request: async (method: string, params: unknown, requestId?: string) => {
      calls.push({ method, params, requestId })
      if (method === 'app.getUiState') return { ok: true, value: { prefs: {}, warning: null } }
      if (method === 'capture.settings') return { ok: true, value: { accelerator: 'Ctrl+Alt+J', status: 'ok', defaultSide: 'follow' } }
      if (method === 'capture.state') return { ok: true, value: null }
      if (method === 'capture.saveState' || method === 'capture.hide') return { ok: true, value: { ok: true } }
      if (method === 'ai.settings') return { ok: true, value: {
        enabled: true,
        providers: [{ id: 'local', name: '本地测试', baseUrl: 'http://127.0.0.1:18888', hasKey: false, models: ['fake-model'], format: 'openai', capabilities: { 'fake-model': { vision: true } } }],
        routes: { fast: { providerId: 'local', model: 'fake-model' }, vision: { providerId: 'local', model: 'fake-model' } },
      } }
      if (method === 'capture.recognize' || (method === 'ask.run' && holdAsk)) {
        return await new Promise(resolve => { pending.set(method, resolve) })
      }
      if (method === 'ask.run' && askError) return { ok: false, code: 'BAD_PARAMS', message: '识别请求编号不合格' }
      if (method === 'ask.run') return { ok: true, value: answer() }
      if (method === 'items.get') return { ok: true, value: answer().items[0] }
      if (method === 'items.toggleDone') {
        const item = { ...answer().items[0], status: repeatDone ? 'OPEN' : 'DONE' }
        return { ok: true, value: { item } }
      }
      return { ok: true, value: {} }
    },
    subscribe: () => () => {},
    cancelCaptureRecognition: (id: string) => { cancellations.push(id) },
    openCaptureItem: (id: string) => { opened.push(id) },
    startCaptureShot: () => new Promise(() => {}),
    cancelCaptureShot: () => {},
    onCaptureShotReading: (cb: () => void) => { reading = cb; return () => {} },
    onCaptureShotFocus: () => () => {},
    reportCaptureHeight: () => {},
    onCaptureShow: () => () => {},
  }
})
afterEach(async () => { cleanup(); await act(async () => {}); delete window.api; vi.unstubAllGlobals(); vi.useRealTimers() })
const mount = async () => { render(<CaptureApp />); await flush() }

test('2bU1 Tab 切换原话留在写里，问题不进识别或保存', async () => {
  await mount()
  await typeWrite('原话留在写里')
  await tabOn(writeBox())
  expect(askBox()).toHaveValue('')
  await act(async () => { fireEvent.change(askBox(), { target: { value: '这个问题不能去识别' } }) })
  await act(async () => { fireEvent.keyDown(askBox(), { key: 'Enter' }) })
  await flush(1000)
  expect(calls.filter(c => c.method === 'ask.run').map(c => (c.params as { text?: string }).text)).toEqual(['这个问题不能去识别'])
  for (const call of calls.filter(c => c.method === 'capture.recognize' || c.method === 'capture.saveState' || c.method === 'items.createDrafts')) {
    expect(JSON.stringify(call.params)).not.toContain('这个问题不能去识别')
  }
  await tabOn(askBox())
  expect(writeBox()).toHaveValue('原话留在写里')
})

test('2bU2 切换、关闭和失焦取消问答，不取消识别', async () => {
  await mount(); await typeWrite('明天联系监理'); await flush(800)
  const recognizeId = calls.find(c => c.method === 'capture.recognize')?.requestId
  expect(recognizeId).toBeTruthy()
  await tabOn(writeBox())
  expect(cancellations).not.toContain(recognizeId)
  holdAsk = true
  await act(async () => { fireEvent.change(askBox(), { target: { value: '闭水发了吗' } }) })
  await act(async () => { fireEvent.keyDown(askBox(), { key: 'Enter' }) })
  await flush()
  const askId = calls.find(c => c.method === 'ask.run')?.requestId
  expect(askId).toBeTruthy()
  expect(cancellations).not.toContain(askId)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(cancellations).toContain(askId)
  expect(cancellations).not.toContain(recognizeId)
  expect(calls.some(c => c.method === 'capture.hide')).toBe(false)
  expect(askBox()).toBeInTheDocument()
  holdAsk = true
  await act(async () => { fireEvent.change(askBox(), { target: { value: '再问一次' } }) })
  await act(async () => { fireEvent.keyDown(askBox(), { key: 'Enter' }) })
  await flush()
  const second = calls.filter(c => c.method === 'ask.run').at(-1)?.requestId
  await tabOn(askBox())
  expect(cancellations).toContain(second)
  expect(cancellations).not.toContain(recognizeId)
  await tabOn(writeBox())
  await act(async () => { fireEvent.change(askBox(), { target: { value: '第三次' } }) })
  await act(async () => { fireEvent.keyDown(askBox(), { key: 'Enter' }) })
  await flush()
  const third = calls.filter(c => c.method === 'ask.run').at(-1)?.requestId
  fireEvent.keyDown(document, { key: 'Escape' }); fireEvent.keyDown(document, { key: 'Escape' })
  expect(cancellations).toContain(third)
  expect(cancellations).not.toContain(recognizeId)
  expect(calls.some(c => c.method === 'capture.hide')).toBe(true)
})

test('2bU3 失焦只取消问答', async () => {
  await mount(); await typeWrite('明天联系监理'); await flush(800)
  const recognizeId = calls.find(c => c.method === 'capture.recognize')?.requestId
  await tabOn(writeBox())
  holdAsk = true
  await act(async () => { fireEvent.change(askBox(), { target: { value: '闭水' } }) })
  await act(async () => { fireEvent.keyDown(askBox(), { key: 'Enter' }) })
  await flush()
  const askId = calls.find(c => c.method === 'ask.run')?.requestId
  await act(async () => { window.dispatchEvent(new Event('blur')) })
  expect(cancellations).toContain(askId)
  expect(cancellations).not.toContain(recognizeId)
})

test('2bU4 输入法组词时 Tab 和 Enter 不切换不提交', async () => {
  await mount(); await typeWrite('原话')
  await tabOn(writeBox(), { isComposing: true })
  expect(screen.getByRole('textbox', { name: '记一件事' })).toHaveValue('原话')
  await tabOn(writeBox(), { keyCode: 229 })
  expect(screen.queryByRole('textbox', { name: '问 AI' })).toBeNull()
  await tabOn(writeBox())
  await act(async () => { fireEvent.change(askBox(), { target: { value: '组词中' } }) })
  await act(async () => { fireEvent.keyDown(askBox(), { key: 'Enter', isComposing: true }) })
  await act(async () => { fireEvent.keyDown(askBox(), { key: 'Enter', keyCode: 229 }) })
  expect(calls.filter(c => c.method === 'ask.run')).toHaveLength(0)
})

test('2bU5 焦点在按钮上时 Tab 不切换模式', async () => {
  await mount(); await typeWrite('原话')
  const side = screen.getByRole('button', { name: '归属', exact: true })
  side.focus()
  await tabOn(side)
  expect(screen.getByRole('textbox', { name: '记一件事' })).toBeInTheDocument()
  await tabOn(writeBox(), { shiftKey: true })
  expect(screen.queryByRole('textbox', { name: '问 AI' })).toBeNull()
})

test('2bU6 截图读取中不能切到问', async () => {
  await mount(); await typeWrite('原话')
  fireEvent.click(screen.getByRole('button', { name: '截图' }))
  await act(async () => { reading() })
  expect(screen.getByRole('button', { name: '切换到问模式' })).toBeDisabled()
  await tabOn(writeBox())
  expect(screen.queryByRole('textbox', { name: '问 AI' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '切换到问模式' }))
  expect(screen.getByRole('textbox', { name: '记一件事' })).toHaveValue('原话')
})

test('2bU7 问模式和问答进行中没有截图按钮', async () => {
  await mount()
  expect(screen.getByRole('button', { name: '截图' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '截图' })).toHaveAttribute('title', '框选屏幕一块区域，让 AI 读出文字；只读文字，不存附件')
  await tabOn(writeBox())
  expect(screen.queryByRole('button', { name: '截图' })).toBeNull()
  expect(screen.queryByText('截图只读文字，不存附件')).toBeNull()
  holdAsk = true
  await act(async () => { fireEvent.change(askBox(), { target: { value: '闭水' } }) })
  await act(async () => { fireEvent.keyDown(askBox(), { key: 'Enter' }) })
  await flush()
  expect(screen.getByText('正在想…')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '截图' })).toBeNull()
})

test('2bU8 问答失败提示按方法区分', () => {
  expect(askFailureText('识别请求编号不合格')).toBe('操作没有完成，请重试。')
  expect(askFailureText('问答请求编号不合格')).toBe('操作没有完成，请重试。')
  expect(askFailureText('识别已取消')).toBe('问答已取消')
  expect(askFailureText('识别请求编号不合格')).not.toContain('识别请求编号不合格')
})

test('2bU9 界面上的问答失败不出现识别用语', async () => {
  await mount(); await tabOn(writeBox()); askError = true
  await act(async () => { fireEvent.change(askBox(), { target: { value: '闭水发了吗' } }) })
  await act(async () => { fireEvent.keyDown(askBox(), { key: 'Enter' }) })
  await flush()
  const alert = screen.getByRole('alert')
  expect(alert).toHaveTextContent('操作没有完成，请重试。')
  expect(alert).not.toHaveTextContent('识别请求编号不合格')
})

test('2bU10 打开事项只走 openCaptureItem', async () => {
  await mount(); await tabOn(writeBox())
  await act(async () => { fireEvent.change(askBox(), { target: { value: '闭水发了吗' } }) })
  await act(async () => { fireEvent.keyDown(askBox(), { key: 'Enter' }) })
  await flush()
  fireEvent.click(screen.getByRole('button', { name: '打开' }))
  expect(opened).toEqual(['a'])
})

test('2bU11 完成撤销再切换一次且不带信封；重复完成不给撤销', async () => {
  await mount(); await tabOn(writeBox())
  await act(async () => { fireEvent.change(askBox(), { target: { value: '闭水发了吗' } }) })
  await act(async () => { fireEvent.keyDown(askBox(), { key: 'Enter' }) })
  await flush()
  fireEvent.click(screen.getByRole('button', { name: '完成' }))
  await flush()
  fireEvent.click(screen.getByRole('button', { name: '撤销' }))
  await flush()
  const toggles = calls.filter(c => c.method === 'items.toggleDone')
  expect(toggles).toHaveLength(2)
  for (const call of toggles) {
    expect(call.params).toEqual({ id: 'a' })
    expect(JSON.stringify(call.params)).not.toContain('__ai')
  }
  cleanup()
  repeatDone = true
  await mount(); await tabOn(writeBox())
  await act(async () => { fireEvent.change(askBox(), { target: { value: '闭水发了吗' } }) })
  await act(async () => { fireEvent.keyDown(askBox(), { key: 'Enter' }) })
  await flush()
  fireEvent.click(screen.getByRole('button', { name: '完成' }))
  await flush()
  expect(screen.getByRole('status')).toHaveTextContent('已完成一次')
  expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
})

test('2bU12 依据列表限高滚动，焦点环留在内边距里', () => {
  const askCss = readFileSync(join(here, '../src/capture/ask/ask.css'), 'utf8')
  const captureCss = readFileSync(join(here, '../src/capture/capture.css'), 'utf8')
  expect(askCss).toMatch(/\.ask-sources\s*\{[^}]*max-height:\s*360px/)
  expect(askCss).toMatch(/\.ask-sources\s*\{[^}]*overflow-y:\s*auto/)
  expect(askCss).toMatch(/\.ask-sources\s*\{[^}]*padding:\s*6px\s+14px\s+12px/)
  expect(askCss).toMatch(/\.ask-sources :focus-visible\s*\{[^}]*outline-offset:\s*2px/)
  expect(askCss).toMatch(/\.ask-sources li\s*\{[^}]*flex-wrap:\s*wrap/)
  expect(captureCss).toMatch(/\.qc\.mode-ask\s*\{[^}]*max-height:\s*720px/)
  expect(captureCss).toMatch(/\.qc\.mode-ask\s*\{[^}]*overflow:\s*hidden/)
})
