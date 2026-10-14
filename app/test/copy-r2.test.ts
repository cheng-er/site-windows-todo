import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { batchFailureText } from '../src/lib/errors'
import { askFailureText } from '../src/capture/ask/useAsk'
const source = (p: string) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8')

test('A52/A54/A63 INTERNAL、FORBIDDEN批量统一定稿通用句', () => {
  for (const code of ['INTERNAL', 'FORBIDDEN']) expect(batchFailureText(code)).toBe('操作没有完成，请重试。')
})
test('A54 问答未知错误用定稿通用句', () => {
  expect(askFailureText('INTERNAL ENGLISH RAW SQLITE_DIAGNOSTIC_143B')).toBe('操作没有完成，请重试。')
})
test('T11 拒开页不要求发给维护者', () => {
  expect(source('App.tsx')).not.toMatch(/把诊断报告发给维护者|联系开发者/)
})
test.each(['components/DatePanel.tsx', 'components/FilterPopover.tsx', 'components/DetailPane.tsx', 'components/pickers.tsx'])
('B12 %s 截止日名词统一', p => {
  expect(source(p)).not.toMatch(/(?:>截止(?:\s|<)|不设截止[\s'"<]|清除截止[\s'"<]|无截止[\s'"<]|截止日期)/)
})
test('B23 添加截止日带加号图标', () => {
  expect(source('components/DatePanel.tsx')).toMatch(/<Icon name="plus" size="xs" \/>添加截止日/)
})
test('B06 批量动作都加到今天', () => {
  expect(source('components/BatchBar.tsx')).toContain('都加到今天')
})
test('B01 稍后选项、提醒快捷键完整定稿', () => {
  expect(source('components/settings/RemindSection.tsx')).toContain('「稍后」选项')
  expect(source('reminder/ReminderApp.tsx')).toContain('稍后时间')
})
test('B02/A37 地址未开启时说明远程访问', () => {
  expect(source('components/settings/RemoteSection.tsx')).not.toContain("remote?.lastError || '未开启'")
})
