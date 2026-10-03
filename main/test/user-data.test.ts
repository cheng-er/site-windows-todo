// @vitest-environment node
import { readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { configureUserData } from '../src/user-data.ts'

function instance(packaged = true, override = '') {
  const paths = { appData: 'C:\\Users\\test\\AppData\\Roaming', userData: join('C:\\Users\\test\\AppData\\Roaming', '闪记') }
  const app = {
    isPackaged: packaged,
    commandLine: { getSwitchValue: vi.fn(() => override) },
    getPath: vi.fn((key: 'appData' | 'userData') => paths[key]),
    setPath: vi.fn((key: 'appData' | 'userData', value: string) => { paths[key] = value }),
  }
  return { app, paths }
}

describe('固定 userData，不随 productName 改名', () => {
  test('productName 为闪记的正式版仍使用原工程记录目录', () => {
    const { app, paths } = instance()
    configureUserData(app, {})
    expect(paths.userData).toBe(join(paths.appData, '工程记录'))
    expect(app.setPath).toHaveBeenCalledWith('userData', join(paths.appData, '工程记录'))
  })
  test('dev 实例仍强制工程记录-dev，即使传入 user-data-dir', () => {
    const { app, paths } = instance(false, 'D:\\tmp\\override')
    configureUserData(app, {})
    expect(paths.userData).toBe(join(paths.appData, '工程记录-dev'))
  })
  test('正式版显式 user-data-dir 优先，不读默认 userData', () => {
    const { app, paths } = instance(true, 'D:\\tmp\\r120\\ud')
    configureUserData(app, {})
    expect(paths.userData).toBe('D:\\tmp\\r120\\ud')
    expect(app.getPath).not.toHaveBeenCalledWith('userData')
  })
  test.each(['./relative-ud', '../relative-ud'])('正式版相对 user-data-dir %s 按 cwd 解析，传给 Electron 的路径必须绝对', override => {
    const { app, paths } = instance(true, override)
    app.setPath.mockImplementation((key, value) => {
      if (!isAbsolute(value)) throw new Error('Path must be absolute')
      paths[key] = value
    })
    expect(() => configureUserData(app, {})).not.toThrow()
    expect(paths.userData).toBe(resolve(override))
    expect(app.getPath).not.toHaveBeenCalledWith('userData')
  })
  test.each([true, false])('SHOT 隔离 appData 保持不变，packaged=%s', packaged => {
    const { app, paths } = instance(packaged)
    configureUserData(app, { SHOT: '1', APPDATA: 'D:\\tmp\\fallback', SHOT_APPDATA: 'D:\\tmp\\shot' })
    expect(paths.appData).toBe('D:\\tmp\\shot')
    expect(paths.userData).toBe(join(paths.appData, packaged ? '工程记录' : '工程记录-dev'))
  })
  test('SHOT 的 APPDATA 备用路径及显式正式版隔离目录均保留', () => {
    const { app, paths } = instance(true, 'D:\\tmp\\r120\\ud')
    configureUserData(app, { SHOT: '1', APPDATA: 'D:\\tmp\\fallback' })
    expect(paths.appData).toBe('D:\\tmp\\fallback')
    expect(paths.userData).toBe('D:\\tmp\\r120\\ud')
  })
  test('普通启动不使用环境 APPDATA 覆盖 Windows Known Folder', () => {
    const { app, paths } = instance()
    configureUserData(app, { APPDATA: 'D:\\tmp\\not-shot' })
    expect(paths.appData).toBe('C:\\Users\\test\\AppData\\Roaming')
  })
  test('数据路径初始化在单实例锁、协议注册及所有 userData 读取之前', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
    const at = main.indexOf('configureUserData(app, process.env)')
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(main.indexOf('app.requestSingleInstanceLock()'))
    expect(at).toBeLessThan(main.indexOf('registerPhotoScheme()'))
    expect(at).toBeLessThan(main.indexOf("app.getPath('userData')"))
  })
})
