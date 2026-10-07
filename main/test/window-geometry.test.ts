// @vitest-environment node
import { testTempDir as mkdtempSync } from './temp-dir.ts'
/* 窗口恢复与保存的整条链路（B5 / B6 / B7）
 *
 * 用的都是 createWindow 实际调用的那几个函数：
 *   读盘（UiStateStore）→ 算几何（planWindow）→ 首次显示（installWindowReveal）
 *   → 保存（persistWindowBounds）→ 落盘（flush）→ 重开（新的 UiStateStore）。
 * 窗口本身用桩：只模拟最大化、显示、还原这几个状态变化。
 * 桩证明的是调用链和存下来的值；首帧有没有闪、真实多屏上怎么摆，桩证明不了。
 */
import { describe, expect, test } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UiStateStore, MIN_WINDOW, planWindow, UI_STATE_VERSION, type Rect, type WindowState } from '../src/ui-state.ts'
import { installWindowReveal, persistWindowBounds, type PersistWin, type RevealWin } from '../src/window-restore.ts'

const FHD: Rect = { x: 0, y: 0, width: 1920, height: 1040 }
const SMALL_RIGHT: Rect = { x: 1920, y: 0, width: 800, height: 500 }
const LEFT: Rect = { x: -1600, y: 0, width: 1600, height: 900 }

function dirWith(window: WindowState): string {
  const dir = mkdtempSync(join(tmpdir(), 'win-geom-'))
  writeFileSync(join(dir, 'ui-state.json'), JSON.stringify({ version: UI_STATE_VERSION, window, prefs: {} }), 'utf8')
  return dir
}

/** 按 BrowserWindow 的规矩建窗：宽高不会小于 minWidth/minHeight。 */
function stubWindow(plan: ReturnType<typeof planWindow>) {
  const handlers = new Map<string, (() => void)[]>()
  const on = (ev: string, cb: () => void) => { handlers.set(ev, [...(handlers.get(ev) ?? []), cb]) }
  const st = {
    x: plan.bounds.x ?? 100, y: plan.bounds.y ?? 100,
    width: Math.max(plan.bounds.width, plan.minWidth),
    height: Math.max(plan.bounds.height, plan.minHeight),
    maximized: false, shown: false,
  }
  const win: RevealWin & PersistWin & { unmaximize(): void; ready(): void } = {
    once: on, on,
    maximize: () => { st.maximized = true },
    unmaximize: () => { st.maximized = false },
    show: () => { st.shown = true; for (const cb of handlers.get('show') ?? []) cb() },
    ready: () => { for (const cb of handlers.get('ready-to-show') ?? []) cb() },
    isDestroyed: () => false, isMinimized: () => false, isFullScreen: () => false,
    isMaximized: () => st.maximized,
    getNormalBounds: () => ({ x: st.x, y: st.y, width: st.width, height: st.height }),
  }
  return { win, st }
}

describe('B5：最小尺寸跟随实际选中的工作区', () => {
  test('大主屏＋小副屏，窗口存在副屏：尺寸与最小尺寸都按副屏算，不矛盾', () => {
    const plan = planWindow({ x: 1920, y: 0, width: 800, height: 500, maximized: false }, [FHD, SMALL_RIGHT], FHD)
    expect(plan.bounds).toMatchObject({ x: 1920, y: 0, width: 800, height: 500 })
    expect(plan.minWidth).toBeLessThanOrEqual(plan.bounds.width)
    expect(plan.minHeight).toBeLessThanOrEqual(plan.bounds.height)
    /* 按 BrowserWindow 规矩建出来之后，整个窗口仍在副屏里 */
    const { st } = stubWindow(plan)
    expect(st.x + st.width).toBeLessThanOrEqual(SMALL_RIGHT.x + SMALL_RIGHT.width)
    expect(st.y + st.height).toBeLessThanOrEqual(SMALL_RIGHT.y + SMALL_RIGHT.height)
  })

  test('存在大主屏：最小尺寸照旧是 1024×640', () => {
    const plan = planWindow({ x: 100, y: 60, width: 1280, height: 800, maximized: false }, [FHD, SMALL_RIGHT], FHD)
    expect(plan.minWidth).toBe(MIN_WINDOW.width)
    expect(plan.minHeight).toBe(MIN_WINDOW.height)
  })

  test('完全离屏：交给系统放到主屏，尺寸和最小尺寸都按主屏算', () => {
    const plan = planWindow({ x: 5000, y: 5000, width: 1280, height: 800, maximized: false }, [SMALL_RIGHT, FHD], FHD)
    expect(plan.bounds.x).toBeUndefined()
    expect(plan.bounds.width).toBe(1280)
    expect(plan.minWidth).toBe(MIN_WINDOW.width)
  })

  test('左侧副屏的负坐标照常保留', () => {
    const plan = planWindow({ x: -1400, y: 60, width: 1200, height: 800, maximized: false }, [FHD, LEFT], FHD)
    expect(plan.bounds).toMatchObject({ x: -1400, y: 60 })
    expect(plan.minWidth).toBeLessThanOrEqual(plan.bounds.width)
  })

  test('单屏照旧', () => {
    const plan = planWindow({ x: 80, y: 40, width: 1440, height: 900, maximized: false }, [FHD], FHD)
    expect(plan).toEqual({ bounds: { x: 80, y: 40, width: 1440, height: 900, maximized: false }, minWidth: 1024, minHeight: 640 })
  })
})

describe('B7：隐藏启动没显示就退出，不覆盖已存的最大化', () => {
  test('隐藏启动 → 始终不显示 → 退出 → 重启：还是最大化、位置不变', () => {
    const dir = dirWith({ x: 100, y: 80, width: 1280, height: 800, maximized: true })
    const s1 = new UiStateStore(dir)
    const plan = planWindow(s1.state.window, [FHD], FHD)
    const { win } = stubWindow(plan)
    const reveal = installWindowReveal(win, { maximized: plan.bounds.maximized, startedHidden: () => true })
    win.ready()
    persistWindowBounds(win, s1, reveal)      // close 时的最后一存
    s1.flush()
    const s2 = new UiStateStore(dir)
    expect(s2.state.window).toEqual({ x: 100, y: 80, width: 1280, height: 800, maximized: true })
    rmSync(dir, { recursive: true, force: true })
  })

  test('隐藏启动 → 托盘叫出（补上最大化）→ 用户还原 → 退出：存用户的新选择', () => {
    const dir = dirWith({ x: 100, y: 80, width: 1280, height: 800, maximized: true })
    const s1 = new UiStateStore(dir)
    const plan = planWindow(s1.state.window, [FHD], FHD)
    const { win } = stubWindow(plan)
    const reveal = installWindowReveal(win, { maximized: plan.bounds.maximized, startedHidden: () => true })
    win.ready()
    win.show()
    expect(win.isMaximized()).toBe(true)
    persistWindowBounds(win, s1, reveal)
    win.unmaximize()
    persistWindowBounds(win, s1, reveal)
    s1.flush()
    expect(new UiStateStore(dir).state.window.maximized).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })

  test('普通启动：显示时恢复最大化，退出仍是最大化', () => {
    const dir = dirWith({ x: 100, y: 80, width: 1280, height: 800, maximized: true })
    const s1 = new UiStateStore(dir)
    const plan = planWindow(s1.state.window, [FHD], FHD)
    const { win } = stubWindow(plan)
    const reveal = installWindowReveal(win, { maximized: plan.bounds.maximized, startedHidden: () => false })
    win.ready()
    persistWindowBounds(win, s1, reveal)
    s1.flush()
    expect(new UiStateStore(dir).state.window.maximized).toBe(true)
    rmSync(dir, { recursive: true, force: true })
  })
})

/** 合法的偏好文件＋被占住的 .tmp：写临时文件会撞 EISDIR，原文件保持合法——和复验的复现同一招 */
function blocked(): string {
  const dir = mkdtempSync(join(tmpdir(), 'win-geom-'))
  writeFileSync(join(dir, 'ui-state.json'), JSON.stringify({ version: UI_STATE_VERSION, window: { width: 1440, height: 900, maximized: false }, prefs: {} }), 'utf8')
  mkdirSync(join(dir, 'ui-state.json.tmp'))
  return dir
}

describe('B6：运行期间窗口几何写失败，当场告诉界面一次', () => {

  test('写失败：订阅者收到一次；再失败不重复刷', () => {
    const dir = blocked()
    const s = new UiStateStore(dir)
    const got: string[] = []
    s.onWriteError(m => { got.push(m); return true })
    s.saveWindow({ x: 10, y: 10, width: 1200, height: 700 })
    s.flush()
    s.saveWindow({ x: 20, y: 20, width: 1200, height: 700 })
    s.flush()
    expect(got).toEqual(['界面偏好没能保存到磁盘'])
    /* 已经当场告诉过界面了，不再攒到 view 里重复报 */
    expect(s.view().warning).toBeNull()
    rmSync(dir, { recursive: true, force: true })
  })

  test('恢复写入后再失败：会再提示一次（不是永久哑掉）', () => {
    const dir = blocked()
    const s = new UiStateStore(dir)
    const got: string[] = []
    s.onWriteError(m => { got.push(m); return true })
    s.saveWindow({ x: 10, y: 10, width: 1200, height: 700 })
    s.flush()
    rmSync(join(dir, 'ui-state.json.tmp'), { recursive: true })
    s.saveWindow({ x: 30, y: 30, width: 1200, height: 700 })
    s.flush()
    mkdirSync(join(dir, 'ui-state.json.tmp'))
    s.saveWindow({ x: 40, y: 40, width: 1200, height: 700 })
    s.flush()
    expect(got).toHaveLength(2)
    rmSync(dir, { recursive: true, force: true })
  })

  test('订阅者在但没送达（页面还在加载）：同样退回本进程的 view', () => {
    const dir = blocked()
    const s = new UiStateStore(dir)
    s.onWriteError(() => false)
    s.saveWindow({ x: 10, y: 10, width: 1200, height: 700 })
    s.flush()
    expect(s.view().warning).toBe('界面偏好没能保存到磁盘')
    rmSync(dir, { recursive: true, force: true })
  })

  test('还没有订阅者（界面没连上）：留给本进程的 view，界面连上读一次', () => {
    const dir = blocked()
    const s = new UiStateStore(dir)
    s.saveWindow({ x: 10, y: 10, width: 1200, height: 700 })
    s.flush()
    expect(s.view().warning).toBe('界面偏好没能保存到磁盘')
    expect(s.view().warning).toBeNull()
    rmSync(dir, { recursive: true, force: true })
  })
})
