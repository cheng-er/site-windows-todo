import { afterEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { bindMainRaise, handleOpenUnanswered, showMainWindow } from '../src/main-raise.ts'


afterEach(() => { bindMainRaise(null) })

function bind(present: () => void): void {
  bindMainRaise({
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
  stored()
  expect(calls).toEqual([...HEAD_LOADING_AT_RETURN, 'show', 'focus', 'app:focus-item:item-1'])
  expect(marks).toEqual([])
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
