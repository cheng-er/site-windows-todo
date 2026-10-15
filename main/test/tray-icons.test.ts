// @vitest-environment node
/* 托盘图标 —— 定稿托盘图（现为「勾破环」；本测试随「日食光环」替换加入，含返工 r1：任务栏深浅改读注册表）
 *
 * 盯四件事：
 *   1. tray-icons.ts 里两套（浅色 / 深色任务栏）× 三态 × 16/32 齐全，
 *      解码出来与定稿 PNG（build/resources/icon/png/）逐字节一致——没有被重画、重压缩
 *   2. 任务栏深浅**只看注册表 SystemUsesLightTheme**（reg.exe 读）：
 *      输出解析、读失败 / 超时按深色
 *   3. 重读时机：nativeTheme 'updated'、主窗口 WM_SETTINGCHANGE 都触发
 *      （r1 补充：不再按 wParam / lParam 过滤——JS 读不到 lParam 指向的字符串，
 *      真实切换深浅时 wParam 是不是 0 也没有实测，过滤错了就漏换图）；
 *      防抖合并；结果没变不换图；旧结果不盖新结果
 *   4. 同步状态切换照旧换图，并且取的是当前深浅那一套
 *
 * Electron 在 vitest 里跑不起来，这里把 electron 模块换成桩：
 * nativeImage 记下每个 representation，Tray 记下每次 setImage，nativeTheme 手动派发 'updated'。
 * node:child_process 也换成桩，用来喂 reg.exe 的各种输出与失败。
 * 真 nativeImage 与真 reg.exe、真广播的实测见交付说明。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => {
  interface Rep { scaleFactor: number; dataURL: string }
  class FakeImage {
    reps: Rep[] = []
    addRepresentation(r: Rep): void { this.reps.push(r) }
    isEmpty(): boolean { return this.reps.length === 0 }
    getScaleFactors(): number[] { return this.reps.map(r => r.scaleFactor) }
    setTemplateImage(): void {}
  }
  const trays: FakeTray[] = []
  class FakeTray {
    images: FakeImage[] = []
    tips: string[] = []
    menus: { label?: string }[][] = []
    constructor(img: FakeImage) { this.images.push(img); trays.push(this) }
    setImage(img: FakeImage): void { this.images.push(img) }
    setToolTip(t: string): void { this.tips.push(t) }
    on(): void {}
    setContextMenu(m: { label?: string }[]): void { this.menus.push(m) }
    destroy(): void {}
    get current(): FakeImage { return this.images[this.images.length - 1]! }
  }
  const listeners = new Set<() => void>()
  const theme = {
    on(ev: string, fn: () => void) { if (ev === 'updated') listeners.add(fn); return theme },
    off(ev: string, fn: () => void) { if (ev === 'updated') listeners.delete(fn); return theme },
  }
  const emitUpdated = (): void => { for (const fn of listeners) fn() }
  const execFileSync = vi.fn()
  const execFile = vi.fn()
  return { FakeImage, FakeTray, trays, theme, listeners, emitUpdated, execFileSync, execFile }
})

vi.mock('electron', () => ({
  app: { isPackaged: false },
  Menu: { buildFromTemplate: (items: { label?: string }[]) => { h.trays.at(-1)?.menus.push(items); return items } },
  nativeImage: { createEmpty: () => new h.FakeImage() },
  nativeTheme: h.theme,
  Tray: h.FakeTray,
}))

vi.mock('node:child_process', () => ({ execFileSync: h.execFileSync, execFile: h.execFile }))

import {
  AppTray, hookSettingChange, icon, parseSystemUsesLightTheme,
  readTaskbarTone, readTaskbarToneSync, WM_SETTINGCHANGE, type TaskbarToneSource,
} from '../src/tray.ts'
import { TRAY_ICON_PNG_BASE64, type TrayIconState, type TrayTaskbar } from '../src/tray-icons.ts'
import type { SyncStatus } from '../src/sync-scheduler.ts'
import type { Db } from '@core/db.ts'

const PNG_DIR = fileURLToPath(new URL('../../build/resources/icon/png/', import.meta.url))
const TASKBAR_NAME: Record<TrayTaskbar, string> = { light: '浅色任务栏', dark: '深色任务栏' }
const STATE_NAME: Record<TrayIconState, string> = { idle: '平常', syncing: '同步中', failed: '同步失败' }
const TASKBARS = Object.keys(TASKBAR_NAME) as TrayTaskbar[]
const STATES = Object.keys(STATE_NAME) as TrayIconState[]

const pngFile = (tb: TrayTaskbar, st: TrayIconState, size: 16 | 32): string =>
  `托盘-${TASKBAR_NAME[tb]}-${STATE_NAME[st]}-${size}.png`

/** 某一套某一态应当拼出来的两个 representation。 */
const expectedReps = (tb: TrayTaskbar, st: TrayIconState) => [
  { scaleFactor: 1, dataURL: 'data:image/png;base64,' + TRAY_ICON_PNG_BASE64[tb][st][16] },
  { scaleFactor: 2, dataURL: 'data:image/png;base64,' + TRAY_ICON_PNG_BASE64[tb][st][32] },
]

/** reg.exe query 的真实输出形状（本机抓的：空行、键路径、四空格缩进的值行）。 */
const regOut = (valueLine: string): string =>
  `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize\r\n${valueLine}\r\n\r\n`
const REG_LIGHT = regOut('    SystemUsesLightTheme    REG_DWORD    0x1')
const REG_DARK = regOut('    SystemUsesLightTheme    REG_DWORD    0x0')

/** 可控的深浅来源：`value` 是注册表里「现在」的值，`read` 每调一次记一次。 */
function fakeTone(initial: TrayTaskbar): TaskbarToneSource & { value: TrayTaskbar; read: ReturnType<typeof vi.fn> } {
  const src = {
    value: initial,
    readSync: vi.fn(() => src.value),
    read: vi.fn(() => Promise.resolve(src.value)),
    debounceMs: 300,
  }
  return src
}

function makeTray(tone?: TaskbarToneSource): { tray: AppTray; fake: InstanceType<typeof h.FakeTray> } {
  const db = { get: () => ({ today: 0, overdue: 0 }) } as unknown as Db
  const tray = new AppTray({
    db, getWindow: () => undefined, showWindow: () => {}, syncNow: () => {}, quit: () => {},
    ...(tone ? { taskbarTone: tone } : {}),
  })
  tray.create()
  return { tray, fake: h.trays[h.trays.length - 1]! }
}

/** 桩窗口：记下 hookWindowMessage 挂上的回调，手动「发」消息。 */
function fakeWindow() {
  const hooks = new Map<number, (w: Buffer, l: Buffer) => void>()
  return {
    hookWindowMessage: (msg: number, cb: (w: Buffer, l: Buffer) => void) => { hooks.set(msg, cb) },
    send: (msg: number, wParam: Buffer, lParam: Buffer) => { hooks.get(msg)?.(wParam, lParam) },
    hooks,
  }
}
const ZERO = (): Buffer => Buffer.alloc(8)
const PTR = (): Buffer => Buffer.from([0x40, 0x1f, 0x8a, 0x3c, 0xfe, 0x7f, 0, 0])   // 某个字符串指针
const SPI = (code: number): Buffer => { const b = Buffer.alloc(8); b.writeUInt32LE(code); return b }

function sync(p: Partial<SyncStatus>): SyncStatus {
  return {
    running: false, lastSummary: '', lastOutcome: 'NEVER', lastAtMs: 0, consecutiveFailures: 0,
    nextAtMs: 0, dryRunOnly: false, stuck: null, ...p,
  } as SyncStatus
}

let logs: string[] = []
beforeEach(() => {
  h.trays.length = 0
  h.listeners.clear()
  h.execFileSync.mockReset()
  h.execFile.mockReset()
  logs = []
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')) })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('tray-icons.ts：两套 × 三态 × 16/32，与定稿 PNG 逐字节一致', () => {
  test('键齐全，不多不少', () => {
    expect(Object.keys(TRAY_ICON_PNG_BASE64).toSorted()).toEqual(['dark', 'light'])
    for (const tb of TASKBARS) {
      expect(Object.keys(TRAY_ICON_PNG_BASE64[tb]).toSorted()).toEqual(['failed', 'idle', 'syncing'])
      for (const st of STATES) expect(Object.keys(TRAY_ICON_PNG_BASE64[tb][st]).toSorted()).toEqual(['16', '32'])
    }
  })

  for (const tb of TASKBARS) for (const st of STATES) for (const size of [16, 32] as const) {
    test(`${tb}/${st}/${size} = ${pngFile(tb, st, size)}`, () => {
      const decoded = Buffer.from(TRAY_ICON_PNG_BASE64[tb][st][size], 'base64')
      const original = readFileSync(PNG_DIR + pngFile(tb, st, size))
      expect(decoded.equals(original)).toBe(true)
      expect(decoded.readUInt32BE(16)).toBe(size)
      expect(decoded.readUInt32BE(20)).toBe(size)
    })
  }

  test('定稿里的 12 张托盘图一张不漏都进了常量', () => {
    const onDisk = readdirSync(PNG_DIR).filter(f => f.startsWith('托盘-')).toSorted()
    const used = TASKBARS.flatMap(tb => STATES.flatMap(st => [pngFile(tb, st, 16), pngFile(tb, st, 32)])).toSorted()
    expect(onDisk).toEqual(used)
  })
})

describe('icon()：16 登记 1x、32 登记 2x', () => {
  test('每套每态都拼成两个倍率', () => {
    for (const tb of TASKBARS) for (const st of STATES) {
      const img = icon(tb, st) as unknown as InstanceType<typeof h.FakeImage>
      expect(img.reps).toEqual(expectedReps(tb, st))
    }
  })
})

describe('parseSystemUsesLightTheme：reg.exe 输出解析', () => {
  test('值为 0 → dark', () => { expect(parseSystemUsesLightTheme(REG_DARK)).toBe('dark') })
  test('值为 1 → light', () => { expect(parseSystemUsesLightTheme(REG_LIGHT)).toBe('light') })
  test('只有 LF 换行、大小写不同也认', () => {
    expect(parseSystemUsesLightTheme('\nHKEY_CURRENT_USER\\x\n    systemuseslighttheme    REG_DWORD    0X0\n')).toBe('dark')
  })
  test('没有这个值（只有键路径 / 别的值） → null', () => {
    expect(parseSystemUsesLightTheme(regOut('    AppsUseLightTheme    REG_DWORD    0x0'))).toBeNull()
    expect(parseSystemUsesLightTheme('\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize\r\n\r\n')).toBeNull()
  })
  test('别的数值、别的类型 → null', () => {
    expect(parseSystemUsesLightTheme(regOut('    SystemUsesLightTheme    REG_DWORD    0x2'))).toBeNull()
    expect(parseSystemUsesLightTheme(regOut('    SystemUsesLightTheme    REG_SZ    1'))).toBeNull()
  })
  test('乱码、空输出 → null', () => {
    expect(parseSystemUsesLightTheme('')).toBeNull()
    expect(parseSystemUsesLightTheme('´íÎó: ÏµÍ³ÕÒ²»µ½')).toBeNull()
    expect(parseSystemUsesLightTheme('\u0000ÿþ\u0001garbage')).toBeNull()
  })
})

describe('读注册表：失败、超时、读不出一律按深色', () => {
  test('同步读：调的是 System32\\reg.exe，1 秒超时、不弹窗口', () => {
    h.execFileSync.mockReturnValue(REG_LIGHT)
    expect(readTaskbarToneSync()).toBe('light')
    const [file, args, opts] = h.execFileSync.mock.calls[0]!
    expect(String(file)).toMatch(/[\\/]System32[\\/]reg\.exe$/i)
    expect(args).toEqual(['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'SystemUsesLightTheme'])
    expect(opts).toMatchObject({ timeout: 1000, windowsHide: true })
  })
  test('同步读：值为 0 → dark', () => {
    h.execFileSync.mockReturnValue(REG_DARK)
    expect(readTaskbarToneSync()).toBe('dark')
  })
  test('同步读：reg.exe 失败（值不存在时退出码 1）→ dark', () => {
    h.execFileSync.mockImplementation(() => { throw Object.assign(new Error('Command failed'), { status: 1 }) })
    expect(readTaskbarToneSync()).toBe('dark')
  })
  test('同步读：超时 → dark', () => {
    h.execFileSync.mockImplementation(() => { throw Object.assign(new Error('spawnSync reg.exe ETIMEDOUT'), { code: 'ETIMEDOUT' }) })
    expect(readTaskbarToneSync()).toBe('dark')
  })
  test('同步读：输出乱码 → dark', () => {
    h.execFileSync.mockReturnValue('ÿþ???')
    expect(readTaskbarToneSync()).toBe('dark')
  })

  type Cb = (err: Error | null, stdout: string) => void
  const execFileReplies = (err: Error | null, stdout: string) =>
    h.execFile.mockImplementation((_f: string, _a: string[], _o: object, cb: Cb) => { cb(err, stdout) })

  test('异步读：值为 1 → light，值为 0 → dark，同样 1 秒超时', async () => {
    execFileReplies(null, REG_LIGHT)
    expect(await readTaskbarTone()).toBe('light')
    expect(h.execFile.mock.calls[0]![2]).toMatchObject({ timeout: 1000, windowsHide: true })
    execFileReplies(null, REG_DARK)
    expect(await readTaskbarTone()).toBe('dark')
  })
  test('异步读：失败 / 超时（被杀）/ 乱码 → dark', async () => {
    execFileReplies(Object.assign(new Error('Command failed'), { code: 1 }), '')
    expect(await readTaskbarTone()).toBe('dark')
    execFileReplies(Object.assign(new Error('timeout'), { killed: true, signal: 'SIGTERM' }), '')
    expect(await readTaskbarTone()).toBe('dark')
    execFileReplies(null, 'garbage')
    expect(await readTaskbarTone()).toBe('dark')
  })
})

describe('WM_SETTINGCHANGE：所有参数都触发（r1 补充，不再按 wParam 过滤）', () => {
  /** 发一条消息，数 onChange 被调了几次。 */
  const fires = (wParam: Buffer, lParam: Buffer): number => {
    const w = fakeWindow()
    let n = 0
    hookSettingChange(w, () => n++)
    w.send(WM_SETTINGCHANGE, wParam, lParam)
    return n
  }
  test('wParam=0、lParam 非空（字符串类，ImmersiveColorSet 属于这类）→ 触发', () => {
    expect(fires(ZERO(), PTR())).toBe(1)
  })
  test('wParam≠0（SystemParametersInfo 的参数变更）→ 也触发', () => {
    expect(fires(SPI(0x0014), PTR())).toBe(1)   // SPI_SETDESKWALLPAPER
    expect(fires(SPI(0x002a), PTR())).toBe(1)   // SPI_SETNONCLIENTMETRICS
  })
  test('lParam 为空 → 也触发', () => {
    expect(fires(ZERO(), ZERO())).toBe(1)
  })
  test('挂在 0x001A 上', () => {
    const w = fakeWindow()
    hookSettingChange(w, () => {})
    expect([...w.hooks.keys()]).toEqual([WM_SETTINGCHANGE])
    expect(WM_SETTINGCHANGE).toBe(0x001a)
  })
})

describe('AppTray：启动时读一次', () => {
  test('注册表是浅色 → 浅色任务栏那套；建托盘前就读好了', () => {
    const tone = fakeTone('light')
    const { fake } = makeTray(tone)
    expect(tone.readSync).toHaveBeenCalledTimes(1)
    expect(fake.images[0]!.reps).toEqual(expectedReps('light', 'idle'))
    expect(fake.current.reps).toEqual(expectedReps('light', 'idle'))
  })
  test('注册表是深色 → 深色任务栏那套', () => {
    const { fake } = makeTray(fakeTone('dark'))
    expect(fake.images[0]!.reps).toEqual(expectedReps('dark', 'idle'))
    expect(fake.current.reps).toEqual(expectedReps('dark', 'idle'))
  })
  test('不注入时走真读注册表：reg.exe 失败 → 深色那套', () => {
    h.execFileSync.mockImplementation(() => { throw new Error('reg.exe not found') })
    const { fake } = makeTray()
    expect(h.execFileSync).toHaveBeenCalledTimes(1)
    expect(fake.images[0]!.reps).toEqual(expectedReps('dark', 'idle'))
  })
})

describe('AppTray：什么时候重读、什么时候换图', () => {
  beforeEach(() => { vi.useFakeTimers() })

  test("nativeTheme 'updated' → 防抖后重读，变了就换图", async () => {
    const tone = fakeTone('light')
    const { fake } = makeTray(tone)
    tone.value = 'dark'
    h.emitUpdated()
    await vi.advanceTimersByTimeAsync(299)
    expect(tone.read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(tone.read).toHaveBeenCalledTimes(1)
    expect(fake.current.reps).toEqual(expectedReps('dark', 'idle'))
  })

  test('主窗口 WM_SETTINGCHANGE → 重读并换图；来回都换', async () => {
    const tone = fakeTone('dark')
    const { tray, fake } = makeTray(tone)
    const w = fakeWindow()
    hookSettingChange(w, () => tray.recheckTaskbar('WM_SETTINGCHANGE'))

    tone.value = 'light'
    w.send(WM_SETTINGCHANGE, ZERO(), PTR())
    await vi.advanceTimersByTimeAsync(300)
    expect(fake.current.reps).toEqual(expectedReps('light', 'idle'))

    tone.value = 'dark'
    w.send(WM_SETTINGCHANGE, ZERO(), PTR())
    await vi.advanceTimersByTimeAsync(300)
    expect(fake.current.reps).toEqual(expectedReps('dark', 'idle'))
    expect(tone.read).toHaveBeenCalledTimes(2)
  })

  test('SPI 类 / 空 lParam 的 WM_SETTINGCHANGE 也触发重读（r1 补充）', async () => {
    const tone = fakeTone('light')
    const { tray, fake } = makeTray(tone)
    const w = fakeWindow()
    hookSettingChange(w, () => tray.recheckTaskbar('WM_SETTINGCHANGE'))
    tone.value = 'dark'
    w.send(WM_SETTINGCHANGE, SPI(0x0014), PTR())
    await vi.advanceTimersByTimeAsync(300)
    expect(tone.read).toHaveBeenCalledTimes(1)
    expect(fake.current.reps).toEqual(expectedReps('dark', 'idle'))

    tone.value = 'light'
    w.send(WM_SETTINGCHANGE, ZERO(), ZERO())
    await vi.advanceTimersByTimeAsync(300)
    expect(tone.read).toHaveBeenCalledTimes(2)
    expect(fake.current.reps).toEqual(expectedReps('light', 'idle'))
  })

  test('防抖：挨得很近的 updated + WM_SETTINGCHANGE + updated 只读一次', async () => {
    const tone = fakeTone('light')
    const { tray } = makeTray(tone)
    const w = fakeWindow()
    hookSettingChange(w, () => tray.recheckTaskbar('WM_SETTINGCHANGE'))
    h.emitUpdated()
    await vi.advanceTimersByTimeAsync(100)
    w.send(WM_SETTINGCHANGE, ZERO(), PTR())
    await vi.advanceTimersByTimeAsync(100)
    h.emitUpdated()
    await vi.advanceTimersByTimeAsync(299)
    expect(tone.read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(tone.read).toHaveBeenCalledTimes(1)
    expect(logs.some(l => l.includes("nativeTheme 'updated' + WM_SETTINGCHANGE"))).toBe(true)
  })

  test('连续多条 WM_SETTINGCHANGE 只重读一次', async () => {
    const tone = fakeTone('light')
    const { tray } = makeTray(tone)
    const w = fakeWindow()
    hookSettingChange(w, () => tray.recheckTaskbar('WM_SETTINGCHANGE'))
    w.send(WM_SETTINGCHANGE, ZERO(), PTR())
    await vi.advanceTimersByTimeAsync(50)
    w.send(WM_SETTINGCHANGE, SPI(0x0014), PTR())
    await vi.advanceTimersByTimeAsync(50)
    w.send(WM_SETTINGCHANGE, ZERO(), ZERO())
    await vi.advanceTimersByTimeAsync(299)
    expect(tone.read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(tone.read).toHaveBeenCalledTimes(1)
  })

  test('结果和当前一样 → 不换图', async () => {
    const tone = fakeTone('light')
    const { fake } = makeTray(tone)
    const n = fake.images.length
    h.emitUpdated()
    await vi.advanceTimersByTimeAsync(300)
    expect(tone.read).toHaveBeenCalledTimes(1)
    expect(fake.images.length).toBe(n)
    expect(logs.some(l => l.includes('没变，不换图'))).toBe(true)
  })

  test('重读失败（不注入，走真 reg.exe）→ 从浅色落回深色那套', async () => {
    h.execFileSync.mockReturnValue(REG_LIGHT)
    h.execFile.mockImplementation((_f: string, _a: string[], _o: object, cb: (e: Error | null, s: string) => void) => {
      cb(Object.assign(new Error('timeout'), { killed: true }), '')
    })
    const { fake } = makeTray()
    expect(fake.current.reps).toEqual(expectedReps('light', 'idle'))
    h.emitUpdated()
    await vi.advanceTimersByTimeAsync(300)
    expect(h.execFile).toHaveBeenCalledTimes(1)
    expect(fake.current.reps).toEqual(expectedReps('dark', 'idle'))
  })

  test('先发的读取后到：旧结果不盖掉新结果', async () => {
    const tone = fakeTone('light')
    const { tray, fake } = makeTray(tone)
    let releaseFirst: ((v: TrayTaskbar) => void) | undefined
    tone.read.mockImplementationOnce(() => new Promise<TrayTaskbar>(r => { releaseFirst = r }))
    tray.recheckTaskbar('第一次')
    await vi.advanceTimersByTimeAsync(300)          // 第一次读发出去了，还没回来
    tone.value = 'dark'
    tray.recheckTaskbar('第二次')
    await vi.advanceTimersByTimeAsync(300)          // 第二次读回来：dark
    expect(fake.current.reps).toEqual(expectedReps('dark', 'idle'))
    releaseFirst!('light')                          // 第一次这才回来
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.current.reps).toEqual(expectedReps('dark', 'idle'))
  })

  test('同步状态切换仍取当前深浅那一套（换成深色之后）', async () => {
    const tone = fakeTone('light')
    const { tray, fake } = makeTray(tone)
    tray.updateSync(sync({ running: true }))
    expect(fake.current.reps).toEqual(expectedReps('light', 'syncing'))

    tone.value = 'dark'
    h.emitUpdated()
    await vi.advanceTimersByTimeAsync(300)
    expect(fake.current.reps).toEqual(expectedReps('dark', 'syncing'))

    tray.updateSync(sync({ lastOutcome: 'FAILURE', consecutiveFailures: 1 }))
    expect(fake.current.reps).toEqual(expectedReps('dark', 'failed'))
    tray.updateSync(sync({ running: true, lastOutcome: 'FAILURE' }))
    expect(fake.current.reps).toEqual(expectedReps('dark', 'syncing'))
    tray.updateSync(sync({ lastOutcome: 'SUCCESS' }))
    expect(fake.current.reps).toEqual(expectedReps('dark', 'idle'))
    expect(tone.read).toHaveBeenCalledTimes(1)     // 同步状态变化不触发重读
  })

  test('destroy：退订 updated，挂着的防抖作废，不再读、不再换图', async () => {
    const tone = fakeTone('light')
    const { tray, fake } = makeTray(tone)
    h.emitUpdated()
    tray.destroy()
    expect(h.listeners.size).toBe(0)
    const n = fake.images.length
    tone.value = 'dark'
    h.emitUpdated()
    tray.recheckTaskbar('WM_SETTINGCHANGE')
    await vi.advanceTimersByTimeAsync(1000)
    expect(tone.read).not.toHaveBeenCalled()
    expect(fake.images.length).toBe(n)
  })
})

/* ── 返工 r2-D7：「没回应」小点是独立状态，不借用「同步失败」 ──
 * 复现：同步 NEVER/SKIPPED、连续失败 0，只挂一条没回应提醒时，
 * tooltip 不许说「同步失败」，菜单不许冒「重试同步」。 */
const menuLabels = (fake: InstanceType<typeof h.FakeTray>): string[] =>
  (fake.menus.at(-1) ?? []).flatMap(i => (typeof i.label === 'string' ? [i.label] : []))
const lastTip = (fake: InstanceType<typeof h.FakeTray>): string => fake.tips.at(-1) ?? ''

describe('r2-D7：没回应标记与同步失败是两套状态', () => {
  test('只有没回应（同步 SKIPPED、0 失败）→ 提醒文案，没有「重试同步」', () => {
    const { tray, fake } = makeTray(fakeTone('light'))
    tray.updateSync(sync({ lastOutcome: 'SKIPPED', consecutiveFailures: 0 }))
    tray.setReminderDot(1)
    expect(lastTip(fake)).not.toContain('同步失败')
    expect(lastTip(fake)).toContain('没回应')
    expect(menuLabels(fake).some(l => l.includes('看没回应的提醒'))).toBe(true)
    expect(menuLabels(fake).some(l => l.includes('重试同步'))).toBe(false)
  })

  test('只有同步失败 → 「重试同步」和同步失败 tooltip，没有提醒行', () => {
    const { tray, fake } = makeTray(fakeTone('light'))
    tray.updateSync(sync({ lastOutcome: 'FAILURE', consecutiveFailures: 3 }))
    expect(lastTip(fake)).toContain('同步失败')
    expect(menuLabels(fake).some(l => l.includes('重试同步'))).toBe(true)
    expect(menuLabels(fake).some(l => l.includes('看没回应的提醒'))).toBe(false)
  })

  test('两者同时在 → 菜单两态都显示，tooltip 两态都写', () => {
    const { tray, fake } = makeTray(fakeTone('light'))
    tray.updateSync(sync({ lastOutcome: 'FAILURE', consecutiveFailures: 2 }))
    tray.setReminderDot(2)
    expect(menuLabels(fake).some(l => l.includes('重试同步'))).toBe(true)
    expect(menuLabels(fake).some(l => l.includes('看没回应的提醒'))).toBe(true)
    expect(lastTip(fake)).toContain('同步失败')
    expect(lastTip(fake)).toContain('没回应')
  })

  test('同步中 + 没回应 → 「正在同步…」与提醒行共存', () => {
    const { tray, fake } = makeTray(fakeTone('light'))
    tray.updateSync(sync({ running: true }))
    tray.setReminderDot(1)
    expect(menuLabels(fake).some(l => l.includes('正在同步'))).toBe(true)
    expect(menuLabels(fake).some(l => l.includes('看没回应的提醒'))).toBe(true)
    expect(menuLabels(fake).some(l => l.includes('重试同步'))).toBe(false)
  })

  test('清掉提醒标记不动同步失败的表达；清了同步失败不动提醒行', () => {
    const { tray, fake } = makeTray(fakeTone('light'))
    tray.updateSync(sync({ lastOutcome: 'FAILURE', consecutiveFailures: 1 }))
    tray.setReminderDot(1)
    tray.setReminderDot(0)
    expect(lastTip(fake)).toContain('同步失败')
    expect(menuLabels(fake).some(l => l.includes('看没回应的提醒'))).toBe(false)
    expect(menuLabels(fake).some(l => l.includes('重试同步'))).toBe(true)
    tray.setReminderDot(2)
    tray.updateSync(sync({ lastOutcome: 'SUCCESS' }))
    expect(lastTip(fake)).not.toContain('同步失败')
    expect(menuLabels(fake).some(l => l.includes('看没回应的提醒'))).toBe(true)
    expect(menuLabels(fake).some(l => l.includes('重试同步'))).toBe(false)
  })
})
