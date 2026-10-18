import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

test('E-r8-R7I2 提醒自动弹卡不主动 focus；层级名称不证明谁盖住谁', () => {
  const reminder = readFileSync(join(__dirname, '../src/reminder-service.ts'), 'utf8')
  const beforeBring = reminder.split('bringToFront')[0] ?? ''
  expect(beforeBring).toContain('showInactive()')
  expect(beforeBring).not.toContain('win.focus()')
  expect(reminder).toContain('win.focus()')
  const top = readFileSync(join(__dirname, '../src/floating-topmost.ts'), 'utf8')
  expect(top).toContain("setAlwaysOnTop(true, 'pop-up-menu')")
  const main = readFileSync(join(__dirname, '../src/main.ts'), 'utf8')
  expect(main).toContain('showMainWindow: presentMainWindow')
})
