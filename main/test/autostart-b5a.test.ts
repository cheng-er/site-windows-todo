// @vitest-environment node
import { beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { win32 } from 'node:path'
import { AutostartService } from '../src/autostart-service.ts'

const path = 'C:\\Program Files\\闪记\\闪记.exe'
const name = 'com.chenghuanyu.gongchengjilu'
const item = (patch = {}) => ({ name, path, args: ['--hidden'], enabled: true, scope: 'user', ...patch })
const getLoginItemSettings = vi.fn()
const setLoginItemSettings = vi.fn()
const readRegisteredPath = vi.fn(async () => null as string | null)
beforeEach(() => {
  vi.resetAllMocks()
  readRegisteredPath.mockResolvedValue(null)
  getLoginItemSettings.mockReturnValue({ openAtLogin: false, executableWillLaunchAtLogin: false, launchItems: [] })
})
const rig = (extra = {}) => new AutostartService({
  fileExists: () => true,
  app: { isPackaged: true, getLoginItemSettings, setLoginItemSettings },
  execPath: path, platform: 'win32', env: {}, name, readRegisteredPath, ...extra,
})

test.each([
  ['off', false, false, []],
  ['on', true, true, [item()]],
  ['on', true, true, [item({ args: [] })]],
  ['stale', false, true, [item({ args: [] })]],
  ['disabledBySystem', true, false, [item({ enabled: false })]],
  ['disabledBySystem', true, true, [item({ enabled: false }), item({ name: 'another' })]],
])('状态 %s（openAtLogin=%s / executableWillLaunchAtLogin=%s）', async (state, openAtLogin, executableWillLaunchAtLogin, launchItems) => {
  getLoginItemSettings.mockReturnValue({ openAtLogin, executableWillLaunchAtLogin, launchItems })
  expect(await rig().get()).toEqual({ supported: true, on: state === 'on', state, portable: false })
  expect(getLoginItemSettings).toHaveBeenCalledWith({ path: `"${path}"`, args: ['--hidden'] })
})
test('其他应用名或机器项不代替本应用成为 on；非 Windows 不读写', async () => {
  getLoginItemSettings.mockReturnValue({ openAtLogin: false, executableWillLaunchAtLogin: true,
    launchItems: [item({ name: 'other' }), item({ scope: 'machine' })] })
  expect((await rig().get()).state).toBe('off')
  vi.clearAllMocks()
  expect((await rig({ platform: 'linux' }).set({ on: true })).supported).toBe(false)
  expect(getLoginItemSettings).not.toHaveBeenCalled()
  expect(setLoginItemSettings).not.toHaveBeenCalled()
})

test('搬动后用只读旧路径补查，再判 stale；禁用旧项也优先标 stale', async () => {
  const old = 'D:\\old\\闪记.exe'
  readRegisteredPath.mockResolvedValue(old)
  getLoginItemSettings.mockReturnValueOnce({ openAtLogin: false, executableWillLaunchAtLogin: false, launchItems: [] })
    .mockReturnValueOnce({ openAtLogin: true, executableWillLaunchAtLogin: false, launchItems: [item({ path: old, enabled: false })] })
  expect((await rig().get()).state).toBe('stale')
  expect(getLoginItemSettings).toHaveBeenLastCalledWith({ path: `"${old}"`, args: ['--hidden'] })
})

test.each([true, false])('set(%s) 写一次、回读一次，以回读为准', async on => {
  const svc = rig()
  expect((await svc.set({ on })).state).toBe('off')
  expect(svc.getCached()?.state).toBe('off')
  expect(setLoginItemSettings).toHaveBeenCalledExactlyOnceWith({ name, path: `"${path}"`, args: ['--hidden'], openAtLogin: on, enabled: on })
  expect(getLoginItemSettings).toHaveBeenCalledTimes(1)
  expect(setLoginItemSettings.mock.invocationCallOrder[0]).toBeLessThan(getLoginItemSettings.mock.invocationCallOrder[0]!)
})

test('开发态 get/set 都不读写登录项，仍带便携标记', async () => {
  const svc = rig({ app: { isPackaged: false, getLoginItemSettings, setLoginItemSettings }, env: { PORTABLE_EXECUTABLE_DIR: 'D:\\portable' } })
  expect(await svc.set({ on: true })).toEqual({ supported: false, on: false, state: 'off', portable: true })
  expect((await svc.get()).supported).toBe(false)
  expect(getLoginItemSettings).not.toHaveBeenCalled()
  expect(setLoginItemSettings).not.toHaveBeenCalled()
  expect(readRegisteredPath).not.toHaveBeenCalled()
})

test('便携版注册外层启动器而不是解压目录，读写 path/args 一致', async () => {
  const launcher = 'D:\\portable\\闪记.exe'
  const svc = rig({ env: { PORTABLE_EXECUTABLE_DIR: 'D:\\portable', PORTABLE_EXECUTABLE_FILE: launcher } })
  expect((await svc.set({ on: true })).portable).toBe(true)
  expect(setLoginItemSettings.mock.calls[0]![0].path).toBe(`"${launcher}"`)
  expect(getLoginItemSettings.mock.calls[0]![0].path).toBe(`"${launcher}"`)
})

test('系统调用失败向上抛，不能伪报已开启', async () => {
  setLoginItemSettings.mockImplementationOnce(() => { throw new Error('denied') })
  await expect(rig().set({ on: true })).rejects.toThrow('denied')
  expect(getLoginItemSettings).not.toHaveBeenCalled()
})

test.each(['on', 'disabledBySystem', 'stale'])('路径大小写不同：参数整串匹配才是 %s', async state => {
  const registeredPath = path.toLowerCase()
  getLoginItemSettings.mockImplementation(({ path: queryPath }: { path: string }) => ({
    openAtLogin: queryPath === `"${registeredPath}"` && state !== 'stale',
    executableWillLaunchAtLogin: state !== 'disabledBySystem',
    launchItems: [item({ path: registeredPath, enabled: state !== 'disabledBySystem' })],
  }))
  expect((await rig().get()).state).toBe(state)
  expect(getLoginItemSettings).toHaveBeenLastCalledWith({ path: `"${registeredPath}"`, args: ['--hidden'] })
  expect(readRegisteredPath).not.toHaveBeenCalled()
})

test('get 更新缓存；失败保留缓存且传播错误', async () => {
  const svc = rig()
  expect(svc.getCached()).toBeNull()
  expect(getLoginItemSettings).not.toHaveBeenCalled()
  const view = await svc.get()
  expect(svc.getCached()).toEqual(view)
  readRegisteredPath.mockRejectedValueOnce(new Error('read denied'))
  await expect(svc.get()).rejects.toThrow('read denied')
  expect(svc.getCached()).toEqual(view)
})

test('旧 get 迟到不覆盖 set 回读的缓存', async () => {
  let finish!: (value: string | null) => void
  readRegisteredPath.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const svc = rig()
  const pending = svc.get()
  getLoginItemSettings.mockReturnValue({ openAtLogin: true, executableWillLaunchAtLogin: true, launchItems: [item()] })
  await svc.set({ on: true })
  finish(null)
  expect((await pending).state).toBe('off')
  expect(svc.getCached()?.state).toBe('on')
})

test.each([true, false])('F1 替身文件系统：卸载程序存在=%s决定安装/zip便携版', async installed => {
  const files = new Set(installed ? ['C:\\Program Files\\闪记\\Uninstall 闪记.exe'] : [])
  const fileExists = vi.fn((candidate: string) => files.has(candidate))
  expect((await rig({ fileExists }).get()).portable).toBe(!installed)
  expect(fileExists).toHaveBeenCalledExactlyOnceWith('C:\\Program Files\\闪记\\Uninstall 闪记.exe')
})

test('F1 环境变量优先判便携；开发态不查文件系统', async () => {
  const fileExists = vi.fn(() => true)
  expect((await rig({ fileExists, env: { PORTABLE_EXECUTABLE_DIR: 'D:\\portable' } }).get()).portable).toBe(true)
  expect(fileExists).not.toHaveBeenCalled()
  const svc = rig({ fileExists, app: { isPackaged: false, getLoginItemSettings, setLoginItemSettings } })
  expect(await svc.get()).toEqual({ supported: false, on: false, state: 'off', portable: false })
  expect(svc.getCached()?.supported).toBe(false)
  expect(fileExists).not.toHaveBeenCalled()
})

test('F1 r1 文件系统无法判断时保守显示便携提示，自启状态仍正常返回', async () => {
  expect(await rig({ fileExists: () => { throw new Error('fs denied') } }).get())
    .toEqual({ supported: true, on: false, state: 'off', portable: true })
})

test('F1 r1 卸载程序按配置主程序名推导，win.executableName 优先于 productName', async () => {
  const { load } = createRequire(import.meta.url)('js-yaml') as { load(text: string): { productName: string; win?: { executableName?: string } } }
  const config = load(readFileSync(new URL('../../electron-builder.yml', import.meta.url), 'utf8'))
  const filename = config.win?.executableName ?? config.productName
  expect(filename).toBeTruthy()
  const execPath = win32.join('D:\\renamed-app', `${filename}.exe`)
  const uninstallPath = win32.join(win32.dirname(execPath), `Uninstall ${filename}.exe`)
  const fileExists = vi.fn((candidate: string) => candidate === uninstallPath)
  expect((await rig({ execPath, fileExists }).get()).portable).toBe(false)
  expect(fileExists).toHaveBeenCalledExactlyOnceWith(uninstallPath)
})

test('F1 r1 改名的主程序检查同名卸载文件，不依赖产品名常量', async () => {
  const fileExists = vi.fn((candidate: string) => candidate === 'D:\\apps\\Uninstall 新名称.exe')
  expect((await rig({ execPath: 'D:\\apps\\新名称.exe', fileExists }).get()).portable).toBe(false)
  expect(fileExists).toHaveBeenCalledExactlyOnceWith('D:\\apps\\Uninstall 新名称.exe')
})
