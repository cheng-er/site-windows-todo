/* 设置页「随手记」一节（P1 批次 7）
 *
 *   · 显示当前唤起快捷键；默认都被占用 / 存的那个没注册上时说清楚；
 *   · 「重新录制」：按下组合键 → 立刻交给 main 试注册；
 *       成功 → 换成新的；失败 → 当场提示「X 已被别的软件占用，换一个」，旧的不变、仍在录制；
 *       没带 Ctrl/Alt → 当场提示，不发给 main；只按修饰键不算；Esc 取消；
 *     被别的软件用系统热键拿走的组合，按下那一下页面收不到——松开时补认（keyup 兜底）；
 *   · 默认记到：跟着主窗口 / 工程 / 日常，改了立刻写。
 */
import { act, fireEvent, render, within } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { SettingsView } from '../src/components/SettingsView'
import type { AppClient } from '@core/client.ts'

interface Call { method: string; params: unknown }
let calls: Call[] = []
let view = { accelerator: 'Ctrl+Alt+Space' as string | null, status: 'ok', defaultSide: 'follow' }
let taken = new Set<string>()

const client: AppClient = {
  request: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params })
    if (method === 'capture.settings') return view as T
    throw new Error(method)
  },
  mutate: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params })
    if (method === 'capture.record') {
      const a = (params as { accelerator: string }).accelerator
      if (taken.has(a)) return { ok: false, message: `${a} 已被别的软件占用，换一个`, settings: view } as T
      view = { ...view, accelerator: a, status: 'ok' }
      return { ok: true, settings: view } as T
    }
    if (method === 'capture.configure') {
      view = { ...view, ...(params as object) }
      return view as T
    }
    throw new Error(method)
  },
  subscribe: () => () => {},
  invalidate: () => {},
}

const props = () => ({
  theme: 'light' as const, onTheme: vi.fn(), sync: null, syncStatus: null,
  onSyncConfigure: vi.fn(), onSyncNow: vi.fn(), onExport: vi.fn(),
  templates: [], onTemplateApply: vi.fn(), onTemplateDelete: vi.fn(),
  remote: null, onRemoteConfigure: vi.fn(),
})

const section = (): HTMLElement => document.getElementById('set-capture')!
const mount = async (): Promise<void> => {
  render(<SettingsView {...props()} captureClient={client} />)
  await act(async () => {})
}
const keys = (): string => Array.from(section().querySelectorAll('.set-chips kbd')).map(k => k.textContent).join('+')
const down = async (code: string, m: Record<string, boolean> = {}, key = code): Promise<void> => {
  await act(async () => { fireEvent.keyDown(window, { code, key, ...m }) })
}
const up = async (code: string, m: Record<string, boolean> = {}, key = code): Promise<void> => {
  await act(async () => { fireEvent.keyUp(window, { code, key, ...m }) })
}
const startRecording = async (): Promise<void> => {
  await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: '重新录制' })) })
}
const records = (): string[] => calls.filter(c => c.method === 'capture.record')
  .map(c => (c.params as { accelerator: string }).accelerator)

beforeEach(() => {
  calls = []
  taken = new Set()
  view = { accelerator: 'Ctrl+Alt+Space', status: 'ok', defaultSide: 'follow' }
})

describe('唤起快捷键', () => {
  test('显示当前的组合键', async () => {
    await mount()
    expect(within(section()).getByRole('heading', { name: '随手记' })).toBeInTheDocument()
    expect(keys()).toBe('Ctrl+Alt+Space')
  })

  test('默认都被占用 → 提示请录一个', async () => {
    view = { accelerator: null, status: 'all-taken', defaultSide: 'follow' }
    await mount()
    expect(within(section()).getByText('默认快捷键都被占用了，请录一个')).toBeInTheDocument()
  })

  test('存的那个这次没注册上 → 说出来', async () => {
    view = { accelerator: 'Ctrl+Alt+Q', status: 'taken', defaultSide: 'follow' }
    await mount()
    expect(within(section()).getByText(/Ctrl\+Alt\+Q 这次没注册上/)).toBeInTheDocument()
  })

  test('录制成功：换成新的', async () => {
    await mount()
    await startRecording()
    expect(within(section()).getByText('请按下新的组合键…（Esc 取消）')).toBeInTheDocument()
    await down('ControlLeft', { ctrlKey: true }, 'Control')
    await down('AltLeft', { ctrlKey: true, altKey: true }, 'Alt')
    expect(records()).toEqual([])                       // 只按修饰键不算
    await down('KeyG', { ctrlKey: true, altKey: true }, 'g')
    expect(records()).toEqual(['Ctrl+Alt+G'])
    expect(keys()).toBe('Ctrl+Alt+G')
    expect(within(section()).getByText('已换成 Ctrl+Alt+G，立即生效')).toBeInTheDocument()
    expect(within(section()).getByRole('button', { name: '重新录制' })).toBeInTheDocument()
  })

  test('录制失败：当场提示，旧的不变，仍在录制，可以换一个', async () => {
    taken.add('Ctrl+Shift+N')
    await mount()
    await startRecording()
    await down('KeyN', { ctrlKey: true, shiftKey: true }, 'N')
    expect(within(section()).getByRole('alert')).toHaveTextContent('Ctrl+Shift+N 已被别的软件占用，换一个')
    expect(keys()).toBe('Ctrl+Alt+Space')
    expect(within(section()).getByText('请按下新的组合键…（Esc 取消）')).toBeInTheDocument()
    await down('KeyK', { ctrlKey: true, altKey: true }, 'k')
    expect(keys()).toBe('Ctrl+Alt+K')
  })

  test('没带 Ctrl/Alt：当场提示，不发给 main', async () => {
    await mount()
    await startRecording()
    await down('KeyK', { shiftKey: true }, 'K')
    expect(records()).toEqual([])
    expect(within(section()).getByRole('alert')).toHaveTextContent(/Ctrl 或 Alt/)
  })

  test('Esc 取消录制，旧的不变', async () => {
    await mount()
    await startRecording()
    await down('Escape', {}, 'Escape')
    expect(within(section()).queryByText('请按下新的组合键…（Esc 取消）')).toBeNull()
    expect(records()).toEqual([])
    expect(keys()).toBe('Ctrl+Alt+Space')
  })

  test('被系统热键吞掉的组合（按下收不到、松开收得到）→ 松开时补认，照样提示占用', async () => {
    taken.add('Ctrl+Alt+Space')
    view = { accelerator: 'Ctrl+Alt+J', status: 'ok', defaultSide: 'follow' }
    await mount()
    await startRecording()
    await down('ControlLeft', { ctrlKey: true }, 'Control')
    await down('AltLeft', { ctrlKey: true, altKey: true }, 'Alt')
    await up('Space', { ctrlKey: true, altKey: true }, ' ')
    expect(records()).toEqual(['Ctrl+Alt+Space'])
    expect(within(section()).getByRole('alert')).toHaveTextContent('Ctrl+Alt+Space 已被别的软件占用，换一个')
  })

  test('按下、松开都收不到（被别的软件的系统热键整个吞掉）→ 只见修饰键起落，当场提示多半被占用', async () => {
    await mount()
    await startRecording()
    await down('ControlLeft', { ctrlKey: true }, 'Control')
    await down('AltLeft', { ctrlKey: true, altKey: true }, 'Alt')
    await up('AltLeft', { ctrlKey: true }, 'Alt')
    await up('ControlLeft', {}, 'Control')
    expect(records()).toEqual([])
    expect(within(section()).getByRole('alert'))
      .toHaveTextContent('只收到了 Ctrl+Alt：如果你还按了别的键，这个组合多半已被别的软件占用，换一个')
    expect(within(section()).getByText('请按下新的组合键…（Esc 取消）')).toBeInTheDocument()
  })

  test('只按修饰键时认出的普通键在中间 → 不算被吞', async () => {
    await mount()
    await startRecording()
    await down('ShiftLeft', { shiftKey: true }, 'Shift')
    await down('KeyK', { shiftKey: true }, 'K')
    await up('KeyK', { shiftKey: true }, 'K')
    await up('ShiftLeft', {}, 'Shift')
    expect(within(section()).getByRole('alert')).toHaveTextContent(/Ctrl 或 Alt/)
  })

  test('松开时 code 是空的（实机：别的软件的系统热键吞掉按下后放过的松开）→ 按 key 认，照样交给 main', async () => {
    taken.add('Ctrl+Alt+Y')
    await mount()
    await startRecording()
    await down('ControlLeft', { ctrlKey: true }, 'Control')
    await down('AltLeft', { ctrlKey: true, altKey: true }, 'Alt')
    await up('', { ctrlKey: true, altKey: true }, 'y')
    await up('AltLeft', { ctrlKey: true }, 'Alt')
    await up('ControlLeft', {}, 'Control')
    expect(records()).toEqual(['Ctrl+Alt+Y'])
    expect(within(section()).getByRole('alert')).toHaveTextContent('Ctrl+Alt+Y 已被别的软件占用，换一个')
  })

  test('按下时已认过的，松开不重复发', async () => {
    await mount()
    await startRecording()
    await down('KeyG', { ctrlKey: true, altKey: true }, 'g')
    await up('KeyG', { ctrlKey: true, altKey: true }, 'g')
    expect(records()).toEqual(['Ctrl+Alt+G'])
  })

  test('不在录制时按键不发', async () => {
    await mount()
    await down('KeyG', { ctrlKey: true, altKey: true }, 'g')
    expect(records()).toEqual([])
  })
})

describe('默认记到', () => {
  test('三档，改了立刻写', async () => {
    await mount()
    const g = within(section()).getByRole('group', { name: '默认记到' })
    expect(within(g).getByRole('button', { name: '跟着主窗口' })).toHaveAttribute('aria-pressed', 'true')
    await act(async () => { fireEvent.click(within(g).getByRole('button', { name: '日常' })) })
    expect(calls.filter(c => c.method === 'capture.configure').map(c => c.params)).toEqual([{ defaultSide: 'daily' }])
    expect(within(g).getByRole('button', { name: '日常' })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('没有本机通道（远程页）', () => {
  test('整节只读说明，不给假开关', async () => {
    render(<SettingsView {...props()} />)
    await act(async () => {})
    expect(within(section()).getAllByText('只在本机窗口可调').length).toBeGreaterThan(0)
    expect(within(section()).queryByRole('button', { name: '重新录制' })).toBeNull()
  })
})
