// @vitest-environment node
import { beforeEach, expect, test, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
const exec = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFile: exec }))
import { readRegisteredAutostartPath } from '../src/autostart-windows.ts'
beforeEach(() => { exec.mockReset() })
const reply = (output: string, error: Error | null = null) => exec.mockImplementation(
  (_file: string, _args: string[], _options: object, cb: (e: Error | null, s: string) => void) => { cb(error, output) })
test.each([null, 'C:\\Program Files\\闪记\\闪记.exe'])('只读查询返回 %s，命令固定且有超时', async path => {
  reply(JSON.stringify(path))
  expect(await readRegisteredAutostartPath()).toBe(path)
  expect(exec.mock.calls[0]![0]).toBe('powershell.exe')
  const args = exec.mock.calls[0]![1] as string[]
  expect(args).toContain('-NonInteractive')
  expect(args.at(-1)).toContain("OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Run', $false)")
  expect(args.at(-1)).toContain("GetValue('com.chenghuanyu.gongchengjilu')")
  expect(args.at(-1)).toContain("if ($null -eq $exePath) { 'null' }")
  expect(args.at(-1)).not.toMatch(/SetValue|DeleteValue/)
  expect(exec.mock.calls[0]![2]).toMatchObject({ timeout: 2000, windowsHide: true })
})
test.each(['', ' \r\n '])('PowerShell 5.1 空输出 %j 也视为 null', async output => {
  reply(output)
  expect(await readRegisteredAutostartPath()).toBeNull()
})
test('读取失败或不合法的输出不伪报 off', async () => {
  reply('', new Error('timeout'))
  await expect(readRegisteredAutostartPath()).rejects.toThrow('timeout')
  reply('not-json')
  await expect(readRegisteredAutostartPath()).rejects.toThrow()
  reply('{}')
  await expect(readRegisteredAutostartPath()).rejects.toThrow('登录项路径读取失败')
})
test('autostart 模块不得包含同步子进程调用', () => {
  const dir = new URL('../src/', import.meta.url)
  const files = readdirSync(dir).filter(file => /^autostart-.*\.ts$/.test(file))
  expect(files.length).toBeGreaterThan(0)
  for (const file of files) expect(readFileSync(new URL(file, dir), 'utf8'), file).not.toMatch(/\b(?:execFileSync|spawnSync)\b/)
})
