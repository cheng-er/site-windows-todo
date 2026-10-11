import { useState, type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { AppClient } from '@core/client.ts'
import { SettingsDialog, type SettingsSection } from '../src/components/SettingsDialog'
import { SettingsView } from '../src/components/SettingsView'
import logoUrl from '../src/assets/eclipse-ring-32.svg'
import { escDepth, pushEscape } from '../src/lib/esc-stack'
import { cs, injectAppCss } from './css-cascade'

let removeCss: () => void
beforeAll(() => { removeCss = injectAppCss() })
afterAll(() => removeCss())
afterEach(() => { cleanup(); expect(escDepth()).toBe(0); vi.restoreAllMocks() })

const props = (): ComponentProps<typeof SettingsView> => ({
  sync: null, syncStatus: null,
  onSyncConfigure: vi.fn(), onSyncNow: vi.fn(), onExport: vi.fn(),
  templates: [], onTemplateApply: vi.fn(), onTemplateDelete: vi.fn(),
  remote: null, onRemoteConfigure: vi.fn(),
})

// 与 S4 的 App 接线合同一致：分组存在宿主内存里，关闭时只卸载对话框。
function Host({ settings = props() }: { settings?: ComponentProps<typeof SettingsView> }) {
  const [open, setOpen] = useState(false)
  const [section, setSection] = useState<SettingsSection>('general')
  return <>
    <div data-testid="background">
      <button onClick={() => setOpen(true)}>打开设置</button>
      <button onClick={() => { setSection('sync'); setOpen(true) }}>同步状态</button>
      <input aria-label="背景输入框" />
    </div>
    {open && <SettingsDialog {...settings} section={section} onSectionChange={setSection}
      onClose={() => setOpen(false)} />}
  </>
}

function open(name = '打开设置'): HTMLElement {
  const opener = screen.getByRole('button', { name })
  opener.focus()
  fireEvent.click(opener)
  return opener
}
const nav = () => screen.getByRole('navigation', { name: '设置分组' })
const pick = (name: string) => fireEvent.click(within(nav()).getByRole('button', { name }))
const dialog = () => screen.getByRole('dialog')
const visibleGroups = () => [...dialog().querySelectorAll<HTMLElement>('.set-group')]
  .filter(el => getComputedStyle(el).display !== 'none')

describe('b3 设置对话框', () => {
  test('侧栏收起时设置分组仍显示完整文字与正常按钮宽度', () => {
    render(<div className="app-shell side-collapsed"><Host /></div>)
    open()
    for (const button of within(nav()).getAllByRole('button')) {
      expect(getComputedStyle(button.querySelector('.label')!).display).not.toBe('none')
      expect(cs(button).width).not.toBe('36px')
    }
  })

  test('首次常规；导航文字、顺序、图标与分隔按产品；同时只有一组可见', () => {
    render(<Host />)
    open()
    expect(dialog()).toHaveAttribute('aria-modal', 'true')
    expect(dialog()).toHaveAccessibleName('常规')
    expect(dialog()).toHaveAttribute('data-section', 'general')
    /* 1.4.4 B5b：10 个分类，顺序照方向稿；导航不带图标；留白分隔在「运行状态」前 */
    const names = ['常规', '随手记', '桌面组件', '提醒', '同步', '备份与数据', '模板', '远程访问', '运行状态', '高级']
    const buttons = within(nav()).getAllByRole('button')
    expect(buttons.map(b => b.textContent)).toEqual(names)
    expect(buttons.every(b => b.querySelector('svg') === null)).toBe(true)
    expect(nav().querySelector('.sep')?.nextElementSibling).toBe(buttons[8])
    expect(dialog().querySelector('#set-danger')).toBeNull()
    expect(buttons[0]).toHaveFocus()
    expect(visibleGroups().map(g => g.id)).toEqual(['set-general'])
    expect(dialog().querySelector('.page-head')).toBeNull()
    expect(dialog().querySelectorAll('.set-scroll')).toHaveLength(1)
  })

  test('十组切换更新标题和当前项、保留 h2，滚动回顶且只有当前组可见', () => {
    render(<Host />)
    open()
    const scroller = dialog().querySelector<HTMLElement>('.set-scroll')!
    const buttons = within(nav()).getAllByRole('button')
    for (const button of [...buttons.slice(1), buttons[0]]) {
      scroller.scrollTop = 240
      fireEvent.click(button)
      expect(dialog()).toHaveAccessibleName(button.textContent!)
      expect(button).toHaveAttribute('aria-current', 'true')
      expect(nav().querySelectorAll('[aria-current="true"]')).toHaveLength(1)
      expect(visibleGroups()).toHaveLength(1)
      expect(visibleGroups()[0].id).toBe(`set-${dialog().dataset.section}`)
      expect(dialog().querySelector(`${'#' + visibleGroups()[0].id} > h2`)).not.toBeNull()
      expect(scroller.scrollTop).toBe(0)
    }
  })

  test('关闭再开记住宿主本次运行的分组，新宿主首次仍是常规', () => {
    const host = render(<Host />)
    open()
    pick('备份与数据')
    fireEvent.click(screen.getByRole('button', { name: '关闭设置' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    open()
    expect(dialog()).toHaveAttribute('data-section', 'backup')
    expect(within(nav()).getByRole('button', { name: '备份与数据' })).toHaveFocus()
    host.unmount()
    render(<Host />)
    open()
    expect(dialog()).toHaveAttribute('data-section', 'general')
  })

  test('指定 sync 打开覆盖上次分组，关后焦点回同步入口，普通重开仍记住 sync', () => {
    render(<Host />)
    open()
    pick('备份与数据')
    fireEvent.click(screen.getByRole('button', { name: '关闭设置' }))
    const opener = open('同步状态')
    expect(dialog()).toHaveAttribute('data-section', 'sync')
    expect(within(nav()).getByRole('button', { name: '同步' })).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(opener).toHaveFocus()
    open()
    expect(dialog()).toHaveAttribute('data-section', 'sync')
  })

  test('导航上下键循环移动焦点，Enter/点击负责选择', () => {
    render(<Host />)
    open()
    const buttons = within(nav()).getAllByRole('button')
    fireEvent.keyDown(buttons[0], { key: 'ArrowUp' })
    expect(buttons.at(-1)).toHaveFocus()
    fireEvent.keyDown(buttons.at(-1)!, { key: 'ArrowDown' })
    expect(buttons[0]).toHaveFocus()
    fireEvent.keyDown(buttons[0], { key: 'ArrowDown' })
    expect(buttons[1]).toHaveFocus()
    expect(dialog()).toHaveAttribute('data-section', 'general')
    fireEvent.click(buttons[1])
    expect(dialog()).toHaveAttribute('data-section', 'capture')
  })

  test('正反 Tab 环绕且不进隐藏分组，背景 inert、外部抢焦点被隔离', () => {
    render(<Host />)
    open()
    const first = within(nav()).getByRole('button', { name: '常规' })
    /* 1.4.4 B1/B5b：没传本机通道时「常规」只显示「只在这台电脑上可调」，没有可聚焦控件，最后一个可聚焦元素是右上角关闭按钮 */
    const last = within(dialog()).getByRole('button', { name: '关闭设置' })
    expect(screen.getByTestId('background')).toHaveAttribute('inert')
    first.focus()
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })
    expect(last).toHaveFocus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(first).toHaveFocus()
    for (let i = 0; i < 30; i++) {
      fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
      expect(dialog()).toContainElement(document.activeElement as HTMLElement)
      const group = document.activeElement?.closest('.set-group')
      if (group) expect(group.id).toBe('set-general')
    }
    const previous = document.activeElement
    screen.getByRole('textbox', { name: '背景输入框', hidden: true }).focus()
    expect(document.activeElement).toBe(previous)
  })

  test.each(['Escape', '关闭按钮', '遮罩'])('%s 关闭后焦点回打开按钮，移除 inert 与 Esc 层', how => {
    render(<Host />)
    const opener = open()
    expect(escDepth()).toBe(1)
    if (how === 'Escape') fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    else if (how === '关闭按钮') fireEvent.click(screen.getByRole('button', { name: '关闭设置' }))
    else fireEvent.click(dialog().parentElement!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
    expect(screen.getByTestId('background')).not.toHaveAttribute('inert')
    expect(escDepth()).toBe(0)
  })

  test('点击内部控件不触发遮罩关闭，控件照常响应', () => {
    /* 1.4.4 B1：原来点的是主题按钮（已删），改点「与手机同步」开关 */
    const settings = props()
    render(<Host settings={settings} />)
    open('同步状态')
    fireEvent.click(within(dialog()).getByRole('switch', { name: '与手机同步' }))
    expect(settings.onSyncConfigure).toHaveBeenCalledWith({ enabled: true })
    expect(dialog()).toBeInTheDocument()
  })

  test('上层 Esc 先处理，下一次才关设置', () => {
    render(<Host />)
    open()
    const upperClose = vi.fn()
    const release = pushEscape(upperClose)
    try {
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(upperClose).toHaveBeenCalledOnce()
      expect(dialog()).toBeInTheDocument()
    } finally { release() }
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  /* m10：版本号全页只显示一处（about-id），诊断卡里不再重复 */
  test('运行状态最上方有原应用图标和版本号，诊断默认展开，版本号不重复', () => {
    render(<Host />)
    open()
    pick('运行状态')
    const group = document.getElementById('set-status')!
    const about = group.querySelector('.about-id')!
    const image = about.querySelector('img')!
    expect(image).toHaveAttribute('width', '44')
    expect(image).toHaveAttribute('height', '44')
    expect(image).toHaveAttribute('src', logoUrl)
    expect(about).toHaveTextContent('闪记')
    expect(about).toHaveTextContent('版本 开发中')
    expect(about.nextElementSibling).toHaveClass('set-card')
    expect(group.querySelector('.set-fold')).toHaveAttribute('open')
    expect(group.querySelector('.set-card')).not.toHaveTextContent('版本')
  })

  test('每组各一张卡；提示、关于块在卡外，小标题、原行和折叠均在卡内', () => {
    render(<Host />)
    open()
    for (const group of dialog().querySelectorAll('.set-group')) {
      const cards = group.querySelectorAll(':scope > .set-card')
      expect(cards).toHaveLength(1)
      for (const row of group.querySelectorAll('.set-row, .set-fold')) expect(cards[0]).toContainElement(row)
    }
    /* 1.4.4 B5b：「常规」照稿两组（启动 / 关闭），小标题在卡内，各一行 */
    expect(dialog().querySelector('#set-general > .set-sub')).toBeNull()
    expect([...dialog().querySelectorAll('#set-general > .set-card > .set-sub')].map(e => e.textContent)).toEqual(['启动', '关闭'])
    expect(dialog().querySelectorAll('#set-general > .set-card .set-row')).toHaveLength(2)
    expect(dialog().querySelector('#set-remind > .set-callout')).not.toBeNull()
    expect(dialog().querySelector('#set-danger')).toBeNull()
  })

  test('切组保留密码草稿和组内节点，传入的新状态及时显示', () => {
    const settings = props()
    settings.sync = { enabled: true, baseUrl: 'https://example.test', dir: '/sync', user: 'demo',
      hasPassword: false, intervalMinutes: 2, encryptionAvailable: true, passwordUndecryptable: false,
      dryRunOnly: true, dryRunLocked: false }
    const host = render(<Host settings={settings} />)
    open()
    pick('同步')
    expect(within(dialog()).getByRole('button', { name: '检查连接' })).toBeEnabled()
    const password = document.querySelector<HTMLInputElement>('#set-sync input[type="password"]')!
    fireEvent.change(password, { target: { value: 'draft-password' } })
    pick('常规')
    host.rerender(<Host settings={{ ...settings, syncStatus: { running: true, lastSummary: '', lastOutcome: '', lastAtMs: 0 } }} />)
    pick('同步')
    expect(document.querySelector('#set-sync input[type="password"]')).toBe(password)
    expect(password).toHaveValue('draft-password')
    expect(within(dialog()).getByRole('button', { name: '检查连接' })).toBeDisabled()
  })

  test('录快捷键时 Esc 只取消录制、旧快捷键不变，再按 Esc 关设置并还焦点', async () => {
    const mutate = vi.fn(async () => { throw new Error('Esc 不应提交录制') })
    const client: AppClient = {
      request: async <T,>(method: string): Promise<T> => {
        if (method !== 'capture.settings') throw new Error(method)
        return { accelerator: 'Ctrl+Alt+Space', status: 'ok', defaultSide: 'follow' } as T
      },
      mutate, subscribe: () => () => {}, invalidate: () => {},
    }
    render(<Host settings={{ ...props(), captureClient: client }} />)
    const opener = open()
    await act(async () => {})
    pick('随手记')
    const record = within(dialog()).getByRole('button', { name: '重新录制' })
    record.focus()
    fireEvent.click(record)
    fireEvent.keyDown(record, { key: 'Escape', code: 'Escape' })
    expect(dialog()).toBeInTheDocument()
    expect(within(dialog()).queryByText('请按下新的组合键…（Esc 取消）')).toBeNull()
    expect(within(dialog()).getByLabelText('当前快捷键 Ctrl+Alt+Space')).toBeInTheDocument()
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.keyDown(record, { key: 'Escape', code: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
  })

  test('对话框与输入框声明使用设计尺寸、新令牌和焦点约定', () => {
    const settings = props()
    settings.reminder = { renotifyEveryMin: 5, renotifyMax: 3, snooze: [], snoozeLabels: [],
      morningOn: true, morningAt: '09:00', osNotify: true }
    render(<Host settings={settings} />)
    open()
    // CSSOM 把 min() 内多余的 calc() 规范化掉，尺寸表达式不变。
    expect(cs(dialog()).width).toBe('min(880px, 100% - 48px)')
    expect(cs(dialog()).height).toBe('min(640px, 100% - 40px)')
    expect(cs(dialog()).gridTemplateColumns).toBe('200px 1fr')
    expect(cs(dialog()).background).toBe('var(--raise)')
    expect(cs(dialog()).borderRadius).toBe('var(--r-lg)')
    expect(cs(dialog().querySelector('.set-input[type="number"]')!).width).toBe('64px')
    expect(cs(dialog().querySelector('.set-input[type="time"]')!).width).toBe('96px')
    expect(cs(dialog().querySelector('.set-input.port')!).width).toBe('84px')
  })
})
