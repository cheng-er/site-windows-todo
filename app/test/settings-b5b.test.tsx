/* 1.4.4 B5b：设置页重排 + 开机自启 / 关闭方式 / 不透明度的界面
 *
 *   · 10 个分类的顺序；对照表里每个旧设置项都能在新分类里找到（逐项断言）
 *   · 常规 › 启动：四种状态的显示、以回读为准、set 失败回滚、每次打开现查
 *   · 常规 › 关闭：切换后写入偏好（app.setUiState），失败回滚
 *   · 桌面组件 › 外观：不透明度夹取 40–100、拖动节流生效、方向键调节、恢复不透明勾选
 *   · 键盘：分类导航方向键
 * 全部用替身 client，不碰注册表、不起 Electron。 */
import { useState, type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { AppClient, StaleReason } from '@core/client.ts'
import type { AutostartView } from '@core/types.ts'
import { SettingsDialog, type SettingsSection } from '../src/components/SettingsDialog'
import { SettingsView } from '../src/components/SettingsView'
import {
  AUTOSTART_DEV_NOTE, AUTOSTART_DISABLED_NOTE, AUTOSTART_MISMATCH, AUTOSTART_PORTABLE_NOTE, AUTOSTART_SAVE_FAIL,
  AUTOSTART_STALE_FIX, CLOSE_SAVE_FAIL, GeneralSection,
} from '../src/components/SettingsSystem'
import { clampOpacityPct } from '../src/lib/widget-opacity'
import { captureShotNotice } from '../src/capture/shot'

/* ── 替身 client ───────────────────────────────────────────── */

interface Call { kind: 'request' | 'mutate'; method: string; params?: unknown }
let calls: Call[] = []
let autostart: AutostartView
/** 下一次 app.autostart.set 的处理：返回值或抛错；不设则按请求值回读。 */
let nextSet: ((on: boolean) => Promise<AutostartView>) | null = null
let autostartReadFails = false
let prefs: { closeAction?: 'tray' | 'quit' } = {}
let failSetUiState = false
let wview: Record<string, unknown>
let failWidgetConfigure = false
/* 返工 r1 用：读关闭方式失败、widget.settings / app.autostart.get 回包按住不放、订阅广播 */
let uiStateReadFails = false
let holdWidgetReads = false
let heldWidgetReads: (() => void)[] = []
let holdAutostartReads = false
let heldAutostartReads: (() => void)[] = []
let subs = new Set<(reason: StaleReason) => void>()
/* 返工 r2 用：widget.configure 已在后端生效、但回包按住不放（内容是生效当时的快照） */
let holdWidgetConfigure = false
let heldConfigures: (() => void)[] = []
const broadcast = (): void => { for (const cb of [...subs]) cb('change') }

const okView = (on: boolean): AutostartView => ({ supported: true, on, state: on ? 'on' : 'off', portable: false })

const client: AppClient = {
  request: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ kind: 'request', method, params })
    if (method === 'app.autostart.get') {
      if (autostartReadFails) throw new Error('读不到')
      const snap = { ...autostart }
      if (holdAutostartReads) return new Promise<T>(resolve => { heldAutostartReads.push(() => resolve(snap as T)) })
      return snap as T
    }
    if (method === 'app.getUiState') {
      if (uiStateReadFails) throw new Error('读不到偏好')
      return { prefs: { ...prefs }, warning: null } as T
    }
    if (method === 'app.setUiState') {
      if (failSetUiState) throw new Error('落盘失败')
      prefs = { ...prefs, ...(params as object) }
      return { ...prefs } as T
    }
    if (method === 'widget.settings') {
      /* 回包内容按发出时刻的快照——模拟「旧读取」 */
      const snap = { ...wview }
      if (holdWidgetReads) return new Promise<T>(resolve => { heldWidgetReads.push(() => resolve(snap as T)) })
      return snap as T
    }
    if (method === 'capture.settings') return { accelerator: 'Ctrl+Alt+Space', status: 'ok', defaultSide: 'follow' } as T
    if (method === 'ai.settings') {
      return { enabled: false, encryptionAvailable: true, providers: [], routes: { fast: null, deep: null, vision: null },
        content: { title: true, steps: true, note: true, timeline: true } } as T
    }
    if (method === 'backup.latestChecked') return null as T
    throw new Error(`未处理的 request：${method}`)
  },
  mutate: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ kind: 'mutate', method, params })
    if (method === 'app.autostart.set') {
      const on = (params as { on: boolean }).on
      const handler = nextSet
      nextSet = null
      if (handler) { autostart = await handler(on); return { ...autostart } as T }
      autostart = { ...autostart, on, state: on ? 'on' : 'off' }
      return { ...autostart } as T
    }
    if (method === 'widget.configure') {
      if (failWidgetConfigure) throw new Error('写库失败')
      const patch = { ...(params as Record<string, unknown>) }
      /* 与 B5a 后端一致：opacity 夹到 0.4–1 */
      if (typeof patch.opacity === 'number') patch.opacity = Math.min(1, Math.max(0.4, patch.opacity))
      wview = { ...wview, ...patch }
      const snap = { ...wview }
      if (holdWidgetConfigure) return new Promise<T>(resolve => { heldConfigures.push(() => resolve(snap as T)) })
      return snap as T
    }
    throw new Error(`未处理的 mutate：${method}`)
  },
  subscribe: cb => { subs.add(cb); return () => { subs.delete(cb) } },
  invalidate: () => {},
}

const callsOf = (method: string) => calls.filter(c => c.method === method)
const flush = async (): Promise<void> => { await act(async () => {}) }

beforeEach(() => {
  calls = []
  autostart = okView(false)
  nextSet = null
  autostartReadFails = false
  prefs = {}
  failSetUiState = false
  failWidgetConfigure = false
  uiStateReadFails = false
  holdWidgetReads = false
  heldWidgetReads = []
  holdAutostartReads = false
  heldAutostartReads = []
  subs = new Set()
  holdWidgetConfigure = false
  heldConfigures = []
  wview = { accelerator: 'Ctrl+Alt+D', status: 'ok', view: 'quad', domain: 'work', pinned: false, open: true, opacity: 0.85, hoverOpaque: true }
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllEnvs() })

const baseProps = (): ComponentProps<typeof SettingsView> => ({
  sync: null, syncStatus: null,
  onSyncConfigure: vi.fn(), onSyncNow: vi.fn(), onExport: vi.fn(),
  templates: [], onTemplateApply: vi.fn(), onTemplateDelete: vi.fn(),
  remote: null, onRemoteConfigure: vi.fn(),
})

/* 尽量让每个条件行都出现：同步开着且有暂缓/暂停/没采用/冲突/卡住，远程开着，备份轮换暂停、有旧备份，有模板。 */
const fullProps = (): ComponentProps<typeof SettingsView> => ({
  ...baseProps(),
  sync: { enabled: true, baseUrl: 'https://cloud.test', dir: '/sync', user: 'demo', hasPassword: true, intervalMinutes: 2,
    encryptionAvailable: true, passwordUndecryptable: false, dryRunOnly: false, dryRunLocked: false, forceLegacy11: false },
  syncStatus: {
    syncConfigured: true, running: false, lastSummary: '', lastOutcome: 'ok', lastAtMs: Date.now() - 60_000, gatedCount: 2,
    stuck: { sinceMs: 7_200_000, puts: 3, backlog: 1, backlogTrusted: true },
    protocol: { protocolState: 'ACTIVE', pausedCount: 1, paused: [{ deliveryId: 'd1', reason: 'X', events: 2 }],
      rejections: [{ identity: 'r1', item_id: 'i1', title: '没采用的一条', field: 'domain', reason: 'R', evidence: '' }],
      conflicts: [{ identity: 'c1', item_id: 'i2', title: '冲突的一条', field: 'text', evidence: '' }] },
  },
  remote: { running: true, port: 8443, urls: ['https://192.168.1.2:8443'], fingerprint: 'AA:BB', sessions: [],
    lastAccessMs: 0, failedLogins: 0, lastError: '' },
  backup: { dataPath: 'D:\\数据\\data.db', itemCount: 3, dbSizeBytes: 4096, running: false,
    automatic: { lastSuccessAtMs: Date.now() - 3_600_000, relativePath: 'a.db', exists: true },
    manual: { lastSuccessAtMs: null, relativePath: null, exists: false },
    lastAttempt: { atMs: Date.now() - 3_600_000, kind: 'automatic', ok: false }, lastError: '写入失败',
    warnings: ['x'], historyWarning: { kind: 'checks', message: '检查记录不可信' },
    rotationPaused: true, rotationPausedReason: '检查记录不可信', legacyFiles: ['old.db'] },
  templates: [{ id: 't1', name: '周例会', rows: [{ type: 'WORK_TASK', text: '准备材料' }] }],
  reminder: { renotifyEveryMin: 5, renotifyMax: 3, snooze: [{ kind: 'minutes', minutes: 10 }], snoozeLabels: ['10 分钟'],
    morningOn: true, morningAt: '09:00', osNotify: true },
  onReminderConfigure: vi.fn(),
  captureClient: client, aiClient: client, systemClient: client, dataClient: client, backupSectionOpen: true,
})

/* ── 对照表：旧位置 → 新位置（交付说明里同一张表） ───────────── */

/** [新分类 id, 该分类里应找到的行标签或折叠段标题（开头匹配）] */
const MAP: [string, string[]][] = [
  // 旧「常规」的两句说明 → 常规 › 启动 / 关闭（真控件）
  ['set-general', ['开机自动启动', '点窗口的关闭按钮时']],
  // 旧「随手记」原样
  ['set-capture', ['唤起快捷键', '默认记到']],
  // 旧「桌面组件」：开合快捷键改名「开合桌面组件」挪到 › 快捷键；新增 › 外观两项
  ['set-widget', ['显示桌面组件', '总在最前', '不透明度', '开合桌面组件']],
  // 旧「提醒与系统」→ 提醒
  ['set-remind', ['没理会时再响', '「稍后」选项', '早上汇总', '系统通知']],
  // 旧「与手机同步」→ 同步（含条件行）
  ['set-sync', ['与手机同步', '多久同步一次', '云盘账号设置', '云盘地址', '云盘上的文件夹', '账号', '密码',
    '暂不向手机发送改动', '暂缓发送的改动', '暂停的改动', '未处理的提示', '这条没采用', '两端同时改过', '现在同步一次', '有改动未送达']],
  // 旧「备份与导出」→ 备份与数据
  ['set-backup', ['立即备份', '备份放在哪', '导出', '完整数据包', '最近一份检查通过的备份', '备份轮换已暂停', '升级前的旧备份', '怎样从备份恢复']],
  // 旧「模板」原样
  ['set-templates', ['已存的模板', '周例会']],
  // 旧「用手机浏览器打开」→ 远程访问
  ['set-remote', ['允许其他设备访问', '访问设置与状态', '访问口令', '端口', '用这个地址打开', '现在谁连着', '最近一次访问', '证书指纹']],
  // 旧「运行状态」：版本块和「出问题时看这里」原样（「了解更多」挪去高级）
  ['set-status', ['出问题时看这里', '上次同步', '数据存在哪', '本地数据', '上次自动备份', '上次手动备份', '最近备份错误',
    '上次备份尝试', '备份提醒', '备份历史', '检查数据']],
  // 旧「AI」整节 + 旧「运行状态 › 了解更多」→ 高级
  ['set-advanced', ['用 AI', '了解更多', '手机端连接', '兼容旧版手机端']],
]

/** 所有标签 / 折叠标题里，文字以 label 开头的元素各自落在哪个分类。 */
const placesOf = (label: string): string[] =>
  [...document.querySelectorAll<HTMLElement>('.set-label, .set-fold-summary')]
    .filter(el => el.textContent!.trim() === label || (el.matches('.set-fold-summary') && el.textContent!.trim().startsWith(label)))
    .map(el => el.closest('section.set-group')!.id)

describe('分类与对照表', () => {
  function Host({ settings }: { settings: ComponentProps<typeof SettingsView> }) {
    const [section, setSection] = useState<SettingsSection>('general')
    return <SettingsDialog {...settings} section={section} onSectionChange={setSection} onClose={vi.fn()} />
  }
  const nav = () => screen.getByRole('navigation', { name: '设置分组' })

  test('10 个分类，顺序照稿，导航只有文字', () => {
    render(<Host settings={baseProps()} />)
    const buttons = within(nav()).getAllByRole('button')
    expect(buttons.map(b => b.textContent)).toEqual(['常规', '随手记', '桌面组件', '提醒', '同步', '备份与数据', '模板', '远程访问', '运行状态', '高级'])
    expect(nav().querySelectorAll('svg')).toHaveLength(0)
    /* 每个分类恰好对应一个分组，点哪个只显示哪个 */
    const ids = ['general', 'capture', 'widget', 'remind', 'sync', 'backup', 'templates', 'remote', 'status', 'advanced']
    expect([...document.querySelectorAll('.set-group')].map(g => g.id).sort()).toEqual(ids.map(id => `set-${id}`).sort())
    buttons.forEach((button, i) => {
      fireEvent.click(button)
      expect(screen.getByRole('dialog')).toHaveAttribute('data-section', ids[i])
      expect(screen.getByRole('dialog')).toHaveAccessibleName(button.textContent!)
    })
  })

  test('对照表逐项：每个旧设置项都在新分类里，且只出现在那里', async () => {
    render(<Host settings={fullProps()} />)
    await flush()
    for (const [section, labels] of MAP) {
      for (const label of labels) {
        const places = placesOf(label)
        expect(places.length, `「${label}」应能找到`).toBeGreaterThan(0)
        expect(new Set(places), `「${label}」应在 #${section}`).toEqual(new Set([section]))
      }
    }
    /* 运行状态最上方的版本块仍在运行状态 */
    expect(document.querySelector('#set-status > .about-id')).toHaveTextContent('版本')
    /* AI 整节在「高级」里（随手记截图的 no-vision 提示指向这里） */
    expect(document.getElementById('set-ai')!.closest('section')!.id).toBe('set-advanced')
    expect(within(document.getElementById('set-ai')!).getByRole('heading', { name: 'AI' })).toBeInTheDocument()
    expect(captureShotNotice({ ok: false, reason: 'no-vision', message: 'x' })).toContain('设置 › 高级 › AI')
  })

  test('开发期的危险操作也收在「高级」里；正式模式不出现', () => {
    vi.stubEnv('DEV', true); vi.stubEnv('VITE_SHOW_DANGER_SETTINGS', '1')
    render(<Host settings={baseProps()} />)
    for (const label of ['从旧库重新导入', '从备份恢复']) expect(placesOf(label)).toEqual(['set-advanced'])
    cleanup()
    vi.stubEnv('DEV', false)
    render(<Host settings={baseProps()} />)
    expect(document.getElementById('set-danger')).toBeNull()
  })

  test('键盘：分类导航上下方向键循环，10 项走一圈回到常规', () => {
    render(<Host settings={baseProps()} />)
    const buttons = within(nav()).getAllByRole('button')
    buttons[0].focus()
    for (let i = 1; i < buttons.length; i++) {
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
      expect(buttons[i]).toHaveFocus()
    }
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(buttons[0]).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(buttons[9]).toHaveFocus()
    expect(buttons[9]).toHaveTextContent('高级')
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    fireEvent.click(document.activeElement!)
    expect(screen.getByRole('dialog')).toHaveAttribute('data-section', 'advanced')
  })
})

/* ── 常规 › 启动 ───────────────────────────────────────────── */

const autostartSwitch = () => screen.getByRole('switch', { name: '开机自动启动' })
const autostartRow = () => autostartSwitch().closest('.set-row') as HTMLElement
const mountGeneral = async () => {
  const view = render(<GeneralSection client={client} />)
  await flush()
  return view
}

describe('常规 › 启动：开机自动启动', () => {
  test('off / on：正常开关，文案照稿（便携版提醒只给便携版，见返工 r1 待定 1）', async () => {
    await mountGeneral()
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'false')
    expect(autostartSwitch()).toBeEnabled()
    expect(within(autostartRow()).getByText('登录 Windows 后在托盘里静默启动，不弹窗口。')).toBeInTheDocument()
    expect(AUTOSTART_PORTABLE_NOTE).toBe('便携版：把程序文件夹移走或改名后，自启会指向旧位置而失效，需要回到这里重新打开一次。')
    cleanup()
    autostart = okView(true)
    await mountGeneral()
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'true')
    expect(autostartSwitch()).toBeEnabled()
    expect(screen.queryByText(AUTOSTART_DISABLED_NOTE)).toBeNull()
    expect(screen.queryByRole('button', { name: AUTOSTART_STALE_FIX })).toBeNull()
  })

  test('开发版 supported:false：开关禁用并说明，点了不写', async () => {
    autostart = { supported: false, on: false, state: 'off', portable: false }
    await mountGeneral()
    expect(autostartSwitch()).toBeDisabled()
    expect(within(autostartRow()).getByText(AUTOSTART_DEV_NOTE)).toBeInTheDocument()
    fireEvent.click(autostartSwitch())
    await flush()
    expect(callsOf('app.autostart.set')).toHaveLength(0)
  })

  test('stale：提示「自启指向旧位置，点这里修复」，点了等于 set(true)，以回读为准', async () => {
    autostart = { supported: true, on: false, state: 'stale', portable: true }
    await mountGeneral()
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'false')
    const fix = within(autostartRow()).getByRole('button', { name: AUTOSTART_STALE_FIX })
    fireEvent.click(fix)
    await flush()
    expect(callsOf('app.autostart.set').map(c => c.params)).toEqual([{ on: true }])
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByRole('button', { name: AUTOSTART_STALE_FIX })).toBeNull()
  })

  test('disabledBySystem：提示「已在 Windows 设置里被关闭…」，打开会重新启用', async () => {
    autostart = { supported: true, on: false, state: 'disabledBySystem', portable: false }
    await mountGeneral()
    expect(within(autostartRow()).getByText(AUTOSTART_DISABLED_NOTE)).toBeInTheDocument()
    expect(AUTOSTART_DISABLED_NOTE).toBe('已在 Windows 设置里被关闭，在这里打开会重新启用')
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(autostartSwitch())
    await flush()
    expect(callsOf('app.autostart.set').map(c => c.params)).toEqual([{ on: true }])
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByText(AUTOSTART_DISABLED_NOTE)).toBeNull()
  })

  test('写的过程中显示请求值并禁用；回读与请求不一致时以回读为准并说明', async () => {
    let finish!: (v: AutostartView) => void
    nextSet = () => new Promise(resolve => { finish = resolve })
    await mountGeneral()
    fireEvent.click(autostartSwitch())
    await flush()
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'true')
    expect(autostartSwitch()).toBeDisabled()
    /* 写中再点不会再发 */
    fireEvent.click(autostartSwitch())
    expect(callsOf('app.autostart.set')).toHaveLength(1)
    await act(async () => { finish({ supported: true, on: false, state: 'disabledBySystem', portable: false }) })
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'false')
    expect(autostartSwitch()).toBeEnabled()
    expect(within(autostartRow()).getByRole('status')).toHaveTextContent(AUTOSTART_MISMATCH)
    expect(within(autostartRow()).getByText(AUTOSTART_DISABLED_NOTE)).toBeInTheDocument()
  })

  test('set 失败：开关回到原状并给出提示', async () => {
    autostart = okView(true)
    nextSet = async () => { throw new Error('写失败') }
    await mountGeneral()
    fireEvent.click(autostartSwitch())
    await flush()
    expect(callsOf('app.autostart.set').map(c => c.params)).toEqual([{ on: false }])
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'true')
    expect(autostartSwitch()).toBeEnabled()
    expect(within(autostartRow()).getByRole('alert')).toHaveTextContent(AUTOSTART_SAVE_FAIL)
  })

  test('读取失败：开关禁用并说明，不冒充「未开启」可写', async () => {
    autostartReadFails = true
    await mountGeneral()
    expect(autostartSwitch()).toBeDisabled()
    expect(within(autostartRow()).getByRole('alert')).toHaveTextContent('没能读取开机自启状态')
  })

  test('每次打开设置都现查：托盘那边改过，再打开看到的就是新状态', async () => {
    const first = await mountGeneral()
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'false')
    first.unmount()
    autostart = okView(true)            // 托盘勾选项写入后，主进程状态已变
    await mountGeneral()
    expect(callsOf('app.autostart.get')).toHaveLength(2)
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'true')
  })

  test('没有本机通道（远程页）：不放开关，只说只能在这台电脑上调', () => {
    render(<GeneralSection client={null} />)
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('group')).toBeNull()
    expect(screen.getAllByText('只在这台电脑上可调')).toHaveLength(3)
  })
})

/* ── 常规 › 关闭 ───────────────────────────────────────────── */

describe('常规 › 关闭：点窗口的关闭按钮时', () => {
  const group = () => screen.getByRole('group', { name: '点窗口的关闭按钮时' })
  const opt = (name: string) => within(group()).getByRole('button', { name })

  test('未存过按「收进托盘」；切到「退出闪记」写入偏好，再切回', async () => {
    await mountGeneral()
    expect(opt('收进托盘')).toHaveAttribute('aria-pressed', 'true')
    expect(opt('退出闪记')).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(opt('退出闪记'))
    await flush()
    expect(callsOf('app.setUiState').map(c => c.params)).toEqual([{ closeAction: 'quit' }])
    expect(prefs.closeAction).toBe('quit')
    expect(opt('退出闪记')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(opt('收进托盘'))
    await flush()
    expect(callsOf('app.setUiState').map(c => c.params)).toEqual([{ closeAction: 'quit' }, { closeAction: 'tray' }])
    expect(prefs.closeAction).toBe('tray')
    /* 点当前已选的不重复写 */
    fireEvent.click(opt('收进托盘'))
    await flush()
    expect(callsOf('app.setUiState')).toHaveLength(2)
  })

  test('已存 quit 时打开就显示「退出闪记」', async () => {
    prefs = { closeAction: 'quit' }
    await mountGeneral()
    expect(opt('退出闪记')).toHaveAttribute('aria-pressed', 'true')
  })

  test('写入失败：回到原来的选择并提示', async () => {
    failSetUiState = true
    await mountGeneral()
    fireEvent.click(opt('退出闪记'))
    await flush()
    expect(opt('收进托盘')).toHaveAttribute('aria-pressed', 'true')
    expect(opt('退出闪记')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('alert')).toHaveTextContent(CLOSE_SAVE_FAIL)
  })
})

/* ── 桌面组件 › 外观 ───────────────────────────────────────── */

const widget = () => document.getElementById('set-widget')!
const slider = () => within(widget()).getByRole('slider', { name: '不透明度' }) as HTMLInputElement
const opacityCalls = () => callsOf('widget.configure').map(c => (c.params as { opacity?: number }).opacity).filter(v => v !== undefined)
const mountWidget = async () => {
  render(<SettingsView {...baseProps()} captureClient={client} />)
  await flush()
}

describe('桌面组件 › 外观', () => {
  test('结构照稿：显示/置顶 → 外观（不透明度、恢复不透明）→ 快捷键', async () => {
    await mountWidget()
    expect([...widget().querySelectorAll('.set-sub')].map(e => e.textContent)).toEqual(['外观', '快捷键'])
    expect([...widget().querySelectorAll('.set-label')].map(e => e.textContent)).toEqual(['显示桌面组件', '总在最前', '不透明度', '开合桌面组件'])
    expect(within(widget()).getByText('只影响桌面组件窗口。')).toBeInTheDocument()
    expect(slider()).toHaveAttribute('min', '40')
    expect(slider()).toHaveAttribute('max', '100')
    expect(slider()).toHaveAttribute('step', '5')
    expect(slider().value).toBe('85')
    expect(slider()).toHaveAttribute('aria-valuetext', '85%')
    expect(widget().querySelector('.set-range-val')).toHaveTextContent('85%')
    expect(within(widget()).getByRole('checkbox', { name: '鼠标移上去时恢复不透明' })).toBeChecked()
  })

  test('夹取：百分比夹到 40–100、对齐 5；后端给出界值也按夹取显示', async () => {
    expect([37, 40, 62, 63, 99, 103, -5, Number.NaN].map(clampOpacityPct)).toEqual([40, 40, 60, 65, 100, 100, 40, 100])
    wview = { ...wview, opacity: 0.2 }
    await mountWidget()
    expect(slider().value).toBe('40')
    cleanup()
    wview = { ...wview, opacity: undefined }
    await mountWidget()
    expect(slider().value).toBe('100')   // 后端默认 opacity:1
  })

  test('拖动时实时生效：第一下立即发，50ms 内的连拖合并，最后一个值一定发出', async () => {
    await mountWidget()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(10_000)
    await act(async () => { fireEvent.change(slider(), { target: { value: '60' } }) })
    expect(opacityCalls()).toEqual([0.6])
    await act(async () => { vi.setSystemTime(10_010); fireEvent.change(slider(), { target: { value: '65' } }) })
    await act(async () => { vi.setSystemTime(10_020); fireEvent.change(slider(), { target: { value: '70' } }) })
    expect(opacityCalls()).toEqual([0.6])
    expect(slider().value).toBe('70')            // 显示草稿，不被回读拉回去
    expect(widget().querySelector('.set-range-val')).toHaveTextContent('70%')
    await act(async () => { vi.advanceTimersByTime(50) })
    expect(opacityCalls()).toEqual([0.6, 0.7])
    await act(async () => {})
    expect(wview.opacity).toBe(0.7)
    expect(slider().value).toBe('70')
  })

  test('越界拖值被夹取后才发（不发 40% 以下）', async () => {
    await mountWidget()
    await act(async () => { fireEvent.change(slider(), { target: { value: '20' } }) })
    expect(opacityCalls().every(v => v! >= 0.4 && v! <= 1)).toBe(true)
    expect(slider().value).toBe('40')
  })

  test('键盘：方向键 ±5、PageUp/PageDown ±10、Home/End 到两端，到头不再发', async () => {
    await mountWidget()
    fireEvent.keyDown(slider(), { key: 'ArrowRight' })
    await flush()
    expect(slider().value).toBe('90')
    fireEvent.keyDown(slider(), { key: 'ArrowUp' })
    await flush()
    fireEvent.keyDown(slider(), { key: 'ArrowDown' })
    await flush()
    fireEvent.keyDown(slider(), { key: 'ArrowLeft' })
    await flush()
    expect(slider().value).toBe('85')
    fireEvent.keyDown(slider(), { key: 'PageDown' })
    await flush()
    expect(slider().value).toBe('75')
    fireEvent.keyDown(slider(), { key: 'Home' })
    await flush()
    expect(slider().value).toBe('40')
    const before = opacityCalls().length
    fireEvent.keyDown(slider(), { key: 'ArrowLeft' })
    await flush()
    expect(opacityCalls()).toHaveLength(before)
    fireEvent.keyDown(slider(), { key: 'End' })
    await flush()
    expect(slider().value).toBe('100')
    expect(slider()).toHaveAttribute('aria-valuetext', '100%')
    expect(opacityCalls()).toEqual([0.9, 0.95, 0.9, 0.85, 0.75, 0.4, 1])
  })

  test('「鼠标移上去时恢复不透明」接 widget.configure 的 hoverOpaque', async () => {
    await mountWidget()
    const box = within(widget()).getByRole('checkbox', { name: '鼠标移上去时恢复不透明' })
    fireEvent.click(box)
    await flush()
    expect(callsOf('widget.configure').map(c => c.params)).toEqual([{ hoverOpaque: false }])
    expect(box).not.toBeChecked()
    fireEvent.click(box)
    await flush()
    expect(callsOf('widget.configure').map(c => c.params)).toEqual([{ hoverOpaque: false }, { hoverOpaque: true }])
    expect(box).toBeChecked()
  })

  test('写失败：提示「不透明度没能保存」，显示回到已保存的值', async () => {
    const notice = vi.fn()
    render(<SettingsView {...baseProps()} captureClient={client} onNotice={notice} />)
    await flush()
    failWidgetConfigure = true
    fireEvent.keyDown(slider(), { key: 'ArrowLeft' })
    await flush()
    expect(notice).toHaveBeenCalledExactlyOnceWith('不透明度没能保存')
    expect(slider().value).toBe('85')
    expect(callsOf('widget.settings')).toHaveLength(1)
  })

  test('没有本机通道：不放滑杆和勾选', () => {
    render(<SettingsView {...baseProps()} />)
    expect(within(widget()).queryByRole('slider')).toBeNull()
    expect(within(widget()).queryByRole('checkbox')).toBeNull()
  })
})

/* ── 返工 r1：终验 I-1 / I-2 / I-3 与待定 1、5 ─────────────────── */

describe('返工 r1', () => {
  const closeGroup = () => screen.getByRole('group', { name: '点窗口的关闭按钮时' })
  const closeOpt = (name: string) => within(closeGroup()).getByRole('button', { name })

  test('I-1 读关闭方式失败（后端其实存的是 quit）：不显示成「收进托盘」，两项都不能点；重试读到 quit 后点「收进托盘」会真的写入', async () => {
    prefs = { closeAction: 'quit' }
    uiStateReadFails = true
    await mountGeneral()
    expect(closeOpt('收进托盘')).toHaveAttribute('aria-pressed', 'false')
    expect(closeOpt('退出闪记')).toHaveAttribute('aria-pressed', 'false')
    expect(closeOpt('收进托盘')).toBeDisabled()
    expect(closeOpt('退出闪记')).toBeDisabled()
    const row = closeGroup().closest('.set-row') as HTMLElement
    expect(within(row).getByRole('alert')).toHaveTextContent('没能读取关闭方式')
    fireEvent.click(closeOpt('收进托盘'))
    fireEvent.click(closeOpt('退出闪记'))
    await flush()
    expect(callsOf('app.setUiState')).toHaveLength(0)
    /* 重试：这回读到了 quit */
    uiStateReadFails = false
    fireEvent.click(within(row).getByRole('button', { name: '重试' }))
    await flush()
    expect(callsOf('app.getUiState')).toHaveLength(3)
    expect(closeOpt('退出闪记')).toHaveAttribute('aria-pressed', 'true')
    expect(closeOpt('收进托盘')).toHaveAttribute('aria-pressed', 'false')
    expect(within(row).queryByRole('alert')).toBeNull()
    /* 点「收进托盘」不会被当成「没变化」吞掉 */
    fireEvent.click(closeOpt('收进托盘'))
    await flush()
    expect(callsOf('app.setUiState').map(c => c.params)).toEqual([{ closeAction: 'tray' }])
    expect(prefs.closeAction).toBe('tray')
    expect(closeOpt('收进托盘')).toHaveAttribute('aria-pressed', 'true')
  })

  test('I-1 读取成功但从没存过：才按「收进托盘」显示', async () => {
    prefs = {}
    await mountGeneral()
    expect(closeOpt('收进托盘')).toHaveAttribute('aria-pressed', 'true')
    expect(closeOpt('收进托盘')).toBeEnabled()
  })

  function ClosableHost({ notice }: { notice: (text: string) => void }) {
    const [open, setOpen] = useState(true)
    return open
      ? <SettingsDialog {...baseProps()} captureClient={client} onNotice={notice}
          section="widget" onSectionChange={() => {}} onClose={() => setOpen(false)} />
      : <p>设置已关闭</p>
  }
  const dragTwiceWithinThrottle = async (): Promise<void> => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(20_000)
    await act(async () => { fireEvent.change(slider(), { target: { value: '60' } }) })
    await act(async () => { vi.setSystemTime(20_010); fireEvent.change(slider(), { target: { value: '70' } }) })
    expect(opacityCalls()).toEqual([0.6])      // 0.7 在节流窗口里排着
  }

  test('I-2 节流窗口内按 Esc 关设置：排队的尾值当场发出（真实 SettingsDialog 关闭路径）', async () => {
    const notice = vi.fn()
    render(<ClosableHost notice={notice} />)
    await flush()
    await dragTwiceWithinThrottle()
    await act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }) })
    expect(screen.getByText('设置已关闭')).toBeInTheDocument()
    expect(document.getElementById('set-widget')).toBeNull()
    expect(opacityCalls()).toEqual([0.6, 0.7])   // 卸载当场发出，不靠计时器
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(opacityCalls()).toEqual([0.6, 0.7])   // 也不会再补发一次
    expect(wview.opacity).toBe(0.7)
    expect(notice).not.toHaveBeenCalled()
  })

  test('I-2 点 ✕ 关闭同样发出尾值', async () => {
    render(<ClosableHost notice={vi.fn()} />)
    await flush()
    await dragTwiceWithinThrottle()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '关闭设置' })) })
    expect(screen.getByText('设置已关闭')).toBeInTheDocument()
    expect(opacityCalls()).toEqual([0.6, 0.7])
  })

  test('I-2 点遮罩关闭同样发出尾值', async () => {
    render(<ClosableHost notice={vi.fn()} />)
    await flush()
    await dragTwiceWithinThrottle()
    await act(async () => { fireEvent.click(document.querySelector('.dim')!) })
    expect(screen.getByText('设置已关闭')).toBeInTheDocument()
    expect(opacityCalls()).toEqual([0.6, 0.7])
  })

  test('I-2 尾值写失败：设置已经关了，也用全局提示说出来', async () => {
    const notice = vi.fn()
    render(<ClosableHost notice={notice} />)
    await flush()
    await dragTwiceWithinThrottle()
    failWidgetConfigure = true
    await act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }) })
    await act(async () => {})
    expect(opacityCalls()).toEqual([0.6, 0.7])
    expect(notice).toHaveBeenCalledWith('不透明度没能保存')
  })

  test('I-3 订阅触发的旧读取晚于新写入的成功回包到达：滑杆仍显示新值', async () => {
    await mountWidget()
    expect(slider().value).toBe('85')
    holdWidgetReads = true
    act(() => { broadcast() })                 // 主进程广播 change → 重读 widget.settings（回包按住，内容是旧的 85）
    expect(callsOf('widget.settings')).toHaveLength(2)
    fireEvent.keyDown(slider(), { key: 'End' })  // 新写入 100
    await flush()
    expect(wview.opacity).toBe(1)
    expect(slider().value).toBe('100')
    await act(async () => { for (const release of heldWidgetReads) release() })
    expect(slider().value).toBe('100')
    expect(widget().querySelector('.set-range-val')).toHaveTextContent('100%')
  })

  test('I-3 开关入口同一条规则：旧读取晚到不把「总在最前」拉回去', async () => {
    await mountWidget()
    const pin = within(widget()).getByRole('switch', { name: '总在最前' })
    expect(pin).toHaveAttribute('aria-checked', 'false')
    holdWidgetReads = true
    act(() => { broadcast() })
    fireEvent.click(pin)
    await flush()
    expect(pin).toHaveAttribute('aria-checked', 'true')
    await act(async () => { for (const release of heldWidgetReads) release() })
    expect(pin).toHaveAttribute('aria-checked', 'true')
    /* 之后新发的读取照常生效 */
    holdWidgetReads = false
    wview = { ...wview, open: false }
    await act(async () => { broadcast() })
    expect(within(widget()).getByRole('switch', { name: '显示桌面组件' })).toHaveAttribute('aria-checked', 'false')
  })

  test('待定 1：便携版提示只在 portable 为真时显示', async () => {
    autostart = { ...okView(true), portable: false }
    await mountGeneral()
    expect(screen.queryByText(AUTOSTART_PORTABLE_NOTE)).toBeNull()
    cleanup()
    autostart = { supported: true, on: false, state: 'stale', portable: false }
    await mountGeneral()
    expect(screen.queryByText(AUTOSTART_PORTABLE_NOTE)).toBeNull()
    cleanup()
    autostart = { ...okView(true), portable: true }
    await mountGeneral()
    expect(within(autostartRow()).getByText(AUTOSTART_PORTABLE_NOTE)).toBeInTheDocument()
  })

  test('待定 5：设置开着时主窗口重新获焦就现查自启，去抖合并；关了设置不再查', async () => {
    const view = await mountGeneral()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    expect(callsOf('app.autostart.get')).toHaveLength(1)
    autostart = okView(true)                   // 托盘那边勾上了
    act(() => {
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(callsOf('app.autostart.get')).toHaveLength(1)   // 去抖中，还没查
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(callsOf('app.autostart.get')).toHaveLength(2)   // 三次触发合并成一次
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'true')
    view.unmount()
    act(() => { window.dispatchEvent(new Event('focus')) })
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(callsOf('app.autostart.get')).toHaveLength(2)
  })

  test('待定 5：获焦现查不和 set 互相覆盖', async () => {
    await mountGeneral()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    /* 情形一：现查先发出（回包按住，内容是 off），随后 set(true) 成功，旧现查最后到——不回滚 */
    holdAutostartReads = true
    act(() => { window.dispatchEvent(new Event('focus')) })
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(callsOf('app.autostart.get')).toHaveLength(2)
    fireEvent.click(autostartSwitch())
    await flush()
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'true')
    await act(async () => { for (const release of heldAutostartReads) release() })
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'true')
    /* 情形二：set 进行中获焦——不去现查，显示以 set 回读为准 */
    holdAutostartReads = false
    let finish!: (v: AutostartView) => void
    nextSet = () => new Promise(resolve => { finish = resolve })
    fireEvent.click(autostartSwitch())
    await flush()
    act(() => { window.dispatchEvent(new Event('focus')) })
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(callsOf('app.autostart.get')).toHaveLength(2)
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'false')   // 请求值
    await act(async () => { finish(okView(false)) })
    expect(autostartSwitch()).toHaveAttribute('aria-checked', 'false')
    expect(autostartSwitch()).toBeEnabled()
  })
})

/* ── 返工 r2：外部更新与迟到的本地写入回包（复验 r1 的 I-3-r1） ───── */

describe('返工 r2', () => {
  /** 桌面组件那边自己改了设置：后端状态先变，再广播 change（设置页会重读 widget.settings） */
  const external = async (patch: Record<string, unknown>): Promise<void> => {
    wview = { ...wview, ...patch }
    await act(async () => { broadcast() })
  }
  const pin = () => within(widget()).getByRole('switch', { name: '总在最前' })

  test('E2 外部更新先被接收，更早发出的 configure 回包晚到：不覆盖外部状态，不补偿读取', async () => {
    await mountWidget()
    holdWidgetConfigure = true
    fireEvent.keyDown(slider(), { key: 'Home' })          // 写 0.4：后端已生效，回包按住（快照 0.4 / 未置顶）
    await flush()
    expect(heldConfigures).toHaveLength(1)
    await external({ opacity: 0.8, pinned: true })         // 外部改成 0.8 / 置顶，订阅重读拿到
    expect(pin()).toHaveAttribute('aria-checked', 'true')  // 合法外部读取没有被直接丢弃
    const readsBefore = callsOf('widget.settings').length
    await act(async () => { for (const release of heldConfigures) release() })
    await flush()
    expect(wview).toMatchObject({ opacity: 0.8, pinned: true })
    expect(slider().value).toBe('80')
    expect(widget().querySelector('.set-range-val')).toHaveTextContent('80%')
    expect(pin()).toHaveAttribute('aria-checked', 'true')
    expect(callsOf('widget.settings')).toHaveLength(readsBefore)
    expect(readsBefore).toBe(2)
  })

  test('E2 反向：configure 回包先到、外部读取晚到：外部状态照常生效', async () => {
    await mountWidget()
    holdWidgetConfigure = true
    fireEvent.keyDown(slider(), { key: 'Home' })           // 写 0.4，回包按住
    await flush()
    holdWidgetReads = true
    await external({ opacity: 0.8, pinned: true })         // 订阅重读发出，回包也按住（快照 0.8 / 置顶）
    expect(heldWidgetReads).toHaveLength(1)
    await act(async () => { for (const release of heldConfigures) release() })
    expect(slider().value).toBe('40')                      // 本地写入回包先合并
    await act(async () => { for (const release of heldWidgetReads) release() })
    expect(slider().value).toBe('80')                      // 晚到的外部读取（写入之后发出）照常生效
    expect(pin()).toHaveAttribute('aria-checked', 'true')
  })

  test('E1 不回退：本地写入落定之后的外部更新照常显示', async () => {
    await mountWidget()
    fireEvent.keyDown(slider(), { key: 'Home' })
    await flush()
    expect(slider().value).toBe('40')
    await external({ opacity: 0.8, pinned: true })
    expect(slider().value).toBe('80')
    expect(pin()).toHaveAttribute('aria-checked', 'true')
  })

  test('保留规则：外部读取发出之后又开始新的本地写入，旧外部读取作废，以新写入为准', async () => {
    await mountWidget()
    holdWidgetReads = true
    await external({ pinned: true })                        // 订阅重读发出（快照：85 / 置顶），回包按住
    fireEvent.keyDown(slider(), { key: 'End' })             // 新本地写入 1.0（后端回包含置顶）
    await flush()
    expect(slider().value).toBe('100')
    expect(pin()).toHaveAttribute('aria-checked', 'true')
    await act(async () => { for (const release of heldWidgetReads) release() })
    expect(slider().value).toBe('100')
  })
})
