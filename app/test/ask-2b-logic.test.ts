import { expect, test } from 'vitest'
import { canSwitchToAsk, fieldEnterAction, shotControl, tabSwitchesCaptureMode } from '../src/capture/logic'

const tab = {
  key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false,
  composing: false, target: 'field' as const, reading: false,
}

test('2bL1 组词时 Tab 不切换模式', () => {
  expect(tabSwitchesCaptureMode({ ...tab, composing: true })).toBe(false)
})

test('2bL2 只有输入框上的普通 Tab 才切换', () => {
  expect(tabSwitchesCaptureMode(tab)).toBe(true)
  expect(tabSwitchesCaptureMode({ ...tab, shiftKey: true })).toBe(false)
  expect(tabSwitchesCaptureMode({ ...tab, altKey: true })).toBe(false)
  expect(tabSwitchesCaptureMode({ ...tab, ctrlKey: true })).toBe(false)
  expect(tabSwitchesCaptureMode({ ...tab, metaKey: true })).toBe(false)
  expect(tabSwitchesCaptureMode({ ...tab, target: 'button' })).toBe(false)
  expect(tabSwitchesCaptureMode({ ...tab, target: 'other' })).toBe(false)
  expect(tabSwitchesCaptureMode({ ...tab, reading: true })).toBe(false)
  expect(tabSwitchesCaptureMode({ ...tab, key: 'Enter' })).toBe(false)
})

test('2bL3 Enter：组词忽略，问提交，写识别，Shift 换行', () => {
  const enter = { ...tab, key: 'Enter' }
  expect(fieldEnterAction({ ...enter, composing: true, mode: 'ask' })).toBe('ignore')
  expect(fieldEnterAction({ ...enter, composing: true, mode: 'write' })).toBe('ignore')
  expect(fieldEnterAction({ ...enter, mode: 'ask' })).toBe('ask')
  expect(fieldEnterAction({ ...enter, mode: 'write' })).toBe('recognize')
  expect(fieldEnterAction({ ...enter, shiftKey: true, mode: 'ask' })).toBe('newline')
  expect(fieldEnterAction({ ...enter, shiftKey: true, mode: 'write' })).toBe('newline')
  expect(fieldEnterAction({ ...enter, target: 'button', mode: 'write' })).toBe('ignore')
  expect(fieldEnterAction({ ...enter, reading: true, mode: 'ask' })).toBe('ignore')
})

test('2bL4 问模式或问答进行中不给出截图', () => {
  expect(shotControl('ask', false, true)).toBe('hidden')
  expect(shotControl('write', true, true)).toBe('hidden')
  expect(shotControl('write', false, false)).toBe('hidden')
  expect(shotControl('write', false, true)).toBe('shown')
})

test('2bL5 截图读取中不能切到问', () => {
  expect(canSwitchToAsk(true)).toBe(false)
  expect(canSwitchToAsk(false)).toBe(true)
})
