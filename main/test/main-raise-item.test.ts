import { afterEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { bindMainRaise, focusItemWhenReady, handleQuickAdd, openItem } from '../src/main-raise.ts'


afterEach(() => { bindMainRaise(null) })

function bind(present: () => void): void {
  bindMainRaise({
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
  bind(() => { calls.push('present') })
  openItem('item-1', (id) => {
    focusItemWhenReady(win, id, (_w, itemId) => { focused.push(itemId); calls.push(`focus:${itemId}`) })
  })
  expect(focused).toEqual([])
  expect(calls).toEqual(['present', 'once:did-finish-load'])
  fire()
  expect(focused).toEqual(['item-1'])
  expect(calls).toEqual(['present', 'once:did-finish-load', 'focus:item-1'])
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
  bind(() => { calls.push('present') })
  openItem('item-1', (id) => {
    focusItemWhenReady(win, id, (_w, itemId) => { calls.push(`focus:${itemId}`) })
  })
  expect(calls).toEqual(['present', 'focus:item-1'])
})


test('2b-r1 桌面组件路径复用 focusItem，不直接 send', () => {
  const main = readFileSync(join(__dirname, '../src/main.ts'), 'utf8')
  const start = main.indexOf('focusItem:')
  expect(start).toBeGreaterThan(-1)
  const block = main.slice(start, main.indexOf('},', start))
  expect(block).toContain('focusItemWhenReady(')
  expect(block).toContain('focusItem')
  expect(block).not.toContain('app:focus-item')
  expect(block).not.toContain('.send(')

  const raise = readFileSync(join(__dirname, '../src/main-raise.ts'), 'utf8')
  const schedStart = raise.indexOf('function scheduleMainPlacement')
  const readyStart = raise.indexOf('export function focusItemWhenReady')
  const unansweredStart = raise.indexOf('export function handleOpenUnanswered')
  expect(schedStart).toBeGreaterThan(-1)
  expect(readyStart).toBeGreaterThan(schedStart)
  expect(unansweredStart).toBeGreaterThan(readyStart)
  const sched = raise.slice(schedStart, readyStart)
  const ready = raise.slice(readyStart, unansweredStart)
  const unanswered = raise.slice(unansweredStart)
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

test('全局快速添加先显示主窗口，再发送添加指令', () => {
  const calls: string[] = []
  bind(() => { calls.push('present') })
  handleQuickAdd(() => { calls.push('quick-add') })
  expect(calls).toEqual(['present', 'quick-add'])
})
