/* 1.4.3 修复C / B02：首次使用卡的快捷键跟注册状态实时走
 *
 * 钉住的行为（证据：上屏乙类报告 B02 —— 录制成功后回主窗卡片仍停在旧文案）：
 *   · 快捷键没注册上（占用 / taken）→ 「随手记的快捷键还没设置好。」；
 *   · 设置页录制成功 → capture.record 是写方法，主进程广播 change——
 *     卡片订阅同一通路重读 capture.settings，立即显示实际组合键；
 *   · 之后状态又变成失败（如重启后存的那个没注册上）→ 回到失败文案；
 *   · 卡片卸载后退订，之后的广播不再重读。
 *
 * 与 widget-settings.test.tsx 同一打法：订阅面用假 client 的 subs 集，
 * 广播 = 订阅者收到 'change'，不需要真 ipc。
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { StartCard } from '../src/components/StartCard'
import type { AppClient, StaleReason } from '@core/client.ts'
import { createClient } from '@core/client.ts'

interface CaptureView { accelerator: string | null; status: 'ok' | 'all-taken' | 'taken'; defaultSide: 'follow' }

let subs: Set<(r: StaleReason) => void>
/* 照 capture-service 的状态机：active = 真注册着的；stored = 存进 meta 的；
 * 录制失败旧的原样留着（status 不动），taken 时 settings 回存着的那个。 */
let hotkey: { active: string | null; stored: string | null; status: 'ok' | 'all-taken' | 'taken' }
let occupied: Set<string>
let captureReads: number
let widgetReads: number

const captureView = (): CaptureView => ({
  accelerator: hotkey.status === 'taken' ? hotkey.stored : hotkey.active,
  status: hotkey.status,
  defaultSide: 'follow',
})

const client: AppClient = {
  request: async <T,>(method: string): Promise<T> => {
    if (method === 'capture.settings') { captureReads++; return captureView() as T }
    if (method === 'widget.settings') { widgetReads++; return { accelerator: 'Ctrl+Alt+D', status: 'ok' } as T }
    throw new Error(method)
  },
  /* 设置页录制走 capture.record：成功才换 + 存下；被占就报失败、旧的原样 */
  mutate: async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'capture.record') {
      const accel = (params as { accelerator: string }).accelerator
      if (occupied.has(accel)) return { ok: false, settings: captureView() } as T
      hotkey = { active: accel, stored: accel, status: 'ok' }
      return { ok: true, settings: captureView() } as T
    }
    throw new Error(method)
  },
  subscribe: cb => {
    subs.add(cb)
    cb('resubscribe')           /* 与真 client 一样：订阅建立时先放一炮 */
    return () => { subs.delete(cb) }
  },
  invalidate: () => {},
}

/* 主进程广播 app:changed = 订阅者收到 'change' */
const broadcast = async (): Promise<void> => {
  await act(async () => { for (const cb of [...subs]) cb('change') })
}

const card = (): HTMLElement => screen.getByRole('complementary', { name: '开始使用' })

beforeEach(() => {
  subs = new Set()
  occupied = new Set()
  captureReads = 0
  widgetReads = 0
  /* 上屏现场：存的 Ctrl+Alt+Shift+F9 被别的软件占了，没注册上 */
  hotkey = { active: null, stored: 'Ctrl+Alt+Shift+F9', status: 'taken' }
})

const mount = (appClient = client) => render(<StartCard client={appClient}
  onOpenCaptureSettings={() => {}} onOpenSync={() => {}} onOpenWidget={() => {}} onDismiss={() => {}} />)

describe('B02 · 首次使用卡快捷键跟随注册状态', () => {
  test('占用 → 失败文案；设置里录成功 → 立即显示实际组合键；再次失败 → 回到失败文案', async () => {
    mount()
    await waitFor(() => expect(screen.getByText('随手记的快捷键还没设置好。')).toBeTruthy())
    expect(screen.getByRole('button', { name: '去设置' })).toBeTruthy()
    expect(card().textContent).not.toContain('Ctrl+Alt+Shift+F9')

    /* 设置里原生录制 Ctrl+Alt+Shift+F10：capture.record 写成功 → 广播 change */
    await act(async () => { await client.mutate('capture.record', { accelerator: 'Ctrl+Alt+Shift+F10' }) })
    await broadcast()
    /* kbd 限定在随手记行——失败态时卡片里第一枚 kbd 是组件行的，不能查全卡 */
    await waitFor(() => {
      const row = card().querySelectorAll('.ob-row')[0]!
      expect(row.querySelector('kbd')?.textContent).toBe('Ctrl+Alt+Shift+F10')
    })
    expect(card().textContent).not.toContain('还没设置好')
    expect(screen.getByRole('button', { name: '更改快捷键' })).toBeTruthy()

    /* 重启后存的 F10 这次没注册上（实机另一占用进程抢先）→ 回到失败文案 */
    hotkey = { active: null, stored: 'Ctrl+Alt+Shift+F10', status: 'taken' }
    await broadcast()
    await waitFor(() => expect(screen.getByText('随手记的快捷键还没设置好。')).toBeTruthy())
  })

  test('录制失败那次广播不该让卡片假装成功', async () => {
    mount()
    await waitFor(() => expect(screen.getByText('随手记的快捷键还没设置好。')).toBeTruthy())
    /* F11 也被占：record 失败，settings 还是 taken 的旧状态 */
    occupied.add('Ctrl+Alt+Shift+F11')
    await act(async () => { await client.mutate('capture.record', { accelerator: 'Ctrl+Alt+Shift+F11' }) })
    await broadcast()
    expect(screen.getByText('随手记的快捷键还没设置好。')).toBeTruthy()
    expect(card().textContent).not.toContain('F11')
  })

  test('卸载退订：之后的广播不再重读 capture.settings', async () => {
    const { unmount } = mount()
    await waitFor(() => expect(card()).toBeTruthy())
    const reads = captureReads
    unmount()
    await act(async () => {})
    await broadcast()
    expect(captureReads).toBe(reads)
  })
})

describe('r1 · 首读与无关通知合并', () => {
  const realClient = () => createClient({ send: method => client.request(method), onChange: () => () => {} })

  test('真 client 建立订阅立即 resubscribe：挂载时每份设置只读一次', async () => {
    const appClient = realClient()
    const { unmount } = mount(appClient)
    await act(async () => {})
    expect(captureReads).toBe(1)
    expect(widgetReads).toBe(1)
    expect(card().textContent).toContain('随手记的快捷键还没设置好。')
    expect(card().textContent).toContain('Ctrl+Alt+D')
    unmount()
  })

  test('100 次无关通知每份设置读取 ≤4，三态 ≤300ms 更新；卸载清理待执行防抖', async () => {
    vi.useFakeTimers()
    const appClient = realClient()
    const { unmount } = mount(appClient)
    try {
      await act(async () => {})
      await act(async () => {
        for (let i = 0; i < 100; i++) appClient.invalidate('change')
        await vi.advanceTimersByTimeAsync(300)
      })
      expect(captureReads).toBeLessThanOrEqual(4)
      expect(widgetReads).toBeLessThanOrEqual(4)
      expect(card().textContent).toContain('还没设置好')

      for (const status of ['ok', 'taken', 'all-taken'] as const) {
        hotkey = { active: status === 'ok' ? 'F10' : null, stored: 'F10', status }
        await act(async () => { appClient.invalidate('change'); await vi.advanceTimersByTimeAsync(300) })
        const row = card().querySelectorAll('.ob-row')[0]!
        if (status === 'ok') expect(row.querySelector('kbd')?.textContent).toBe('F10')
        else {
          expect(row.textContent).toContain('随手记的快捷键还没设置好。')
          expect(row.querySelector('kbd')).toBeNull()
        }
      }
      await act(async () => { appClient.invalidate('change') })
      const reads = [captureReads, widgetReads]
      unmount()
      await act(async () => { appClient.invalidate('change'); await vi.advanceTimersByTimeAsync(1000) })
      expect([captureReads, widgetReads]).toEqual(reads)
      expect(vi.getTimerCount()).toBe(0)
    } finally { unmount(); vi.useRealTimers() }
  })
})
