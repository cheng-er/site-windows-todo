import { afterEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { bindMainRaise, focusCapturedItemWhenReady, openItemGuarded } from '../src/main-raise.ts'

let selecting = false
let refocus = 0

afterEach(() => { bindMainRaise(null); selecting = false; refocus = 0 })

function bind(present: () => void): void {
  bindMainRaise({
    isSelecting: () => selecting,
    refocusSelectors: () => { refocus += 1 },
    present,
  })
}

function loadingWin(calls: string[]): { win: RaiseStub; fire: () => void } {
  let stored: (() => void) | undefined
  const win: RaiseStub = {
    isDestroyed: () => false,
    webContents: {
      isLoading: () => true,
      once: (event, cb) => {
        calls.push(`once:${event}`)
        stored = cb
      },
    },
  }
  return {
    win,
    fire: () => {
      if (!stored) throw Error('没有挂上 did-finish-load')
      stored()
    },
  }
}

interface RaiseStub {
  isDestroyed: () => boolean
  webContents: {
    isLoading: () => boolean
    once: (event: 'did-finish-load', cb: () => void) => void
  }
}

test('2b-r1 主窗正在加载：打开事项后，定位发生在 did-finish-load 之后', () => {
  const calls: string[] = []
  const focused: string[] = []
  const { win, fire } = loadingWin(calls)
  selecting = false
  bind(() => { calls.push('present') })
  const opened = openItemGuarded('item-1', (id) => {
    focusCapturedItemWhenReady(win, id, (_w, itemId) => { focused.push(itemId); calls.push(`focus:${itemId}`) })
  })
  expect(opened).toBe(true)
  expect(focused).toEqual([])
  expect(calls).toEqual(['present', 'once:did-finish-load'])
  fire()
  expect(focused).toEqual(['item-1'])
  expect(calls).toEqual(['present', 'once:did-finish-load', 'focus:item-1'])
  expect(refocus).toBe(0)
})

test('2b-r1 加载期间开始框选：加载完成后不定位、不唤起', () => {
  const calls: string[] = []
  const focused: string[] = []
  const { win, fire } = loadingWin(calls)
  selecting = false
  bind(() => { calls.push('present') })
  openItemGuarded('item-1', (id) => {
    focusCapturedItemWhenReady(win, id, () => { focused.push('item-1'); calls.push('focus') })
  })
  expect(calls).toEqual(['present', 'once:did-finish-load'])
  calls.length = 0
  refocus = 0
  selecting = true
  fire()
  expect(focused).toEqual([])
  expect(calls).toEqual([])
  expect(refocus).toBe(1)
})

test('2b-r1 主窗已加载完：立即定位', () => {
  const calls: string[] = []
  const win: RaiseStub = {
    isDestroyed: () => false,
    webContents: {
      isLoading: () => false,
      once: () => { calls.push('once') },
    },
  }
  selecting = false
  bind(() => { calls.push('present') })
  openItemGuarded('item-1', (id) => {
    focusCapturedItemWhenReady(win, id, (_w, itemId) => { calls.push(`focus:${itemId}`) })
  })
  expect(calls).toEqual(['present', 'focus:item-1'])
})

test('2b-r1 框选中直接调用：主窗不唤起、不定位', () => {
  const calls: string[] = []
  const win: RaiseStub = {
    isDestroyed: () => false,
    webContents: {
      isLoading: () => false,
      once: () => { calls.push('once') },
    },
  }
  selecting = true
  refocus = 0
  bind(() => { calls.push('present') })
  const opened = openItemGuarded('item-1', (id) => {
    focusCapturedItemWhenReady(win, id, () => { calls.push(`focus:${id}`) })
  })
  expect(opened).toBe(false)
  expect(calls).toEqual([])
  expect(refocus).toBe(1)
  refocus = 0
  focusCapturedItemWhenReady(win, 'item-1', () => { calls.push('focus') })
  expect(calls).toEqual([])
  expect(refocus).toBe(1)
})

test('2b-r1 小窗路径复用 focusItem，不直接 send', () => {
  const main = readFileSync(join(__dirname, '../src/main.ts'), 'utf8')
  const start = main.indexOf('focusCapturedItem:')
  expect(start).toBeGreaterThan(-1)
  const block = main.slice(start, main.indexOf('},', start))
  expect(block).toContain('focusCapturedItemWhenReady(')
  expect(block).toContain('focusItem')
  expect(block).not.toContain('app:focus-item')
  expect(block).not.toContain('.send(')

  const raise = readFileSync(join(__dirname, '../src/main-raise.ts'), 'utf8')
  const schedStart = raise.indexOf('function scheduleMainPlacement')
  const readyStart = raise.indexOf('export function focusCapturedItemWhenReady')
  const unansweredStart = raise.indexOf('export function handleOpenUnanswered')
  expect(schedStart).toBeGreaterThan(-1)
  expect(readyStart).toBeGreaterThan(schedStart)
  expect(unansweredStart).toBeGreaterThan(readyStart)
  const sched = raise.slice(schedStart, readyStart)
  const ready = raise.slice(readyStart, unansweredStart)
  const unanswered = raise.slice(unansweredStart)
  expect(sched).toContain('interceptMainRaise')
  expect(sched).toContain("once('did-finish-load'")
  expect(sched).not.toContain('.send(')
  expect(sched).not.toContain('app:focus-item')
  expect(ready).toContain('scheduleMainPlacement')
  expect(ready).not.toContain('.send(')
  expect(ready).not.toContain('showMainWindow')
  expect(unanswered.indexOf('unansweredIds()')).toBeLessThan(unanswered.indexOf('window()'))
  expect(unanswered.indexOf('scheduleMainPlacement')).toBeLessThan(unanswered.indexOf('clearUnanswered()'))
  expect(unanswered).not.toContain('.send(')
})
