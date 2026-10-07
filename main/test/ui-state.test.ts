// @vitest-environment node
import { testTempDir as mkdtempSync } from './temp-dir.ts'
/* ui-state.json —— 本机界面偏好
 *
 * 这层只管「文件 ↔ 合法状态」。它是桌面外壳偏好，不进业务库、不进同步——
 * 测试里要盯住的是三件事：
 *   · 坏文件/坏字段绝不能拖垮启动（逐字段丢，不连坐）
 *   · 写盘是原子的（.tmp → rename），丢了最多回到默认
 *   · 窗口几何在多显示器变化时被夹回可见区域
 */
import { describe, expect, test } from 'vitest'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  UiStateStore, defaultUiState, fitBoundsToDisplays, parsePrefsPatch, sanitizeState,
  MIN_WINDOW, UI_STATE_VERSION,
} from '../src/ui-state.ts'

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'ui-state-test-'))
}

test('12 体检偏好当场落盘；重建存储实例保留当天忽略和隐藏，其他偏好不丢', () => {
  const dir = tmp()
  try {
    const first = new UiStateStore(dir)
    first.savePrefs({ theme: 'light', checkup: { day: '2026-10-02', dismissed: ['ov:one'], hidden: false } })
    first.savePrefs({ checkup: { day: '2026-10-02', dismissed: ['ov:one'], hidden: true } })
    const second = new UiStateStore(dir)
    expect(second.view().prefs).toEqual({ theme: 'light', checkup: { day: '2026-10-02', dismissed: ['ov:one'], hidden: true } })
    second.savePrefs({ checkup: { day: '2026-10-03', dismissed: [], hidden: false } })
    expect(new UiStateStore(dir).view().prefs.checkup).toEqual({ day: '2026-10-03', dismissed: [], hidden: false })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('12 非法体检偏好拒绝写入；坏文件中仅丢坏字段，其余偏好仍恢复', () => {
  for (const checkup of [null, { day: '2026-02-30', dismissed: [], hidden: false }, { day: '2026-10-02', dismissed: [1], hidden: false }, { day: '2026-10-02', dismissed: [], hidden: 'yes' }]) {
    expect(() => parsePrefsPatch({ checkup })).toThrow()
    expect(sanitizeState({ version: 1, prefs: { theme: 'dark', checkup } }).prefs).toEqual({ theme: 'dark' })
  }
})

describe('读取：坏文件不能拖垮启动', () => {
  test('文件不存在 → 默认值，无警告', () => {
    const dir = tmp()
    const s = new UiStateStore(dir)
    expect(s.state).toEqual(defaultUiState())
    expect(s.view().warning).toBeNull()
    rmSync(dir, { recursive: true, force: true })
  })

  test('JSON 损坏 → 默认值 + 一次性警告', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'ui-state.json'), '{oops', 'utf8')
    const s = new UiStateStore(dir)
    expect(s.state).toEqual(defaultUiState())
    expect(s.view().warning).toContain('损坏')
    /* 警告读一次就清——不该每次进设置都弹 */
    expect(s.view().warning).toBeNull()
    rmSync(dir, { recursive: true, force: true })
  })

  test('版本不兼容 → 默认值 + 警告', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'ui-state.json'),
      JSON.stringify({ version: 99, window: { width: 1 } }), 'utf8')
    const s = new UiStateStore(dir)
    expect(s.state.window.width).toBe(defaultUiState().window.width)
    expect(s.view().warning).not.toBeNull()
    rmSync(dir, { recursive: true, force: true })
  })

  test('字段级损坏逐字段丢，不连坐', () => {
    const st = sanitizeState({
      version: UI_STATE_VERSION,
      window: { x: 'left', y: 40, width: 1500, height: -3, maximized: 'yes' },
      prefs: { theme: 'dark', page: 'bogus', view: 'WORK_TASK', extra: 1 },
    })
    expect(st.window.x).toBeUndefined()       // 'left' 丢了
    expect(st.window.y).toBe(40)              // 合法的留下
    expect(st.window.width).toBe(1500)
    expect(st.window.height).toBe(defaultUiState().window.height)
    expect(st.window.maximized).toBe(false)   // 'yes' 丢了
    expect(st.prefs.theme).toBe('dark')
    expect(st.prefs.page).toBeUndefined()     // 'bogus' 丢了
    expect(st.prefs.view).toBe('WORK_TASK')
  })
})

describe('写入：原子、防抖、可回读', () => {
  test('savePrefs + flush 落盘，重开能读回来', () => {
    const dir = tmp()
    const s = new UiStateStore(dir)
    s.savePrefs({ theme: 'dark', page: 'stats', view: 'SITE_ISSUE' })
    s.saveWindow({ x: 100, y: 60, width: 1280, height: 800, maximized: true })
    s.flush()

    const raw = JSON.parse(readFileSync(join(dir, 'ui-state.json'), 'utf8'))
    expect(raw.version).toBe(UI_STATE_VERSION)
    expect(raw.prefs).toEqual({ theme: 'dark', page: 'stats', view: 'SITE_ISSUE' })
    expect(raw.window).toEqual({ x: 100, y: 60, width: 1280, height: 800, maximized: true })

    const s2 = new UiStateStore(dir)
    expect(s2.state.prefs.theme).toBe('dark')
    expect(s2.state.window.maximized).toBe(true)
    rmSync(dir, { recursive: true, force: true })
  })

  test('偏好同步落盘：savePrefs 返回时文件已在', () => {
    const dir = tmp()
    const file = join(dir, 'ui-state.json')
    const s = new UiStateStore(dir)
    s.savePrefs({ theme: 'dark' })
    /* 不防抖——「改了主题立刻退出」不许丢（R8） */
    expect(JSON.parse(readFileSync(file, 'utf8')).prefs.theme).toBe('dark')
    rmSync(dir, { recursive: true, force: true })
  })

  test('窗口几何仍防抖：saveWindow 中途不落地，flush 一定落地', () => {
    const dir = tmp()
    const file = join(dir, 'ui-state.json')
    const s = new UiStateStore(dir)
    s.saveWindow({ x: 100, y: 60, width: 1280, height: 800 })
    expect(() => readFileSync(file, 'utf8')).toThrow()
    s.flush()
    expect(JSON.parse(readFileSync(file, 'utf8')).window.x).toBe(100)
    rmSync(dir, { recursive: true, force: true })
  })

  test('savePrefs 写不进磁盘 → 抛错，不许假成功（R8）', () => {
    const dir = tmp()
    /* 拿一个普通文件当目录用：mkdirSync 会撞上 ENOTDIR → 写路径必败 */
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'x', 'utf8')
    const s = new UiStateStore(blocker)
    try {
      s.savePrefs({ theme: 'dark' })
      expect.unreachable('写不进磁盘的偏好必须报错')
    } catch (e) {
      expect((e as { code?: string }).code).toBe('INTERNAL')
      expect((e as Error).message).toContain('没能保存')
    }
    rmSync(dir, { recursive: true, force: true })
  })

  test('窗口几何写失败不炸进程；界面没连上时攒进本进程的 warning（不跨进程）', () => {
    const dir = tmp()
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'x', 'utf8')
    const s = new UiStateStore(blocker)
    s.saveWindow({ x: 10, y: 10, width: 1200, height: 700 })
    s.flush()   // 不许抛——退出路径上的写失败不该变成红叉框
    expect(s.view().warning).toContain('没能保存')
    expect(s.view().warning).toBeNull()   // 只报一次
    rmSync(dir, { recursive: true, force: true })
  })

  test('renderer 补丁白名单：错值报错，陌生键剔除', () => {
    const s = new UiStateStore(tmp())
    expect(() => s.savePrefs({ theme: 'purple' })).toThrowError(/theme/)
    expect(() => s.savePrefs('dark')).toThrowError(/对象/)
    const prefs = s.savePrefs({ theme: 'light', hack: true })
    expect(prefs).toEqual({ theme: 'light' })
    expect('hack' in prefs).toBe(false)
  })
})

describe('窗口几何：跨显示器安全恢复', () => {
  const FHD = { x: 0, y: 0, width: 1920, height: 1040 }   // 工作区，去任务栏
  const LEFT = { x: -1600, y: 0, width: 1600, height: 900 } // 左边副屏

  test('尺寸夹到 [最小, 最大工作区]', () => {
    const fit = fitBoundsToDisplays(
      { x: 0, y: 0, width: 4000, height: 100, maximized: false }, [FHD])
    expect(fit.width).toBe(1920)
    expect(fit.height).toBe(MIN_WINDOW.height)
  })

  test('拔了副屏：完全离屏 → 丢位置，交给系统居中', () => {
    const fit = fitBoundsToDisplays(
      { x: -1500, y: 100, width: 1200, height: 800, maximized: false }, [FHD])
    expect(fit.x).toBeUndefined()
    expect(fit.y).toBeUndefined()
  })

  test('部分离屏 → 整体钳回工作区，标题栏与 ✕ 必在屏内（R7）', () => {
    /* 右缘冒出 300px、上缘冒出 80px：旧逻辑「交叠够就放行」会原样还原，
     * 关闭按钮实际悬在屏幕外。新逻辑整体收回来。 */
    const fit = fitBoundsToDisplays(
      { x: 1500, y: -80, width: 1200, height: 700, maximized: false }, [FHD])
    expect(fit.width).toBe(1200)
    expect(fit.height).toBe(700)
    expect(fit.x).toBe(1920 - 1200)     // 右缘贴住工作区右缘
    expect(fit.y).toBe(0)               // 标题栏完整在屏内
  })

  test('小工作区优先完整可操作：窗口缩小而不是冒出去（R7）', () => {
    const tiny = { x: 0, y: 0, width: 800, height: 500 }
    const fit = fitBoundsToDisplays(
      { x: 0, y: 0, width: 1200, height: 800, maximized: false }, [tiny])
    expect(fit.width).toBe(800)
    expect(fit.height).toBe(500)
    /* 尺寸被夹小之后位置还是 [0,0]：区间 [0, 800-800] 只有一个值 */
    expect(fit.x).toBe(0)
    expect(fit.y).toBe(0)
  })

  test('副屏还在：负坐标合法，位置保留', () => {
    const fit = fitBoundsToDisplays(
      { x: -1400, y: 60, width: 1200, height: 800, maximized: false }, [FHD, LEFT])
    expect(fit.x).toBe(-1400)
    expect(fit.y).toBe(60)
  })

  test('没有坐标信息 → 只回尺寸', () => {
    const fit = fitBoundsToDisplays({ width: 1440, height: 900, maximized: false }, [FHD])
    expect(fit).toEqual({ width: 1440, height: 900, maximized: false })
  })

  test('maximized 原样透传', () => {
    const fit = fitBoundsToDisplays({ width: 1440, height: 900, maximized: true }, [FHD])
    expect(fit.maximized).toBe(true)
  })
})

describe('parsePrefsPatch', () => {
  test('合法补丁原样通过', () => {
    expect(parsePrefsPatch({ page: 'calendar' })).toEqual({ page: 'calendar' })
    expect(parsePrefsPatch({})).toEqual({})
  })
  test('枚举之外的值报 BAD_PARAMS', () => {
    for (const bad of [{ view: 'nope' }, { page: 3 }, { theme: null }]) {
      try { parsePrefsPatch(bad); expect.unreachable() }
      catch (e) { expect((e as { code?: string }).code).toBe('BAD_PARAMS') }
    }
  })
})

/* P1 批次 3 · v3 外观底座：主题三态、新页面、索引栏收起 */
const badCode = (patch: unknown): string | undefined => {
  try { parsePrefsPatch(patch); return undefined }
  catch (e) { return (e as { code?: string }).code }
}
const readTheme = (theme: unknown) =>
  sanitizeState({ version: UI_STATE_VERSION, prefs: { theme } }).prefs.theme

describe('v3 偏好字段', () => {
  test('theme 接受 light / dark / system，拒绝其他值', () => {
    expect(parsePrefsPatch({ theme: 'system' })).toEqual({ theme: 'system' })
    expect(parsePrefsPatch({ theme: 'light' })).toEqual({ theme: 'light' })
    expect(parsePrefsPatch({ theme: 'dark' })).toEqual({ theme: 'dark' })
    for (const bad of ['auto', 'paper', 'ink', 'System', '', 1, true]) {
      expect(badCode({ theme: bad }), `theme=${String(bad)}`).toBe('BAD_PARAMS')
    }
  })

  test('读文件：system 保留，旧的 light / dark 照旧有效，坏值丢弃', () => {
    expect(readTheme('system')).toBe('system')
    expect(readTheme('light')).toBe('light')
    expect(readTheme('dark')).toBe('dark')
    expect(readTheme('auto')).toBeUndefined()
  })

  test('page 接受独立页面：我的一天 / 全部事项 / 日历 / 统计 / 找回 / 设置', () => {
    for (const page of ['myday', 'calendar', 'all', 'stats', 'find', 'settings']) {
      expect(parsePrefsPatch({ page })).toEqual({ page })
      expect(sanitizeState({ version: UI_STATE_VERSION, prefs: { page } }).prefs.page).toBe(page)
    }
  })

  test('旧的 page=list 读得出来（交给界面落到新页面），但新界面不许再写它', () => {
    const st = sanitizeState({ version: UI_STATE_VERSION, prefs: { page: 'list', view: 'myday' } })
    expect(st.prefs.page).toBe('list')
    expect(st.prefs.view).toBe('myday')
    expect(badCode({ page: 'list' })).toBe('BAD_PARAMS')
  })

  test('indexCollapsed 只认布尔', () => {
    expect(parsePrefsPatch({ indexCollapsed: true })).toEqual({ indexCollapsed: true })
    expect(parsePrefsPatch({ indexCollapsed: false })).toEqual({ indexCollapsed: false })
    for (const bad of ['true', 1, null]) {
      expect(badCode({ indexCollapsed: bad }), `indexCollapsed=${String(bad)}`).toBe('BAD_PARAMS')
    }
    expect(sanitizeState({ version: UI_STATE_VERSION, prefs: { indexCollapsed: true } }).prefs.indexCollapsed).toBe(true)
    expect(sanitizeState({ version: UI_STATE_VERSION, prefs: { indexCollapsed: 'yes' } }).prefs.indexCollapsed).toBeUndefined()
  })

  test('收起状态和主题存在同一处，重开能读回来', () => {
    const dir = tmp()
    const s = new UiStateStore(dir)
    s.savePrefs({ theme: 'system', page: 'all', view: 'SITE_ISSUE', indexCollapsed: true })
    const s2 = new UiStateStore(dir)
    expect(s2.view().prefs).toEqual({ theme: 'system', page: 'all', view: 'SITE_ISSUE', indexCollapsed: true })
    rmSync(dir, { recursive: true, force: true })
  })
})

/* P1 批次 4：归属偏好 + 「今天」视图撤除 */
describe('归属与旧 today 偏好', () => {
  test('domain 只认 work / daily / all，存了重开能读回来', () => {
    for (const d of ['work', 'daily', 'all']) {
      expect(parsePrefsPatch({ domain: d })).toEqual({ domain: d })
      expect(sanitizeState({ version: UI_STATE_VERSION, prefs: { domain: d } }).prefs.domain).toBe(d)
    }
    for (const bad of ['mine', '', 1, true, null]) {
      expect(badCode({ domain: bad }), `domain=${String(bad)}`).toBe('BAD_PARAMS')
      expect(sanitizeState({ version: UI_STATE_VERSION, prefs: { domain: bad } }).prefs.domain).toBeUndefined()
    }
    const dir = tmp()
    const s = new UiStateStore(dir)
    s.savePrefs({ domain: 'daily' })
    expect(new UiStateStore(dir).view().prefs.domain).toBe('daily')
    rmSync(dir, { recursive: true, force: true })
  })

  test('旧的 view=today 读得出来（界面落到「我的一天」），但新界面不许再写', () => {
    expect(sanitizeState({ version: UI_STATE_VERSION, prefs: { view: 'today' } }).prefs.view).toBe('today')
    expect(badCode({ view: 'today' })).toBe('BAD_PARAMS')
  })
})
