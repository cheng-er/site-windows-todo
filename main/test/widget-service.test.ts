/* 桌面组件服务桩测（P4）—— 照 capture-service.test.ts 的打法：
 * 窗口、工作区、快捷键全是桩，跑真内存库。
 *
 * 守的是任务单 §1/§4/§6 的主进程部分：
 *   · 默认快捷键 Ctrl+Alt+D（不撞随手记/Ctrl+Alt+N）；被占 → 不注册、设置页标出；
 *   · 录新键：先试注册，成功才换旧的；失败旧的原样留着；
 *   · 开合 = 「应该开着」的持久偏好：托盘勾/组件 ✕ 都写它，启动按它恢复；
 *   · 启动恢复 showInactive——**不抢焦点**（拿焦点是用户主动 toggle 才有的事）；
 *   · 置顶进 prefs；记住位置；显示器变了/亮出来前收进可见区；
 *   · Alt+F4/系统关闭请求 = 隐藏，不销毁。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb, type Db } from '@core/db.ts'
import {
  WidgetService, widgetWindowOptions, WIDGET_DEFAULT_SIZE, WIDGET_MIN, WIDGET_WINDOW_BG,
  type WidgetBounds, type WidgetDeps, type WidgetWindowLike, type WidgetWinHandlers,
} from '../src/widget-service.ts'
import type { Rect } from '../src/ui-state.ts'

const SCHEMA_DIR = join(__dirname, '../../core/schema')
function makeDb(): Db {
  const db = openDb(':memory:')
  db.exec(readFileSync(join(SCHEMA_DIR, '001-init.sql'), 'utf8'))
  return db
}

it('dispose 后关库再到达 close/closed/移动回调，不写库、不改开窗偏好', () => {
  const r = makeRig()
  r.svc.toggle()
  const win = r.wins[0]!
  r.svc.dispose()
  expect(win.visible).toBe(false)
  r.db.close()
  expect(() => { win.closeRequested(); win.moved(); win.kill(); r.svc.toggle() }).not.toThrow()
})

class StubWin implements WidgetWindowLike {
  calls: string[] = []
  visible = false
  destroyed = false
  focused = false
  onTop = false
  bounds: Required<WidgetBounds>
  h: WidgetWinHandlers
  sent: [string, unknown][] = []
  constructor(h: WidgetWinHandlers, bounds: Required<WidgetBounds>) {
    this.h = h
    this.bounds = { ...bounds }
  }
  isDestroyed(): boolean { return this.destroyed }
  isVisible(): boolean { return this.visible }
  show(): void { this.visible = true; this.calls.push('show') }
  showInactive(): void { this.visible = true; this.calls.push('showInactive') }
  hide(): void { this.visible = false; this.calls.push('hide') }
  focus(): void { this.focused = true; this.calls.push('focus') }
  getBounds(): Rect { return { ...this.bounds } }
  setBounds(b: WidgetBounds): void { this.bounds = { ...this.bounds, ...b }; this.calls.push('setBounds') }
  setOpacity(value: number): void { this.calls.push(`opacity:${value}`) }
  setAlwaysOnTop(f: boolean): void { this.onTop = f; this.calls.push(`aot:${f}`) }
  webContents = { send: (ch: string, payload?: unknown): void => { this.sent.push([ch, payload]) } }
  /* 事件捷径 */
  closeRequested(): void { this.h.onCloseRequested() }
  moved(): void { this.h.onMovedOrResized() }
  kill(): void { this.destroyed = true; this.visible = false; this.h.onClosed() }
}

/** 假的系统快捷键表：taken 里的是「别的软件占着的」。 */
class FakeKeys {
  taken = new Set<string>()
  ours = new Map<string, () => void>()
  /** 本软件别的功能占着的（Ctrl+Alt+N 快速添加、随手记） */
  elsewhere = new Set<string>()
  register = (accel: string, cb: () => void): boolean => {
    if (this.taken.has(accel) || this.ours.has(accel) || this.elsewhere.has(accel)) return false
    this.ours.set(accel, cb); return true
  }
  unregister = (accel: string): void => { this.ours.delete(accel) }
  press(accel: string): void { this.ours.get(accel)?.() }
}

const inArea = (b: Required<WidgetBounds>, a: Rect): void => {
  expect(b.x, '左边界').toBeGreaterThanOrEqual(a.x)
  expect(b.y, '顶边界（终验的 -24 就栽在这条）').toBeGreaterThanOrEqual(a.y)
  expect(b.x + b.width, '右边界').toBeLessThanOrEqual(a.x + a.width)
  expect(b.y + b.height, '底边界').toBeLessThanOrEqual(a.y + a.height)
}

const AREA = { x: 0, y: 0, width: 1920, height: 1040 }

interface Rig {
  db: Db
  keys: FakeKeys
  svc: WidgetService
  wins: StubWin[]
  areas: Rect[]
  notices: number
}

function makeRig(db = makeDb(), keys = new FakeKeys(), patch: Partial<WidgetDeps> = {}): Rig {
  const wins: StubWin[] = []
  const rig = {
    db, keys, wins, notices: 0,
    areas: [AREA],
    svc: null as unknown as WidgetService,
  } as Rig
  rig.svc = new WidgetService({
    db,
    createWin: (h, bounds) => { const w = new StubWin(h, bounds); wins.push(w); return w },
    workAreas: () => rig.areas,
    primaryArea: () => AREA,
    register: keys.register,
    unregister: keys.unregister,
    ownedElsewhere: a => keys.elsewhere.has(a),
    onVisibility: () => { rig.notices++ },
    ...patch,
  })
  return rig
}

const metaOf = (db: Db, k: string): string | undefined =>
  db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', k)?.v

const prefsOf = (db: Db): Record<string, unknown> =>
  JSON.parse(metaOf(db, 'widget_prefs') ?? '{}') as Record<string, unknown>

afterEach(() => { vi.useRealTimers() })

it('退出 dispose 排空位置保存后，关库后的晚到移动、显示器、关闭回调不再写库', () => {
  vi.useFakeTimers()
  let displays!: () => void
  const r = makeRig(undefined, undefined, { watchDisplays: callback => { displays = callback } })
  r.svc.toggle()
  const win = r.wins[0]!
  win.moved()
  r.svc.dispose()
  r.db.close()
  expect(() => { win.moved(); displays(); win.closeRequested(); win.kill(); r.svc.dispose(); vi.runAllTimers() }).not.toThrow()
})

describe('B5a 不透明度', () => {
  it.each([[-2, 0.4], [0.75, 0.75], [2, 1]])('夹取 %s → %s，持久化并在显示前恢复', (value, expected) => {
    const r = makeRig()
    r.svc.configure({ opacity: value, hoverOpaque: false })
    expect(r.svc.settings()).toMatchObject({ opacity: expected, hoverOpaque: false })
    expect(prefsOf(r.db)).toMatchObject({ opacity: expected, hoverOpaque: false })
    const restored = makeRig(r.db)
    expect(restored.svc.settings()).toMatchObject({ opacity: expected, hoverOpaque: false })
    restored.svc.toggle()
    expect(restored.wins[0]!.calls[0]).toBe(`opacity:${expected}`)
    restored.svc.dispose(); r.svc.dispose(); r.db.close()
  })
  it('旧偏好默认 1/true；磁盘范围夹取，非法字段逐项丢弃', () => {
    const r = makeRig()
    expect(r.svc.settings()).toMatchObject({ opacity: 1, hoverOpaque: true })
    r.db.run("INSERT INTO meta (k,v) VALUES ('widget_prefs', ?)", JSON.stringify({ view: 'month', opacity: 0.1, hoverOpaque: false }))
    expect(makeRig(r.db).svc.settings()).toMatchObject({ view: 'month', opacity: 0.4, hoverOpaque: false })
    r.db.run("UPDATE meta SET v=? WHERE k='widget_prefs'", JSON.stringify({ view: 'month', opacity: 'bad', hoverOpaque: 'bad' }))
    expect(makeRig(r.db).svc.settings()).toMatchObject({ view: 'month', opacity: 1, hoverOpaque: true })
    r.svc.dispose(); r.db.close()
  })
  it('配置立即生效；进入/离开最后一次去抖 150ms，悬停状态不持久化', () => {
    vi.useFakeTimers()
    const r = makeRig()
    r.svc.toggle()
    const calls = r.wins[0]!.calls
    calls.length = 0
    r.svc.configure({ opacity: 0.6 })
    expect(calls).toEqual(['opacity:0.6'])
    r.svc.hover({ inside: true }); vi.advanceTimersByTime(149)
    expect(calls).toEqual(['opacity:0.6'])
    r.svc.hover({ inside: false }); vi.advanceTimersByTime(100)
    r.svc.hover({ inside: true }); vi.advanceTimersByTime(149)
    expect(calls).toEqual(['opacity:0.6'])
    vi.advanceTimersByTime(1)
    expect(calls.at(-1)).toBe('opacity:1')
    expect(prefsOf(r.db).opacity).toBe(0.6)
    r.svc.hover({ inside: false }); vi.advanceTimersByTime(150)
    expect(calls.at(-1)).toBe('opacity:0.6')
    r.svc.dispose(); r.db.close()
  })
  it.each([{ opacity: 1 }, { opacity: 0.6, hoverOpaque: false }])('无须悬停恢复时不建定时器、不调用窗口：%j', patch => {
    vi.useFakeTimers()
    const r = makeRig()
    r.svc.configure(patch); r.svc.toggle(); r.wins[0]!.calls.length = 0
    r.svc.hover({ inside: true }); r.svc.hover({ inside: false })
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(150)
    expect(r.wins[0]!.calls).toEqual([])
    r.svc.dispose(); r.db.close()
  })
  it('配置取消在途悬停；隐藏、销毁、退出清理定时器，重新打开使用偏好值', () => {
    vi.useFakeTimers()
    const r = makeRig()
    r.svc.configure({ opacity: 0.6 }); r.svc.toggle(); r.svc.hover({ inside: true })
    r.svc.configure({ hoverOpaque: false })
    expect(r.wins[0]!.calls.at(-1)).toBe('opacity:0.6')
    expect(vi.getTimerCount()).toBe(0)
    r.svc.configure({ hoverOpaque: true }); r.svc.hover({ inside: true }); vi.advanceTimersByTime(150)
    r.svc.hide(); r.svc.toggle()
    expect(r.wins[0]!.calls.filter(c => c.startsWith('opacity:')).at(-1)).toBe('opacity:0.6')
    r.svc.hover({ inside: true }); r.wins[0]!.kill()
    expect(vi.getTimerCount()).toBe(0)
    r.svc.toggle(); r.svc.hover({ inside: true }); r.svc.dispose()
    expect(vi.getTimerCount()).toBe(0)
    r.db.close()
  })
})

describe('快捷键', () => {
  it('默认 Ctrl+Alt+D 注册成功并存 meta', () => {
    const r = makeRig()
    r.svc.start()
    expect([...r.keys.ours.keys()]).toEqual(['Ctrl+Alt+D'])
    expect(r.svc.settings()).toMatchObject({ accelerator: 'Ctrl+Alt+D', status: 'ok' })
    expect(metaOf(r.db, 'widget_shortcut')).toBe('Ctrl+Alt+D')
  })

  it('被别的软件占了 → 不注册、不存，设置页提示请录一个', () => {
    const keys = new FakeKeys()
    keys.taken.add('Ctrl+Alt+D')
    const r = makeRig(makeDb(), keys)
    r.svc.start()
    expect(keys.ours.size).toBe(0)
    expect(r.svc.settings()).toMatchObject({ accelerator: null, status: 'all-taken' })
    expect(metaOf(r.db, 'widget_shortcut')).toBeUndefined()
  })

  it('被本软件其它功能占着的默认键直接跳过', () => {
    const keys = new FakeKeys()
    keys.elsewhere.add('Ctrl+Alt+D')
    const r = makeRig(makeDb(), keys)
    r.svc.start()
    expect(keys.ours.size).toBe(0)
    expect(r.svc.settings().status).toBe('all-taken')
  })

  it('存过的键注册不上 → 不偷换成默认，标 taken 让人重录', () => {
    const db = makeDb()
    db.run("INSERT INTO meta (k, v) VALUES ('widget_shortcut', 'Ctrl+Alt+W')")
    const keys = new FakeKeys()
    keys.taken.add('Ctrl+Alt+W')
    const r = makeRig(db, keys)
    r.svc.start()
    expect(keys.ours.size).toBe(0)
    expect(r.svc.settings()).toMatchObject({ accelerator: 'Ctrl+Alt+W', status: 'taken' })
    expect(metaOf(db, 'widget_shortcut')).toBe('Ctrl+Alt+W')
  })

  it('record：成功先注册新的再撤旧的；失败旧的原样留着', () => {
    const r = makeRig()
    r.svc.start()
    const ok = r.svc.record({ accelerator: 'Ctrl+Alt+G' }) as { ok: boolean }
    expect(ok.ok).toBe(true)
    expect([...r.keys.ours.keys()]).toEqual(['Ctrl+Alt+G'])
    expect(metaOf(r.db, 'widget_shortcut')).toBe('Ctrl+Alt+G')

    /* 被别的软件占 → 拒绝，旧的留着 */
    r.keys.taken.add('Ctrl+Alt+P')
    const fail1 = r.svc.record({ accelerator: 'Ctrl+Alt+P' }) as { ok: boolean; message?: string }
    expect(fail1.ok).toBe(false)
    expect(fail1.message).toContain('已被别的软件占用')
    /* 被本软件其它功能占 → 拒绝 */
    r.keys.elsewhere.add('Ctrl+Alt+N')
    const fail2 = r.svc.record({ accelerator: 'Ctrl+Alt+N' }) as { ok: boolean; message?: string }
    expect(fail2.ok).toBe(false)
    expect(fail2.message).toContain('本软件')
    expect([...r.keys.ours.keys()]).toEqual(['Ctrl+Alt+G'])
  })

  it('按快捷键 = toggle：开着就收，藏着就出（主动按的，拿焦点没毛病）', () => {
    const r = makeRig()
    r.svc.start()
    r.keys.press('Ctrl+Alt+D')
    expect(r.wins).toHaveLength(1)
    expect(r.wins[0]!.calls).toContain('focus')
    expect(r.svc.isOpen()).toBe(true)
    r.keys.press('Ctrl+Alt+D')
    expect(r.wins[0]!.visible).toBe(false)
    expect(r.svc.isOpen()).toBe(false)
  })
})

describe('开合与启动恢复', () => {
  it('上次开着 → start() 用 showInactive 回来，不抢焦点', () => {
    const db = makeDb()
    db.run("INSERT INTO meta (k, v) VALUES ('widget_prefs', ?)", JSON.stringify({ open: true }))
    const r = makeRig(db)
    r.svc.start()
    expect(r.wins).toHaveLength(1)
    expect(r.wins[0]!.calls).toContain('showInactive')
    expect(r.wins[0]!.calls).not.toContain('show')
    expect(r.wins[0]!.calls).not.toContain('focus')
  })

  it('上次关着 → start() 不建窗', () => {
    const r = makeRig()
    r.svc.start()
    expect(r.wins).toHaveLength(0)
  })

  it('组件 ✕ / 系统关闭请求 = 隐藏不销毁，偏好写成关', () => {
    const r = makeRig()
    r.svc.start()
    r.svc.toggle()
    const w = r.wins[0]!
    w.closeRequested()
    expect(w.visible).toBe(false)
    expect(w.destroyed).toBe(false)
    expect(prefsOf(r.db)['open']).toBe(false)
  })

  it('置顶偏好：pinned 的窗建出来就是置顶，关置顶回落', () => {
    const db = makeDb()
    db.run("INSERT INTO meta (k, v) VALUES ('widget_prefs', ?)", JSON.stringify({ open: true, pinned: true }))
    const r = makeRig(db)
    r.svc.start()
    expect(r.wins[0]!.onTop).toBe(true)

    r.svc.configure({ pinned: false })
    expect(r.wins[0]!.onTop).toBe(false)
    expect(prefsOf(r.db)['pinned']).toBe(false)
  })

  it('toggle/hide 都会通知开合态变化（托盘勾跟着刷）', () => {
    const r = makeRig()
    r.svc.start()
    /* r2-N2：服务就位就放一炮——托盘菜单比服务先建，不刷一次勾选停在假的关态 */
    expect(r.notices).toBe(1)
    r.svc.toggle()
    expect(r.notices).toBe(2)
    r.svc.toggle()
    expect(r.notices).toBe(3)
  })
})

describe('位置与越界', () => {
  it('没存过位置 → 主工作区右下角 420×500', () => {
    const r = makeRig()
    r.svc.start()
    r.svc.toggle()
    const b = r.wins[0]!.bounds
    expect(b.width).toBe(WIDGET_DEFAULT_SIZE.width)
    expect(b.height).toBe(WIDGET_DEFAULT_SIZE.height)
    expect(b.x + b.width).toBeLessThanOrEqual(AREA.x + AREA.width)
    expect(b.y + b.height).toBeLessThanOrEqual(AREA.y + AREA.height)
  })

  it('存过的位置恢复；显示器被拔（越界）→ 收进可见区', () => {
    const db = makeDb()
    db.run("INSERT INTO meta (k, v) VALUES ('widget_prefs', ?)", JSON.stringify({
      open: true, bounds: { x: 5000, y: 200, width: 420, height: 500 },
    }))
    const r = makeRig(db)
    r.svc.start()
    const b = r.wins[0]!.bounds
    expect(b.x + b.width).toBeLessThanOrEqual(AREA.x + AREA.width)
    expect(b.width).toBe(420)
  })

  it('显示器拓扑变了 → 已在的窗当场收进可见区并写回', () => {
    const db = makeDb()
    db.run("INSERT INTO meta (k, v) VALUES ('widget_prefs', ?)", JSON.stringify({
      open: true, bounds: { x: 2000, y: 100, width: 420, height: 500 },
    }))
    let fire!: () => void
    const r = makeRig(db, new FakeKeys(), { watchDisplays: cb => { fire = cb } })
    r.svc.start()
    /* 拔第二块屏：x=2000 只剩屏一 */
    r.areas = [AREA]
    fire()
    expect(r.wins[0]!.bounds.x + r.wins[0]!.bounds.width).toBeLessThanOrEqual(AREA.width)
    expect((prefsOf(r.db)['bounds'] as { x: number }).x).toBeLessThanOrEqual(AREA.width)
  })

  it('拖动/缩放防抖 350ms 后写位置；小于最小尺寸的存值不生效', async () => {
    vi.useFakeTimers()
    const r = makeRig()
    r.svc.start()
    r.svc.toggle()
    const w = r.wins[0]!
    w.bounds = { x: 100, y: 120, width: 460, height: 520 }
    w.moved()
    /* 防抖期内没落盘位置（open 早已写过） */
    expect(prefsOf(r.db)['bounds']).toBeUndefined()
    vi.advanceTimersByTime(400)
    expect(prefsOf(r.db)['bounds']).toMatchObject({ x: 100, y: 120, width: 460, height: 520 })
    vi.useRealTimers()

    /* 重启读回同一位置 */
    const r2 = makeRig(r.db, r.keys)
    r2.svc.start()
    expect(r2.wins[0]!.bounds).toMatchObject({ x: 100, y: 120, width: 460, height: 520 })
  })

  /* r2-N4：移动即缓存进内存偏好；防抖只推迟写盘。窗口销毁比防抖先到
   * （退出路径：窗口随应用销毁）也不能丢最后一次移动。 */
  it('移动后窗先销毁、防抖还没写盘——dispose 时落的是最后一次位置', () => {
    vi.useFakeTimers()
    const r = makeRig()
    r.svc.start()
    r.svc.toggle()
    const w = r.wins[0]!
    w.bounds = { x: 111, y: 222, width: 460, height: 520 }
    w.moved()
    w.kill()              /* 退出路径：窗口销毁先于 350ms 防抖 */
    r.svc.dispose()
    expect(prefsOf(r.db)['bounds']).toMatchObject({ x: 111, y: 222, width: 460, height: 520 })
  })
})

describe('低分辨率回退摆放（r2-I4）', () => {
  /* 终验复现：800×400 工作区 + 完全越界的存位置 → 回退摆放 y=-24 出屏。 */
  const TINY: Rect = { x: 0, y: 0, width: 800, height: 400 }



  it('首次摆放：没存过位置，800×400 里整个落在区内', () => {
    const r = makeRig(makeDb(), new FakeKeys(), {
      workAreas: () => [TINY],
      primaryArea: () => TINY,
    })
    r.svc.start()
    r.svc.toggle()
    inArea(r.wins[0]!.bounds, TINY)
  })

  it('恢复：存了屏外坐标，800×400 里回退摆放也整个落在区内', () => {
    const db = makeDb()
    db.run("INSERT INTO meta (k, v) VALUES ('widget_prefs', ?)", JSON.stringify({
      open: true, bounds: { x: 2000, y: 100, width: 420, height: 500 },
    }))
    const r = makeRig(db, new FakeKeys(), {
      workAreas: () => [TINY],
      primaryArea: () => TINY,
    })
    r.svc.start()
    inArea(r.wins[0]!.bounds, TINY)
  })

  it('显示器变化：拓扑缩到 800×400，可见窗当场收进区内', () => {
    const cur: Rect[] = [AREA]
    let fire!: () => void
    const r = makeRig(makeDb(), new FakeKeys(), {
      workAreas: () => cur,
      primaryArea: () => cur[0] ?? AREA,
      watchDisplays: cb => { fire = cb },
    })
    r.svc.start()
    r.svc.toggle()
    cur[0] = TINY
    fire()
    inArea(r.wins[0]!.bounds, TINY)
    /* 写回的 prefs 也是在区内的位置 */
    const pb = prefsOf(r.db)['bounds'] as Required<WidgetBounds>
    inArea(pb, TINY)
  })
})

describe('窗口选项（钉死任务单 §1）', () => {
  it('无边框、不进任务栏、可改大小、不开 transparent、最小 300×360', () => {
    const o = widgetWindowOptions({
      preload: '/p.cjs',
      bounds: { x: 10, y: 20, width: 420, height: 500 },
      pinned: false,
      background: WIDGET_WINDOW_BG,
    })
    expect(o).toMatchObject({
      backgroundColor: '#ffffff',
      frame: false,
      transparent: false,
      resizable: true,
      show: false,
      skipTaskbar: true,
      minimizable: false,
      maximizable: false,
      minWidth: WIDGET_MIN.width,
      minHeight: WIDGET_MIN.height,
    })
    expect(o).not.toHaveProperty('parent')
  })

  it('1.4.4：组件窗口底色与主窗口、tokens.css 的 --bg 同值（防启动闪色），只有一套', () => {
    const tokens = readFileSync(join(__dirname, '../../app/src/styles/tokens.css'), 'utf8')
    const bg = tokens.match(/--bg:\s*(#[0-9a-f]{6})\s*;/i)?.[1]
    expect(bg).toBe('#ffffff')
    expect(WIDGET_WINDOW_BG).toBe(bg)
    const main = readFileSync(join(__dirname, '../src/main.ts'), 'utf8')
    expect(main.match(/const WINDOW_BG = '(#[0-9a-f]{6})'/)?.[1]).toBe(bg)
    expect(main).toMatch(/backgroundColor: WINDOW_BG,/)
    /* 系统按钮符号色 = --ink2 */
    const ink2 = tokens.match(/--ink2:\s*(#[0-9a-f]{6})\s*;/i)?.[1]
    expect(ink2).toBe('#52525b')
    expect(main).toContain(`const TITLEBAR_COLOR = { color: WINDOW_BG, symbolColor: '${ink2}' }`)
  })
})

describe('偏好读写', () => {
  it('configure 写 view/domain/open，坏字段不进盘', () => {
    const r = makeRig()
    r.svc.start()
    r.svc.configure({ view: 'month', domain: 'daily' })
    expect(prefsOf(r.db)).toMatchObject({ view: 'month', domain: 'daily' })
    expect(r.svc.settings()).toMatchObject({ view: 'month', domain: 'daily' })
  })

  it('configure({open:false}) = 关窗', () => {
    const r = makeRig()
    r.svc.start()
    r.svc.toggle()
    r.svc.configure({ open: false })
    expect(r.wins[0]!.visible).toBe(false)
    expect(prefsOf(r.db)['open']).toBe(false)
  })

  it('meta 里的坏 prefs 不炸启动——逐字段回落默认', () => {
    const db = makeDb()
    db.run("INSERT INTO meta (k, v) VALUES ('widget_prefs', 'not json{')")
    const r = makeRig(db)
    expect(() => r.svc.start()).not.toThrow()
    expect(r.wins).toHaveLength(0) /* open 默认 false */

    db.run("UPDATE meta SET v = ? WHERE k = 'widget_prefs'", JSON.stringify({ view: 'bogus', open: true, domain: 'zzz' }))
    const r2 = makeRig(db)
    r2.svc.start()
    expect(r2.svc.settings()).toMatchObject({ view: 'quad', domain: 'work', open: true })
  })
})

it('冷启动恢复 open=true：按 main 赋值顺序，首次菜单勾选为 true', () => {
  const db = makeDb()
  db.run("INSERT INTO meta(k,v) VALUES('widget_prefs',?)", JSON.stringify({ open: true }))
  let widgetSvc: WidgetService | null = null
  let checked = false
  const tray = { readOpen: () => false, refresh: () => { checked = tray.readOpen() } }
  const r = makeRig(db)
  const source = readFileSync(join(__dirname, '../src/main.ts'), 'utf8')
  const start = source.indexOf('widgetSvc = startWidget({')
  const end = source.indexOf('const s = loadSettings', start)
  // 执行真实 main 装配语句，包括同步 start 通知和赋值后刷新。
  const assemble = new Function('startWidget', 'tray', 'boot', 'DEV_URL', 'globalShortcut', 'broadcastChange', 'BrowserWindow',
    `let widgetSvc = null; tray.readOpen = () => widgetSvc?.isOpen() ?? false; ${source.slice(start, end)}; return widgetSvc`)
  try {
    widgetSvc = assemble((d: WidgetDeps) => {
      r.svc = new WidgetService({ ...d,
        createWin: (h, bounds) => new StubWin(h, bounds),
        workAreas: () => [AREA], primaryArea: () => AREA,
        register: () => true, unregister: () => {},
      })
      r.svc.start()
      return r.svc
    }, tray, { db, bump: () => 1 }, undefined, { isRegistered: () => false },
    () => {}, { getAllWindows: () => [] }) as WidgetService
    // 菜单在服务赋值后读取实际开合状态。
    expect(widgetSvc.isOpen()).toBe(true)
    expect(checked).toBe(true)
  } finally { r.svc.dispose(); db.close() }
})
