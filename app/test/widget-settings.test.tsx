/* 设置页「桌面组件」一节（P4，r2-I6/N3）
 *
 *   · 开合/置顶开关显示 widget.settings 的**实际**状态；
 *   · 组件被托盘/快捷键/✕ 开合、图钉切置顶——主进程广播 change → 本节重读
 *     widget.settings 刷新开关（probe-settings 的正式版）；
 *   · 卸载退订——之后的广播不再碰到这一节；
 *   · 保存失败有提示，不吞（r3：组件走全局 onNotice；随手记沿用节内提示）。
 */
import { act, fireEvent, render, within } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { SettingsView } from '../src/components/SettingsView'
import type { AppClient, StaleReason } from '@core/client.ts'

interface Call { method: string; params: unknown }

let calls: Call[] = []
let subs: Set<(r: StaleReason) => void>
let wview = { accelerator: 'Ctrl+Alt+D' as string | null, status: 'ok', view: 'quad', domain: 'work', pinned: false, open: true }
let cview = { accelerator: 'Ctrl+Alt+Space' as string | null, status: 'ok', defaultSide: 'follow' }
let failNextMutate: string | null = null   // 命中方法名的下一次 mutate 抛错（N3）

const client: AppClient = {
  request: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params })
    if (method === 'widget.settings') return wview as T
    if (method === 'capture.settings') return cview as T
    throw new Error(method)
  },
  mutate: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params })
    if (failNextMutate === method) { failNextMutate = null; throw new Error('写库失败') }
    if (method === 'widget.configure') { wview = { ...wview, ...(params as object) }; return wview as T }
    if (method === 'capture.configure') { cview = { ...cview, ...(params as object) }; return cview as T }
    if (method === 'widget.record' || method === 'capture.record') {
      return { ok: true, settings: method.startsWith('widget') ? wview : cview } as T
    }
    throw new Error(method)
  },
  subscribe: cb => {
    subs.add(cb)
    /* 与真 client 一样：订阅建立时先放一炮 resubscribe */
    cb('resubscribe')
    return () => { subs.delete(cb) }
  },
  invalidate: () => {},
}

const props = () => ({
  sync: null, syncStatus: null,
  onSyncConfigure: vi.fn(), onSyncNow: vi.fn(), onExport: vi.fn(),
  templates: [], onTemplateApply: vi.fn(), onTemplateDelete: vi.fn(),
  remote: null, onRemoteConfigure: vi.fn(),
})

const widgetSection = (): HTMLElement => document.getElementById('set-widget')!
const captureSection = (): HTMLElement => document.getElementById('set-capture')!
const settingsCalls = (): number => calls.filter(c => c.method === 'widget.settings').length

/* 主进程广播 = 订阅者收到 'change'——这里只打订阅面，不需要真 ipc */
const broadcast = async (): Promise<void> => {
  await act(async () => { for (const cb of [...subs]) cb('change') })
}

beforeEach(() => {
  calls = []
  subs = new Set()
  failNextMutate = null
  wview = { accelerator: 'Ctrl+Alt+D', status: 'ok', view: 'quad', domain: 'work', pinned: false, open: true }
  cview = { accelerator: 'Ctrl+Alt+Space', status: 'ok', defaultSide: 'follow' }
})

describe('桌面组件一节', () => {
  test('开关显示 widget.settings 的实际状态', async () => {
    const { unmount } = render(<SettingsView {...props()} captureClient={client} />)
    await act(async () => {})
    const sec = widgetSection()
    expect(within(sec).getByRole('switch', { name: '显示桌面组件' })).toHaveAttribute('aria-checked', 'true')
    expect(within(sec).getByRole('switch', { name: '总在最前' })).toHaveAttribute('aria-checked', 'false')
    unmount()
  })

  test('外部开合/置顶（托盘、快捷键、组件 ✕、图钉）→ 广播后开关跟着变', async () => {
    const { unmount } = render(<SettingsView {...props()} captureClient={client} />)
    await act(async () => {})
    const sec = widgetSection()
    const openSw = within(sec).getByRole('switch', { name: '显示桌面组件' })
    const pinSw = within(sec).getByRole('switch', { name: '总在最前' })
    expect(openSw).toHaveAttribute('aria-checked', 'true')
    expect(pinSw).toHaveAttribute('aria-checked', 'false')

    /* 模拟：托盘把组件收了、图钉把置顶开了——主进程广播 change */
    wview = { ...wview, open: false, pinned: true }
    await broadcast()
    expect(openSw).toHaveAttribute('aria-checked', 'false')
    expect(pinSw).toHaveAttribute('aria-checked', 'true')
    /* 广播后确实重读了 widget.settings（不是停在挂载那一次的值） */
    expect(settingsCalls()).toBeGreaterThanOrEqual(2)

    /* 再开回来 */
    wview = { ...wview, open: true }
    await broadcast()
    expect(within(sec).getByRole('switch', { name: '显示桌面组件' }))
      .toHaveAttribute('aria-checked', 'true')
    unmount()
  })

  test('卸载退订：之后的广播不再重读 widget.settings', async () => {
    const { unmount } = render(<SettingsView {...props()} captureClient={client} />)
    await act(async () => {})
    const n = settingsCalls()
    unmount()
    await act(async () => {})   /* 退订在卸载清理里跑完 */
    await broadcast()
    expect(settingsCalls()).toBe(n)
  })

  test('组件设置写失败 → 提示「桌面组件设置没能保存」，开关不留假态', async () => {
    const notice = vi.fn()
    const { unmount } = render(<SettingsView {...props()} captureClient={client} onNotice={notice} />)
    await act(async () => {})
    const sec = widgetSection()
    const reads = settingsCalls()
    failNextMutate = 'widget.configure'
    await act(async () => {
      fireEvent.click(within(sec).getByRole('switch', { name: '总在最前' }))
    })
    expect(notice).toHaveBeenCalledExactlyOnceWith('桌面组件设置没能保存')
    expect(settingsCalls()).toBe(reads) // 写失败也不补偿读取
    /* 失败后 view 没被本地乐观改（旧值还在） */
    expect(within(sec).getByRole('switch', { name: '总在最前' })).toHaveAttribute('aria-checked', 'false')
    unmount()
  })
})

describe('随手记一节的失败提示（r2-N3 恢复）', () => {
  test('默认记到写失败 → 提示「默认记到没能保存」', async () => {
    const { unmount } = render(<SettingsView {...props()} captureClient={client} />)
    await act(async () => {})
    const g = within(captureSection()).getByRole('group', { name: '默认记到' })
    failNextMutate = 'capture.configure'
    await act(async () => {
      fireEvent.click(within(g).getByRole('button', { name: '日常' }))
    })
    expect(within(captureSection()).getByRole('alert')).toHaveTextContent('默认记到没能保存')
    unmount()
  })
})
