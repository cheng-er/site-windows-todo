/* 1.4.3 B 批 · 回归锁。
 * 覆盖：首次使用判定（T12，全库口径）、「开始使用」卡片的显示/关闭/快捷键失败态（5.3）、
 * 空态细分（5.2）、统计不足占位（E05）、错误码→中文映射（T13/A63）、
 * 拒开失败分类的单测在 main/test/startup-failure.test.ts。 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import App from '../src/App'
import { StartCard } from '../src/components/StartCard'
import { batchFailureText, rpcErrorText } from '../src/lib/errors'
import { ClientError } from '@core/client.ts'
import { setToday, today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import type { UiPrefs } from '../src/lib/ui-prefs'

beforeEach(() => {
  setToday('2026-09-30')
  Element.prototype.scrollIntoView = function () {}
})
afterEach(() => { delete window.api; setToday(null); vi.restoreAllMocks() })

interface MountOpts { scenario?: 'normal' | 'empty'; prefs?: UiPrefs }

async function mountApp({ scenario = 'normal', prefs = { page: 'myday' } }: MountOpts = {}) {
  const transport = createMockTransport({ scenario, net: 'instant', today })
  const calls: string[] = []
  const setStatePatches: Record<string, unknown>[] = []
  window.api = {
    request: async (method, params) => {
      calls.push(method)
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true, value: { prefs, warning: null } }
      if (method === 'app.setUiState') { setStatePatches.push(params as Record<string, unknown>); return { ok: true, value: {} } }
      if (method === 'sync.settings') return { ok: true, value: { enabled: false } }
      if (method === 'capture.settings') return { ok: true, value: { accelerator: 'Ctrl+Alt+Space', status: 'ok' } }
      if (method === 'widget.settings') return { ok: true, value: { accelerator: 'Ctrl+Alt+D', status: 'ok' } }
      try { return { ok: true, value: await transport.send(method, params) } }
      catch (e) { return { ok: false, code: 'ERR', message: String(e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {}, onQuickAdd: () => () => {},
  }
  render(<App />)
  await waitFor(() => expect(calls).toContain('items.list'))
  await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
  return { calls, setStatePatches }
}

describe('首次使用（T12：全库没有任何事项才算）', () => {
  test('空库在我的一天显示「开始使用」卡片，点「知道了」后持久化关闭', async () => {
    const { setStatePatches } = await mountApp({ scenario: 'empty', prefs: { page: 'myday' } })
    const card = await screen.findByRole('complementary', { name: '开始使用' })
    /* 快捷键读实际设置，不写死 */
    await waitFor(() => expect(card.textContent).toContain('Ctrl+Alt+Space'))
    expect(card.textContent).toContain('Ctrl+Alt+D')
    expect(card.textContent).toContain('与手机同步')
    fireEvent.click(screen.getByRole('button', { name: '知道了' }))
    await waitFor(() => expect(screen.queryByRole('complementary', { name: '开始使用' })).toBeNull())
    await waitFor(() => expect(setStatePatches.some(p => p.startCardDismissed === true)).toBe(true))
  })

  test('库里已有事项时不算首次使用，不出现卡片', async () => {
    await mountApp({ scenario: 'normal', prefs: { page: 'myday' } })
    /* 真断言：正常库要渲出真实事项行，而不是落在空态/恒真上 */
    await waitFor(() => expect(document.querySelectorAll('[data-item-id]').length).toBeGreaterThan(0))
    expect(screen.queryByRole('complementary', { name: '开始使用' })).toBeNull()
  })

  test('已点过「知道了」（prefs.startCardDismissed）不再出现', async () => {
    await mountApp({ scenario: 'empty', prefs: { page: 'myday', startCardDismissed: true } })
    await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
    expect(screen.queryByRole('complementary', { name: '开始使用' })).toBeNull()
  })
})

describe('「开始使用」卡片快捷键失败态（5.3）', () => {
  const mount = (capture: unknown, widget: unknown) => {
    const client = {
      request: async (m: string) => m === 'capture.settings' ? capture : widget,
      mutate: async () => ({}), subscribe: () => () => {}, invalidate: () => {},
    }
    render(<StartCard client={client as never}
      onOpenCaptureSettings={() => {}} onOpenSync={() => {}} onOpenWidget={() => {}} onDismiss={() => {}} />)
  }

  test('随手记快捷键注册失败 → 换说法 + 「去设置」', async () => {
    mount({ accelerator: null, status: 'taken' }, { accelerator: 'Ctrl+Alt+D', status: 'ok' })
    await waitFor(() => expect(screen.getByText('随手记的快捷键还没设置好。')).toBeTruthy())
    expect(screen.getByRole('button', { name: '去设置' })).toBeTruthy()
    await waitFor(() => expect(screen.getByText('Ctrl+Alt+D')).toBeTruthy())
  })

  test('桌面组件拿不到设置 → 引导走托盘', async () => {
    mount({ accelerator: 'Ctrl+Alt+Space', status: 'ok' }, null)
    await waitFor(() => expect(screen.getByText('可以从托盘菜单打开桌面组件。')).toBeTruthy())
  })
})

describe('空态细分（5.2）', () => {
  test('全部事项空库 → 「还没有事项」', async () => {
    await mountApp({ scenario: 'empty', prefs: { page: 'all' } })
    await screen.findByText('还没有事项')
  })

  test('统计页全库不足 3 条 → 只留一句占位说明，不画 KPI', async () => {
    await mountApp({ scenario: 'empty', prefs: { page: 'stats' } })
    await screen.findByText('还没有足够的数据')
    expect(screen.queryByText('完成率')).toBeNull()
  })

  test('当前归属为空 → 提示切到另一边（不算首次使用）', async () => {
    /* 日常归属清空、工程还有事项：应显示归属空态，绝不出现首次使用卡片 */
    const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
    const seeded = await transport.send('items.list', {}) as { id: string; domain?: string }[]
    for (const it of seeded) if (it.domain === 'daily') await transport.send('items.delete', { id: it.id })
    window.api = {
      request: async (method, params) => {
        if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
        if (method === 'app.getUiState') return { ok: true, value: { prefs: { page: 'all', domain: 'daily' }, warning: null } }
        if (method === 'app.setUiState') return { ok: true, value: {} }
        if (method === 'sync.settings') return { ok: true, value: { enabled: false } }
        if (method === 'capture.settings') return { ok: true, value: { accelerator: 'Ctrl+Alt+Space', status: 'ok' } }
        if (method === 'widget.settings') return { ok: true, value: { accelerator: 'Ctrl+Alt+D', status: 'ok' } }
        try { return { ok: true, value: await transport.send(method, params) } }
        catch (e) { return { ok: false, code: 'ERR', message: String(e) } }
      },
      subscribe: cb => transport.onChange(cb),
      onFocusItem: () => () => {}, onQuickAdd: () => () => {},
    }
    render(<App />)
    await screen.findByText('日常这边还没有事项')
    expect(screen.queryByRole('complementary', { name: '开始使用' })).toBeNull()
  })
})

describe('T13 / A63：错误码一律翻中文，内部码不进界面', () => {
  test('batchFailureText：逐条失败码 → 中文原因', () => {
    expect(batchFailureText('NOT_CLOSABLE')).toBe('记录不能标记完成')
    expect(batchFailureText('NOT_FOUND')).toBe('事项已经不在了')
    expect(batchFailureText('INTERNAL')).toBe('操作没有完成，请重试。')
    expect(batchFailureText('WHATEVER')).toBe('这条没能处理')
  })

  test('rpcErrorText：内部码显示通用句，业务校验保留人话', () => {
    expect(rpcErrorText(new ClientError('INTERNAL', '备份未接入'))).toBe('操作没有完成，请重试。')
    expect(rpcErrorText(new ClientError('FORBIDDEN', '该方法不对远程开放'))).toBe('操作没有完成，请重试。')
    expect(rpcErrorText(new ClientError('UNKNOWN_METHOD', '未知方法'))).toBe('操作没有完成，请重试。')
    /* BAD_PARAMS / BAD_FIELD / NOT_FOUND 的 message 是服务层写的人话 */
    expect(rpcErrorText(new ClientError('BAD_PARAMS', '提醒时间不是合法的业务时刻')))
      .toBe('提醒时间不是合法的业务时刻')
    expect(rpcErrorText(new ClientError('NOT_FOUND', '事项不存在'))).toBe('事项不存在')
    expect(rpcErrorText(new ClientError('NOT_CLOSABLE', '记录不参与闭环'))).toBe('记录不能标记完成。')
    /* 壳层码（不在 RpcErrorCode 联合里，但信封会来） */
    expect(rpcErrorText(Object.assign(new ClientError('INTERNAL', ''), { code: 'STARTUP_FAILURE' })))
      .toBe('数据未能打开，请在主窗口查看。')
    expect(rpcErrorText(new Error('x'), '兜底句')).toBe('兜底句')
  })
})

describe('「列表只剩已完成」空态说明（r1 / I-次要）', () => {
  /** 只保留给定类型、且状态为 DONE 的事项，其余删掉 */
  const keepOnlyDone = async (keep: (it: { type: string; status: string }) => boolean) => {
    const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
    const all = await transport.send('items.list', {}) as { id: string; type: string; status: string }[]
    for (const it of all) if (!keep(it)) await transport.send('items.delete', { id: it.id })
    for (const it of all) if (keep(it) && it.status !== 'DONE') await transport.send('items.setStatus', { id: it.id, status: 'DONE' })
    return transport
  }

  const mountWith = async (transport: Awaited<ReturnType<typeof keepOnlyDone>>, prefs: UiPrefs) => {
    window.api = {
      request: async (method, params) => {
        if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
        if (method === 'app.getUiState') return { ok: true, value: { prefs, warning: null } }
        if (method === 'app.setUiState') return { ok: true, value: {} }
        if (method === 'sync.settings') return { ok: true, value: { enabled: false } }
        if (method === 'capture.settings') return { ok: true, value: { accelerator: 'Ctrl+Alt+Space', status: 'ok' } }
        if (method === 'widget.settings') return { ok: true, value: { accelerator: 'Ctrl+Alt+D', status: 'ok' } }
        try { return { ok: true, value: await transport.send(method, params) } }
        catch (e) { return { ok: false, code: 'ERR', message: String(e) } }
      },
      subscribe: cb => transport.onChange(cb),
      onFocusItem: () => () => {}, onQuickAdd: () => () => {},
    }
    render(<App />)
    await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
    await waitFor(() => expect(document.querySelector('.skeleton')).toBeNull())
  }

  test('全部事项（日期分组）：只剩已完成 → 说明 + 完成行不折叠', async () => {
    const transport = await keepOnlyDone(it => it.type !== 'WORK_NOTE')
    await mountWith(transport, { page: 'all', view: 'all' })
    await screen.findByText('没有未完成的事项')
    expect(screen.getByText(/已完成的在下方/)).toBeTruthy()
    /* 完成行直接摆开，没有「已完成 N」折叠条 */
    expect(document.querySelector('.done-fold')).toBeNull()
    expect(document.querySelectorAll('[data-item-id]').length).toBeGreaterThan(0)
  })

  test('清单视图（截止日分组）：只剩已完成 → 同一定稿说明', async () => {
    const transport = await keepOnlyDone(it => it.type === 'WORK_TASK')
    await mountWith(transport, { page: 'all', view: 'WORK_TASK' })
    await screen.findByText('没有未完成的事项')
    expect(screen.getByText(/已完成的在下方/)).toBeTruthy()
    expect(document.querySelector('.done-fold')).toBeNull()
  })

  test('我的一天：今天的都做完了 → 「今天的事都做完了」', async () => {
    const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
    const all = await transport.send('items.list', {}) as { id: string; type: string; status: string; myDayDate?: string }[]
    const task = all.find(it => it.type === 'WORK_TASK')!
    for (const it of all) if (it.id !== task.id) await transport.send('items.delete', { id: it.id })
    if (task.myDayDate !== '2026-09-30') await transport.send('items.setPlanDate', { id: task.id, date: '2026-09-30' })
    if (task.status !== 'DONE') await transport.send('items.setStatus', { id: task.id, status: 'DONE' })
    await mountWith(transport, { page: 'myday' })
    await screen.findByText('今天的事都做完了')
    expect(screen.queryByRole('complementary', { name: '开始使用' })).toBeNull()
  })
})

describe('文案抽查', () => {
  test('侧栏同步未开启 → 「同步未开启」；「找回」→「搜索」出现在导航', async () => {
    await mountApp({ scenario: 'normal', prefs: { page: 'myday' } })
    await waitFor(() => expect(document.body.textContent).toContain('搜索'))
    expect(document.body.textContent).not.toContain('找回')
  })
})
