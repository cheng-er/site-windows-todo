import { afterEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { bindMainRaise, handleOpenUnanswered, showMainWindow } from '../src/main-raise.ts'
import { installWindowReveal, type RevealWin } from '../src/window-restore.ts'

let selecting = false
let refocus = 0

afterEach(() => { bindMainRaise(null) })

function bind(present: () => void): void {
  bindMainRaise({
    isSelecting: () => selecting,
    refocusSelectors: () => { refocus += 1 },
    present,
  })
}

/** 复验 9 加载中探针的 HEAD 顺序：show/focus、注册完成事件、当时清标记。 */
const HEAD_LOADING_AT_RETURN = ['show', 'focus', 'once:did-finish-load', 'clear']

function openWhileLoading(marks: string[], calls: string[]): () => void {
  let stored: (() => void) | undefined
  const win = {
    isDestroyed: () => false,
    webContents: {
      isLoading: () => true,
      once: (event: 'did-finish-load', cb: () => void) => {
        calls.push(`once:${event}`)
        stored = cb
      },
    },
  }
  selecting = false
  refocus = 0
  bind(() => { calls.push('show', 'focus') })
  handleOpenUnanswered({
    showMainWindow,
    unansweredIds: () => marks.slice(),
    window: () => win,
    focusItem: (_win, id) => { calls.push('show', 'focus', `app:focus-item:${id}`) },
    clearUnanswered: () => { calls.push('clear'); marks.splice(0, marks.length) },
  })
  if (!stored) throw Error('加载中的定位没有延后')
  return stored
}

test('E-r10-R9I1 不在截图：点击后、加载完成前标记已清，完成后只定位', () => {
  const marks = ['item-1']
  const calls: string[] = []
  const stored = openWhileLoading(marks, calls)
  expect(calls).toEqual(HEAD_LOADING_AT_RETURN)
  expect(marks).toEqual([])
  expect(refocus).toBe(0)
  stored()
  expect(calls).toEqual([...HEAD_LOADING_AT_RETURN, 'show', 'focus', 'app:focus-item:item-1'])
  expect(marks).toEqual([])
  expect(refocus).toBe(0)
})

test('E-r10-R9I1 不在截图：加载期间新增的未答标记保留', () => {
  const marks = ['item-1']
  const calls: string[] = []
  const stored = openWhileLoading(marks, calls)
  expect(marks).toEqual([])
  marks.push('item-2')
  stored()
  expect(marks).toEqual(['item-2'])
  expect(calls).toEqual([...HEAD_LOADING_AT_RETURN, 'show', 'focus', 'app:focus-item:item-1'])
})

test('E-r10-R9I1 不在截图：一直没收到完成事件，返回时标记已清', () => {
  const marks = ['item-1']
  const calls: string[] = []
  openWhileLoading(marks, calls)
  expect(calls).toEqual(HEAD_LOADING_AT_RETURN)
  expect(marks).toEqual([])
})

test('E-r10-R9I1 不在截图且已经加载：先定位，再清当时的标记', () => {
  const marks = ['item-1']
  const calls: string[] = []
  const win = {
    isDestroyed: () => false,
    webContents: {
      isLoading: () => false,
      once: () => { calls.push('once') },
    },
  }
  selecting = false
  refocus = 0
  bind(() => { calls.push('show', 'focus') })
  handleOpenUnanswered({
    showMainWindow,
    unansweredIds: () => marks.slice(),
    window: () => win,
    focusItem: (_win, id) => { calls.push('show', 'focus', `app:focus-item:${id}`) },
    clearUnanswered: () => { calls.push('clear'); marks.splice(0, marks.length) },
  })
  expect(calls).toEqual(['show', 'focus', 'show', 'focus', 'app:focus-item:item-1', 'clear'])
  expect(marks).toEqual([])
  expect(refocus).toBe(0)
})

test('E-r10-R9I1 点的时候就在截图：不清标记、不显示主窗、只 refocus', () => {
  const marks = ['item-1']
  const calls: string[] = []
  let armed = false
  const win = {
    isDestroyed: () => false,
    webContents: {
      isLoading: () => true,
      once: () => { armed = true },
    },
  }
  selecting = true
  refocus = 0
  bind(() => { calls.push('show', 'focus') })
  handleOpenUnanswered({
    showMainWindow,
    unansweredIds: () => marks.slice(),
    window: () => win,
    focusItem: () => { calls.push('focus-item') },
    clearUnanswered: () => { calls.push('clear'); marks.splice(0, marks.length) },
  })
  expect(armed).toBe(false)
  expect(calls).toEqual([])
  expect(marks).toEqual(['item-1'])
  expect(refocus).toBe(1)
})

test('E-r10-R9I1 点完才开始截图：标记已清、不定位、只 refocus、不补弹', () => {
  const marks = ['item-1']
  const calls: string[] = []
  const stored = openWhileLoading(marks, calls)
  expect(calls).toEqual(HEAD_LOADING_AT_RETURN)
  expect(marks).toEqual([])
  calls.length = 0
  refocus = 0
  selecting = true
  stored()
  expect(calls).not.toContain('show')
  expect(calls).not.toContain('focus')
  expect(calls).not.toContain('app:focus-item:item-1')
  expect(refocus).toBe(1)
  expect(marks).toEqual([])
  selecting = false
  expect(calls).not.toContain('show')
  expect(marks).toEqual([])
})

test('E-r9-R8I1 首次显示执行时才进入框选：不 show，最大化留到下次正常唤起', () => {
  const calls: string[] = []
  const marks = ['item-1']
  const handlers = new Map<string, Array<() => void>>()
  const win: RevealWin = {
    once: (ev, cb) => { handlers.set(ev, [...(handlers.get(ev) ?? []), cb]) },
    on: (ev, cb) => { handlers.set(ev, [...(handlers.get(ev) ?? []), cb]) },
    maximize: () => { calls.push('maximize') },
    show: () => { calls.push('show'); for (const cb of handlers.get('show') ?? []) cb() },
  }
  selecting = false
  refocus = 0
  bind(() => { calls.push('present') })
  const reveal = installWindowReveal(win, { maximized: true, startedHidden: () => false })
  selecting = true
  for (const cb of handlers.get('ready-to-show') ?? []) cb()
  expect(calls).not.toContain('show')
  expect(calls).not.toContain('focus')
  expect(calls).not.toContain('focus-item')
  expect(calls).not.toContain('maximize')
  expect(refocus).toBe(1)
  expect(marks).toEqual(['item-1'])
  expect(reveal.revealed()).toBe(false)
  selecting = false
  win.show()
  expect(calls).toEqual(['show', 'maximize'])
  expect(reveal.revealed()).toBe(true)
  expect(marks).toEqual(['item-1'])
})

test('E-r9-R8I1 提醒共用的 focusItem 和 presentMainWindow 不加截图守卫', () => {
  const scheduler = readFileSync(join(__dirname, '../src/reminder-scheduler.ts'), 'utf8')
  const focusItem = scheduler.slice(scheduler.indexOf('export function focusItem'))
  expect(focusItem).not.toContain('interceptMainRaise')
  expect(focusItem).toContain('win.show()')
  expect(focusItem).toContain('win.focus()')
  const main = readFileSync(join(__dirname, '../src/main.ts'), 'utf8')
  const present = main.slice(main.indexOf('function presentMainWindow'), main.indexOf('function createWindow'))
  expect(present).not.toContain('interceptMainRaise')
  expect(present).toContain('w.show()')
  expect(main).toContain('showMainWindow: presentMainWindow')
})
