/* 随手记服务桩测（P1 批次 7）—— 快捷键、小窗开合、草稿留存，全用桩跑真内存库
 *
 * 守的是任务单 §3.1 / §3.2 / §3.3 的主进程部分：
 *   · 默认快捷键：依次试四个，用第一个注册成功的并存进 meta；四个都不行就不注册；
 *   · 录制：成功替换旧的；失败当场给「X 已被别的软件占用，换一个」，旧的原样留着；
 *   · 按快捷键：没显示就弹出、显示着就收起；失去焦点也收起；
 *   · 弹出时**拿焦点**（show + focus，不是 showInactive），**主窗口一下都不碰**；
 *   · 位置：鼠标所在屏幕的工作区，水平居中、离顶部约三分之一；
 *   · 没保存的字和草稿存 meta，重启（新服务实例）后还在，收起不清。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb, type Db } from '@core/db.ts'
import { ItemService } from '@core/service/items.ts'
import {
  CaptureService, CAPTURE_BLEED, CAPTURE_WIDTH, captureWindowOptions,
  type CaptureWindowLike, type CaptureWinHandlers, type CaptureDeps,
} from '../src/capture-service.ts'

const SCHEMA_DIR = join(__dirname, '../../core/schema')
function makeDb(): Db {
  const db = openDb(':memory:')
  db.exec(readFileSync(join(SCHEMA_DIR, '001-init.sql'), 'utf8'))
  return db
}

it('dispose 后关库再销毁随手记窗，迟到失焦/快捷键不碰库、不重开窗口', () => {
  const r = makeRig()
  r.svc.start(); r.svc.show()
  const win = r.wins[0]!
  r.svc.dispose()
  expect(win.visible).toBe(false)
  r.db.close()
  expect(() => { win.loseFocus(); win.kill(); r.svc.toggle(); r.svc.start() }).not.toThrow()
  expect(r.wins).toHaveLength(1)
})

class StubWin implements CaptureWindowLike {
  calls: string[] = []
  sent: string[] = []
  visible = false
  destroyed = false
  loading = false
  bounds: { x: number; y: number; width: number; height: number } | null = null
  h: CaptureWinHandlers
  constructor(h: CaptureWinHandlers) { this.h = h }
  isDestroyed(): boolean { return this.destroyed }
  focused = false
  isVisible(): boolean { return this.visible }
  isFocused(): boolean { return this.focused }
  show(): void { this.visible = true; this.calls.push('show') }
  hide(): void { this.visible = false; this.focused = false; this.calls.push('hide') }
  focus(): void { this.focused = true; this.calls.push('focus') }
  blur(): void { this.focused = false; this.calls.push('blur') }
  setAlwaysOnTop(f: boolean): void { this.calls.push(`aot:${f}`) }
  setBounds(b: { x: number; y: number; width: number; height: number }): void {
    this.bounds = b; this.calls.push('bounds')
  }
  webContents = {
    send: (ch: string): void => { this.sent.push(ch) },
    isLoading: (): boolean => this.loading,
  }
  /** 用户点到了别的窗口：系统先让它失焦，再通知 */
  loseFocus(): void { this.focused = false; this.h.onBlur() }
  kill(): void { this.destroyed = true; this.visible = false; this.h.onClosed() }
}

/** 假的系统快捷键表：taken 里的是「别的软件占着的」。 */
class FakeKeys {
  taken = new Set<string>()
  ours = new Map<string, () => void>()
  /** 本软件别的功能占着的（快速添加） */
  elsewhere = new Set<string>()
  register = (accel: string, cb: () => void): boolean => {
    if (this.taken.has(accel) || this.ours.has(accel) || this.elsewhere.has(accel)) return false
    this.ours.set(accel, cb); return true
  }
  unregister = (accel: string): void => { this.ours.delete(accel) }
  press(accel: string): void { this.ours.get(accel)?.() }
}

const AREA_A = { x: 0, y: 0, width: 1920, height: 1040 }
const AREA_B = { x: 1920, y: 0, width: 1280, height: 984 }

interface Rig {
  db: Db
  keys: FakeKeys
  svc: CaptureService
  wins: StubWin[]
  area: { x: number; y: number; width: number; height: number }
}

function makeRig(db = makeDb(), keys = new FakeKeys(), patch: Partial<CaptureDeps> = {}): Rig {
  const wins: StubWin[] = []
  const rig: Rig = { db, keys, wins, area: AREA_A, svc: null as unknown as CaptureService }
  rig.svc = new CaptureService({
    db,
    createWin: (h) => { const w = new StubWin(h); wins.push(w); return w },
    cursorWorkArea: () => rig.area,
    register: keys.register,
    unregister: keys.unregister,
    ownedElsewhere: (a) => keys.elsewhere.has(a),
    ...patch,
  })
  return rig
}

const metaOf = (db: Db, k: string): string | undefined =>
  db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', k)?.v

describe('默认快捷键', () => {
  it('Ctrl+Alt+Space 被占 → 用下一个能注册的，并存进 meta', () => {
    const keys = new FakeKeys()
    keys.taken.add('Ctrl+Alt+Space')
    const r = makeRig(makeDb(), keys)
    r.svc.start()
    expect([...keys.ours.keys()]).toEqual(['Ctrl+Shift+Space'])
    expect(r.svc.settings()).toMatchObject({ accelerator: 'Ctrl+Shift+Space', status: 'ok' })
    expect(metaOf(r.db, 'capture_shortcut')).toBe('Ctrl+Shift+Space')
  })

  it('按顺序试：前三个都被占 → Ctrl+Alt+K', () => {
    const keys = new FakeKeys()
    for (const a of ['Ctrl+Alt+Space', 'Ctrl+Shift+Space', 'Ctrl+Alt+J']) keys.taken.add(a)
    const r = makeRig(makeDb(), keys)
    r.svc.start()
    expect([...keys.ours.keys()]).toEqual(['Ctrl+Alt+K'])
  })

  it('四个都被占 → 不注册、不存，设置页提示请录一个；下次启动再试', () => {
    const keys = new FakeKeys()
    for (const a of ['Ctrl+Alt+Space', 'Ctrl+Shift+Space', 'Ctrl+Alt+J', 'Ctrl+Alt+K']) keys.taken.add(a)
    const db = makeDb()
    const r = makeRig(db, keys)
    r.svc.start()
    expect(keys.ours.size).toBe(0)
    expect(r.svc.settings()).toMatchObject({ accelerator: null, status: 'all-taken' })
    expect(metaOf(db, 'capture_shortcut')).toBeUndefined()

    /* 重启时那个软件关了 → 这次挑得到 */
    keys.taken.delete('Ctrl+Alt+J')
    const again = makeRig(db, keys)
    again.svc.start()
    expect([...keys.ours.keys()]).toEqual(['Ctrl+Alt+J'])
  })

  it('已经存过的：启动只注册存的那个，不再挑默认', () => {
    const db = makeDb()
    db.run("INSERT INTO meta (k, v) VALUES ('capture_shortcut', 'Ctrl+Alt+Q')")
    const keys = new FakeKeys()
    const r = makeRig(db, keys)
    r.svc.start()
    expect([...keys.ours.keys()]).toEqual(['Ctrl+Alt+Q'])
    expect(r.svc.settings()).toMatchObject({ accelerator: 'Ctrl+Alt+Q', status: 'ok' })
  })

  it('存过的这次注册不上 → 不偷换成默认，设置页标出来让人重录', () => {
    const db = makeDb()
    db.run("INSERT INTO meta (k, v) VALUES ('capture_shortcut', 'Ctrl+Alt+Q')")
    const keys = new FakeKeys()
    keys.taken.add('Ctrl+Alt+Q')
    const r = makeRig(db, keys)
    r.svc.start()
    expect(keys.ours.size).toBe(0)
    expect(r.svc.settings()).toMatchObject({ accelerator: 'Ctrl+Alt+Q', status: 'taken' })
    expect(metaOf(db, 'capture_shortcut')).toBe('Ctrl+Alt+Q')
  })
})

describe('录制', () => {
  it('成功：注册新的、撤掉旧的、存进 meta；按新的弹出，按旧的没反应', () => {
    const r = makeRig()
    r.svc.start()
    expect(r.svc.settings()).toMatchObject({ accelerator: 'Ctrl+Alt+Space' })
    const res = r.svc.record({ accelerator: 'Ctrl+Alt+G' }) as { ok: boolean; settings: unknown }
    expect(res.ok).toBe(true)
    expect(res.settings).toMatchObject({ accelerator: 'Ctrl+Alt+G', status: 'ok' })
    expect([...r.keys.ours.keys()]).toEqual(['Ctrl+Alt+G'])
    expect(metaOf(r.db, 'capture_shortcut')).toBe('Ctrl+Alt+G')

    r.keys.press('Ctrl+Alt+Space')
    expect(r.wins.length).toBe(0)
    r.keys.press('Ctrl+Alt+G')
    expect(r.wins[0]!.visible).toBe(true)
  })

  it('失败：当场提示「X 已被别的软件占用，换一个」，旧的保持不变', () => {
    const r = makeRig()
    r.svc.start()
    r.keys.taken.add('Ctrl+Shift+N')
    const res = r.svc.record({ accelerator: 'Ctrl+Shift+N' }) as { ok: boolean; message: string; settings: unknown }
    expect(res.ok).toBe(false)
    expect(res.message).toBe('Ctrl+Shift+N 已被别的软件占用，换一个')
    expect(res.settings).toMatchObject({ accelerator: 'Ctrl+Alt+Space', status: 'ok' })
    expect([...r.keys.ours.keys()]).toEqual(['Ctrl+Alt+Space'])
    expect(metaOf(r.db, 'capture_shortcut')).toBe('Ctrl+Alt+Space')
    /* 旧的照样能用 */
    r.keys.press('Ctrl+Alt+Space')
    expect(r.wins[0]!.visible).toBe(true)
  })

  it('本软件别的功能占着的（快速添加）→ 说清楚是谁占的，旧的不变', () => {
    const r = makeRig()
    r.keys.elsewhere.add('Ctrl+Alt+N')
    r.svc.start()
    const res = r.svc.record({ accelerator: 'Ctrl+Alt+N' }) as { ok: boolean; message: string }
    expect(res.ok).toBe(false)
    expect(res.message).toBe('Ctrl+Alt+N 已被本软件的「快速添加」占用，换一个')
    expect([...r.keys.ours.keys()]).toEqual(['Ctrl+Alt+Space'])
  })

  it('录的就是当前这个 → 直接算成功，不重复注册', () => {
    const r = makeRig()
    r.svc.start()
    const res = r.svc.record({ accelerator: 'Ctrl+Alt+Space' }) as { ok: boolean }
    expect(res.ok).toBe(true)
    expect([...r.keys.ours.keys()]).toEqual(['Ctrl+Alt+Space'])
  })

  it('格式不合格（没带 Ctrl/Alt）→ 拒，旧的不变', () => {
    const r = makeRig()
    r.svc.start()
    const res = r.svc.record({ accelerator: 'Shift+K' }) as { ok: boolean; message: string }
    expect(res.ok).toBe(false)
    expect(res.message).toMatch(/Ctrl 或 Alt/)
    expect([...r.keys.ours.keys()]).toEqual(['Ctrl+Alt+Space'])
  })

  it('默认都被占时录一个成功 → 状态转 ok', () => {
    const keys = new FakeKeys()
    for (const a of ['Ctrl+Alt+Space', 'Ctrl+Shift+Space', 'Ctrl+Alt+J', 'Ctrl+Alt+K']) keys.taken.add(a)
    const r = makeRig(makeDb(), keys)
    r.svc.start()
    const res = r.svc.record({ accelerator: 'Alt+F9' }) as { ok: boolean; settings: unknown }
    expect(res.ok).toBe(true)
    expect(res.settings).toMatchObject({ accelerator: 'Alt+F9', status: 'ok' })
  })
})

describe('小窗开合', () => {
  it('按快捷键：没显示 → 弹出并拿焦点；显示着 → 收起', () => {
    const r = makeRig()
    r.svc.start()
    r.keys.press('Ctrl+Alt+Space')
    const w = r.wins[0]!
    expect(w.visible).toBe(true)
    /* 用户主动叫出来的：要拿焦点（和提醒卡片的 showInactive 相反） */
    expect(w.calls).toContain('show')
    expect(w.calls).toContain('focus')
    expect(w.calls).not.toContain('showInactive')
    expect(w.sent).toContain('capture:show')

    r.keys.press('Ctrl+Alt+Space')
    expect(w.visible).toBe(false)
    /* 自己拿着焦点时先退出置顶层、交出焦点再藏——前台还给叫出小窗之前那个软件
     * （还在置顶层时交焦点，Z 序里下一个是任务栏这类置顶窗，实机踩过） */
    expect(w.calls.slice(-3)).toEqual(['aot:false', 'blur', 'hide'])

    r.keys.press('Ctrl+Alt+Space')
    expect(w.visible).toBe(true)
    expect(r.wins.length).toBe(1)          // 窗口复用，不是每次新建
  })

  it('失去焦点（点到外面）→ 收起；本来就不在前台，不再交焦点', () => {
    const r = makeRig()
    r.svc.start()
    r.keys.press('Ctrl+Alt+Space')
    r.wins[0]!.loseFocus()
    expect(r.wins[0]!.visible).toBe(false)
    expect(r.wins[0]!.calls.slice(-1)).toEqual(['hide'])
    expect(r.wins[0]!.calls).not.toContain('blur')
  })

  it('小窗自己要收起（Esc）→ 先交出焦点再 hide', () => {
    const r = makeRig()
    r.svc.start()
    r.keys.press('Ctrl+Alt+Space')
    r.svc.hide()
    expect(r.wins[0]!.visible).toBe(false)
    expect(r.wins[0]!.calls.slice(-3)).toEqual(['aot:false', 'blur', 'hide'])
  })

  it('窗口被外部销毁 → 下次按快捷键重建', () => {
    const r = makeRig()
    r.svc.start()
    r.keys.press('Ctrl+Alt+Space')
    r.wins[0]!.kill()
    r.keys.press('Ctrl+Alt+Space')
    expect(r.wins.length).toBe(2)
    expect(r.wins[1]!.visible).toBe(true)
  })

  it('还在加载时不推 capture:show（页面起来会自己拉状态），加载完再弹照推', () => {
    const r = makeRig(makeDb(), new FakeKeys(), {
      createWin: (h) => { const w = new StubWin(h); w.loading = true; r.wins.push(w); return w },
    })
    r.svc.start()
    r.keys.press('Ctrl+Alt+Space')
    expect(r.wins[0]!.sent).toEqual([])
    r.wins[0]!.loading = false
    r.keys.press('Ctrl+Alt+Space')
    r.keys.press('Ctrl+Alt+Space')
    expect(r.wins[0]!.sent).toEqual(['capture:show'])
  })
})

describe('位置：鼠标所在屏幕，水平居中、离顶部约三分之一', () => {
  it('主屏', () => {
    const r = makeRig()
    r.svc.start()
    r.keys.press('Ctrl+Alt+Space')
    const b = r.wins[0]!.bounds!
    expect(b.width).toBe(CAPTURE_WIDTH + CAPTURE_BLEED * 2)
    expect(b.x + b.width / 2).toBe(AREA_A.x + AREA_A.width / 2)
    expect(b.y + CAPTURE_BLEED).toBe(AREA_A.y + Math.round(AREA_A.height / 3))
  })

  it('鼠标在副屏 → 摆在副屏；每次弹出都重新取', () => {
    const r = makeRig()
    r.svc.start()
    r.keys.press('Ctrl+Alt+Space')
    r.keys.press('Ctrl+Alt+Space')
    r.area = AREA_B
    r.keys.press('Ctrl+Alt+Space')
    const b = r.wins[0]!.bounds!
    expect(b.x + b.width / 2).toBe(AREA_B.x + AREA_B.width / 2)
    expect(b.y + CAPTURE_BLEED).toBe(AREA_B.y + Math.round(AREA_B.height / 3))
  })

  it('高度随内容：顶边不动；长到放不下时往上让，不出工作区', () => {
    const r = makeRig()
    r.svc.start()
    r.keys.press('Ctrl+Alt+Space')
    const top = r.wins[0]!.bounds!.y
    r.svc.setHeight(300)
    expect(r.wins[0]!.bounds).toMatchObject({ y: top, height: 300 })
    r.svc.setHeight(900)
    const b = r.wins[0]!.bounds!
    expect(b.height).toBe(900)
    expect(b.y + b.height).toBeLessThanOrEqual(AREA_A.y + AREA_A.height)
    r.svc.setHeight(5000)
    expect(r.wins[0]!.bounds!.height).toBe(AREA_A.height)
    expect(r.wins[0]!.bounds!.y).toBe(AREA_A.y)
  })
})

describe('主窗口不出现', () => {
  it('收起后再弹出：重新置顶', () => {
    const r = makeRig()
    r.svc.start()
    r.keys.press('Ctrl+Alt+Space')
    r.keys.press('Ctrl+Alt+Space')
    r.keys.press('Ctrl+Alt+Space')
    const c = r.wins[0]!.calls
    expect(c.lastIndexOf('aot:true')).toBeGreaterThan(c.lastIndexOf('aot:false'))
  })

  it('窗口选项：没有 parent、不进任务栏、置顶、无边框、先不显示；安全设置同主窗', () => {
    const o = captureWindowOptions({ preload: 'p.cjs' })
    expect(o).not.toHaveProperty('parent')
    expect(o).not.toHaveProperty('modal')
    expect(o).toMatchObject({
      frame: false, show: false, skipTaskbar: true, alwaysOnTop: true, focusable: true,
      /* 出血要真透明：不透明底色会让四周画成一圈实心方块 */
      transparent: true, backgroundColor: '#00000000',
      width: CAPTURE_WIDTH + CAPTURE_BLEED * 2,
      webPreferences: {
        preload: 'p.cjs', contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      },
    })
  })

  it('服务的依赖里根本没有主窗口：弹出、收起、录制都只动小窗自己', () => {
    const r = makeRig()
    r.svc.start()
    r.keys.press('Ctrl+Alt+Space')
    r.svc.setHeight(320)
    r.svc.hide()
    r.svc.record({ accelerator: 'Ctrl+Alt+G' })
    r.keys.press('Ctrl+Alt+G')
    /* 所有窗口动作都落在唯一那扇小窗上 */
    expect(r.wins.length).toBe(1)
    expect(new Set(r.wins[0]!.calls.map(c => c.split(':')[0])))
      .toEqual(new Set(['bounds', 'show', 'aot', 'focus', 'blur', 'hide']))
  })
})

describe('没保存的字和草稿', () => {
  it('存进 meta；收起不清；重启（新实例）拿得回来', () => {
    const db = makeDb()
    const r = makeRig(db)
    r.svc.start()
    expect(r.svc.state()).toBeNull()
    r.svc.saveState({ state: '{"text":"明天下午三点给监理回电话"}' })
    r.keys.press('Ctrl+Alt+Space')
    r.svc.hide()
    expect(r.svc.state()).toBe('{"text":"明天下午三点给监理回电话"}')

    const restarted = makeRig(db)
    restarted.svc.start()
    expect(restarted.svc.state()).toBe('{"text":"明天下午三点给监理回电话"}')
  })
})

describe('默认记到', () => {
  it('没设过是「跟着主窗口」；改了存 meta', () => {
    const db = makeDb()
    const r = makeRig(db)
    r.svc.start()
    expect(r.svc.settings()).toMatchObject({ defaultSide: 'follow' })
    expect(r.svc.configure({ defaultSide: 'daily' })).toMatchObject({ defaultSide: 'daily' })
    expect(makeRig(db).svc.settings()).toMatchObject({ defaultSide: 'daily' })
  })
})

const items = (db: Db) => {
  let n = 0
  return new ItemService({
    db, clock: { nowMs: () => 1_770_000_000_000, today: () => '2026-09-29' },
    ids: { item: () => `i-${++n}`, timeline: () => `t-${++n}`, batch: () => `b-${++n}` },
  })
}
const draftState = (batchId: string) => JSON.stringify({ v: 1, text: '给监理回电话', batchId, rows: [{ title: '给监理回电话' }] })

describe('r2 F1：保存和清暂存在一个事务里；已提交的批次不会被写回暂存', () => {
  it('保存成功那一刻暂存已清：随后立刻「退出重启」（新实例）拿不到这批草稿', () => {
    const db = makeDb()
    const r = makeRig(db)
    r.svc.start()
    r.svc.saveState({ state: draftState('b-1') })
    items(db).createDrafts([{ type: 'WORK_TASK', text: '给监理回电话', domain: 'work' }], 'b-1')
    const restarted = makeRig(db)
    restarted.svc.start()
    expect(restarted.svc.state()).toBeNull()
  })

  it('迟到的存盘（失焦时带着已提交那批）不写回暂存；新的一批照常存', () => {
    const db = makeDb()
    const r = makeRig(db)
    r.svc.start()
    items(db).createDrafts([{ type: 'WORK_TASK', text: '给监理回电话', domain: 'work' }], 'b-1')
    r.svc.saveState({ state: draftState('b-1') })
    expect(r.svc.state()).toBeNull()
    r.svc.saveState({ state: draftState('b-2') })
    expect(r.svc.state()).toBe(draftState('b-2'))
    /* 没带批次的（清空后的空白状态）照常存 */
    r.svc.saveState({ state: '{"v":1,"text":"","rows":[]}' })
    expect(r.svc.state()).toBe('{"v":1,"text":"","rows":[]}')
  })
})
