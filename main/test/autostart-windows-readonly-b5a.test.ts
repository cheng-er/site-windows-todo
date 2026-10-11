// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { readRegisteredAutostartPath } from '../src/autostart-windows.ts'

test.skipIf(process.platform !== 'win32')('真实 PowerShell 只读查询随机不存在的 HKCU Run 值，返回 null', async () => {
  // 不使用本应用真实值名，不创建测试值，不写注册表。
  const valueName = `zz-test-nonexistent-${randomUUID()}`
  expect(await readRegisteredAutostartPath(valueName)).toBeNull()
}, 5000)
